import {
  bigint,
  boolean,
  date,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const tenant = () => uuid("organization_id").notNull();
const header = () => ({
  organizationId: tenant(),
  id: uuid("id").defaultRandom().primaryKey(),
});
const created = () =>
  timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const resource = () => uuid("resource_id").notNull();
const blank = (name: string) => text(name).notNull().default("");
const currency = () => varchar("currency", { length: 3 }).notNull();

export const lots = pgTable("stock_lots", {
  ...header(),
  resourceId: resource(),
  number: varchar("number", { length: 120 }).notNull(),
  expiresOn: date("expires_on"),
  supplier: blank("supplier"),
  unitPriceCents: integer("unit_price_cents"),
  currency: currency(),
  minimum: integer("minimum").notNull().default(0),
  createdAt: created(),
});
export const lotEntries = pgTable("stock_lot_entries", {
  ...header(),
  lotId: uuid("lot_id").notNull(),
  locationResourceId: uuid("location_resource_id"),
  movementId: uuid("movement_id"),
  kind: text("kind").notNull(),
  delta: integer("delta").notNull(),
  recipient: blank("recipient"),
  note: blank("note"),
  actor: text("actor").notNull(),
  createdAt: created(),
});
export const sessions = pgTable("count_sessions", {
  ...header(),
  title: text("title").notNull(),
  kind: text("kind").notNull(),
  blind: boolean("blind").notNull(),
  toleranceUnits: integer("tolerance_units").notNull(),
  tolerancePercent: numeric("tolerance_percent", { mode: "number" }).notNull(),
  state: text("state").notNull().default("open"),
  lead: text("lead").notNull(),
  participants: text("participants").array().notNull(),
  createdAt: created(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
});
export const lines = pgTable("count_lines", {
  ...header(),
  sessionId: uuid("session_id").notNull(),
  resourceId: resource(),
  locationResourceId: uuid("location_resource_id"),
  lotId: uuid("lot_id"),
  label: text("label").notNull(),
  code: text("code").notNull(),
  locationName: text("location_name"),
  lotNumber: text("lot_number"),
  serialized: boolean("serialized").notNull(),
  expected: integer("expected").notNull(),
  counted: integer("counted"),
  version: integer("version").notNull().default(0),
  countedBy: text("counted_by"),
  countedAt: timestamp("counted_at", { withTimezone: true }),
  approvedBy: text("approved_by"),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  note: blank("note"),
});
export const templates = pgTable("inspection_templates", {
  ...header(),
  title: text("title").notNull(),
  checklist: text("checklist").array().notNull(),
  intervalDays: integer("interval_days").notNull(),
  meterInterval: integer("meter_interval"),
  meterUnit: text("meter_unit").notNull(),
});
export const plans = pgTable("inspection_plans", {
  ...header(),
  templateId: uuid("template_id").notNull(),
  resourceId: resource(),
  unitId: uuid("unit_id"),
  assignee: text("assignee").notNull(),
  dueOn: date("due_on").notNull(),
  meter: integer("meter").notNull(),
  nextMeter: bigint("next_meter", { mode: "number" }),
  state: text("state").notNull().default("scheduled"),
  version: integer("version").notNull().default(0),
});
export const reports = pgTable("inspection_records", {
  ...header(),
  planId: uuid("plan_id").notNull(),
  kind: text("kind").notNull(),
  actor: text("actor").notNull(),
  assignee: text("assignee").notNull(),
  meter: integer("meter").notNull(),
  note: blank("note"),
  results: jsonb("results")
    .$type<{ point: string; ok: boolean; value: string }[]>()
    .notNull()
    .default([]),
  costCents: integer("cost_cents").notNull().default(0),
  currency: currency(),
  createdAt: created(),
  performedOn: date("performed_on").notNull(),
});
export const operationRequests = pgTable(
  "stock_operation_requests",
  {
    organizationId: tenant(),
    id: uuid("id").notNull(),
    requestHash: text("request_hash").notNull(),
    resultId: uuid("result_id").notNull(),
    createdAt: created(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.id] })],
);
