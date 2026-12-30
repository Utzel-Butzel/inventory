import "server-only";

import {
  and,
  asc,
  desc,
  eq,
  inArray,
  sql,
} from "drizzle-orm";
import { randomUUID } from "node:crypto";

import {
  contacts,
  orderLines as purchaseOrderLines,
  orders as purchaseOrders,
  purchaseReceipts,
  resources,
  stockMovements,
  stockSettings,
  stockUnits,
  type PurchaseOrderRecord,
  type PurchaseOrderStatus,
  type PurchaseReceiptRecord,
  type StockMovementRecord,
  type StockTrackingMode,
  type StockUnitRecord,
} from "@/db/schema";
import { db } from "@/lib/db";
import { enqueueStockMovementWebhookEvents } from "@/lib/webhooks";
import { addInboundStockCost, splitCents } from "@/lib/stock-costing";
import {
  baseUnitsToPurchaseUnits,
  hasPurchaseUnit,
  MAX_STOCK_QUANTITY,
  purchaseUnitsToBaseUnits,
} from "@/lib/stock-quantity-units";

export type PurchaseOrderLineInput = {
  resourceId: string;
  orderedQuantity?: number;
  purchaseQuantity?: number;
  expectedAt?: Date | null;
  note?: string;
  unitPriceCents?: number | null;
  priceCurrency?: string | null;
};

export type PurchaseOrderCreateInput = {
  reference?: string | null;
  contactId?: string | null;
  supplier?: string;
  status?: "draft" | "ordered";
  orderedAt?: Date;
  expectedAt?: Date | null;
  note?: string;
  lines: PurchaseOrderLineInput[];
};

export type PurchaseOrderPatchInput = {
  reference?: string | null;
  contactId?: string | null;
  supplier?: string;
  status?: "draft" | "ordered" | "cancelled";
  orderedAt?: Date;
  expectedAt?: Date | null;
  note?: string;
};

export type PurchaseReceiptInput = {
  quantity?: number;
  purchaseQuantity?: number;
  occurredAt?: Date;
  location?: string | null;
  note?: string;
  unitCodes?: string[];
  totalPriceCents?: number | null;
  priceCurrency?: string | null;
};

type IdempotencyInput = { key: string; requestHash: string };

export class PurchaseOrderOperationError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409 | 422 = 409,
  ) {
    super(message);
    this.name = "PurchaseOrderOperationError";
  }
}

export function purchaseOrderHttpError(error: unknown, fallback: string) {
  if (error instanceof PurchaseOrderOperationError) {
    return { status: error.status, message: error.message };
  }
  const message = error instanceof Error ? error.message : "";
  if (message.includes("stock_units_resource_code_unique")) {
    return {
      status: 409 as const,
      message: "A serialized unit with one of those codes already exists.",
    };
  }
  if (message.includes("purchase_order_lines_order_resource_unique")) {
    return {
      status: 409 as const,
      message: "Each inventory item may appear only once in a purchase order.",
    };
  }
  if (message.includes("purchase_receipts_idempotency_key_unique")) {
    return {
      status: 409 as const,
      message: "That Idempotency-Key was already used for another purchase receipt.",
    };
  }
  if (message.includes("purchase_orders_idempotency_key_unique")) {
    return {
      status: 409 as const,
      message: "That Idempotency-Key was already used for another purchase order.",
    };
  }
  return { status: 500 as const, message: fallback };
}

const jsonRecord = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Record<string, unknown>;

const unitDto = (row: StockUnitRecord) => ({
  id: row.id,
  resourceId: row.resourceId,
  code: row.code,
  status: row.status,
  location: row.location,
  metadata: row.metadata,
  customFields: row.customFields,
  acquisitionCostCents: row.acquisitionCostCents,
  costCurrency: row.costCurrency,
  acquiredAt: row.acquiredAt.toISOString(),
  lastMovedAt: row.lastMovedAt.toISOString(),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const movementDto = (row: StockMovementRecord) => ({
  id: row.id,
  resourceId: row.resourceId,
  unitId: row.unitId,
  assemblyBuildId: row.assemblyBuildId,
  purchaseReceiptId: row.purchaseReceiptId,
  orderLineId: row.orderLineId,
  delta: row.delta,
  quantity: row.quantity,
  totalPriceCents: row.totalPriceCents,
  priceCurrency: row.priceCurrency,
  costCents: row.costCents,
  costCurrency: row.costCurrency,
  costEstimated: row.costEstimated,
  balanceAfter: row.balanceAfter,
  type: row.type,
  reason: row.reason,
  note: row.note,
  location: row.location,
  occurredAt: row.occurredAt.toISOString(),
  createdAt: row.createdAt.toISOString(),
  createdBy: row.createdBy,
});

const receiptDto = (row: PurchaseReceiptRecord) => ({
  id: row.id,
  purchaseOrderLineId: row.orderLineId,
  quantity: row.quantity,
  totalPriceCents: row.totalPriceCents,
  priceCurrency: row.priceCurrency,
  occurredAt: row.occurredAt.toISOString(),
  location: row.location,
  note: row.note,
  createdBy: row.createdBy,
  createdAt: row.createdAt.toISOString(),
});

type OrderLineDtoInput = {
  id: string;
  purchaseOrderId: string;
  resourceId: string;
  resourceName: string;
  resourceSubtitle?: string | null;
  resourceSku: string | null;
  resourceCurrency: string;
  baseUnitName: string | null;
  orderedQuantity: number;
  receivedQuantity: number;
  purchaseUnitName: string | null;
  purchaseUnitFactor: number;
  unitPriceCents: number | null;
  priceCurrency: string | null;
  expectedAt: Date | null;
  note: string;
  trackingMode: StockTrackingMode | null;
  createdAt: Date;
  updatedAt: Date;
};

const lineDto = (line: OrderLineDtoInput) => ({
  id: line.id,
  purchaseOrderId: line.purchaseOrderId,
  resourceId: line.resourceId,
  resourceName: line.resourceName,
  resourceSubtitle: line.resourceSubtitle,
  resourceSku: line.resourceSku,
  resourceCurrency: line.resourceCurrency,
  baseUnitName: line.baseUnitName ?? "unit",
  orderedQuantity: line.orderedQuantity,
  receivedQuantity: line.receivedQuantity,
  purchaseUnitName: line.purchaseUnitName,
  purchaseUnitFactor: line.purchaseUnitFactor,
  orderedPurchaseQuantity: baseUnitsToPurchaseUnits(
    line.orderedQuantity,
    line.purchaseUnitFactor,
  ),
  receivedPurchaseQuantity: baseUnitsToPurchaseUnits(
    line.receivedQuantity,
    line.purchaseUnitFactor,
  ),
  unitPriceCents: line.unitPriceCents,
  priceCurrency: line.priceCurrency,
  totalPriceCents:
    line.unitPriceCents === null
      ? null
      : line.unitPriceCents *
        (baseUnitsToPurchaseUnits(
          line.orderedQuantity,
          line.purchaseUnitFactor,
        ) ?? line.orderedQuantity),
  openQuantity: Math.max(0, line.orderedQuantity - line.receivedQuantity),
  openPurchaseQuantity: baseUnitsToPurchaseUnits(
    Math.max(0, line.orderedQuantity - line.receivedQuantity),
    line.purchaseUnitFactor,
  ),
  expectedAt: line.expectedAt?.toISOString() ?? null,
  note: line.note,
  trackingMode: line.trackingMode ?? "bulk",
  createdAt: line.createdAt.toISOString(),
  updatedAt: line.updatedAt.toISOString(),
});

const orderDto = (order: PurchaseOrderRecord, rows: OrderLineDtoInput[]) => {
  const lines = rows.map(lineDto);
  return {
    id: order.id,
    contactId: order.contactId,
    reference: order.reference,
    supplier: order.contactName,
    status: order.status as PurchaseOrderStatus,
    orderedAt: order.orderedAt.toISOString(),
    expectedAt: order.expectedAt?.toISOString() ?? null,
    note: order.note,
    createdBy: order.createdBy,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    lines,
    totalOrdered: lines.reduce((total, line) => total + line.orderedQuantity, 0),
    totalReceived: lines.reduce((total, line) => total + line.receivedQuantity, 0),
    totalOpen: lines.reduce((total, line) => total + line.openQuantity, 0),
  };
};

const deriveStatus = (
  current: PurchaseOrderStatus,
  lines: Array<{ orderedQuantity: number; receivedQuantity: number }>,
): PurchaseOrderStatus => {
  if (current === "cancelled") return "cancelled";
  if (
    lines.length > 0 &&
    lines.every((line) => line.receivedQuantity >= line.orderedQuantity)
  ) {
    return "received";
  }
  if (lines.some((line) => line.receivedQuantity > 0)) {
    return "partially-received";
  }
  return current === "draft" ? "draft" : "ordered";
};

type PurchaseOrderReader = Pick<typeof db, "select">;

async function loadOrderLines(
  organizationId: string,
  orderIds: string[],
  database: PurchaseOrderReader = db,
) {
  if (!orderIds.length) return [];
  return database
    .select({
      id: purchaseOrderLines.id,
      purchaseOrderId: purchaseOrderLines.orderId,
      resourceId: purchaseOrderLines.resourceId,
      resourceName: resources.name,
      resourceSubtitle: resources.subtitle,
      resourceSku: resources.sku,
      resourceCurrency: resources.currency,
      baseUnitName: stockSettings.unitName,
      orderedQuantity: purchaseOrderLines.orderedQuantity,
      receivedQuantity: purchaseOrderLines.fulfilledQuantity,
      purchaseUnitName: purchaseOrderLines.purchaseUnitName,
      purchaseUnitFactor: purchaseOrderLines.purchaseUnitFactor,
      unitPriceCents: purchaseOrderLines.unitPriceCents,
      priceCurrency: purchaseOrderLines.priceCurrency,
      expectedAt: sql`coalesce(${purchaseOrderLines.expectedAt}, ${purchaseOrders.expectedAt})`.mapWith(purchaseOrderLines.expectedAt),
      note: purchaseOrderLines.note,
      trackingMode: stockSettings.trackingMode,
      createdAt: purchaseOrderLines.createdAt,
      updatedAt: purchaseOrderLines.updatedAt,
    })
    .from(purchaseOrderLines)
    .innerJoin(
      purchaseOrders,
      and(
        eq(purchaseOrders.organizationId, organizationId),
        eq(purchaseOrders.id, purchaseOrderLines.orderId),
      ),
    )
    .innerJoin(
      resources,
      and(
        eq(resources.organizationId, organizationId),
        eq(resources.id, purchaseOrderLines.resourceId),
      ),
    )
    .leftJoin(
      stockSettings,
      and(
        eq(stockSettings.organizationId, organizationId),
        eq(stockSettings.resourceId, resources.id),
      ),
    )
    .where(
      and(
        eq(purchaseOrderLines.organizationId, organizationId),
        inArray(purchaseOrderLines.orderId, orderIds),
        eq(purchaseOrders.type, "purchase"),
      ),
    )
    .orderBy(asc(purchaseOrderLines.createdAt), asc(purchaseOrderLines.id));
}

const outstandingLine = sql`${purchaseOrderLines.orderedQuantity} > ${purchaseOrderLines.fulfilledQuantity}`;
const overdueLine = sql`coalesce(${purchaseOrderLines.expectedAt}, ${purchaseOrders.expectedAt}) < now()`;
const pendingStatus = inArray(purchaseOrders.status, ["ordered", "partially-received"]);

export async function getPendingDeliveries(organizationId: string) {
  const [summary] = await db.select({
    open: sql<number>`count(distinct ${purchaseOrders.id})`.mapWith(Number),
    outstanding: sql<number>`coalesce(sum(${purchaseOrderLines.orderedQuantity} - ${purchaseOrderLines.fulfilledQuantity}), 0)`.mapWith(Number),
    overdue: sql<number>`count(distinct ${purchaseOrders.id}) filter (where ${overdueLine})`.mapWith(Number),
  }).from(purchaseOrders).innerJoin(purchaseOrderLines, and(
    eq(purchaseOrderLines.orderId, purchaseOrders.id),
    eq(purchaseOrderLines.organizationId, organizationId),
  )).where(and(
    eq(purchaseOrders.organizationId, organizationId),
    eq(purchaseOrders.type, "purchase"),
    pendingStatus,
    outstandingLine,
  ));
  return summary;
}

export async function listPurchaseOrders(
  organizationId: string,
  options: { status?: PurchaseOrderStatus; limit?: number; deliveries?: "incoming" | "late" } = {},
) {
  return db.transaction(async (transaction) => {
    const limit = Math.min(100, Math.max(1, options.limit ?? 100));
    const orders = await transaction
      .select()
      .from(purchaseOrders)
      .where(and(
        eq(purchaseOrders.organizationId, organizationId),
        eq(purchaseOrders.type, "purchase"),
        options.status ? eq(purchaseOrders.status, options.status) : undefined,
        options.deliveries ? pendingStatus : undefined,
        options.deliveries ? inArray(purchaseOrders.id, transaction
          .select({ id: purchaseOrderLines.orderId })
          .from(purchaseOrderLines)
          .where(and(
            eq(purchaseOrderLines.organizationId, organizationId),
            outstandingLine,
            options.deliveries === "late" ? overdueLine : undefined,
          ))) : undefined,
      ))
      .orderBy(desc(purchaseOrders.orderedAt), desc(purchaseOrders.createdAt))
      .limit(limit);
    const lineRows = await loadOrderLines(
      organizationId,
      orders.map((order) => order.id),
      transaction,
    );
    const linesByOrder = new Map<string, OrderLineDtoInput[]>();
    for (const line of lineRows) {
      const rows = linesByOrder.get(line.purchaseOrderId) ?? [];
      rows.push(line);
      linesByOrder.set(line.purchaseOrderId, rows);
    }
    return {
      orders: orders.map((order) =>
        orderDto(order, linesByOrder.get(order.id) ?? []),
      ),
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function getPurchaseOrder(organizationId: string, id: string) {
  return db.transaction(async (transaction) => {
    const [order] = await transaction
      .select()
      .from(purchaseOrders)
      .where(
        and(
          eq(purchaseOrders.organizationId, organizationId),
          eq(purchaseOrders.id, id),
          eq(purchaseOrders.type, "purchase"),
        ),
      )
      .limit(1);
    if (!order) return null;
    const lineRows = await loadOrderLines(organizationId, [id], transaction);
    return orderDto(order, lineRows);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function createPurchaseOrder(
  organizationId: string,
  input: PurchaseOrderCreateInput,
  actor: string,
  idempotency: IdempotencyInput,
) {
  if (!input.lines.length) {
    throw new PurchaseOrderOperationError(
      "Add at least one line to the purchase order.",
      422,
    );
  }
  const resourceIds = input.lines.map((line) => line.resourceId);
  if (new Set(resourceIds).size !== resourceIds.length) {
    throw new PurchaseOrderOperationError(
      "Each inventory item may appear only once in a purchase order.",
      422,
    );
  }

  const validateReplay = (existing: PurchaseOrderRecord) => {
    if (
      existing.createdBy !== actor ||
      existing.requestHash !== idempotency.requestHash
    ) {
      throw new PurchaseOrderOperationError(
        "That Idempotency-Key was already used by another actor or payload.",
        409,
      );
    }
    const storedOrder = existing.response.order;
    if (!storedOrder || typeof storedOrder !== "object" || Array.isArray(storedOrder)) {
      throw new PurchaseOrderOperationError(
        "The original purchase-order response is unavailable.",
        409,
      );
    }
    return { response: existing.response, replayed: true } as const;
  };

  const [existing] = await db
    .select()
    .from(purchaseOrders)
    .where(
      and(
        eq(purchaseOrders.organizationId, organizationId),
        eq(purchaseOrders.idempotencyKey, idempotency.key),
      ),
    )
    .limit(1);
  if (existing) return validateReplay(existing);

  try {
    return await db.transaction(async (transaction) => {
      const existingResources = await transaction
        .select({
          id: resources.id,
          name: resources.name,
          sku: resources.sku,
          currency: resources.currency,
        })
        .from(resources)
        .where(
          and(
            eq(resources.organizationId, organizationId),
            inArray(resources.id, [...resourceIds].sort()),
          ),
        )
        .orderBy(asc(resources.id))
        .for("update");
      if (existingResources.length !== resourceIds.length) {
        throw new PurchaseOrderOperationError(
          "One or more purchase order items no longer exist.",
          422,
        );
      }

      const [supplierContact] = input.contactId
        ? await transaction
            .select({
              id: contacts.id,
              name: contacts.name,
              company: contacts.company,
              roles: contacts.roles,
              archivedAt: contacts.archivedAt,
            })
            .from(contacts)
            .where(
              and(
                eq(contacts.organizationId, organizationId),
                eq(contacts.id, input.contactId),
              ),
            )
            .limit(1)
        : [];
      if (
        input.contactId &&
        (!supplierContact ||
          supplierContact.archivedAt ||
          !supplierContact.roles.includes("supplier"))
      ) {
        throw new PurchaseOrderOperationError(
          "Choose an active supplier contact for this purchase order.",
          422,
        );
      }
      const supplierName =
        input.supplier?.trim() ||
        supplierContact?.company ||
        supplierContact?.name ||
        "";
      if (!supplierName) {
        throw new PurchaseOrderOperationError(
          "Choose or enter a supplier for this purchase order.",
          422,
        );
      }

      // Requests sharing a resource serialize on the row locks above. Recheck
      // the key so a retry waiting on the first request returns its response.
      const [replayAfterLock] = await transaction
        .select()
        .from(purchaseOrders)
        .where(
          and(
            eq(purchaseOrders.organizationId, organizationId),
            eq(purchaseOrders.idempotencyKey, idempotency.key),
          ),
        )
        .limit(1);
      if (replayAfterLock) return validateReplay(replayAfterLock);

      const settingsRows = await transaction
        .select({
          resourceId: stockSettings.resourceId,
          trackingMode: stockSettings.trackingMode,
          unitName: stockSettings.unitName,
          purchaseUnitName: stockSettings.purchaseUnitName,
          purchaseUnitFactor: stockSettings.purchaseUnitFactor,
        })
        .from(stockSettings)
        .where(
          and(
            eq(stockSettings.organizationId, organizationId),
            inArray(stockSettings.resourceId, resourceIds),
          ),
        );
      const settingsByResource = new Map(
        settingsRows.map((row) => [row.resourceId, row]),
      );
      const normalizedLines = input.lines.map((line) => {
        const hasBaseQuantity = line.orderedQuantity !== undefined;
        const hasPackQuantity = line.purchaseQuantity !== undefined;
        if (hasBaseQuantity === hasPackQuantity) {
          throw new PurchaseOrderOperationError(
            "Provide either orderedQuantity or purchaseQuantity for each order line.",
            422,
          );
        }
        const settings = settingsByResource.get(line.resourceId);
        if (hasPackQuantity) {
          if (!settings || !hasPurchaseUnit(settings)) {
            throw new PurchaseOrderOperationError(
              "This inventory item does not have a purchase unit configured.",
              422,
            );
          }
          try {
            return {
              ...line,
              orderedQuantity: purchaseUnitsToBaseUnits(
                line.purchaseQuantity!,
                settings.purchaseUnitFactor,
              ),
              purchaseUnitName: settings.purchaseUnitName,
              purchaseUnitFactor: settings.purchaseUnitFactor,
              baseUnitName: settings.unitName,
            };
          } catch (error) {
            throw new PurchaseOrderOperationError(
              error instanceof Error ? error.message : "Invalid purchase quantity.",
              422,
            );
          }
        }
        if (
          !Number.isSafeInteger(line.orderedQuantity) ||
          line.orderedQuantity! < 1 ||
          line.orderedQuantity! > MAX_STOCK_QUANTITY
        ) {
          throw new PurchaseOrderOperationError(
            "Ordered quantity must be a supported positive whole number.",
            422,
          );
        }
        return {
          ...line,
          orderedQuantity: line.orderedQuantity!,
          purchaseUnitName: null,
          purchaseUnitFactor: 1,
          baseUnitName: settings?.unitName ?? "unit",
        };
      });
      const committedRows = await transaction
        .select({
          resourceId: purchaseOrderLines.resourceId,
          quantity: sql<string>`coalesce(sum((${purchaseOrderLines.orderedQuantity} - ${purchaseOrderLines.fulfilledQuantity})::bigint), 0)`,
        })
        .from(purchaseOrderLines)
        .innerJoin(
          purchaseOrders,
          and(
            eq(purchaseOrders.organizationId, organizationId),
            eq(purchaseOrders.id, purchaseOrderLines.orderId),
            eq(purchaseOrders.type, "purchase"),
          ),
        )
        .where(
          and(
            eq(purchaseOrderLines.organizationId, organizationId),
            inArray(purchaseOrderLines.resourceId, resourceIds),
            inArray(purchaseOrders.status, [
              "draft",
              "ordered",
              "partially-received",
            ]),
          ),
        )
        .groupBy(purchaseOrderLines.resourceId);
      const committedByResource = new Map(
        committedRows.map((row) => [row.resourceId, Number(row.quantity)]),
      );
      for (const line of normalizedLines) {
        if (
          (committedByResource.get(line.resourceId) ?? 0) +
            line.orderedQuantity >
          MAX_STOCK_QUANTITY
        ) {
          const resourceName = existingResources.find(
            (resource) => resource.id === line.resourceId,
          )?.name;
          throw new PurchaseOrderOperationError(
            `Open and draft orders for ${resourceName ?? "this item"} would exceed the supported total of ${MAX_STOCK_QUANTITY}.`,
            409,
          );
        }
      }
      const trackingByResource = new Map(
        settingsRows.map((row) => [row.resourceId, row.trackingMode]),
      );
      const resourceById = new Map(
        existingResources.map((resource) => [resource.id, resource]),
      );
      for (const line of normalizedLines) {
        const resource = resourceById.get(line.resourceId);
        if (
          line.unitPriceCents !== null &&
          line.unitPriceCents !== undefined &&
          line.priceCurrency?.toUpperCase() !== resource?.currency
        ) {
          throw new PurchaseOrderOperationError(
            `The price for ${resource?.name ?? "this item"} must use ${resource?.currency ?? "its item currency"}.`,
            422,
          );
        }
      }

      const [order] = await transaction
        .insert(purchaseOrders)
        .values({
          organizationId,
          type: "purchase",
          contactId: supplierContact?.id ?? null,
          reference: input.reference || null,
          contactName: supplierName,
          status: input.status ?? "ordered",
          orderedAt: input.orderedAt ?? new Date(),
          expectedAt: input.expectedAt ?? null,
          note: input.note ?? "",
          idempotencyKey: idempotency.key,
          requestHash: idempotency.requestHash,
          response: {},
          createdBy: actor,
        })
        .returning();
      const insertedLines = await transaction
        .insert(purchaseOrderLines)
        .values(
          normalizedLines.map((line) => ({
            organizationId,
            orderId: order.id,
            resourceId: line.resourceId,
            orderedQuantity: line.orderedQuantity,
            purchaseUnitName: line.purchaseUnitName,
            purchaseUnitFactor: line.purchaseUnitFactor,
            unitPriceCents: line.unitPriceCents ?? null,
            priceCurrency:
              line.unitPriceCents === null || line.unitPriceCents === undefined
                ? null
                : (line.priceCurrency ?? resourceById.get(line.resourceId)?.currency)?.toUpperCase(),
            // NULL means "inherit the order header date". Copying the current
            // header value here would make later delivery-date changes invisible.
            expectedAt: line.expectedAt ?? null,
            note: line.note ?? "",
          })),
        )
        .returning();
      const rawLines: OrderLineDtoInput[] = insertedLines.map((line) => {
        const resource = resourceById.get(line.resourceId);
        if (!resource) {
          throw new PurchaseOrderOperationError(
            "A purchase-order item could not be reloaded.",
            409,
          );
        }
        return {
          ...line,
          purchaseOrderId: line.orderId,
          receivedQuantity: line.fulfilledQuantity,
          resourceName: resource.name,
          resourceSku: resource.sku,
          resourceCurrency: resource.currency,
          baseUnitName:
            settingsByResource.get(line.resourceId)?.unitName ?? "unit",
          expectedAt: line.expectedAt ?? order.expectedAt,
          trackingMode: trackingByResource.get(line.resourceId) ?? "bulk",
        };
      });
      const savedOrder = orderDto(order, rawLines);
      const response = jsonRecord({ order: savedOrder });
      await transaction
        .update(purchaseOrders)
        .set({ response })
        .where(
          and(
            eq(purchaseOrders.organizationId, organizationId),
            eq(purchaseOrders.id, order.id),
          ),
        );
      return { response, replayed: false } as const;
    });
  } catch (error) {
    const [winner] = await db
      .select()
      .from(purchaseOrders)
      .where(
        and(
          eq(purchaseOrders.organizationId, organizationId),
          eq(purchaseOrders.idempotencyKey, idempotency.key),
        ),
      )
      .limit(1);
    if (winner) return validateReplay(winner);
    throw error;
  }
}

export async function updatePurchaseOrder(
  organizationId: string,
  id: string,
  patch: PurchaseOrderPatchInput,
) {
  const found = await db.transaction(async (transaction) => {
    const [order] = await transaction
      .select()
      .from(purchaseOrders)
      .where(
        and(
          eq(purchaseOrders.organizationId, organizationId),
          eq(purchaseOrders.id, id),
          eq(purchaseOrders.type, "purchase"),
        ),
      )
      .limit(1)
      .for("update");
    if (!order) return false;

    const [supplierContact] = patch.contactId
      ? await transaction
          .select({
            id: contacts.id,
            name: contacts.name,
            company: contacts.company,
            roles: contacts.roles,
            archivedAt: contacts.archivedAt,
          })
          .from(contacts)
          .where(
            and(
              eq(contacts.organizationId, organizationId),
              eq(contacts.id, patch.contactId),
            ),
          )
          .limit(1)
      : [];
    if (
      patch.contactId &&
      (!supplierContact ||
        supplierContact.archivedAt ||
        !supplierContact.roles.includes("supplier"))
    ) {
      throw new PurchaseOrderOperationError(
        "Choose an active supplier contact for this purchase order.",
        422,
      );
    }

    const lines = await transaction
      .select({
        orderedQuantity: purchaseOrderLines.orderedQuantity,
        receivedQuantity: purchaseOrderLines.fulfilledQuantity,
      })
      .from(purchaseOrderLines)
      .where(
        and(
          eq(purchaseOrderLines.organizationId, organizationId),
          eq(purchaseOrderLines.orderId, id),
        ),
      );
    if (order.status === "received" && patch.status !== undefined) {
      throw new PurchaseOrderOperationError(
        "A fully received purchase order cannot be reopened or cancelled without reversing its receipts.",
        409,
      );
    }
    if (
      order.status === "cancelled" &&
      patch.status !== undefined &&
      patch.status !== "cancelled"
    ) {
      throw new PurchaseOrderOperationError(
        "A cancelled purchase order cannot be reopened; create a new order instead.",
        409,
      );
    }
    const requestedStatus = patch.status ?? order.status;
    const nextStatus =
      requestedStatus === "cancelled"
        ? "cancelled"
        : deriveStatus(requestedStatus as PurchaseOrderStatus, lines);
    await transaction
      .update(purchaseOrders)
      .set({
        ...(patch.reference !== undefined ? { reference: patch.reference || null } : {}),
        ...(patch.supplier !== undefined
          ? { contactName: patch.supplier }
          : {}),
        ...(patch.contactId !== undefined
          ? {
              contactId: patch.contactId,
              ...(supplierContact
                ? {
                    contactName:
                      supplierContact.company ?? supplierContact.name,
                  }
                : {}),
            }
          : {}),
        ...(patch.orderedAt !== undefined ? { orderedAt: patch.orderedAt } : {}),
        ...(patch.expectedAt !== undefined ? { expectedAt: patch.expectedAt } : {}),
        ...(patch.note !== undefined ? { note: patch.note } : {}),
        status: nextStatus,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(purchaseOrders.organizationId, organizationId),
          eq(purchaseOrders.id, id),
        ),
      );
    return true;
  });
  return found ? getPurchaseOrder(organizationId, id) : null;
}

export async function receivePurchaseOrderLine(
  organizationId: string,
  purchaseOrderId: string,
  lineId: string,
  input: PurchaseReceiptInput,
  actor: string,
  idempotency: IdempotencyInput,
) {
  const validateReplay = (existing: PurchaseReceiptRecord) => {
    const storedOrder = existing.response.order;
    const storedOrderId =
      storedOrder && typeof storedOrder === "object" && "id" in storedOrder
        ? (storedOrder as { id?: unknown }).id
        : null;
    if (
      existing.orderLineId !== lineId ||
      existing.createdBy !== actor ||
      existing.requestHash !== idempotency.requestHash ||
      storedOrderId !== purchaseOrderId
    ) {
      throw new PurchaseOrderOperationError(
        "That Idempotency-Key was already used for another order line, actor, or payload.",
        409,
      );
    }
    return { response: existing.response, replayed: true } as const;
  };

  const [existing] = await db
    .select()
    .from(purchaseReceipts)
    .where(
      and(
        eq(purchaseReceipts.organizationId, organizationId),
        eq(purchaseReceipts.idempotencyKey, idempotency.key),
      ),
    )
    .limit(1);
  if (existing) return validateReplay(existing);

  try {
    return await db.transaction(async (transaction) => {
      const [initialLine] = await transaction
        .select({
          id: purchaseOrderLines.id,
          purchaseOrderId: purchaseOrderLines.orderId,
          resourceId: purchaseOrderLines.resourceId,
        })
        .from(purchaseOrderLines)
        .where(
          and(
            eq(purchaseOrderLines.organizationId, organizationId),
            eq(purchaseOrderLines.id, lineId),
            eq(purchaseOrderLines.orderId, purchaseOrderId),
          ),
        )
        .limit(1);
      if (!initialLine) {
        throw new PurchaseOrderOperationError("Purchase order line not found.", 404);
      }

      const [order] = await transaction
        .select()
        .from(purchaseOrders)
        .where(
          and(
            eq(purchaseOrders.organizationId, organizationId),
            eq(purchaseOrders.id, purchaseOrderId),
            eq(purchaseOrders.type, "purchase"),
          ),
        )
        .limit(1)
        .for("update");
      if (!order) throw new PurchaseOrderOperationError("Not found", 404);
      const [resource] = await transaction
        .select()
        .from(resources)
        .where(
          and(
            eq(resources.organizationId, organizationId),
            eq(resources.id, initialLine.resourceId),
          ),
        )
        .limit(1)
        .for("update");
      if (!resource) {
        throw new PurchaseOrderOperationError(
          "The inventory item for this order line no longer exists.",
          409,
        );
      }
      const [line] = await transaction
        .select()
        .from(purchaseOrderLines)
        .where(
          and(
            eq(purchaseOrderLines.organizationId, organizationId),
            eq(purchaseOrderLines.id, lineId),
            eq(purchaseOrderLines.orderId, purchaseOrderId),
          ),
        )
        .limit(1)
        .for("update");
      if (!line) {
        throw new PurchaseOrderOperationError("Purchase order line not found.", 404);
      }

      const [replayAfterLock] = await transaction
        .select()
        .from(purchaseReceipts)
        .where(
          and(
            eq(purchaseReceipts.organizationId, organizationId),
            eq(purchaseReceipts.idempotencyKey, idempotency.key),
          ),
        )
        .limit(1);
      if (replayAfterLock) return validateReplay(replayAfterLock);

      if (order.status === "draft") {
        throw new PurchaseOrderOperationError(
          "Mark this draft purchase order as ordered before receiving it.",
          409,
        );
      }
      if (order.status === "cancelled") {
        throw new PurchaseOrderOperationError(
          "A cancelled purchase order cannot receive stock.",
          409,
        );
      }
      const hasBaseQuantity = input.quantity !== undefined;
      const hasPackQuantity = input.purchaseQuantity !== undefined;
      if (hasBaseQuantity === hasPackQuantity) {
        throw new PurchaseOrderOperationError(
          "Provide either quantity or purchaseQuantity for this receipt.",
          422,
        );
      }
      if (line.purchaseUnitName !== null && !hasPackQuantity) {
        throw new PurchaseOrderOperationError(
          `Receive this order line in ${line.purchaseUnitName}.`,
          422,
        );
      }
      if (line.purchaseUnitName === null && hasPackQuantity) {
        throw new PurchaseOrderOperationError(
          "This order line does not use a purchase unit.",
          422,
        );
      }
      let receiptQuantity: number;
      try {
        receiptQuantity = hasPackQuantity
          ? purchaseUnitsToBaseUnits(
              input.purchaseQuantity!,
              line.purchaseUnitFactor,
            )
          : input.quantity!;
      } catch (error) {
        throw new PurchaseOrderOperationError(
          error instanceof Error ? error.message : "Invalid receipt quantity.",
          422,
        );
      }
      if (!Number.isSafeInteger(receiptQuantity) || receiptQuantity < 1) {
        throw new PurchaseOrderOperationError(
          "Receipt quantity must be a positive whole number.",
          422,
        );
      }
      if (line.fulfilledQuantity + receiptQuantity > line.orderedQuantity) {
        throw new PurchaseOrderOperationError(
          `This receipt exceeds the ${line.orderedQuantity - line.fulfilledQuantity} units still open on the line.`,
          409,
        );
      }
      if (resource.quantity + receiptQuantity > MAX_STOCK_QUANTITY) {
        throw new PurchaseOrderOperationError(
          `This receipt would exceed the maximum supported stock of ${MAX_STOCK_QUANTITY}.`,
          409,
        );
      }

      const [settings] = await transaction
        .select({ trackingMode: stockSettings.trackingMode })
        .from(stockSettings)
        .where(
          and(
            eq(stockSettings.organizationId, organizationId),
            eq(stockSettings.resourceId, resource.id),
          ),
        )
        .limit(1);
      const mode = settings?.trackingMode ?? "bulk";
      if (mode === "serialized" && receiptQuantity > 1_000) {
        throw new PurchaseOrderOperationError(
          "Receive no more than 1,000 serialized units at once.",
          422,
        );
      }
      if (mode === "bulk" && input.unitCodes?.length) {
        throw new PurchaseOrderOperationError(
          "Unit codes can only be supplied for serialized inventory items.",
          422,
        );
      }
      if (
        mode === "serialized" &&
        input.unitCodes &&
        (input.unitCodes.length !== receiptQuantity ||
          new Set(input.unitCodes).size !== input.unitCodes.length)
      ) {
        throw new PurchaseOrderOperationError(
          "Provide one unique unit code for every received serialized unit.",
          422,
        );
      }

      const occurredAt = input.occurredAt ?? new Date();
      const now = new Date();
      const location = input.location ?? resource.location;
      const totalPriceCents =
        input.totalPriceCents ??
        (line.unitPriceCents === null
          ? null
          : line.unitPriceCents *
            (input.purchaseQuantity ?? receiptQuantity));
      const priceCurrency =
        totalPriceCents === null
          ? null
          : (input.priceCurrency ?? line.priceCurrency ?? resource.currency).toUpperCase();
      if (priceCurrency !== null && priceCurrency !== resource.currency) {
        throw new PurchaseOrderOperationError(
          `Receipt prices for this item must use ${resource.currency}.`,
          422,
        );
      }
      const [receipt] = await transaction
        .insert(purchaseReceipts)
        .values({
          organizationId,
          orderLineId: line.id,
          quantity: receiptQuantity,
          totalPriceCents,
          priceCurrency,
          occurredAt,
          location,
          note: input.note ?? "",
          idempotencyKey: idempotency.key,
          requestHash: idempotency.requestHash,
          response: {},
          createdBy: actor,
        })
        .returning();

      let units: StockUnitRecord[] = [];
      const serializedCosts = splitCents(totalPriceCents, receiptQuantity);
      if (mode === "serialized") {
        const codes =
          input.unitCodes ??
          Array.from({ length: receiptQuantity }, () =>
            `PO-${purchaseOrderId.slice(0, 8).toUpperCase()}-${randomUUID().slice(0, 8).toUpperCase()}`,
          );
        units = await transaction
          .insert(stockUnits)
          .values(
            codes.map((code, index) => ({
              organizationId,
              resourceId: resource.id,
              code,
              status: "available" as const,
              location,
              metadata: { purchaseReceiptId: receipt.id },
              acquisitionCostCents:
                serializedCosts[index] ?? resource.valueCents ?? null,
              costCurrency:
                serializedCosts[index] !== null || resource.valueCents !== null
                  ? resource.currency
                  : null,
              acquiredAt: occurredAt,
              lastMovedAt: occurredAt,
            })),
          )
          .returning();
      }

      const balanceAfter = resource.quantity + receiptQuantity;
      await transaction
        .update(resources)
        .set({ quantity: balanceAfter, updatedAt: now })
        .where(
          and(
            eq(resources.organizationId, organizationId),
            eq(resources.id, resource.id),
          ),
        );
      let movements: StockMovementRecord[];
      if (units.length) {
        movements = await transaction
          .insert(stockMovements)
          .values(
            units.map((unit, index) => ({
              organizationId,
              resourceId: resource.id,
              unitId: unit.id,
              purchaseReceiptId: receipt.id,
              orderLineId: line.id,
              contactId: order.contactId,
              delta: 1,
              quantity: 1,
              totalPriceCents: serializedCosts[index],
              priceCurrency:
                serializedCosts[index] === null ? null : resource.currency,
              balanceAfter: resource.quantity + index + 1,
              type: "purchase-receipt",
              reason: order.reference
                ? `Received purchase order ${order.reference}`
                : "Received purchase order",
              note: input.note ?? "",
              location,
              occurredAt,
              createdBy: actor,
            })),
          )
          .returning();
      } else {
        const [movement] = await transaction
          .insert(stockMovements)
          .values({
            organizationId,
            resourceId: resource.id,
            purchaseReceiptId: receipt.id,
            orderLineId: line.id,
            contactId: order.contactId,
            delta: receiptQuantity,
            quantity: receiptQuantity,
            totalPriceCents,
            priceCurrency,
            balanceAfter,
            type: "purchase-receipt",
            reason: order.reference
              ? `Received purchase order ${order.reference}`
              : "Received purchase order",
            note: input.note ?? "",
            location,
            occurredAt,
            createdBy: actor,
          })
          .returning();
        movements = [movement];
      }
      for (const [index, movement] of movements.entries()) {
        await addInboundStockCost(transaction, {
          organizationId,
          resourceId: resource.id,
          movementId: movement.id,
          unitId: movement.unitId,
          quantity: movement.quantity,
          totalPriceCents:
            units.length > 0 ? serializedCosts[index] : totalPriceCents,
          fallbackUnitCostCents: resource.valueCents,
          currency: resource.currency,
          occurredAt,
        });
      }
      const costedMovements = await transaction
        .select()
        .from(stockMovements)
        .where(inArray(stockMovements.id, movements.map((row) => row.id)));
      const costedMovementById = new Map(costedMovements.map((row) => [row.id, row]));
      await enqueueStockMovementWebhookEvents(transaction, movements);

      const receivedQuantity = line.fulfilledQuantity + receiptQuantity;
      await transaction
        .update(purchaseOrderLines)
        .set({ fulfilledQuantity: receivedQuantity, updatedAt: now })
        .where(
          and(
            eq(purchaseOrderLines.organizationId, organizationId),
            eq(purchaseOrderLines.id, line.id),
          ),
        );

      const rawLines = await transaction
        .select({
          id: purchaseOrderLines.id,
          purchaseOrderId: purchaseOrderLines.orderId,
          resourceId: purchaseOrderLines.resourceId,
          resourceName: resources.name,
          resourceSubtitle: resources.subtitle,
          resourceSku: resources.sku,
          resourceCurrency: resources.currency,
          baseUnitName: stockSettings.unitName,
          orderedQuantity: purchaseOrderLines.orderedQuantity,
          receivedQuantity: purchaseOrderLines.fulfilledQuantity,
          purchaseUnitName: purchaseOrderLines.purchaseUnitName,
          purchaseUnitFactor: purchaseOrderLines.purchaseUnitFactor,
          unitPriceCents: purchaseOrderLines.unitPriceCents,
          priceCurrency: purchaseOrderLines.priceCurrency,
          expectedAt: purchaseOrderLines.expectedAt,
          note: purchaseOrderLines.note,
          trackingMode: stockSettings.trackingMode,
          createdAt: purchaseOrderLines.createdAt,
          updatedAt: purchaseOrderLines.updatedAt,
        })
        .from(purchaseOrderLines)
        .innerJoin(
          resources,
          and(
            eq(resources.organizationId, organizationId),
            eq(resources.id, purchaseOrderLines.resourceId),
          ),
        )
        .leftJoin(
          stockSettings,
          and(
            eq(stockSettings.organizationId, organizationId),
            eq(stockSettings.resourceId, resources.id),
          ),
        )
        .where(
          and(
            eq(purchaseOrderLines.organizationId, organizationId),
            eq(purchaseOrderLines.orderId, purchaseOrderId),
          ),
        )
        .orderBy(asc(purchaseOrderLines.createdAt), asc(purchaseOrderLines.id));
      const nextStatus = deriveStatus(
        order.status as PurchaseOrderStatus,
        rawLines,
      );
      const [savedOrder] = await transaction
        .update(purchaseOrders)
        .set({ status: nextStatus, updatedAt: now })
        .where(
          and(
            eq(purchaseOrders.organizationId, organizationId),
            eq(purchaseOrders.id, order.id),
          ),
        )
        .returning();
      const savedOrderDto = orderDto(savedOrder, rawLines);
      const savedLineDto = savedOrderDto.lines.find(
        (candidate) => candidate.id === line.id,
      );
      if (!savedLineDto) {
        throw new PurchaseOrderOperationError(
          "The received line could not be reloaded.",
          409,
        );
      }
      const response = {
        receipt: {
          ...receiptDto(receipt),
          purchaseQuantity:
            line.purchaseUnitName === null
              ? null
              : baseUnitsToPurchaseUnits(
                  receipt.quantity,
                  line.purchaseUnitFactor,
                ),
          purchaseUnitName: line.purchaseUnitName,
          purchaseUnitFactor: line.purchaseUnitFactor,
        },
        order: savedOrderDto,
        line: savedLineDto,
        resource: {
          id: resource.id,
          name: resource.name,
          quantity: balanceAfter,
          trackingMode: mode,
        },
        units: units.map(unitDto),
        movements: movements.map((movement) =>
          movementDto(costedMovementById.get(movement.id) ?? movement),
        ),
      };
      const storedResponse = jsonRecord(response);
      await transaction
        .update(purchaseReceipts)
        .set({ response: storedResponse })
        .where(
          and(
            eq(purchaseReceipts.organizationId, organizationId),
            eq(purchaseReceipts.id, receipt.id),
          ),
        );
      return { response: storedResponse, replayed: false } as const;
    });
  } catch (error) {
    const [winner] = await db
      .select()
      .from(purchaseReceipts)
      .where(
        and(
          eq(purchaseReceipts.organizationId, organizationId),
          eq(purchaseReceipts.idempotencyKey, idempotency.key),
        ),
      )
      .limit(1);
    if (winner) return validateReplay(winner);
    throw error;
  }
}
