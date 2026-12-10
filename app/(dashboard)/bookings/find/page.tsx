import { getSessionIdentity } from "@/lib/api-auth";
import { getT } from "@/lib/ui-i18n/server";
import { BookingFinder } from "@/components/booking-finder";
export const dynamic = "force-dynamic";
export async function generateMetadata() {
  const { t } = await getT("bookings");
  return { title: t("workplace.finder") };
}
export default async function Page() {
  const identity = await getSessionIdentity();
  return (
    <BookingFinder
      canBook={identity?.permissions.includes("assignments.manage") ?? false}
    />
  );
}
