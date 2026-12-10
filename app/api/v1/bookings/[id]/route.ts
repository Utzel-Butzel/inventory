import { after } from "next/server";
import { runBookingCycle } from "@/lib/booking-worker-runtime";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { bookingRoomTransfers } from "@/db/booking-schema";
import { roomBookings } from "@/db/schema";
import { requireIdentity, requireResourcePermission } from "@/lib/api-auth";
import { db } from "@/lib/db";
import { updateBookingSchema } from "@/lib/room-booking-contract";
import { updateRoomBooking } from "@/lib/room-bookings";
import { bookingFailure } from "@/lib/room-booking-response";

import { deliverBookingChanges } from "@/lib/booking-calendar-sync";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const identity = await requireIdentity(request, "write");
  if (identity.response) return identity.response;
  const id = z
    .string()
    .uuid()
    .safeParse((await context.params).id);
  if (!id.success)
    return Response.json({ error: "invalid-booking" }, { status: 422 });
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return Response.json({ error: "invalid-json" }, { status: 400 });
  }
  const action = updateBookingSchema.safeParse(raw);
  if (!action.success)
    return Response.json({ error: "invalid-booking" }, { status: 422 });
  const [booking] = await db
    .select({
      resourceId: roomBookings.resourceId,
      seriesId: roomBookings.seriesId,
    })
    .from(roomBookings)
    .where(
      and(
        eq(roomBookings.organizationId, identity.identity.organizationId),
        eq(roomBookings.id, id.data),
      ),
    );
  if (!booking)
    return Response.json({ error: "booking-not-found" }, { status: 404 });
  const auth = await requireResourcePermission(
    request,
    "assignments.manage",
    booking.resourceId,
  );
  if (auth.response) return auth.response;
  const allowedRooms = new Set([booking.resourceId]);
  if (action.data.action === "edit" && action.data.targetResourceId)
    allowedRooms.add(action.data.targetResourceId);
  if (
    booking.seriesId &&
    (action.data.action === "cancel-series" ||
      (action.data.action === "edit" && action.data.scope === "series"))
  ) {
    const members = await db
      .select({ resourceId: roomBookings.resourceId })
      .from(roomBookings)
      .where(
        and(
          eq(roomBookings.organizationId, auth.identity.organizationId),
          eq(roomBookings.seriesId, booking.seriesId),
        ),
      );
    for (const member of members) allowedRooms.add(member.resourceId);
  }
  if (action.data.action === "cancel" || action.data.action === "abort-move") {
    const [transfer] = await db
      .select({ resourceId: bookingRoomTransfers.resourceId })
      .from(bookingRoomTransfers)
      .where(
        and(
          eq(bookingRoomTransfers.organizationId, auth.identity.organizationId),
          eq(bookingRoomTransfers.bookingId, id.data),
        ),
      );
    if (transfer) allowedRooms.add(transfer.resourceId);
  }
  for (const room of allowedRooms) {
    const access = await requireResourcePermission(
      request,
      "assignments.manage",
      room,
    );
    if (access.response) return access.response;
  }
  try {
    const updated = await updateRoomBooking(
      auth.identity.organizationId,
      booking.resourceId,
      id.data,
      action.data,
      undefined,
      allowedRooms,
    );
    after(() => runBookingCycle());
    await deliverBookingChanges(
      auth.identity.organizationId,
      updated.resourceId,
    );
    return Response.json(
      { booking: updated },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return bookingFailure(error);
  }
}
