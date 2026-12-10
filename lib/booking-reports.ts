import "server-only";
import { and, eq, lt, gt, asc } from "drizzle-orm";
import { db } from "@/lib/db";
import { roomBookings, bookableResources, resources } from "@/db/schema";
import { BookingError } from "@/lib/room-bookings";
import { summarizeBookingUsage } from "@/lib/booking-workplace-contract";
export async function bookingUsageReport(
  org: string,
  from: Date,
  to: Date,
  building = "",
  kind = "",
) {
  const rooms = await db
    .select({
      resourceId: resources.id,
      name: resources.name,
      building: bookableResources.building,
      floor: bookableResources.floor,
      kind: bookableResources.kind,
    })
    .from(bookableResources)
    .innerJoin(
      resources,
      and(
        eq(resources.id, bookableResources.resourceId),
        eq(resources.organizationId, org),
      ),
    )
    .where(
      and(
        eq(bookableResources.organizationId, org),
        building ? eq(bookableResources.building, building) : undefined,
        kind ? eq(bookableResources.kind, kind as "room") : undefined,
      ),
    )
    .orderBy(asc(resources.name))
    .limit(501);
  if (rooms.length > 500) throw new BookingError("report-too-large", 422);
  const rows = await db
    .select({
      resourceId: roomBookings.resourceId,
      source: roomBookings.source,
      startsAt: roomBookings.startsAt,
      endsAt: roomBookings.endsAt,
      status: roomBookings.status,
      checkedInAt: roomBookings.checkedInAt,
      releasedAt: roomBookings.releasedAt,
      pendingAction: roomBookings.pendingAction,
      createdAt: roomBookings.createdAt,
    })
    .from(roomBookings)
    .where(
      and(
        eq(roomBookings.organizationId, org),
        lt(roomBookings.startsAt, to),
        gt(roomBookings.endsAt, from),
      ),
    )
    .limit(10001);
  if (rows.length > 10000) throw new BookingError("report-too-large", 422);
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    rooms: rooms.map((room) => ({
      ...room,
      ...summarizeBookingUsage(
        rows.filter((r) => r.resourceId === room.resourceId),
        from,
        to,
      ),
    })),
  };
}
