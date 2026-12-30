import { requireSessionPermission } from "@/lib/api-auth";
import { WooCommerceConfigurationError } from "@/lib/woocommerce";
import { PreviewConflict, readPreview, savePreviewDraft } from "@/lib/woocommerce-preview";
import { previewQuerySchema, savePreviewSchema } from "@/lib/woocommerce-preview-contract";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store" };
const failure = (status: number, code: string) => Response.json({ code }, { status, headers });

async function authorize(request: Request) {
  const auth = await requireSessionPermission(request, "webhooks.manage");
  if (auth.response) return auth;
  const { permissions } = auth.identity;
  if (!permissions.includes("inventory.read") || !permissions.includes("stock.read")) {
    return { response: failure(403, "forbidden"), identity: null } as const;
  }
  return auth;
}

export async function GET(request: Request) {
  const { response, identity } = await authorize(request);
  if (response) return response;
  const query = previewQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!query.success) return failure(422, "invalid");
  if (query.data.scope !== "catalog" && !identity.permissions.includes("orders.read")) {
    return failure(403, "forbidden");
  }
  try {
    const snapshot = await readPreview(identity.organizationId, query.data,
      identity.permissions.includes("inventory.price.read"));
    return Response.json(snapshot, { headers });
  } catch (error) {
    if (error instanceof PreviewConflict) return failure(409, "conflict");
    if (error instanceof WooCommerceConfigurationError) return failure(503, "configuration");
    return failure(502, "load");
  }
}

export async function PUT(request: Request) {
  const { response, identity } = await authorize(request);
  if (response) return response;
  if (!request.headers.get("content-type")?.startsWith("application/json")) return failure(415, "invalid");
  const parsed = savePreviewSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return failure(422, "invalid");
  try {
    const result = await savePreviewDraft(identity.organizationId, identity.subject, parsed.data);
    return Response.json(result, { headers });
  } catch (error) {
    if (error instanceof PreviewConflict) return failure(409, "conflict");
    return failure(500, "save");
  }
}
