import test from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { encodePtouchRaster, combinePtouchLabels } from "../lib/ptouch-raster.ts";

const url = process.env.TEST_DATABASE_URL;
test("OpenGate pairs once, delivers only its own validated raster once and accepts receipt retries",
  { skip: !url }, async () => {
    const schema = "gate_test_" + randomUUID().replaceAll("-", "");
    const admin = postgres(url, { max: 1 });
    await admin.unsafe(`CREATE SCHEMA ${schema}`);
    const sql = postgres(url, { max: 6, connection: { search_path: schema } });
    globalThis.inventorySql = sql;
    try {
      await sql`CREATE TABLE organizations(id uuid PRIMARY KEY,is_read_only boolean NOT NULL DEFAULT false)`;
      for (const migration of ["0070_shared_label_printing", "0074_general_printing",
        "0081_printer_status_and_cancellation", "0091_opengate_printers"]) {
        await sql.unsafe(await readFile(new URL("../db/migrations/" + migration + ".sql", import.meta.url), "utf8"));
      }
      const { createPairing } = await import("../lib/opengate-printing.ts");
      const { enqueueSharedPrint, cancelSharedPrint } = await import("../lib/shared-label-printing.ts");
      const { POST: pair } = await import("../app/api/v1/label-print-agent/opengate/pair/route.ts");
      const { POST: poll } = await import("../app/api/v1/label-print-agent/opengate/route.ts");
      const { POST: job } = await import("../app/api/v1/label-print-agent/opengate/job/route.ts");
      const { POST: ack } = await import("../app/api/v1/label-print-agent/ack/route.ts");
      const request = (body, token) => new Request("https://example.test", {
        method: "POST", headers: token ? { Authorization: "Bearer " + token } : {},
        body: JSON.stringify(body),
      });
      const org = randomUUID(), other = randomUUID();
      await sql`INSERT INTO organizations(id) VALUES(${org}),(${other})`;
      const setup = { name: "Test", location: "", tape: 12 };
      const expired = await createPairing(org, setup);
      await sql`UPDATE label_printers SET pairing_expires_at=now()-interval '1 minute'`;
      assert.equal((await pair(request({ code: expired.code }))).status, 403);
      const { id: printerId, code } = await createPairing(org, setup);
      const identity = { subject: "viewer", organizationId: org, organization: { isReadOnly: false } };
      const raster = encodePtouchRaster({ width: 2000, height: 8, data: new Uint8ClampedArray(64000) }, 12);
      const input = { id: randomUUID(), printerId, tape: 12,
        labels: Array(5).fill(Buffer.from(raster).toString("base64")) };
      await assert.rejects(enqueueSharedPrint(identity, input), e => e.status === 404);
      const attempts = await Promise.all([pair(request({code})), pair(request({code}))]);
      assert.deepEqual(attempts.map(r => r.status).sort(), [200, 403]);
      const token = await attempts.find(r => r.ok).text();
      assert.match(token, /^iprt_[a-zA-Z0-9_-]{43}$/);
      const otherPair = await createPairing(other, setup);
      const otherToken = await (await pair(request({ code: otherPair.code }))).text();
      const claimId = randomUUID();
      const ready = { claimId, state: "ready" };
      assert.equal((await poll(request(ready))).status, 401);
      assert.equal((await poll(request({ ...ready, state: "unreachable" }, token))).status, 204);
      await assert.rejects(enqueueSharedPrint(identity, input), e => e.status === 409);
      assert.equal((await poll(request(ready, token))).status, 204);
      await assert.rejects(enqueueSharedPrint({ ...identity, organizationId: other }, input), e => e.status === 404);
      await enqueueSharedPrint(identity, input);
      const bytes = combinePtouchLabels(Array(5).fill(raster));
      const metadata = await poll(request(ready, token));
      assert.equal(await metadata.text(), input.id + " " + bytes.length);
      const ref = { id: input.id, claimId };
      assert.equal((await job(request(ref, otherToken))).status, 404);
      const downloads = await Promise.all([job(request(ref, token)), job(request(ref, token))]);
      assert.deepEqual(downloads.map(r => r.status).sort(), [200, 409]);
      const payload = downloads.find(r => r.ok);
      assert.equal(payload.headers.get("content-type"), "application/octet-stream");
      assert.deepEqual(new Uint8Array(await payload.arrayBuffer()), bytes);
      for (let i=0; i<2; ++i)
        assert.equal((await ack(request({ ...ref, status: "submitted" }, token))).status, 200);
      const second = { ...input, id: randomUUID() };
      await enqueueSharedPrint({ ...identity, subject: "another-user" }, second);
      const next = { ...ready, claimId: randomUUID() };
      assert.equal((await poll(request(next, token))).status, 200);
      await cancelSharedPrint({ ...identity, subject: "another-user" }, second.id);
      assert.equal((await job(request({ id: second.id, claimId: next.claimId }, token))).status, 409);
      await sql`UPDATE label_printers SET enabled=false WHERE id=${printerId}`;
      assert.equal((await poll(request(ready, token))).status, 401);
    } finally {
      await sql.end();
      await admin.unsafe(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  });
