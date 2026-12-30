import { z } from "zod";

const id = z.string().uuid();
const quantity = z.number().int().min(0).max(2_000_000_000);
const positive = quantity.min(1);
const title = z.string().trim().min(1).max(160);
const note = z.string().trim().max(2000).default("");
const date = z.iso
  .date()
  .refine((value) => value >= "1900-01-01" && value <= "9900-01-01");
const revision = { id, version: quantity };
export const lotCommand = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("create"),
      resourceId: id,
      number: title.max(120),
      expiresOn: date.nullable(),
      supplier: z.string().trim().max(240),
      unitPriceCents: quantity.nullable(),
      minimum: quantity,
      kind: z.enum(["receipt", "allocate"]),
      quantity: positive,
      locationResourceId: id.nullable(),
      note,
    })
    .strict(),
  z
    .object({
      action: z.enum([
        "receipt",
        "issue",
        "transfer",
        "waste",
        "allocate",
        "release",
      ]),
      id,
      quantity: positive,
      locationResourceId: id.nullable(),
      destination: id.nullable().optional(),
      recipient: z.string().trim().max(240).default(""),
      note,
    })
    .strict(),
]);
export const countCommand = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("create"),
      title,
      kind: z.enum(["full", "cycle", "spot"]),
      blind: z.boolean(),
      resourceIds: z.array(id).max(5000),
      locationResourceId: id.nullable(),
      participants: z.array(z.string().trim().toLowerCase().email()).max(250),
      toleranceUnits: quantity,
      tolerancePercent: z.number().min(0).max(100),
    })
    .strict(),
  z
    .object({
      action: z.literal("count"),
      ...revision,
      counted: quantity,
      note,
    })
    .strict(),
  z.object({ action: z.enum(["approve", "recount"]), ...revision }).strict(),
  z
    .object({ action: z.enum(["pause", "resume", "close", "cancel"]), id })
    .strict(),
]);
const assignee = z.string().trim().min(1).max(320);
const inspectionTarget = {
  resourceId: id,
  unitId: id.nullable(),
  meter: quantity,
  assignee,
};
export const maintenanceCommand = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("template"),
      title,
      checklist: z.array(title).min(1).max(80),
      intervalDays: positive.max(3650),
      meterInterval: positive.nullable(),
      meterUnit: title.max(25),
    })
    .strict(),
  z
    .object({
      action: z.literal("plan"),
      templateId: id,
      ...inspectionTarget,
      dueOn: date,
    })
    .strict(),
  z
    .object({
      action: z.literal("import"),
      templateId: id,
      rows: z
        .array(
          z.object({
            ...inspectionTarget,
            performedOn: date,
            passed: z.boolean(),
            note,
          }),
        )
        .min(1)
        .max(500),
    })
    .strict(),
  z
    .object({
      action: z.enum([
        "inspect",
        "repair",
        "assign",
        "meter",
        "archive",
        "defect",
      ]),
      ...revision,
      meter: quantity,
      assignee: assignee.optional(),
      note,
      costCents: quantity.default(0),
      results: z
        .array(z.object({ ok: z.boolean(), value: z.string().trim().max(500) }))
        .max(80)
        .default([]),
    })
    .strict(),
]);

export type CountCommand = z.infer<typeof countCommand>;
export type LotCommand = z.infer<typeof lotCommand>;
export type MaintenanceCommand = z.infer<typeof maintenanceCommand>;
export const modules = ["stocktakes", "lots", "maintenance"] as const;
export type Module = (typeof modules)[number];
export function needsReview(
  expected: number,
  counted: number,
  units: number,
  percent: number,
) {
  const delta = Math.abs(counted - expected);
  return delta > units || delta * 100 > Math.abs(expected) * percent;
}
export function plusDays(date: string, days: number) {
  const time = new Date(date + "T00:00:00Z");
  time.setUTCDate(time.getUTCDate() + days);
  return time.toISOString().slice(0, 10);
}
export function due(
  plan: {
    dueOn: string;
    meter: number;
    nextMeter: number | null;
    state: string;
  },
  today: string,
) {
  return (
    plan.state !== "scheduled" ||
    plan.dueOn <= today ||
    (plan.nextMeter !== null && plan.meter >= plan.nextMeter)
  );
}
