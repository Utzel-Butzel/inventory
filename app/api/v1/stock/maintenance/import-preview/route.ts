import { z } from "zod";
import { requirePermission } from "@/lib/api-auth";
import { catalog, unitsForInspection } from "@/lib/stock-operations/common";
import { maintenanceCommand } from "@/lib/stock-operations/contract";
import { inspectionRows } from "@/lib/stock-operations/inspection-import";

const preview = z
  .object({
    templateId: z.string().uuid(),
    assignee: z.string().trim().min(1).max(320),
    csv: z.string().min(1).max(2_000_000),
  })
  .strict();

// Parse only. The client must confirm the exact rows and submit the regular
// versioned import command, which rechecks permissions, units and duplicates.
export async function POST(request: Request) {
  const auth = await requirePermission(request, "stock.manage");
  if (auth.response) return auth.response;
  const { organizationId, permissions } = auth.identity;
  if (
    !permissions.includes("inventory.read") ||
    !permissions.includes("stock.read")
  )
    return Response.json({ error: "forbidden" }, { status: 403 });
  const input = preview.safeParse(await request.json().catch(() => null));
  if (!input.success)
    return Response.json({ error: "invalid" }, { status: 422 });
  const { templateId, assignee, csv } = input.data;
  const [items, units] = await Promise.all([
    catalog(organizationId),
    unitsForInspection(organizationId),
  ]);
  try {
    const rows = inspectionRows(csv, items, units, assignee);
    const command = maintenanceCommand.parse({
      action: "import",
      templateId,
      rows,
    });
    return Response.json(command, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    return Response.json({ error: "csv" }, { status: 422 });
  }
}
