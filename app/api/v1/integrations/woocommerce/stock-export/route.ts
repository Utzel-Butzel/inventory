import { requireSessionPermission } from "@/lib/api-auth";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  exportWooCommerceStock,
  stockExportRequest,
  StockExportConflict,
} from "@/lib/woocommerce-stock-export";

const headers = { "Cache-Control": "private, no-store" };
const fail = (error: string, status: number) =>
  Response.json({ error }, { status, headers });

export async function POST(request: Request) {
  const auth = await requireSessionPermission(request, "webhooks.manage");
  if (auth.response) return auth.response;
  const { identity } = auth;
  const origin = new URL(
    process.env.AUTH_URL || process.env.NEXTAUTH_URL || request.url,
  ).origin;
  if (
    !identity.userId ||
    identity.organization.isReadOnly ||
    !identity.permissions.includes("stock.manage") ||
    !identity.permissions.includes("stock.read") ||
    !identity.permissions.includes("inventory.read") ||
    !identity.permissions.includes("inventory.export") ||
    request.headers.get("origin") !== origin ||
    request.headers.get("sec-fetch-site") === "cross-site"
  ) {
    return fail("forbidden", 403);
  }
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/json"
  ) {
    return fail("invalid", 415);
  }
  if (
    !checkRateLimit(
      `woo-export:${identity.organizationId}:${identity.userId}`,
      { limit: 30, windowMs: 60_000 },
    ).allowed
  )
    return fail("limit", 429);
  const reader = request.body?.getReader();
  if (!reader) return fail("invalid", 400);
  const chunks: Buffer[] = [];
  let size = 0;
  let body: unknown;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8192) {
        await reader.cancel();
        return fail("invalid", 413);
      }
      chunks.push(Buffer.from(value));
    }
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return fail("invalid", 400);
  }
  const input = stockExportRequest.safeParse(body);
  if (!input.success) return fail("invalid", 422);
  try {
    return Response.json(
      await exportWooCommerceStock(
        identity.organizationId,
        identity.userId,
        input.data,
      ),
      { headers },
    );
  } catch (error) {
    if (error instanceof StockExportConflict) return fail(error.message, 409);
    // Do not echo upstream errors, response bodies or credentials.
    return fail(
      input.data.action === "confirm" ? "verify" : "unavailable",
      502,
    );
  }
}
