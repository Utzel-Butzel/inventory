import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { maintenanceCommand } from "../lib/stock-operations/contract.ts";

test("mobile CSV preview checks stock access and only returns a validated import command", async (t) => {
  const org = randomUUID();
  const item = { id: randomUUID(), mode: "bulk", sku: "GL-42" };
  const unit = { id: randomUUID(), resourceId: randomUUID(), code: "D-98" };
  let permissions = ["stock.manage"];
  let reads = 0;
  t.mock.module("../lib/api-auth.ts", {
    namedExports: {
      async requirePermission(_, permission) {
        assert.equal(permission, "stock.manage");
        return { identity: { organizationId: org, permissions } };
      },
    },
  });
  t.mock.module("../lib/stock-operations/common.ts", {
    namedExports: {
      async catalog(id) {
        assert.equal(id, org);
        reads++;
        return [item];
      },
      async unitsForInspection(id) {
        assert.equal(id, org);
        return [unit];
      },
    },
  });
  const { POST } = await import(
    "../app/api/v1/stock/maintenance/import-preview/route.ts"
  );
  const input = {
    templateId: randomUUID(),
    assignee: "team@example.org",
    csv: "Kennung;Datum;Ergebnis\nGL-42;24.06.2026;ok\nD-98;24.06.2026;Mangel",
  };
  const preview = (body) =>
    POST(
      new Request(
        "https://example.org/api/v1/stock/maintenance/import-preview",
        {
          method: "POST",
          body: JSON.stringify(body),
        },
      ),
    );
  assert.equal((await preview(input)).status, 403);
  assert.equal(reads, 0);
  permissions = ["inventory.read", "stock.read", "stock.manage"];
  const response = await preview(input);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Cache-Control"), /no-store/);
  const command = maintenanceCommand.parse(await response.json());
  assert.equal(command.action, "import");
  assert.equal(command.templateId, input.templateId);
  assert.equal(command.rows[0].resourceId, item.id);
  assert.equal(command.rows[1].unitId, unit.id);
  assert.equal(command.rows[1].passed, false);
  assert.equal(command.rows[1].performedOn, "2026-06-24");
  assert.equal(
    (await preview({ ...input, csv: input.csv.replace("D-98", "unknown") }))
      .status,
    422,
  );
});
