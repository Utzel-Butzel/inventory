import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import postgres from "postgres";

const url = process.env.TEST_DATABASE_URL;

test("MCP counts concurrent writes in one fixed window and resets after expiry", {
  skip: !url,
}, async () => {
  const schema = "mcp_test_" + randomUUID().replaceAll("-", "");
  const admin = postgres(url, { max: 1 });
  const sql = postgres(url, { max: 4, connection: { search_path: schema } });
  const identity = { organizationId: randomUUID(), subject: "test-writer" };
  const previousLimit = process.env.MCP_WRITE_RATE_LIMIT_PER_MINUTE;
  try {
    await admin.unsafe(`CREATE SCHEMA ${schema}`);
    await sql`CREATE TABLE organizations (id uuid PRIMARY KEY)`;
    await sql`CREATE TABLE api_tokens (id uuid PRIMARY KEY)`;
    await sql`CREATE TABLE users (id uuid PRIMARY KEY)`;
    await sql`INSERT INTO organizations VALUES (${identity.organizationId})`;
    await sql.unsafe(await readFile(new URL("../db/migrations/0060_mcp_access.sql", import.meta.url), "utf8"));
    globalThis.inventorySql = sql;
    process.env.MCP_WRITE_RATE_LIMIT_PER_MINUTE = "2";
    const { enforceMcpRateLimit } = await import("../lib/mcp-access.ts");
    const write = () => enforceMcpRateLimit(identity, "write");
    await write();
    const [first] = await sql`SELECT expires_at FROM mcp_rate_limit_buckets`;
    const calls = await Promise.allSettled([write(), write()]);
    assert.equal(calls.filter(call => call.status === "fulfilled").length, 1);
    const failure = calls.find(call => call.status === "rejected").reason;
    assert.equal(failure.code, "rate_limited");
    assert.ok(failure.retryAfterMs > 0);
    const [current] = await sql`SELECT request_count, expires_at FROM mcp_rate_limit_buckets`;
    assert.equal(current.request_count, 3);
    assert.deepEqual(current.expires_at, first.expires_at);

    await sql`UPDATE mcp_rate_limit_buckets
      SET window_started_at = now() - interval '2 minutes',
          expires_at = now() - interval '1 minute'`;
    await write();
    const [reset] = await sql`
      SELECT request_count, expires_at > now() AS active,
             expires_at - window_started_at = interval '1 minute' AS full_window
      FROM mcp_rate_limit_buckets`;
    assert.equal(reset.request_count, 1);
    assert.equal(reset.active, true);
    assert.equal(reset.full_window, true);
  } finally {
    if (previousLimit === undefined) delete process.env.MCP_WRITE_RATE_LIMIT_PER_MINUTE;
    else process.env.MCP_WRITE_RATE_LIMIT_PER_MINUTE = previousLimit;
    delete globalThis.inventorySql;
    await sql.end();
    await admin.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
});
