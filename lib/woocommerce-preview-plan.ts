import {
  shopKey, type PreviewSnapshot, type InventoryItem, type PreviewDraft,
  type ShopItem, type ShippingRule,
} from "@/lib/woocommerce-preview-contract";

const normalize = (text: string) => text.toLowerCase().replaceAll("ß", "ss")
  .normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/g, " ").trim();

function uniqueIndex(items: InventoryItem[], key: (item: InventoryItem) => string) {
  const index = new Map<string, InventoryItem | null>();
  for (const item of items) {
    const value = key(item);
    if (value) index.set(value, index.has(value) ? null : item);
  }
  return index;
}

function namesFor(row: ShopItem) {
  if (!row.variationId) return [normalize(row.name)];
  const options = row.attributes.map(attribute => normalize(attribute.option));
  if (!options.length) return [];
  const names = [normalize(row.name + " " + options.join(" "))];
  // Only recognize finished frames by the family SKU. Spare frames use the same colours.
  const model = row.parentSku === "13-epaper" ? "openpaper l"
    : row.parentSku === "7-epaper" ? "openpaper 7" : null;
  if (model && options.length === 1 && /^(pa_)?(farbe|colou?r)$/i.test(row.attributes[0]!.name)) {
    const color = options[0]!.replace(/^echtholz /, "");
    names.push(model + " " + (color === "echtholz" ? "natur" : color));
  }
  return names;
}

function matchCatalog(snapshot: PreviewSnapshot, draft: PreviewDraft) {
  const byId = new Map(snapshot.items.map(item => [item.id, item]));
  const bySku = uniqueIndex(snapshot.items, item => item.sku?.trim() ?? "");
  const byName = uniqueIndex(snapshot.items, item => normalize(item.name));
  return snapshot.catalog.map(shop => {
    const key = shopKey(shop);
    const exact = shop.variationId && shop.sku === shop.parentSku ? null : bySku.get(shop.sku);
    const candidates = new Set(namesFor(shop).map(name => byName.get(name)).filter(Boolean));
    const named = candidates.size === 1 ? [...candidates][0] : null;
    const manual = draft.mappings[key];
    const ambiguous = candidates.size > 1 || (exact && named && exact.id !== named.id);
    const item = manual !== undefined ? byId.get(manual ?? "")
      : ambiguous ? null : exact ?? named;
    const source = manual === null ? "skip" : manual !== undefined ? (item ? "manual" : "missing")
      : ambiguous ? "ambiguous" : exact ? "sku" : item ? "name" : "unmapped";
    return { key, shop, item, source } as const;
  });
}

// Suggested defaults require unique local matches. No tenant-specific UUIDs are embedded.
export function initialDraft(items: InventoryItem[]): PreviewDraft {
  const names = uniqueIndex(items, item => normalize(item.name));
  const product = names.get("openpaper l");
  const materials = [
    names.get("einlegepapen openpaper l") ?? names.get("einlegepappe openpaper l"),
    names.get("versandbox openpaperl 1er"),
  ];
  const shipping: ShippingRule[] = [];
  if (product) {
    for (const material of materials) {
      if (material) shipping.push({
        product: product.id, material: material.id, quantity: 1, basis: "unit", minimum: 1, maximum: null,
      });
    }
  }
  return { mappings: {}, safety: {}, shipping };
}

// What-if inputs never form part of a saved mapping. They apply only to this snapshot.
export type Simulation = {
  split: Record<string, number>;
  excluded: Record<number, boolean>;
  parcels: Record<number, number>;
  ship: Record<number, boolean>;
};

export const emptySimulation: Simulation = { split: {}, excluded: {}, parcels: {}, ship: {} };

export function planPreview(snapshot: PreviewSnapshot, draft: PreviewDraft, simulation = emptySimulation) {
  const entries = matchCatalog(snapshot, draft);
  const mapped = new Map(entries.map(row => [row.key, row]));
  const balances = new Map(snapshot.items.map(item => [item.id, {
    item, allocation: 0, reserved: 0, issued: 0, packaging: 0, uses: 0,
    safety: draft.safety[item.id] ?? 0,
  }]));
  const families = new Map<string, InventoryItem[]>();
  for (const { item } of entries) {
    if (item) balances.get(item.id)!.uses++;
  }
  for (const item of snapshot.items) {
    if (!item.parentId) continue;
    const siblings = families.get(item.parentId) ?? [];
    siblings.push(item);
    families.set(item.parentId, siblings);
  }
  const distribution = [];
  const invalidFamilies = new Set<string>();
  for (const [id, children] of families) {
    const parent = balances.get(id);
    if (!parent || !children.some(child => balances.get(child.id)!.uses)) continue;
    const total = children.reduce((sum, child) => sum + (simulation.split[child.id] ?? 0), 0);
    if (parent.item.quantity <= 0 && !total) continue;
    const remaining = parent.item.quantity - total;
    const invalid = remaining < 0 || (total > 0 && parent.item.trackingMode === "serialized") ||
      children.some(child => {
        const quantity = simulation.split[child.id] ?? 0;
        return !Number.isSafeInteger(quantity) || quantity < 0 ||
          (quantity > 0 && child.trackingMode === "serialized");
      });
    if (invalid) invalidFamilies.add(id);
    else {
      parent.allocation = -total;
      for (const child of children) balances.get(child.id)!.allocation = simulation.split[child.id] ?? 0;
    }
    distribution.push({ parent: parent.item, children, remaining, invalid });
  }

  const orders = snapshot.orders.map(order => {
    const excluded = !!simulation.excluded[order.id];
    const reserve = ["processing", "on-hold"].includes(order.status);
    const ship = order.status === "completed" || (reserve && !!simulation.ship[order.id]);
    const shipped = new Map<string, number>();
    const lines = order.lines.map(line => {
      const match = mapped.get(shopKey(line));
      const item = match?.item;
      const changed = line.applied > 0 && line.previousResource !== item?.id;
      const net = Math.max(0, line.ordered - line.refunded);
      const review = line.removed || changed || line.refunded > 0 || line.applied > net ||
        order.hasRefund || !["pending", "processing", "on-hold", "completed", "cancelled", "failed"].includes(order.status) ||
        (line.applied > 0 && !ship && !reserve);
      // A financial refund never promises a physical return. Previously booked lines
      // retain their history even if the draft maps this variant to a different article.
      const demand = excluded || changed || !item || line.removed || (!reserve && !ship)
        ? 0 : Math.max(0, net - line.applied);
      const issued = ship ? demand : 0;
      const reserved = ship ? 0 : demand;
      if (item && demand) {
        const balance = balances.get(item.id)!;
        balance.reserved += reserved;
        balance.issued += issued;
        if (issued) {
          for (const id of [item.id, item.parentId]) {
            if (id) shipped.set(id, (shipped.get(id) ?? 0) + issued);
          }
        }
      }
      return { line, item, issued, reserved, review, skipped: match?.source === "skip" };
    });
    const materials = draft.shipping.flatMap(rule => {
      const count = shipped.get(rule.product) ?? 0;
      if (!count || count < rule.minimum || (rule.maximum !== null && count > rule.maximum)) return [];
      const material = balances.get(rule.material);
      if (!material) return [];
      const multiplier = rule.basis === "unit" ? count :
        rule.basis === "parcel" ? simulation.parcels[order.id] ?? 1 : 1;
      const quantity = multiplier * rule.quantity;
      material.packaging += quantity;
      return [{ item: material.item, quantity }];
    });
    return { order, excluded, lines, materials, reserve };
  });

  function stock(id: string) {
    const balance = balances.get(id);
    if (!balance) return null;
    const physical = balance.item.quantity + balance.allocation - balance.issued - balance.packaging;
    const free = physical - balance.reserved;
    return { ...balance, physical, free, sellable: Math.max(0, free - balance.safety) };
  }

  const rows = entries.map(row => {
    const { item, shop, source } = row;
    const balance = item ? stock(item.id) : null;
    const parent = item?.parentId ? stock(item.parentId) : null;
    const warnings: string[] = [];
    if (source !== "skip") {
      if (!balance) warnings.push(source);
      if (balance && balance.uses > 1) warnings.push("duplicate");
      if (parent && (parent.item.quantity + parent.allocation > 0 || invalidFamilies.has(parent.item.id))) warnings.push("unsplit");
      if (item && families.has(item.id) && shop.variationId) warnings.push("parent");
      if (balance && balance.free < 0) warnings.push("short");
      if (item?.trackingMode === "serialized") warnings.push("serialized");
      if (shop.stockMode !== "own") warnings.push(shop.stockMode);
      if (shop.stock !== null && shop.stock < 0) warnings.push("negative");
      if (shop.backorders !== "no") warnings.push("backorders");
    }
    const target = balance && balance.uses === 1 && shop.stockMode === "own" &&
      !warnings.includes("parent") && !warnings.includes("unsplit") ? balance.sellable : null;
    if (target === 0 && (shop.stock ?? 0) > 0) warnings.push("zero");
    const delta = target !== null && shop.stock !== null ? target - shop.stock : null;
    return { ...row, balance, warnings, target, delta };
  });

  const materials = [...new Set(draft.shipping.map(rule => rule.material))]
    .flatMap(id => stock(id) ?? []);
  return {
    rows, orders, distribution, materials,
    staleMappings: Object.keys(draft.mappings).filter(key => !mapped.has(key)),
    staleBuffers: Object.keys(draft.safety).filter(id => !balances.has(id)),
    missingRules: draft.shipping.some(rule => !balances.has(rule.product) || !balances.has(rule.material)),
  };
}

export type PreviewPlan = ReturnType<typeof planPreview>;
