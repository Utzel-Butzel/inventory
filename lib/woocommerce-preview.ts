import "server-only";

import { and, asc, eq, inArray, ne } from "drizzle-orm";
import {
  resourceRelations, resources, stockSettings, wooCommerceConnections,
  wooCommerceOrderLineSyncs, wooCommerceOrderSyncs, wooCommercePreviewDrafts,
} from "@/db/schema";
import { db, type DatabaseExecutor } from "@/lib/db";
import {
  decryptWooCommerceCredentials, requestWooCommerceApi,
} from "@/lib/woocommerce";
import {
  previewDraftSchema, validateDraftItems,
  type PreviewQuery, type PreviewSnapshot, type SavePreview,
} from "@/lib/woocommerce-preview-contract";
import {
  previewOrder, readShopCatalog, readShopOrders, type ShopRead,
} from "@/lib/woocommerce-preview-source";

export class PreviewConflict extends Error {}

async function inventory(executor: DatabaseExecutor, organizationId: string) {
  const rows = await executor.select({
    id: resources.id, name: resources.name, sku: resources.sku, quantity: resources.quantity,
    trackingMode: stockSettings.trackingMode, parentId: resourceRelations.targetResourceId,
  }).from(resources)
    .leftJoin(stockSettings, and(
      eq(stockSettings.organizationId, organizationId), eq(stockSettings.resourceId, resources.id),
    ))
    .leftJoin(resourceRelations, and(
      eq(resourceRelations.organizationId, organizationId),
      eq(resourceRelations.sourceResourceId, resources.id),
      eq(resourceRelations.relationTypeKey, "variant_of"),
    ))
    .where(eq(resources.organizationId, organizationId))
    .orderBy(asc(resources.name), asc(resources.id));
  return rows.map(row => ({ ...row, trackingMode: row.trackingMode ?? "bulk" as const }));
}

function draftFor(organizationId: string, connectionId: string) {
  return and(
    eq(wooCommercePreviewDrafts.organizationId, organizationId),
    eq(wooCommercePreviewDrafts.connectionId, connectionId),
  );
}

export async function readPreview(
  organizationId: string, query: PreviewQuery, showPrices: boolean,
): Promise<PreviewSnapshot> {
  const [connection] = await db.select().from(wooCommerceConnections)
    .where(eq(wooCommerceConnections.organizationId, organizationId)).limit(1);
  if (!connection || connection.syncEnabled) throw new PreviewConflict();
  const { id: connectionId, storeUrl } = connection;
  const credentials = decryptWooCommerceCredentials(connection);
  const read: ShopRead = (path, params) => requestWooCommerceApi({
    credentials, path, query: params, method: "GET",
  });
  const issues = query.scope === "issues" ? await db.select({ id: wooCommerceOrderSyncs.orderId })
    .from(wooCommerceOrderSyncs).where(and(
      eq(wooCommerceOrderSyncs.organizationId, organizationId),
      eq(wooCommerceOrderSyncs.connectionId, connectionId),
      ne(wooCommerceOrderSyncs.status, "succeeded"),
    )) : [];
  const [catalog, bundles] = await Promise.all([
    readShopCatalog(read), readShopOrders(read, query, issues.map(row => row.id)),
  ]);

  // One consistent read of local balances and the quantities already booked by the legacy worker.
  return db.transaction(async tx => {
    const [current] = await tx.select({ id: wooCommerceConnections.id }).from(wooCommerceConnections)
      .where(and(eq(wooCommerceConnections.organizationId, organizationId),
        eq(wooCommerceConnections.id, connectionId),
        eq(wooCommerceConnections.storeUrl, storeUrl),
        eq(wooCommerceConnections.syncEnabled, false)));
    if (!current) throw new PreviewConflict();
    const [saved] = await tx.select().from(wooCommercePreviewDrafts)
      .where(draftFor(organizationId, connectionId));
    const items = await inventory(tx, organizationId);
    const applied = bundles.length ? await tx.select({
      orderId: wooCommerceOrderLineSyncs.orderId, lineItemId: wooCommerceOrderLineSyncs.lineItemId,
      sku: wooCommerceOrderLineSyncs.sku, resourceId: wooCommerceOrderLineSyncs.resourceId,
      orderedQuantity: wooCommerceOrderLineSyncs.orderedQuantity,
      appliedQuantity: wooCommerceOrderLineSyncs.appliedQuantity,
    }).from(wooCommerceOrderLineSyncs).where(and(
      eq(wooCommerceOrderLineSyncs.organizationId, organizationId),
      eq(wooCommerceOrderLineSyncs.connectionId, connectionId),
      inArray(wooCommerceOrderLineSyncs.orderId, bundles.map(bundle => bundle.order.id)),
    )) : [];
    return {
      connectionId, storeUrl, revision: saved?.revision ?? 0,
      draft: saved ? previewDraftSchema.parse(saved.draft) : null,
      asOf: new Date().toISOString(), scope: query.scope, catalog, items,
      orders: bundles.map(({ order, refunds }) => previewOrder(order, refunds, applied, showPrices)),
    };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

// Deliberately separate from readPreview. No stock, order, credential or webhook writes.
export async function savePreviewDraft(organizationId: string, actor: string, input: SavePreview) {
  return db.transaction(async tx => {
    const [connection] = await tx.select({ id: wooCommerceConnections.id }).from(wooCommerceConnections)
      .where(and(eq(wooCommerceConnections.organizationId, organizationId),
        eq(wooCommerceConnections.id, input.connectionId),
        eq(wooCommerceConnections.storeUrl, input.storeUrl),
        eq(wooCommerceConnections.syncEnabled, false))).for("update");
    if (!connection) throw new PreviewConflict();
    const condition = draftFor(organizationId, connection.id);
    const [previous] = await tx.select().from(wooCommercePreviewDrafts).where(condition);
    if ((previous?.revision ?? 0) !== input.revision ||
        !validateDraftItems(input.draft, await inventory(tx, organizationId))) {
      throw new PreviewConflict();
    }
    const revision = input.revision + 1;
    const values = {
      organizationId, connectionId: connection.id, storeUrl: input.storeUrl, revision,
      draft: input.draft, updatedBy: actor, updatedAt: new Date(),
    };
    if (previous) await tx.update(wooCommercePreviewDrafts).set(values).where(condition);
    else await tx.insert(wooCommercePreviewDrafts).values(values);
    return { revision };
  });
}
