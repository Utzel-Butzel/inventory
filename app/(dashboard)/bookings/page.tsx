import { getSessionIdentity } from "@/lib/api-auth";
import { RoomBookingManager } from "@/components/room-booking-manager";
import { getT } from "@/lib/ui-i18n/server";

export const dynamic = "force-dynamic";
export async function generateMetadata() {
  const { t } = await getT("bookings");
  return { title: t("title") };
}
export default async function BookingsPage({
  searchParams,
}: {
  searchParams: Promise<{ room?: string }>;
}) {
  const identity = await getSessionIdentity();
  const { room } = await searchParams;
  return (
    <main className="app-page mx-auto w-full max-w-[1540px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <RoomBookingManager
        initialRoom={room ?? ""}
        canBook={identity?.permissions.includes("assignments.manage") ?? false}
        canConfigure={Boolean(
          identity?.permissions.includes("inventory.update") &&
          identity?.permissions.includes("inventory.read"),
        )}
      />
    </main>
  );
}
