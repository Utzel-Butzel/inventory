import "server-only";
import { and, eq, gt, gte, inArray, asc } from "drizzle-orm";
import { bookableResources, roomBookings } from "@/db/schema";
import { db } from "@/lib/db";
import { BookingError, bookingDto, writable } from "@/lib/room-bookings";
export async function cancelBookingSeries(
  org: string,
  id: string,
  scope: "following" | "future" = "following",
  allowedRooms?: Set<string>,
) {
  const [anchor] = await db
    .select()
    .from(roomBookings)
    .where(and(eq(roomBookings.organizationId, org), eq(roomBookings.id, id)));
  if (!anchor?.seriesId) throw new BookingError("not-a-series", 422);
  const filter = and(
    eq(roomBookings.organizationId, org),
    eq(roomBookings.seriesId, anchor.seriesId),
    eq(roomBookings.status, "confirmed"),
    gt(roomBookings.endsAt, new Date()),
    scope === "following"
      ? gte(roomBookings.startsAt, anchor.startsAt)
      : undefined,
  );
  const initial = await db.select().from(roomBookings).where(filter);
  const rooms = [...new Set(initial.map((b) => b.resourceId))].sort();
  if (allowedRooms && rooms.some((id) => !allowedRooms.has(id)))
    throw new BookingError("booking-forbidden", 403);
  return db.transaction(async (tx) => {
    await writable(tx, org);
    if (rooms.length)
      await tx
        .select()
        .from(bookableResources)
        .where(
          and(
            eq(bookableResources.organizationId, org),
            inArray(bookableResources.resourceId, rooms),
          ),
        )
        .orderBy(asc(bookableResources.resourceId))
        .for("update");
    const rows = await tx.select().from(roomBookings).where(filter);
    if (rows.some((b) => !rooms.includes(b.resourceId)))
      throw new BookingError("booking-changed");
    for (const row of rows) {
      if (row.source === "provider" && !row.providerWritable)
        throw new BookingError("calendar-read-only", 403);
      if (row.pendingAction && row.pendingAction !== "create")
        throw new BookingError("calendar-pending");
      await tx
        .update(roomBookings)
        .set(
          row.calendarId
            ? {
                pendingAction: "cancel",
                remoteWriteApplied: false,
                syncState: "pending",
                syncAfter: new Date(),
                syncAttempts: 0,
                syncError: null,
                updatedAt: new Date(),
              }
            : { status: "cancelled", updatedAt: new Date() },
        )
        .where(eq(roomBookings.id, row.id));
    }
    const [result] = await tx
      .select()
      .from(roomBookings)
      .where(eq(roomBookings.id, id));
    return bookingDto(result);
  });
}
