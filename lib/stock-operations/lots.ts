import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { lotEntries, lots } from "@/db/stock-operations-schema";
import { db, type DatabaseTransaction } from "@/lib/db";
import { bookStockMovement } from "@/lib/stock";
import {
  check,
  lockItems,
  positions,
  type Actor,
} from "@/lib/stock-operations/common";
import type { LotCommand } from "@/lib/stock-operations/contract";

export async function readLots(org: string, lotId?: string) {
  const items = await db
    .select()
    .from(lots)
    .where(eq(lots.organizationId, org))
    .orderBy(lots.expiresOn, lots.number);
  const balances = await db.execute<{
    lotId: string;
    locationResourceId: string | null;
    quantity: number;
  }>(
    sql`SELECT lot_id "lotId",location_resource_id "locationResourceId",quantity FROM stock_lot_positions WHERE organization_id=${org}`,
  );
  const entries = lotId
    ? await db
        .select()
        .from(lotEntries)
        .where(
          and(eq(lotEntries.organizationId, org), eq(lotEntries.lotId, lotId)),
        )
        .orderBy(desc(lotEntries.createdAt))
    : [];
  return { lots: items, balances: Array.from(balances), entries };
}
export async function writeLot(
  tx: DatabaseTransaction,
  { organizationId, subject: actor }: Actor,
  c: LotCommand,
) {
  const creating = c.action === "create";
  const [existing] = creating
    ? []
    : await tx
        .select()
        .from(lots)
        .where(and(eq(lots.id, c.id), eq(lots.organizationId, organizationId)));
  const resourceId = creating ? c.resourceId : existing?.resourceId;
  check(resourceId, "missing", 404);
  const resource = (await lockItems(tx, organizationId, [resourceId])).get(
    resourceId,
  )!;
  check(resource.mode !== "serialized", "serialized");
  const [lot] = creating
    ? await tx
        .insert(lots)
        .values({
          organizationId,
          resourceId,
          number: c.number,
          expiresOn: c.expiresOn,
          supplier: c.supplier,
          minimum: c.minimum,
          unitPriceCents: c.unitPriceCents,
          currency: resource.currency,
        })
        .returning()
    : [existing];
  const kind = creating ? c.kind : c.action;
  const inbound = kind === "receipt" || kind === "allocate";
  const recipient = creating ? "" : c.recipient;
  const location = c.locationResourceId;
  const destination =
    !creating && kind === "transfer" ? c.destination ?? null : null;
  check(kind !== "issue" || recipient, "recipient", 422);
  check(kind !== "transfer" || location !== destination, "sameLocation", 422);
  check(!["release", "waste"].includes(kind) || c.note, "noteRequired", 422);
  if (kind !== "receipt") {
    const current = await positions(tx, organizationId, [resourceId]);
    const available = current.find(
      (p) =>
        p.locationResourceId === location &&
        p.lotId === (kind === "allocate" ? null : lot.id),
    );
    check(available && available.expected >= c.quantity, "shortage");
  }
  let movementId: string | null = null;
  if (kind !== "allocate" && kind !== "release") {
    const cost =
      kind === "receipt" && lot.unitPriceCents !== null
        ? lot.unitPriceCents * c.quantity
        : null;
    check(cost === null || cost <= 2_000_000_000, "priceRange", 422);
    await bookStockMovement(
      organizationId,
      resourceId,
      {
        type: kind,
        delta: kind === "transfer" ? 0 : inbound ? c.quantity : -c.quantity,
        quantity: c.quantity,
        fromLocationResourceId: inbound ? null : location,
        toLocationResourceId: inbound ? location : destination,
        reason: lot.number,
        note: [recipient, c.note].filter(Boolean).join(" · "),
        totalPriceCents: cost,
        priceCurrency: cost !== null ? lot.currency : null,
      },
      actor,
      undefined,
      async (_, movement) => {
        movementId = movement.id;
      },
      tx,
    );
  }
  const entry = {
    organizationId,
    lotId: lot.id,
    locationResourceId: location,
    kind,
    delta: inbound ? c.quantity : -c.quantity,
    recipient,
    note: c.note,
    actor,
    movementId,
  };
  await tx
    .insert(lotEntries)
    .values(
      kind === "transfer"
        ? [
            entry,
            { ...entry, locationResourceId: destination, delta: c.quantity },
          ]
        : [entry],
    );
  return lot.id;
}
