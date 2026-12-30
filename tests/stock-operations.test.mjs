import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { inspectionRows } from "../lib/stock-operations/inspection-import.ts";

test("inspection CSV identifies units, parses dates and rejects ambiguous equipment", () => {
  const id = randomUUID();
  const item = { id, sku: "EQ001", mode: "bulk" };
  const input =
    "Kennung;Prüfdatum;Ergebnis;Bemerkung\nEQ001;21.03.2024;nicht bestanden;Schalter\nU01;01.01.2025;bestanden;";
  const unit = { id: randomUUID(), code: "U01", resourceId: randomUUID() };
  const rows = inspectionRows(input, [item], [unit], "Alex");
  assert.equal(rows[0].performedOn, "2024-03-21");
  assert.equal(rows[0].passed, false);
  assert.equal(rows[1].unitId, unit.id);
  assert.throws(() =>
    inspectionRows(
      input,
      [item, { ...item, id: randomUUID() }],
      [unit],
      "Alex",
    ),
  );
  assert.throws(() =>
    inspectionRows(
      input.replace("nicht bestanden", "ungeprüft"),
      [item],
      [unit],
      "Alex",
    ),
  );
});
import {
  needsReview,
  plusDays,
  due,
  countCommand,
  lotCommand,
  maintenanceCommand,
} from "../lib/stock-operations/contract.ts";

test("both thresholds must pass and zero expected stock has no relative tolerance", () => {
  assert.equal(needsReview(100, 102, 2, 2), false);
  assert.equal(needsReview(100, 102, 1, 2), true);
  assert.equal(needsReview(10, 12, 2, 2), true);
  assert.equal(needsReview(0, 1, 100, 100), true);
  assert.equal(plusDays("2024-02-28", 2), "2024-03-01");
  assert.equal(
    due(
      { state: "scheduled", meter: 50, nextMeter: 50, dueOn: "2030-01-01" },
      "2026-04-04",
    ),
    true,
  );
});

const url = process.env.TEST_DATABASE_URL;
test(
  "stock operations share atomic balances, approvals and device holds",
  { skip: !url },
  async (t) => {
    process.env.DATABASE_URL = url;
    const { db, sqlClient } = await import("../lib/db.ts");
    const { organizations, inventoryTypeDefinitions, resources } = await import(
      "../db/schema.ts"
    );
    const { eq } = await import("drizzle-orm");
    const { readLots, writeLot } = await import(
      "../lib/stock-operations/lots.ts"
    );
    const { readCounts, writeCount } = await import(
      "../lib/stock-operations/stocktakes.ts"
    );
    const { readMaintenance, writeMaintenance } = await import(
      "../lib/stock-operations/maintenance.ts"
    );
    const { bookStockMovement, stockHttpError, deleteStockMovement } =
      await import("../lib/stock.ts");
    const [org] = await db
      .insert(organizations)
      .values({ name: "Stock QA", slug: "qa-" + randomUUID() })
      .returning();
    const organizationId = org.id;
    t.after(async () => {
      try {
        await db
          .delete(organizations)
          .where(eq(organizations.id, organizationId));
      } finally {
        await sqlClient.end();
      }
    });
    await db.insert(inventoryTypeDefinitions).values([
      { organizationId, key: "object", label: "Object" },
      { organizationId, key: "box", label: "Box", canContain: true },
    ]);
    const [item, box, device] = await db
      .insert(resources)
      .values([
        { organizationId, name: "Glue", quantity: 5 },
        { organizationId, name: "Blue", type: "box" },
        { organizationId, name: "Saw", quantity: 1 },
      ])
      .returning();
    const lead = { organizationId, subject: "lead@test.local" },
      worker = { organizationId, subject: "worker@test.local" };
    const lot = (c) =>
      db.transaction((tx) => writeLot(tx, lead, lotCommand.parse(c)));
    const count = (c, actor = lead) =>
      db.transaction((tx) => writeCount(tx, actor, countCommand.parse(c)));
    const maintenance = (c) =>
      db.transaction((tx) =>
        writeMaintenance(tx, lead, maintenanceCommand.parse(c)),
      );
    const quantity = async () =>
      (await db.select().from(resources).where(eq(resources.id, item.id)))[0]
        .quantity;
    const id = await lot({
      action: "create",
      number: "AB12",
      supplier: "Supplier",
      resourceId: item.id,
      kind: "allocate",
      quantity: 5,
      minimum: 1,
      locationResourceId: null,
      unitPriceCents: 50,
      expiresOn: "2027-01-01",
    });
    assert.equal(await quantity(), 5);
    await assert.rejects(
      bookStockMovement(
        organizationId,
        item.id,
        { delta: -1, type: "issue" },
        lead.subject,
      ),
      (e) => stockHttpError(e, "").code === "LOT_STOCK_CONFLICT",
    );
    await lot({ action: "receipt", id, quantity: 8, locationResourceId: null });
    assert.equal(await quantity(), 13);
    const receipt = (await readLots(organizationId, id)).entries.find(
      (e) => e.kind === "receipt",
    );
    await assert.rejects(
      deleteStockMovement(organizationId, item.id, receipt.movementId),
      /LOT_STOCK_CONFLICT/,
    );
    await lot({
      action: "transfer",
      id,
      quantity: 6,
      locationResourceId: null,
      destination: box.id,
    });
    await lot({
      action: "issue",
      id,
      quantity: 1,
      locationResourceId: box.id,
      recipient: "Berlin",
    });
    await assert.rejects(
      lot({
        action: "issue",
        id,
        quantity: 6,
        locationResourceId: box.id,
        recipient: "Berlin",
      }),
      /shortage/,
    );
    assert.equal(await quantity(), 12);
    assert.deepEqual(
      (await readLots(organizationId, id)).balances
        .map((r) => r.quantity)
        .sort(),
      [5, 7],
    );
    const start = {
      action: "create",
      kind: "spot",
      title: "Year end",
      resourceIds: [item.id],
      locationResourceId: box.id,
      blind: true,
      toleranceUnits: 0,
      tolerancePercent: 0,
      participants: [],
    };
    const sid = await count(start);
    const [line] = (await readCounts(worker, sid)).lines;
    assert.equal(line.expected, null);
    assert.equal(line.lotNumber, "AB12");
    const entry = { action: "count", id: line.id, version: 0, counted: 3 };
    await count({ action: "pause", id: sid });
    await assert.rejects(count(entry), /state/);
    await count({ action: "resume", id: sid });
    const race = await Promise.allSettled([
      count(entry, worker),
      count(entry, worker),
    ]);
    assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal((await readCounts(worker, sid)).lines[0].expected, null);
    await assert.rejects(count({ action: "close", id: sid }), /incomplete/);
    await assert.rejects(
      count({ action: "approve", id: line.id, version: 1 }, worker),
      /lead/,
    );
    await count({ action: "approve", id: line.id, version: 1 });
    await count({ action: "close", id: sid });
    await assert.rejects(count({ action: "close", id: sid }), /state/);
    assert.equal(await quantity(), 10);
    assert.deepEqual(
      (await readLots(organizationId, id)).balances
        .map((r) => r.quantity)
        .sort(),
      [3, 7],
    );
    const second = await count(start);
    const [next] = (await readCounts(lead, second)).lines;
    await count({ action: "count", id: next.id, version: 0, counted: 3 });
    await lot({
      action: "issue",
      id,
      quantity: 1,
      locationResourceId: box.id,
      recipient: "Berlin",
    });
    assert.equal((await readCounts(lead, second)).lines[0].stale, true);
    await assert.rejects(count({ action: "close", id: second }), /stale/);
    await count({ action: "recount", id: next.id, version: 1 });
    await count({ action: "count", id: next.id, version: 2, counted: 2 });
    await count({ action: "close", id: second });
    const templateId = await maintenance({
      action: "template",
      title: "Annual",
      checklist: ["Safe"],
      intervalDays: 365,
      meterInterval: 500,
      meterUnit: "h",
    });
    const importId = await maintenance({
      action: "import",
      templateId,
      rows: [
        {
          resourceId: item.id,
          unitId: null,
          meter: 50,
          assignee: "Sam",
          note: "2024",
          passed: true,
          performedOn: "2024-01-01",
        },
      ],
    });
    const imported = await readMaintenance(organizationId, importId);
    assert.equal(imported.plans[0].dueOn, "2024-12-31");
    assert.equal(imported.reports[0].kind, "import");
    const plan = await maintenance({
      action: "plan",
      resourceId: device.id,
      unitId: null,
      templateId,
      assignee: "Sam",
      meter: 100,
      dueOn: "2026-01-01",
    });
    await maintenance({
      action: "inspect",
      id: plan,
      version: 0,
      meter: 110,
      results: [{ ok: false, value: "" }],
      note: "Guard missing",
    });
    const issue = () =>
      bookStockMovement(
        organizationId,
        device.id,
        { delta: -1, type: "issue" },
        lead.subject,
      );
    const held = (e) => stockHttpError(e, "").code === "INSPECTION_HOLD";
    await assert.rejects(issue(), held);
    await assert.rejects(
      maintenance({
        action: "inspect",
        id: plan,
        version: 1,
        meter: 110,
        results: [{ ok: true, value: "" }],
      }),
      /state/,
    );
    await maintenance({
      action: "repair",
      id: plan,
      version: 1,
      meter: 111,
      note: "Replaced",
      costCents: 7000,
    });
    await assert.rejects(issue(), held);
    await maintenance({
      action: "inspect",
      id: plan,
      version: 2,
      meter: 112,
      results: [{ ok: true, value: "ok" }],
    });
    const data = await readMaintenance(organizationId, plan);
    assert.equal(data.reports.length, 3);
    assert.equal(data.plans.find((p) => p.id === plan).nextMeter, 612);
    assert.equal(data.plans.find((p) => p.id === plan).costCents, 7000);
    await issue();
    await t.test(
      "a hold blocks checkout only for the affected serial number",
      async () => {
        const { resourceLendingSettings, stockUnits, stockSettings } =
          await import("../db/schema.ts");
        const { createInventoryAssignment } = await import(
          "../lib/inventory-assignments.ts"
        );
        const [asset] = await db
          .insert(resources)
          .values({ organizationId, name: "Drill", quantity: 2 })
          .returning();
        const resourceId = asset.id;
        await db
          .insert(resourceLendingSettings)
          .values({ organizationId, resourceId, enabled: true });
        await db
          .update(stockSettings)
          .set({ trackingMode: "serialized" })
          .where(eq(stockSettings.resourceId, resourceId));
        const [one, two] = await db
          .insert(stockUnits)
          .values(
            ["DR01", "DR02"].map((code) => ({
              organizationId,
              resourceId,
              code,
            })),
          )
          .returning();
        const task = await maintenance({
          action: "plan",
          resourceId,
          unitId: one.id,
          templateId,
          assignee: "Sam",
          meter: 5,
          dueOn: "2026-03-10",
        });
        await maintenance({
          action: "defect",
          id: task,
          version: 0,
          meter: 5,
          note: "Cable",
        });
        const checkout = (stockUnitId) =>
          createInventoryAssignment(
            organizationId,
            resourceId,
            {
              kind: "checkout",
              quantity: 1,
              recipient: { type: "label", label: "Team" },
              startsAt: new Date(),
              dueAt: new Date(Date.now() + 86400000),
              stockUnitId,
            },
            lead.subject,
            { key: randomUUID(), requestHash: randomUUID() },
          );
        await assert.rejects(checkout(one.id), held);
        await checkout(two.id);
        const [updated] = await db
          .select()
          .from(resources)
          .where(eq(resources.id, resourceId));
        assert.equal(updated.quantity, 1);
      },
    );
    await assert.rejects(
      count(
        { action: "cancel", id: second },
        { ...lead, organizationId: randomUUID() },
      ),
      /missing/,
    );
  },
);
