import { z } from "zod";

import {
  computeWooCommerceLineTargets,
  wooCommerceOrderSchema,
  wooCommerceRecentImportWindow,
  wooCommerceRefundSchema,
  type WooCommerceOrder,
  type WooCommerceRefund,
} from "@/lib/woocommerce-sync-contract";
import type {
  PreviewOrder, PreviewQuery, ShopItem,
} from "@/lib/woocommerce-preview-contract";

// The preview has no access to the adapter's write methods or the sync worker.
export type ShopRead = (path: string, query: Record<string, string | number | boolean>) =>
  Promise<{ payload: unknown; headers: Record<string, string | string[] | undefined> }>;

const productSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().default(""),
  type: z.string().optional(),
  sku: z.string().trim().nullish(),
  status: z.string().default(""),
  manage_stock: z.union([z.boolean(), z.literal("parent")]),
  stock_quantity: z.number().int().nullable(),
  backorders: z.string().default("no"),
  attributes: z.array(z.object({ name: z.string(), option: z.string().optional() })).default([]),
  variations: z.array(z.number().int().positive()).default([]),
});

const fields = "id,name,type,sku,status,manage_stock,stock_quantity,backorders,attributes,variations";

async function pages<T>(
  read: ShopRead, path: string, schema: z.ZodType<T>,
  query: Record<string, string | number | boolean>, size = 50,
) {
  const rows: T[] = [];
  for (let page = 1; page <= 100; page++) {
    const { payload, headers } = await read(path, { ...query, per_page: size, page });
    const batch = z.array(schema).parse(payload);
    rows.push(...batch);
    const total = Number(headers["x-wp-totalpages"]);
    if (Number.isSafeInteger(total) && total >= 0 ? page >= total : batch.length < size) {
      return rows;
    }
  }
  throw new Error("Too many pages for a complete preview.");
}

// Bound concurrent requests even for a shop with many variable products.
async function collect<T, R>(values: T[], load: (value: T) => Promise<R[]>) {
  const rows: R[] = [];
  for (let i = 0; i < values.length; i += 4) {
    rows.push(...(await Promise.all(values.slice(i, i + 4).map(load))).flat());
  }
  return rows;
}

export async function readShopCatalog(read: ShopRead): Promise<ShopItem[]> {
  const products = await pages(read, "products", productSchema, {
    _fields: fields, orderby: "id", order: "asc",
  });
  const result = await collect(products, async product => {
    const variable = product.type === "variable" || product.variations.length > 0;
    const entries = variable
      ? await pages(read, `products/${product.id}/variations`, productSchema, {
          _fields: fields, orderby: "id", order: "asc",
        })
      : [product];
    return entries.map((entry): ShopItem => {
      const shared = variable && entry.manage_stock !== true && product.manage_stock === true;
      return {
        productId: product.id,
        variationId: variable ? entry.id : 0,
        name: product.name,
        sku: entry.sku ?? "",
        parentSku: product.sku ?? "",
        status: entry.status,
        stockMode: shared ? "shared" : entry.manage_stock === true ? "own" : "off",
        stock: shared ? product.stock_quantity : entry.stock_quantity,
        backorders: shared ? product.backorders : entry.backorders,
        attributes: entry.attributes.flatMap(({ name, option }) => option ? [{ name, option }] : []),
      };
    });
  });
  if (new Set(result.map(item => item.variationId || item.productId)).size !== result.length) {
    throw new Error("Product catalog changed during preview.");
  }
  return result;
}

const orderFields = "id,number,status,date_created_gmt,currency,line_items,refunds,shipping_lines";

export async function readShopOrders(read: ShopRead, query: PreviewQuery, issueIds: number[]) {
  if (query.scope === "catalog") return [];
  let orders: WooCommerceOrder[];
  if (query.scope === "recent") {
    const window = wooCommerceRecentImportWindow();
    orders = await pages(read, "orders", wooCommerceOrderSchema, {
      ...window, dates_are_gmt: true, orderby: "date", order: "asc", _fields: orderFields,
    }, 20);
  } else {
    const ids = query.scope === "order" ? [query.orderId] : issueIds;
    orders = [];
    for (let start = 0; start < ids.length; start += 20) {
      const batch = ids.slice(start, start + 20);
      const selected = await pages(read, "orders", wooCommerceOrderSchema,
        { include: batch.join(","), _fields: orderFields }, 20);
      if (batch.some(id => !selected.some(order => order.id === id)) ||
          selected.some(order => !batch.includes(order.id))) {
        throw new Error("Requested orders were not returned.");
      }
      orders.push(...selected);
    }
  }
  if (new Set(orders.map(order => order.id)).size !== orders.length) {
    throw new Error("Order list changed during preview.");
  }
  return collect(orders, async order => {
    const refunds = Array.isArray(order.refunds) && !order.refunds.length ? []
      : await pages(read, `orders/${order.id}/refunds`, wooCommerceRefundSchema,
          { _fields: "id,line_items" }, 50);
    return [{ order, refunds }];
  });
}

export type AppliedLine = {
  orderId: number;
  lineItemId: number;
  resourceId: string | null;
  sku: string;
  appliedQuantity: number;
  orderedQuantity: number;
};

const meta = z.object({
  key: z.string().trim().min(1).max(120),
  value: z.union([z.string(), z.number(), z.boolean()]),
});

function lineMetadata(data: unknown, showPrices: boolean) {
  if (!Array.isArray(data)) return [];
  return data.flatMap(entry => {
    const parsed = meta.safeParse(entry);
    if (!parsed.success) return [];
    const { key, value } = parsed.data;
    // Internal plugin state, private keys and customer data have no place in a stock preview.
    if (/^_|secret|password|token|key|auth|nonce|mail|phone|address|customer|billing|payment|session|cookie|adresse|telefon|passwort/i.test(key)) return [];
    if (!showPrices && /price|preis|total|amount|cost|discount|rabatt|betrag/i.test(key)) return [];
    return [{ key, value: String(value).slice(0, 500) }];
  }).slice(0, 50);
}

export function previewOrder(
  order: WooCommerceOrder, refunds: WooCommerceRefund[], applied: AppliedLine[], showPrices: boolean,
): PreviewOrder {
  const previous = new Map(applied.filter(row => row.orderId === order.id)
    .map(row => [row.lineItemId, row]));
  const targets = computeWooCommerceLineTargets(order, refunds);
  const lines = order.line_items.map((line, index) => {
    const row = previous.get(line.id);
    previous.delete(line.id);
    return {
      id: line.id, productId: line.product_id, variationId: line.variation_id,
      sku: line.sku, name: line.name, ordered: line.quantity,
      refunded: targets[index]!.refundedQuantity,
      applied: row?.appliedQuantity ?? 0, previousResource: row?.resourceId ?? null,
      removed: false, metadata: lineMetadata(line.meta_data, showPrices),
      subtotal: showPrices ? line.subtotal ?? null : null,
      total: showPrices ? line.total ?? null : null,
    };
  });
  for (const row of previous.values()) {
    if (!row.appliedQuantity) continue;
    lines.push({
      id: row.lineItemId, productId: 0, variationId: 0, name: "", sku: row.sku,
      ordered: row.orderedQuantity, refunded: 0, applied: row.appliedQuantity,
      previousResource: row.resourceId, removed: true, metadata: [], subtotal: null, total: null,
    });
  }
  const methods = z.array(z.object({ method_title: z.string().max(240) }))
    .catch([]).parse(order.shipping_lines);
  return {
    id: order.id, number: order.number, status: order.status, currency: order.currency ?? "",
    shippingMethods: methods.map(method => method.method_title),
    date: order.date_created_gmt ?? null, hasRefund: refunds.length > 0, lines,
  };
}
