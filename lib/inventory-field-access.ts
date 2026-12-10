import type { AppPermission } from "./access-control-contract";

export type InventoryFieldReader = { permissions: readonly AppPermission[] };

export function inventoryFieldAccess(reader: InventoryFieldReader | null) {
  return {
    price: reader?.permissions.includes("inventory.price.read") ?? false,
    location: reader?.permissions.includes("inventory.location.read") ?? false,
  };
}

const itemPriceFields = ["valueCents", "currency"];
const itemLocationFields = ["location", "gpsLatitude", "gpsLongitude", "gpsAltitude", "mapFeatures"];

export function forbiddenItemField(reader: InventoryFieldReader, fields: unknown, creating = false) {
  if (!fields || typeof fields !== "object") return undefined;
  const access = inventoryFieldAccess(reader);
  return [
    ...(!access.price ? itemPriceFields : []),
    ...(!access.location ? itemLocationFields : []),
  ].find((field) => {
    if (!Object.hasOwn(fields, field)) return false;
    if (!creating) return true;
    const value = (fields as Record<string, unknown>)[field];
    // Native clients and create validators can explicitly send database defaults.
    return !(value == null || (field === "currency" && value === "EUR") ||
      (field === "mapFeatures" && Array.isArray(value) && value.length === 0));
  });
}

export function forbiddenItemFieldResponse(field: string) {
  return Response.json({ error: `Missing permission for the item field "${field}".` }, { status: 403 });
}

// These aliases are also used by stock movements, serialized units and order responses.
const prices = new Set(["valueCents", "unitPriceCents", "totalPriceCents", "costCents",
  "acquisitionCostCents", "totalCostCents", "outputCostCents", "priceFlow", "amountCents"]);
const locations = new Set([...itemLocationFields, "locationResourceId",
  "fromLocationResourceId", "toLocationResourceId", "fromLocationName", "toLocationName",
  "locationName", "locationBefore", "locationAfter", "fromLocationBalanceAfter", "toLocationBalanceAfter"]);

export function visibleInventoryData(reader: InventoryFieldReader | null, data: unknown): unknown {
  const access = inventoryFieldAccess(reader);
  if (access.price && access.location) return data;

  // Project at delivery time, including nested resources and stored idempotency
  // responses. Domain services and conditional access rules keep the original record.
  function project(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(project);
    if (!value || typeof value !== "object" || value instanceof Date) return value;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => {
      if (!access.price && prices.has(key)) return [key, null];
      if (!access.location && (key === "building" || key === "floor") && Object.hasOwn(value, "resourceId")) return [key, ""];
      if (!access.location && locations.has(key)) return [key, key === "mapFeatures" ? [] : null];
      // Custom field keys belong to the organization, not the inventory schema.
      return [key, key === "customFields" ? child : project(child)];
    }));
  }
  return project(data);
}

export function inventoryJson(reader: InventoryFieldReader | null, data: unknown, init?: ResponseInit) {
  const headers = new Headers(init?.headers);
  headers.set("Cache-Control", "private, no-store");
  return Response.json(visibleInventoryData(reader, data), { ...init, headers });
}
