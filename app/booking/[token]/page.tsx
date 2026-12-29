import { BookingPublic } from "@/components/booking-public";
import { UiI18nProvider } from "@/components/ui-i18n-provider";
import { getResources, getT } from "@/lib/ui-i18n/server";
export const dynamic = "force-dynamic";
export async function generateMetadata() {
  const { t } = await getT("bookings");
  return {
    title: t("title"),
    robots: { index: false, follow: false },
    referrer: "no-referrer" as const,
  };
}
export default async function PublicBookingPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ mode?: string }>;
}) {
  const { token } = await params,
    { mode } = await searchParams;
  const translation = await getT("bookings");
  return (
    <UiI18nProvider
      language={translation.lng}
      resources={getResources(translation.i18n, ["bookings", "common"])}
    >
      <BookingPublic
        token={token}
        mode={
          mode === "display" ? "display" : mode === "print" ? "print" : "guest"
        }
      />
    </UiI18nProvider>
  );
}
