import { BookingRsvp } from "@/components/booking-rsvp";
import { UiI18nProvider } from "@/components/ui-i18n-provider";
import { getResources, getT } from "@/lib/ui-i18n/server";
export const dynamic = "force-dynamic";
export const metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer" as const,
};
export default async function Page({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const translation = await getT("bookings");
  return (
    <UiI18nProvider
      language={translation.lng}
      resources={getResources(translation.i18n, ["bookings", "common"])}
    >
      <BookingRsvp token={(await params).token} />
    </UiI18nProvider>
  );
}
