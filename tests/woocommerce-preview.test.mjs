import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  previewQuerySchema, savePreviewSchema, validateDraftItems,
} from "../lib/woocommerce-preview-contract.ts";
import {
  emptySimulation, initialDraft, planPreview,
} from "../lib/woocommerce-preview-plan.ts";
import {
  previewOrder, readShopCatalog, readShopOrders,
} from "../lib/woocommerce-preview-source.ts";
import { wooCommerceOrderSchema } from "../lib/woocommerce-sync-contract.ts";

const id = n => `12345678-4321-4000-8000-${String(n).padStart(12, "0")}`;
const item = (n, name, quantity, parentId = null, sku = null) =>
  ({ id: id(n), name, sku, quantity, trackingMode: "bulk", parentId });
const product = (variationId, color, sku) => ({
  productId: 10, variationId, name: "OpenPaper 13 Spectra6", parentSku: "13-epaper",
  attributes: [{ name: "Farbe", option: "Echtholz " + color }], sku,
  stockMode: "own", stock: 37, backorders: "no",
});
const fixture = () => ({
  items: [item(1, "OpenPaper L", 53), item(2, "OpenPaper L (weiß)", 0, id(1)),
    item(3, "OpenPaper L (natur)", 0, id(1)), item(4, "OpenPaper L (Eiche)", 0, id(1), "13-epaper-eiche"),
    item(5, "Einlegepapen OpenPaper L", 110), item(6, "Versandbox OpenPaperL 1er", 280)],
  catalog: [product(11, "weiß", "13-epaper-w"), product(12, "natur", "13-epaper-e"),
    product(13, "Eiche", "13-epaper-eiche")],
  orders: [],
});
const rawOrder = (status, orderId = 101) => ({
  id: orderId, number: "SHOP-" + orderId, status, refunds: [], currency: "EUR",
  billing: { email: "private@example.test" },
  shipping_lines: [{ method_title: "DHL", meta_data: [{ key: "_internal", value: "secret" }] }],
  line_items: [{ id: 33, product_id: 10, variation_id: 11, quantity: 2, sku: "13-epaper-w", total: "60",
    meta_data: [{ key: "Farbe", value: "weiß" }, { key: "_internal", value: "secret" },
      { key: "auth_token", value: "secret" }, { key: "data", value: { secret: true } }] }],
});
const order = (status, orderId) => previewOrder(wooCommerceOrderSchema.parse(rawOrder(status, orderId)), [], [], true);
const split = { ...emptySimulation, split: { [id(2)]: 30, [id(3)]: 23 } };

test("frame colours are distinct from replacement frames and unsplit stock never becomes a shop zero", () => {
  const snapshot = fixture();
  snapshot.catalog.push({ ...product(90, "weiß", "replacement"), productId: 80, parentSku: "", name: "Wechselrahmen für OpenPaper L" });
  const plan = planPreview(snapshot, initialDraft(snapshot.items));
  assert.deepEqual(plan.rows.map(row => row.item?.id), [id(2), id(3), id(4), undefined]);
  assert.deepEqual(plan.rows.map(row => row.source), ["name", "name", "sku", "unmapped"]);
  assert.equal(plan.distribution[0].remaining, 53);
  assert.ok(plan.rows.every(row => row.target === null));
  assert.deepEqual(plan.materials.map(row => row.physical), [110, 280]);
});

test("stock distribution, reservations, shipping and safety do not double count or mutate inputs", () => {
  const snapshot = fixture();
  snapshot.orders.push(order("processing"), order("completed", 102), order("cancelled", 103), order("pending", 104));
  const draft = initialDraft(snapshot.items);
  draft.safety[id(2)] = 2;
  const before = structuredClone(snapshot);
  const plan = planPreview(snapshot, draft, split);
  assert.equal(plan.rows[0].balance.issued, 2);
  assert.equal(plan.rows[0].balance.reserved, 2);
  assert.equal(plan.rows[0].balance.physical, 28);
  assert.equal(plan.rows[0].target, 24);
  assert.equal(plan.rows[0].delta, -13);
  assert.deepEqual(plan.materials.map(row => row.physical), [108, 278]);
  assert.equal(plan.rows[2].target, 0);
  assert.ok(plan.rows[2].warnings.includes("zero"));
  assert.deepEqual(planPreview(snapshot, draft, split), plan);
  assert.deepEqual(snapshot, before);
  const over = planPreview(snapshot, draft, { ...split, split: { [id(2)]: 54 } });
  assert.equal(over.rows[0].target, null);
  assert.equal(over.rows[0].balance.allocation, 0);
  assert.ok(over.distribution[0].invalid);
});

test("parcel, order and conditional rules aggregate all colours and honour manual exclusion", () => {
  const snapshot = fixture();
  const sale = order("on-hold");
  sale.lines.push({ ...sale.lines[0], id: 34, variationId: 12, ordered: 1 });
  snapshot.orders.push(sale);
  const draft = initialDraft(snapshot.items);
  draft.shipping[0].basis = "parcel";
  draft.shipping[1].basis = "order";
  draft.shipping.push({ ...draft.shipping[1], minimum: 4, quantity: 100 });
  const sim = { ...split, ship: { 101: true }, parcels: { 101: 2 } };
  const plan = planPreview(snapshot, draft, sim);
  assert.deepEqual(plan.materials.map(row => row.packaging), [2, 1]);
  assert.equal(plan.rows[0].balance.reserved, 0);
  const excluded = planPreview(snapshot, draft, { ...sim, excluded: { 101: true } });
  assert.ok(excluded.materials.every(row => row.packaging === 0));
  assert.equal(excluded.rows[0].target, 30);
});

test("previous movements, changed mappings, removed lines and refunds are reviewed without automatic returns", () => {
  const snapshot = fixture();
  const previous = { orderId: 101, lineItemId: 33, resourceId: id(2), sku: "13-epaper-w", appliedQuantity: 2, orderedQuantity: 2 };
  const refund = { id: 1, line_items: [{ variation_id: 11, quantity: -1, meta_data: [] }] };
  const sale = previewOrder(wooCommerceOrderSchema.parse(rawOrder("completed")), [refund],
    [previous, { ...previous, lineItemId: 32 }], false);
  assert.equal(sale.lines[0].refunded, 1);
  assert.equal(sale.lines[0].total, null);
  assert.deepEqual(sale.shippingMethods, ["DHL"]);
  assert.deepEqual(sale.lines[0].metadata, [{ key: "Farbe", value: "weiß" }]);
  assert.doesNotMatch(JSON.stringify(sale), /secret|private@example/);
  snapshot.orders.push(sale);
  const draft = initialDraft(snapshot.items);
  const plan = planPreview(snapshot, draft, split);
  assert.ok(plan.orders[0].lines.every(line => line.review && !line.issued));
  assert.equal(plan.orders[0].materials.length, 0);
  assert.equal(plan.rows[0].target, 30);
  draft.mappings["10:11"] = id(4);
  assert.equal(planPreview(snapshot, draft, split).rows[2].target, null);
  assert.equal(planPreview(snapshot, draft, split).orders[0].lines[0].issued, 0);
});

test("manual mappings follow variant IDs, including renamed variants, omissions and conflicts", () => {
  const snapshot = fixture();
  const draft = initialDraft(snapshot.items);
  const white = snapshot.catalog[0];
  white.sku = "13-epaper-eiche";
  const automatic = planPreview(snapshot, draft, split);
  assert.equal(automatic.rows[0].source, "ambiguous");
  draft.mappings["10:11"] = id(2);
  draft.mappings["10:12"] = null;
  white.name = "New name";
  white.stockMode = "shared";
  const plan = planPreview(snapshot, draft, split);
  assert.equal(plan.rows[0].source, "manual");
  assert.equal(plan.rows[0].item.id, id(2));
  assert.equal(plan.rows[0].target, null);
  assert.equal(plan.rows[1].source, "skip");
});

test("catalog reads every page, uses the parent stock only for display and fails closed on malformed data", async () => {
  const raw = { id: 10, type: "variable", name: "Frame", sku: "13-epaper", manage_stock: true,
    stock_quantity: 53, variations: [11, 12] };
  const calls = [];
  const result = await readShopCatalog(async (path, params) => {
    calls.push([path, params.page]);
    if (path === "products") return { payload: [raw], headers: {} };
    return { payload: [{ id: 10 + params.page, manage_stock: "parent", stock_quantity: null }],
      headers: { "x-wp-totalpages": "2" } };
  });
  assert.deepEqual(calls, [["products", 1], ["products/10/variations", 1], ["products/10/variations", 2]]);
  assert.ok(result.every(row => row.stockMode === "shared" && row.stock === 53));
  await assert.rejects(readShopCatalog(async () => ({ payload: [{ id: "invalid" }], headers: {} })));
});

test("catalog scope never reads orders and a single order requests only selected fields and refunds", async () => {
  const read = async (path, query) => {
    assert.equal(path, "orders");
    assert.equal(query.include, "101");
    assert.doesNotMatch(query._fields, /billing|\bshipping\b|customer/);
    return { payload: [rawOrder("completed")], headers: {} };
  };
  assert.deepEqual(await readShopOrders(read, { scope: "catalog" }, []), []);
  const orders = await readShopOrders(read, { scope: "order", orderId: 101 }, []);
  assert.equal(orders[0].order.id, 101);
  await assert.rejects(readShopOrders(read, { scope: "order", orderId: 102 }, []));
});

test("strict draft accepts only configuration for this inventory and never sync or allocation commands", () => {
  const snapshot = fixture();
  const payload = { connectionId: id(90), storeUrl: "https://shop.example", revision: 0, draft: initialDraft(snapshot.items) };
  assert.ok(savePreviewSchema.safeParse(payload).success);
  assert.ok(validateDraftItems(payload.draft, snapshot.items));
  assert.ok(!validateDraftItems(payload.draft, snapshot.items.slice(1)));
  for (const extra of [{ syncEnabled: true }, { split: {} }, { orders: [] }, { mappings: { x: id(1) } }]) {
    assert.ok(!savePreviewSchema.safeParse({ ...payload, draft: { ...payload.draft, ...extra } }).success);
  }
  assert.ok(!previewQuerySchema.safeParse({ scope: "catalog", apply: "true" }).success);
  assert.ok(!previewQuerySchema.safeParse({ scope: "order", orderId: 0 }).success);
});

test("preview is session and organization scoped, read only and isolated from stock and order writers", async () => {
  const source = path => readFile(new URL("../" + path, import.meta.url), "utf8");
  const route = await source("app/api/v1/integrations/woocommerce/preview/route.ts");
  const backend = await source("lib/woocommerce-preview.ts");
  const sync = await source("lib/woocommerce-sync.ts");
  assert.match(route, /requireSessionPermission\(request, "webhooks.manage"\)/);
  assert.match(route, /inventory.read/);
  assert.match(route, /stock.read/);
  assert.match(route, /orders.read/);
  assert.match(route, /private, no-store/);
  assert.match(backend, /accessMode: "read only"/);
  assert.match(backend, /method: "GET"/);
  assert.doesNotMatch(backend, /bookStockMovement|runManualWooCommerceSync|reconcileWooCommerceOrder|method: "(POST|PUT|DELETE)"/);
  assert.doesNotMatch(backend.split("export async function savePreviewDraft")[0], /\.(insert|update|delete)\(/);
  assert.match(backend, /eq\(resources.organizationId, organizationId\)/);
  assert.match(sync, /if \(!legacyWooCommerceSyncAvailable\(connection.connection\)\)/);
  assert.match(sync, /if \(!connection.syncEnabled\)/);
});
