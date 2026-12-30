import { inventoryJson } from "@/lib/inventory-field-access";
import { requirePermission } from "@/lib/api-auth";
import { getPendingDeliveries } from "@/lib/purchase-orders";
import { getDashboardStats } from "@/lib/resources";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const authorization = await requirePermission(request, "inventory.read");
  if (authorization.response) return authorization.response;
  const { organizationId, permissions } = authorization.identity;
  const [stats, deliveries] = await Promise.all([
    getDashboardStats(organizationId),
    permissions.includes("orders.read") ? getPendingDeliveries(organizationId) : undefined,
  ]);
  return inventoryJson(authorization.identity, { stats: { ...stats, deliveries } });
}
