import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { operationRequests } from "@/db/stock-operations-schema";
import { requirePermission } from "@/lib/api-auth";
import { db } from "@/lib/db";
import { hashIdempotentPayload, readIdempotencyKey } from "@/lib/idempotency";
import { inventoryJson } from "@/lib/inventory-field-access";
import { stockHttpError } from "@/lib/stock";
import { catalog, check, type Actor } from "@/lib/stock-operations/common";
import {
  countCommand,
  lotCommand,
  maintenanceCommand,
  modules,
  type Module,
} from "@/lib/stock-operations/contract";
import { readLots, writeLot } from "@/lib/stock-operations/lots";
import {
  readMaintenance,
  writeMaintenance,
} from "@/lib/stock-operations/maintenance";
import { readCounts, writeCount } from "@/lib/stock-operations/stocktakes";

type Context = { params: Promise<{ module: string }> };
const failure = (error: string, status: number) =>
  Response.json({ error }, { status });
const access = (a: Actor, m: Module) => ({
  read:
    a.permissions.includes("inventory.read") &&
    (m === "maintenance" || a.permissions.includes("inventory.location.read")),
  manage: a.permissions.includes(
    m === "stocktakes" ? "counts.manage" : "stock.manage",
  ),
  price: a.permissions.includes("inventory.price.read"),
  export: a.permissions.includes("inventory.export"),
});
async function authorize(request: Request, context: Context) {
  const parsed = z.enum(modules).safeParse((await context.params).module);
  if (!parsed.success) return failure("missing", 404);
  const area = parsed.data;
  const auth = await requirePermission(
    request,
    area === "stocktakes" ? "counts.read" : "stock.read",
  );
  if (auth.response) return auth.response;
  const identity = auth.identity;
  const permissions = access(identity, area);
  if (!permissions.read || (request.method === "POST" && !permissions.manage))
    return failure("forbidden", 403);
  return { identity, module: area, permissions };
}

export async function GET(request: Request, context: Context) {
  const auth = await authorize(request, context);
  if (auth instanceof Response) return auth;
  const { identity, module, permissions } = auth;
  const org = identity.organizationId;
  const id = new URL(request.url).searchParams.get("id") ?? undefined;
  if (id && !z.string().uuid().safeParse(id).success)
    return failure("invalid", 422);
  const [items, data] = await Promise.all([
    catalog(org),
    module === "stocktakes"
      ? readCounts(identity, id)
      : module === "lots"
        ? readLots(org, id)
        : readMaintenance(org, id),
  ]);
  return inventoryJson(identity, {
    items,
    permissions,
    subject: identity.subject,
    ...data,
  });
}

export async function POST(request: Request, context: Context) {
  const auth = await authorize(request, context);
  if (auth instanceof Response) return auth;
  const { identity, module, permissions } = auth;
  const { key } = readIdempotencyKey(request);
  if (!key) return failure("invalid", 400);
  const body = await request.json().catch(() => null);
  const schema = {
    stocktakes: countCommand,
    lots: lotCommand,
    maintenance: maintenanceCommand,
  }[module];
  const command = schema.safeParse(body);
  if (!command.success) return failure("invalid", 422);
  const c = command.data;
  if (
    !permissions.price &&
    (("unitPriceCents" in c && c.unitPriceCents !== null) ||
      ("costCents" in c && c.costCents !== 0))
  )
    return failure("forbidden", 403);
  const { organizationId, subject } = identity;
  const requestHash = hashIdempotentPayload({ subject, module, c });
  try {
    const result = await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${
          organizationId + key
        },0))`,
      );
      const [prior] = await tx
        .select()
        .from(operationRequests)
        .where(
          and(
            eq(operationRequests.organizationId, organizationId),
            eq(operationRequests.id, key),
          ),
        );
      if (prior) {
        check(prior.requestHash === requestHash, "conflict");
        return { id: prior.resultId, replayed: true };
      }
      const id =
        module === "lots"
          ? await writeLot(tx, identity, lotCommand.parse(body))
          : module === "stocktakes"
            ? await writeCount(tx, identity, countCommand.parse(body))
            : await writeMaintenance(
                tx,
                identity,
                maintenanceCommand.parse(body),
              );
      await tx
        .insert(operationRequests)
        .values({ id: key, organizationId, requestHash, resultId: id });
      return { id, replayed: false };
    });
    return Response.json(result);
  } catch (error) {
    const cause =
      (error as { cause?: { code?: string } })?.cause ??
      (error as { code?: string });
    if (cause.code === "23505") return failure("duplicate", 409);
    const problem = stockHttpError(error, "failed");
    if (problem.status === 500) console.error("Stock operation failed", error);
    return failure(
      "code" in problem ? problem.code : problem.message,
      problem.status,
    );
  }
}
