import { inventoryJson } from "@/lib/inventory-field-access";
import { z } from "zod";

import { stockUnitStatuses } from "@/db/schema";
import { requireResourcePermission } from "@/lib/api-auth";
import { deleteStockUnit, stockHttpError, updateStockUnit } from "@/lib/stock";
import { stockUnitCodeSchema } from "@/lib/stock-unit-contract";
import { customFieldValuesInputSchema } from "@/lib/validators";

type Context = { params: Promise<{ id: string; unitId: string }> };

const metadataSchema = z
  .record(z.string(), z.unknown())
  .refine((value) => JSON.stringify(value).length <= 50_000, {
    message: "Metadata must be 50 KB or smaller.",
  });

const unitPatchSchema = z
  .object({
    code: stockUnitCodeSchema.optional(),
    status: z.enum(stockUnitStatuses).optional(),
    location: z.string().trim().max(240).nullable().optional(),
    locationResourceId: z.string().uuid().nullable().optional(),
    metadata: metadataSchema.optional(),
    customFields: customFieldValuesInputSchema.optional(),
    occurredAt: z.string().datetime().optional(),
    reason: z.string().trim().max(240).nullable().optional(),
    note: z.string().trim().max(20_000).optional(),
    totalPriceCents: z.number().int().min(-2_000_000_000).max(2_000_000_000).nullable().optional(),
    priceCurrency: z.string().trim().length(3).toUpperCase().nullable().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.totalPriceCents == null) !== (value.priceCurrency == null)) {
      context.addIssue({
        code: "custom",
        path: [value.totalPriceCents == null ? "totalPriceCents" : "priceCurrency"],
        message: "totalPriceCents and priceCurrency must be supplied together.",
      });
    }
  })
  .refine(
    (value) =>
      value.code !== undefined ||
      value.status !== undefined ||
      value.location !== undefined ||
      value.locationResourceId !== undefined ||
      value.metadata !== undefined ||
      value.customFields !== undefined ||
      value.totalPriceCents !== undefined,
    { message: "Update code, status, location, metadata, custom fields, or transaction price." },
  );

export const dynamic = "force-dynamic";

export async function DELETE(request: Request, context: Context) {
  const { id, unitId } = await context.params;
  const uuidSchema = z.string().uuid();
  if (!uuidSchema.safeParse(id).success || !uuidSchema.safeParse(unitId).success) {
    return Response.json({ error: "Invalid resource or unit id." }, { status: 422 });
  }
  const authorization = await requireResourcePermission(request, "stock.manage", id);
  if (authorization.response) return authorization.response;
  try {
    return inventoryJson(authorization.identity, await deleteStockUnit(
      authorization.identity.organizationId, id, unitId, authorization.identity.subject,
    ));
  } catch (error) {
    const failure = stockHttpError(error, "Unable to delete this serialized unit.");
    return Response.json({ error: failure.message }, { status: failure.status });
  }
}

export async function PATCH(request: Request, context: Context) {
  const { id, unitId } = await context.params;
  const uuidSchema = z.string().uuid();
  if (!uuidSchema.safeParse(id).success || !uuidSchema.safeParse(unitId).success) {
    return Response.json({ error: "Invalid resource or unit id." }, { status: 422 });
  }
  const authorization = await requireResourcePermission(
    request,
    "stock.manage",
    id,
  );
  if (authorization.response) return authorization.response;

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Expected a JSON request body." }, { status: 400 });
  }
  const parsed = unitPatchSchema.safeParse(payload);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid serialized unit update.", details: parsed.error.flatten() },
      { status: 422 },
    );
  }

  try {
    const result = await updateStockUnit(
      authorization.identity.organizationId,
      id,
      unitId,
      {
        ...parsed.data,
        ...(!authorization.identity.permissions.includes("inventory.location.read") && {
          location: undefined, locationResourceId: undefined,
        }),
        occurredAt: parsed.data.occurredAt
          ? new Date(parsed.data.occurredAt)
          : undefined,
      },
      authorization.identity.subject,
    );
    return inventoryJson(authorization.identity, result);
  } catch (error) {
    const failure = stockHttpError(error, "Unable to update this serialized unit.");
    return Response.json({ error: failure.message }, { status: failure.status });
  }
}
