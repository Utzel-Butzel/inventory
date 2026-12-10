import { inventoryJson } from "@/lib/inventory-field-access";
import { after } from "next/server";
import { runBookingCycle } from "@/lib/booking-worker-runtime";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { roomBookings } from "@/db/schema";
import { db } from "@/lib/db";
import {
  displaySchedule,
  guestIdentity,
  resolveBookingDisplay,
} from "@/lib/booking-displays";
import {
  createBookingSchema,
  updateBookingSchema,
} from "@/lib/room-booking-contract";
import {
  createRoomBooking,
  updateRoomBooking,
  BookingError,
} from "@/lib/room-bookings";
import { bookingFailure } from "@/lib/room-booking-response";
import {
  deliverBookingChanges,
  refreshBookingCalendars,
} from "@/lib/booking-calendar-sync";
export const dynamic = "force-dynamic";
const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};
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
    const key = request.headers.get("X-Booking-Guest");
    return inventoryJson(null,
      await displaySchedule(
        token,
        purpose,
        key ? guestIdentity(key) : undefined,
      ),
      { headers },
    );
  } catch (e) {
    return bookingFailure(e);
  }
}
export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  try {
    const { token } = await context.params;
    const display = await resolveBookingDisplay(token, "guest");
    const actor = guestIdentity(request.headers.get("X-Booking-Guest"));
    const input = createBookingSchema.safeParse(await request.json());
    if (!input.success || input.data.recurrence)
      throw new BookingError("invalid-booking", 422);
    if (!display.resourceIds.includes(input.data.resourceId))
      throw new BookingError("room-not-found", 404);
    await refreshBookingCalendars(
      display.organizationId,
      new Date(input.data.startsAt),
      new Date(input.data.endsAt),
      [input.data.resourceId],
    );
    const result = await createRoomBooking(
      display.organizationId,
      input.data,
      actor,
      "Gast / Guest",
      token,
    );
    after(() => runBookingCycle());
    await deliverBookingChanges(display.organizationId, input.data.resourceId);
    return Response.json(result, {
      status: result.replayed ? 200 : 201,
      headers,
    });
  } catch (e) {
    return bookingFailure(e);
  }
}
export async function PATCH(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  try {
    const { token } = await context.params;
    const display = await resolveBookingDisplay(token, "guest");
    const actor = guestIdentity(request.headers.get("X-Booking-Guest"));
    const input = z
      .object({ id: z.string().uuid(), action: updateBookingSchema })
      .strict()
      .parse(await request.json());
    const [booking] = await db
      .select({ resourceId: roomBookings.resourceId })
      .from(roomBookings)
      .where(
        and(
          eq(roomBookings.organizationId, display.organizationId),
          eq(roomBookings.id, input.id),
          eq(roomBookings.createdBy, actor),
        ),
      );
    if (!booking) throw new BookingError("booking-not-found", 404);
    const result = await updateRoomBooking(
      display.organizationId,
      booking.resourceId,
      input.id,
      input.action,
      { token, actor },
    );
    after(() => runBookingCycle());
    await deliverBookingChanges(display.organizationId, booking.resourceId);
    return Response.json({ booking: result }, { headers });
  } catch (e) {
    return bookingFailure(e);
  }
}
