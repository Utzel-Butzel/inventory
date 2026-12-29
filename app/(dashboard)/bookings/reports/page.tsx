import { getSessionIdentity } from "@/lib/api-auth";
import { getT } from "@/lib/ui-i18n/server";
import { BookingReports } from "@/components/booking-reports";
export const dynamic = "force-dynamic";
export async function generateMetadata() {
  const { t } = await getT("bookings");
  return { title: t("workplace.reports") };
}
export default async function Page() {
  const identity = await getSessionIdentity();
  const { t } = await getT("bookings");
  if (
    !identity?.permissions.includes("inventory.update") ||
    !identity.permissions.includes("assignments.read")
  )
    return <p className="p-6">{t("errors.booking-forbidden")}</p>;
  return <BookingReports />;
}
