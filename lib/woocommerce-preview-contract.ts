import { z } from "zod";

export const previewQuerySchema = z.union([
  z.object({ scope: z.enum(["catalog", "recent", "issues"]).default("catalog") }).strict(),
  z.object({ scope: z.literal("order"), orderId: z.coerce.number().int().positive() }).strict(),
]);

const resourceId = z.string().uuid();
const quantity = z.number().int().min(1).max(100_000);
const shippingRule = z.object({
  product: resourceId,
  material: resourceId,
  quantity,
  basis: z.enum(["unit", "parcel", "order"]),
  minimum: quantity,
  maximum: quantity.nullable(),
}).strict().refine(rule => rule.product !== rule.material &&
  (rule.maximum === null || rule.maximum >= rule.minimum));

export const previewDraftSchema = z.object({
  // Only deliberate choices are pinned. A null mapping explicitly skips the item.
  mappings: z.record(z.string().regex(/^[1-9]\d{0,15}:\d{1,16}$/), resourceId.nullable()),
  safety: z.record(resourceId, z.number().int().min(0).max(1_000_000)),
  shipping: z.array(shippingRule).max(500),
}).strict();

export const savePreviewSchema = z.object({
  connectionId: resourceId,
  storeUrl: z.string().max(2048),
  revision: z.number().int().nonnegative(),
  draft: previewDraftSchema,
}).strict();

export type PreviewQuery = z.infer<typeof previewQuerySchema>;
export type PreviewDraft = z.infer<typeof previewDraftSchema>;
export type SavePreview = z.infer<typeof savePreviewSchema>;
export type ShippingRule = PreviewDraft["shipping"][number];

export type InventoryItem = {
  id: string;
  name: string;
  sku: string | null;
  parentId: string | null;
  quantity: number;
  trackingMode: "bulk" | "serialized";
};

export type ShopItem = {
  productId: number;
  variationId: number;
  name: string;
  sku: string;
  parentSku: string;
  attributes: { name: string; option: string }[];
  stock: number | null;
  stockMode: "own" | "shared" | "off";
  backorders: string;
  status: string;
};

export type PreviewLine = {
  id: number;
  productId: number;
  variationId: number;
  sku: string;
  name: string;
  ordered: number;
  refunded: number;
  applied: number;
  previousResource: string | null;
  removed: boolean;
  metadata: { key: string; value: string }[];
  subtotal: string | null;
  total: string | null;
};

export type PreviewOrder = {
  id: number;
  number: string;
  status: string;
  date: string | null;
  currency: string;
  shippingMethods: string[];
  hasRefund: boolean;
  lines: PreviewLine[];
};

export type PreviewSnapshot = {
  connectionId: string;
  storeUrl: string;
  revision: number;
  draft: PreviewDraft | null;
  asOf: string;
  scope: PreviewQuery["scope"];
  items: InventoryItem[];
  catalog: ShopItem[];
  orders: PreviewOrder[];
};

export const shopKey = (line: { productId: number; variationId: number }) =>
  `${line.productId}:${line.variationId}`;

export function validateDraftItems(draft: PreviewDraft, items: InventoryItem[]) {
  const available = new Set(items.map(item => item.id));
  const targets = [
    ...Object.values(draft.mappings).filter(value => value !== null),
    ...Object.keys(draft.safety),
    ...draft.shipping.flatMap(rule => [rule.product, rule.material]),
  ];
  return targets.every(id => available.has(id));
}
