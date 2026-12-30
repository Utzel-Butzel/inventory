import { inventoryFieldAccess } from "@/lib/inventory-field-access";
import { InventoryClient } from "@/components/inventory-client";
import { getSessionIdentity } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

type FavoritesPageProps = {
  searchParams: Promise<{ q?: string | string[] }>;
};

export default async function FavoritesPage({
  searchParams,
}: FavoritesPageProps) {
  const [params, identity] = await Promise.all([
    searchParams,
    getSessionIdentity(),
  ]);
  const initialQuery = Array.isArray(params.q) ? params.q[0] : params.q;

  return (
    <InventoryClient
      fieldAccess={inventoryFieldAccess(identity)}
      favoritesOnly
      initialQuery={initialQuery ?? ""}
      initialPageSize={identity?.inventoryPageSize}
      developerMode={identity?.developerMode ?? false}
      canEdit={!!identity?.permissions.includes("inventory.update") && !identity.organization.isReadOnly}
      canViewStock={identity?.permissions.includes("stock.read") ?? false}
      canManageStock={identity?.permissions.includes("stock.manage") ?? false}
    />
  );
}
