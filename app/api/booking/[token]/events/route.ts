import { resolveBookingDisplay } from "@/lib/booking-displays";
import { bookingEventStream } from "@/lib/booking-events";
import { bookingFailure } from "@/lib/room-booking-response";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  try {
    const { token } = await context.params;
    const purpose =
      new URL(request.url).searchParams.get("mode") === "display"
        ? "display"
        : "guest";
    const display = await resolveBookingDisplay(token, purpose);
    return bookingEventStream(request, display.organizationId, async () => {
      try {
        await resolveBookingDisplay(token, purpose);
        return true;
      } catch {
        return false;
      }
    });
  } catch (e) {
    return bookingFailure(e);
  }
}
