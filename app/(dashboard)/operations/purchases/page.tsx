import { getSessionIdentity } from "@/lib/api-auth";
import type { Metadata } from "next";

import { OrdersManager } from "@/components/orders-manager";
import { getT } from "@/lib/ui-i18n/server";
import { isResourceId } from "@/lib/resource-short-link";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getT("orders");
  return {
    title: t("metadata.title"),
    description: t("metadata.description"),
  };
}

export default async function PurchasesPage({ searchParams }: { searchParams: Promise<{ deliveries?: string; resourceId?: string | string[] }> }) {
  const { resourceId, deliveries } = await searchParams;
  const purchaseResourceId = typeof resourceId === "string" && isResourceId(resourceId) ? resourceId : undefined;
  const identity = await getSessionIdentity();
  return (
    <main className="app-page mx-auto w-full max-w-[1540px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <OrdersManager
        canManage={!!identity?.permissions.includes("orders.manage") && !identity.organization.isReadOnly}
        canReadContacts={!!identity?.permissions.includes("contacts.read")}
        type="purchase" deliveries={deliveries === "incoming" || deliveries === "late" ? deliveries : undefined} purchaseResourceId={purchaseResourceId} />
    </main>
  );
}
