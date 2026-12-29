import "server-only";

import { createHash } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";

import {
  organizations,
  resources,
  stockSettings,
  wooCommerceConnections,
  wooCommerceOrderSyncs,
} from "@/db/schema";
import { db } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/secret-encryption";
import { MAX_STOCK_QUANTITY } from "@/lib/stock-quantity-units";
import {
  decryptWooCommerceCredentials,
  requestWooCommerceApi,
} from "@/lib/woocommerce";

const key = "INTEGRATION_ENCRYPTION_KEY";
const sku = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^,\p{Cc}]+$/u);
export const stockExportRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview"), sku }).strict(),
  z
    .object({
      action: z.literal("confirm"),
      sku,
      token: z
        .string()
        .max(7500)
        .regex(/^v1\.[\w-]{16}\.[\w-]{22}\.[\w-]+$/),
    })
    .strict(),
]);

const product = z.object({
  id: z.number().int().positive(),
  type: z.literal("simple"),
  sku: z.string(),
  manage_stock: z.literal(true),
  backorders: z.literal("no"),
  stock_quantity: z.number().int().min(0).max(MAX_STOCK_QUANTITY),
  date_modified_gmt: z.string().min(1),
});
const fields = Object.keys(product.shape).join(",");

export class StockExportConflict extends Error {}

// The confirmation is valid only for the same user, tenant, store and snapshot.
// Never accept a product ID, URL or target quantity supplied by the browser.
function verifyConfirmation(token: string, snapshot: string) {
  try {
    const claim = JSON.parse(decryptSecret(token, key));
    if (claim.snapshot === snapshot && claim.expires > Date.now()) return;
  } catch {
    // Invalid tokens and stale snapshots have the same externally visible result.
  }
  throw new StockExportConflict("stale");
}

export async function exportWooCommerceStock(
  organizationId: string,
  actorId: string,
  input: z.infer<typeof stockExportRequest>,
) {
  return db.transaction(async (tx) => {
    const connectionFilter = and(
      eq(wooCommerceConnections.organizationId, organizationId),
      eq(wooCommerceConnections.syncEnabled, true),
      eq(wooCommerceConnections.status, "connected"),
    );
    const connectionQuery = tx
      .select({
        id: wooCommerceConnections.id,
        storeUrl: wooCommerceConnections.storeUrl,
        encryptedConsumerKey: wooCommerceConnections.encryptedConsumerKey,
        encryptedConsumerSecret: wooCommerceConnections.encryptedConsumerSecret,
        updatedAt: wooCommerceConnections.updatedAt,
      })
      .from(wooCommerceConnections)
      .where(connectionFilter)
      .limit(1);
    // Serialize confirmations with other exports and connection replacement.
    const [connection] = await (input.action === "confirm"
      ? connectionQuery.for("update")
      : connectionQuery);
    if (!connection) throw new StockExportConflict("inactive");

    const [organization] = await tx
      .select({ readOnly: organizations.isReadOnly })
      .from(organizations)
      .where(eq(organizations.id, organizationId))
      .limit(1);
    if (organization?.readOnly !== false)
      throw new StockExportConflict("inactive");

    const [issue] = await tx
      .select({ id: wooCommerceOrderSyncs.id })
      .from(wooCommerceOrderSyncs)
      .where(
        and(
          eq(wooCommerceOrderSyncs.organizationId, organizationId),
          eq(wooCommerceOrderSyncs.connectionId, connection.id),
          ne(wooCommerceOrderSyncs.status, "succeeded"),
        ),
      )
      .limit(1);
    if (issue) throw new StockExportConflict("orders");

    const itemQuery = tx
      .select({
        id: resources.id,
        name: resources.name,
        quantity: resources.quantity,
        updatedAt: resources.updatedAt,
        mode: stockSettings.trackingMode,
      })
      .from(resources)
      .innerJoin(
        stockSettings,
        and(
          eq(stockSettings.organizationId, organizationId),
          eq(stockSettings.resourceId, resources.id),
        ),
      )
      .where(
        and(
          eq(resources.organizationId, organizationId),
          eq(resources.sku, input.sku),
        ),
      )
      .limit(2);
    const items = await (input.action === "confirm"
      ? itemQuery.for("update")
      : itemQuery);
    const item = items[0];
    if (
      items.length !== 1 ||
      item.mode !== "bulk" ||
      item.quantity < 0 ||
      item.quantity > MAX_STOCK_QUANTITY
    ) {
      throw new StockExportConflict("item");
    }

    const credentials = decryptWooCommerceCredentials(connection);
    const { payload, headers } = await requestWooCommerceApi<unknown>({
      credentials,
      path: "products",
      method: "GET",
      query: { sku: input.sku, per_page: 2, _fields: fields },
    });
    const parsed = z.tuple([product]).safeParse(payload);
    if (
      !parsed.success ||
      parsed.data[0].sku !== input.sku ||
      Number(headers["x-wp-total"] ?? 1) !== 1
    ) {
      throw new StockExportConflict("product");
    }
    const remote = parsed.data[0];
    const comparison = {
      sku: input.sku,
      name: item.name,
      productId: remote.id,
      current: remote.stock_quantity,
      target: item.quantity,
      storeUrl: connection.storeUrl,
    };
    const snapshot = createHash("sha256")
      .update(
        JSON.stringify({
          purpose: "woocommerce-stock-export",
          organizationId,
          actorId,
          connectionId: connection.id,
          revision: connection.updatedAt,
          item,
          remote,
          storeUrl: connection.storeUrl,
        }),
      )
      .digest("hex");
    if (input.action === "preview") {
      const token =
        comparison.current === comparison.target
          ? null
          : encryptSecret(
              JSON.stringify({ snapshot, expires: Date.now() + 120_000 }),
              key,
            );
      return { ...comparison, token };
    }

    verifyConfirmation(input.token, snapshot);
    if (comparison.current === comparison.target)
      throw new StockExportConflict("stale");
    const result = await requestWooCommerceApi<unknown>({
      credentials,
      path: `products/${remote.id}`,
      method: "PUT",
      query: { _fields: fields },
      body: { stock_quantity: item.quantity },
    });
    const saved = product.safeParse(result.payload);
    if (
      !saved.success ||
      saved.data.id !== remote.id ||
      saved.data.sku !== input.sku ||
      saved.data.stock_quantity !== item.quantity
    ) {
      throw new StockExportConflict("verify");
    }
    // Consume previous confirmations for this connection, even if a sale
    // subsequently restores the previous quantity in the shop.
    await tx
      .update(wooCommerceConnections)
      .set({ updatedAt: new Date(), updatedBy: actorId })
      .where(
        and(connectionFilter, eq(wooCommerceConnections.id, connection.id)),
      );
    return { ...comparison, token: null };
  });
}
