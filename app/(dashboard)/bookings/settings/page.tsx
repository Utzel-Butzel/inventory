import { getSessionIdentity } from "@/lib/api-auth";
import { BookingSettings } from "@/components/booking-settings";
import { getT } from "@/lib/ui-i18n/server";
export async function generateMetadata() {
  const { t } = await getT("bookings");
  return { title: t("platform.settings") };
}
export const dynamic = "force-dynamic";
export default async function BookingSettingsPage() {
  const identity = await getSessionIdentity();
  return (
    <main className="app-page mx-auto max-w-6xl px-4 py-8">
      <BookingSettings
        canConfigure={
          identity?.permissions.includes("inventory.update") ?? false
        }
        canIntegrate={
          identity?.permissions.includes("webhooks.manage") ?? false
        }
      />
    </main>
  );
}
