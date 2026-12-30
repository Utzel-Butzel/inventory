import "server-only";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { stockUnits } from "@/db/schema";
import { plans, templates, reports } from "@/db/stock-operations-schema";
import { db, type DatabaseTransaction } from "@/lib/db";
import {
  check,
  lockItems,
  unitsForInspection,
  type Actor,
} from "@/lib/stock-operations/common";
import {
  plusDays,
  type MaintenanceCommand,
} from "@/lib/stock-operations/contract";

export async function readMaintenance(org: string, id?: string) {
  const [library, tasks, history, units] = await Promise.all([
    db
      .select()
      .from(templates)
      .where(eq(templates.organizationId, org))
      .orderBy(templates.title),
    db
      .select({
        plan: plans,
        costCents:
          sql<number>`coalesce((select sum(cost_cents) from inspection_records where plan_id=inspection_plans.id),0)`.mapWith(
            Number,
          ),
      })
      .from(plans)
      .where(eq(plans.organizationId, org))
      .orderBy(plans.dueOn),
    id
      ? db
          .select()
          .from(reports)
          .where(and(eq(reports.organizationId, org), eq(reports.planId, id)))
          .orderBy(desc(reports.createdAt))
      : [],
    unitsForInspection(org),
  ]);
  return {
    templates: library,
    plans: tasks.map((t) => ({ ...t.plan, costCents: t.costCents })),
    reports: history,
    units,
  };
}

export async function writeMaintenance(
  tx: DatabaseTransaction,
  { organizationId, subject: actor }: Actor,
  c: MaintenanceCommand,
) {
  const today = new Date().toISOString().slice(0, 10);
  if (c.action === "template") {
    const [template] = await tx
      .insert(templates)
      .values({
        organizationId,
        title: c.title,
        checklist: c.checklist,
        intervalDays: c.intervalDays,
        meterInterval: c.meterInterval,
        meterUnit: c.meterUnit,
      })
      .returning();
    return template.id;
  }
  if (c.action === "plan" || c.action === "import") {
    const [t] = await tx
      .select()
      .from(templates)
      .where(
        and(
          eq(templates.organizationId, organizationId),
          eq(templates.id, c.templateId),
        ),
      );
    check(t, "missing", 404);
    const targets = c.action === "plan" ? [c] : c.rows;
    const resources = await lockItems(
      tx,
      organizationId,
      targets.map((r) => r.resourceId),
    );
    const unitIds = targets.flatMap((target) =>
      target.unitId ? [target.unitId] : [],
    );
    const units = unitIds.length
      ? await tx
          .select()
          .from(stockUnits)
          .where(
            and(
              eq(stockUnits.organizationId, organizationId),
              inArray(stockUnits.id, unitIds),
            ),
          )
      : [];
    let first = "";
    for (const row of targets) {
      const item = resources.get(row.resourceId)!;
      check(
        item.mode === "serialized"
          ? row.unitId &&
              units.some(
                (u) => u.id === row.unitId && u.resourceId === row.resourceId,
              )
          : !row.unitId,
        "unitRequired",
        422,
      );
      const imported = "performedOn" in row;
      check(!imported || row.performedOn <= today, "future", 422);
      const [plan] = await tx
        .insert(plans)
        .values({
          organizationId,
          resourceId: row.resourceId,
          unitId: row.unitId,
          templateId: t.id,
          assignee: row.assignee,
          dueOn: imported
            ? plusDays(row.performedOn, t.intervalDays)
            : row.dueOn,
          meter: row.meter,
          nextMeter: t.meterInterval ? row.meter + t.meterInterval : null,
          state: imported && !row.passed ? "repair" : "scheduled",
        })
        .returning();
      first ||= plan.id;
      if (imported)
        await tx.insert(reports).values({
          organizationId,
          planId: plan.id,
          actor,
          assignee: plan.assignee,
          meter: plan.meter,
          kind: row.passed ? "import" : "fail",
          note: row.note,
          performedOn: row.performedOn,
          currency: item.currency,
        });
    }
    return first;
  }
  const [p] = await tx
    .select()
    .from(plans)
    .where(
      and(
        eq(plans.organizationId, organizationId),
        eq(plans.id, c.id),
        ne(plans.state, "archived"),
      ),
    )
    .for("update");
  check(p && p.version === c.version, "conflict");
  const resource = (await lockItems(tx, organizationId, [p.resourceId])).get(
    p.resourceId,
  )!;
  const [t] = await tx
    .select()
    .from(templates)
    .where(
      and(
        eq(templates.organizationId, organizationId),
        eq(templates.id, p.templateId),
      ),
    );
  check(c.meter >= p.meter, "meterBackwards");
  check(
    c.action !== "meter" || (t.meterInterval && c.meter > p.meter),
    "meterBackwards",
    422,
  );
  check(c.action !== "repair" || p.state === "repair", "state");
  check(c.action !== "inspect" || p.state !== "repair", "state");
  check(
    !["archive", "defect"].includes(c.action) || p.state === "scheduled",
    "state",
  );
  check(c.action !== "assign" || c.assignee, "assignee", 422);
  check(
    c.action !== "inspect" || c.results.length === t.checklist.length,
    "checklist",
    422,
  );
  const results =
    c.action === "inspect"
      ? c.results.map((r, i) => ({ ...r, point: t.checklist[i] }))
      : [];
  const kind =
    c.action === "inspect"
      ? results.every((r) => r.ok)
        ? "pass"
        : "fail"
      : c.action === "defect"
        ? "fail"
        : c.action;
  check(!["fail", "repair"].includes(kind) || c.note, "noteRequired", 422);
  const assignee = c.assignee ?? p.assignee;
  const state =
    kind === "fail"
      ? "repair"
      : kind === "repair"
        ? "retest"
        : kind === "pass"
          ? "scheduled"
          : kind === "archive"
            ? "archived"
            : p.state;
  await tx
    .update(plans)
    .set({
      state,
      meter: c.meter,
      assignee,
      version: p.version + 1,
      ...(kind === "pass"
        ? {
            dueOn: plusDays(today, t.intervalDays),
            nextMeter: t.meterInterval ? c.meter + t.meterInterval : null,
          }
        : {}),
    })
    .where(and(eq(plans.organizationId, organizationId), eq(plans.id, p.id)));
  if (kind !== "archive")
    await tx.insert(reports).values({
      organizationId,
      planId: p.id,
      kind,
      actor,
      assignee,
      meter: c.meter,
      note: c.note,
      results,
      costCents: c.costCents,
      currency: resource.currency,
      performedOn: today,
    });
  return p.id;
}
