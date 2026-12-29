import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";

const origin = "https://inventory.example.test";
const org = randomUUID();
const other = randomUUID();
const actor = randomUUID();
const permissions = [
  "inventory.read",
  "inventory.export",
  "stock.read",
  "stock.manage",
];
const identity = {
  userId: actor,
  organizationId: org,
  organization: { isReadOnly: false },
  permissions,
};
let db;
let writes = 0;
const product = {
  id: 12,
  type: "simple",
  sku: "ABC",
  manage_stock: true,
  backorders: "no",
  stock_quantity: 3,
  date_modified_gmt: "2026-01-01T10:00:00",
};
let products = [product];
mock.module("../lib/db.ts", {
  namedExports: {
    db: { transaction: (callback) => db.transaction(callback) },
  },
});
mock.module("../lib/api-auth.ts", {
  namedExports: {
    requireSessionPermission: async (_request, permission) => {
      assert.equal(permission, "webhooks.manage");
      return { identity };
    },
  },
});
mock.module("../lib/woocommerce.ts", {
  namedExports: {
    decryptWooCommerceCredentials: (connection) => ({
      storeUrl: connection.storeUrl,
    }),
    requestWooCommerceApi: async ({
      method,
      path,
      body,
      credentials,
      query,
    }) => {
      assert.equal(credentials.storeUrl, "https://shop.example.test");
      if (method === "GET") {
        assert.equal(path, "products");
        assert.equal(query.sku, "ABC");
        return {
          payload: products,
          headers: { "x-wp-total": String(products.length) },
        };
      }
      assert.equal(method, "PUT");
      assert.equal(path, "products/12");
      assert.deepEqual(body, { stock_quantity: 9 });
      writes++;
      product.stock_quantity = body.stock_quantity;
      return { payload: product };
    },
  },
});
const { POST } =
  await import("../app/api/v1/integrations/woocommerce/stock-export/route.ts");
const preview = { action: "preview", sku: "ABC" };
async function post(data, headers = {}) {
  const request = new Request(
    origin + "/api/v1/integrations/woocommerce/stock-export",
    {
      method: "POST",
      headers: { origin, "content-type": "application/json", ...headers },
      body: JSON.stringify(data),
    },
  );
  const result = await POST(request);
  assert.match(result.headers.get("cache-control"), /no-store/);
  return { status: result.status, ...(await result.json()) };
}

test("stock export requires a same-origin privileged session and rejects client-defined targets", async () => {
  process.env.AUTH_URL = origin;
  assert.equal(
    (await post(preview, { origin: "https://other.example.test" })).status,
    403,
  );
  identity.organization.isReadOnly = true;
  assert.equal((await post(preview)).status, 403);
  identity.organization.isReadOnly = false;
  for (const omitted of permissions) {
    identity.permissions = permissions.filter((p) => p !== omitted);
    assert.equal((await post(preview)).status, 403);
  }
  identity.permissions = permissions;
  for (const extra of [
    { quantity: 10 },
    { sku: "A,B" },
    { productId: 12 },
    { storeUrl: origin },
    { action: "confirm" },
    { token: "stolen" },
    { organizationId: other },
  ]) {
    assert.equal((await post({ ...preview, ...extra })).status, 422);
  }
  assert.equal((await post({ ...preview, sku: "X".repeat(9000) })).status, 413);
  assert.equal(writes, 0);
});

test(
  "stock export compares, rechecks and serializes confirmations on PostgreSQL",
  {
    skip: !process.env.TEST_DATABASE_URL,
  },
  async (t) => {
    process.env.AUTH_URL = origin;
    process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString("hex");
    const namespace = "wc_export_" + randomUUID().replaceAll("-", "");
    const sql = postgres(process.env.TEST_DATABASE_URL, {
      connection: { search_path: namespace },
    });
    db = drizzle(sql);
    await sql.unsafe("create schema " + namespace);
    t.after(async () => {
      await sql.unsafe("drop schema " + namespace + " cascade");
      await sql.end();
    });
    await sql.unsafe(`
    create table organizations (id uuid, is_read_only boolean);
    create table woocommerce_connections (organization_id uuid, id uuid default gen_random_uuid(),
      store_url text, encrypted_consumer_key text, encrypted_consumer_secret text, updated_at timestamptz default now(),
      updated_by text, sync_enabled boolean default false, status text default 'connected');
    create table woocommerce_order_syncs (organization_id uuid, id uuid, connection_id uuid, status text);
    create table resources (organization_id uuid, id uuid default gen_random_uuid(), name text, sku text,
      quantity int, updated_at timestamptz default now());
    create table stock_settings (organization_id uuid, resource_id uuid, tracking_mode text);
  `);
    await sql`insert into organizations values (${org},false),(${other},false)`;
    await sql`insert into woocommerce_connections (organization_id,store_url) values
    (${org},'https://shop.example.test'),(${other},'https://other.example.test')`;
    await sql`insert into resources (organization_id,name,sku,quantity) values
    (${org},'Widget','ABC',9),(${other},'Other tenant','ABC',42)`;
    await sql`insert into stock_settings select organization_id,id,'bulk' from resources`;
    assert.equal((await post(preview)).error, "inactive");
    await sql`update woocommerce_connections set sync_enabled=true where organization_id=${org}`;
    await sql`insert into woocommerce_order_syncs select organization_id,gen_random_uuid(),id,'partial' from woocommerce_connections`;
    assert.equal((await post(preview)).error, "orders");
    await sql`delete from woocommerce_order_syncs where organization_id=${org}`;
    for (const invalid of [
      [],
      [product, product],
      [{ ...product, sku: "abc" }],
      [{ ...product, manage_stock: false }],
      [{ ...product, type: "variable" }],
      [{ ...product, backorders: "yes" }],
    ]) {
      products = invalid;
      assert.equal((await post(preview)).error, "product");
    }
    products = [product];
    await sql`update stock_settings set tracking_mode='serialized' where organization_id=${org}`;
    assert.equal((await post(preview)).error, "item");
    await sql`update stock_settings set tracking_mode='bulk' where organization_id=${org}`;
    const result = await post(preview);
    assert.equal(result.target, 9);
    assert.equal(result.current, 3);
    assert.ok(result.token);
    const confirm = { action: "confirm", sku: "ABC", token: result.token };
    const tampered =
      confirm.token.slice(0, -6) +
      (confirm.token.at(-6) === "a" ? "b" : "a") +
      confirm.token.slice(-5);
    assert.equal((await post({ ...confirm, token: tampered })).error, "stale");
    const now = Date.now();
    const clock = t.mock.method(Date, "now", () => now + 121_000);
    try {
      assert.equal((await post(confirm)).error, "stale");
    } finally {
      clock.mock.restore();
    }
    identity.userId = randomUUID();
    assert.equal((await post(confirm)).error, "stale");
    identity.userId = actor;
    product.stock_quantity = 2;
    assert.equal((await post(confirm)).error, "stale");
    product.stock_quantity = 3;
    await sql`update resources set quantity=10 where organization_id=${org}`;
    assert.equal((await post(confirm)).error, "stale");
    await sql`update resources set quantity=9 where organization_id=${org}`;
    assert.equal(writes, 0);
    const results = await Promise.all([post(confirm), post(confirm)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assert.equal(writes, 1);
    assert.equal((await post(preview)).token, null);
    product.stock_quantity = 3;
    assert.equal((await post(confirm)).error, "stale");
    assert.equal(writes, 1);
  },
);
