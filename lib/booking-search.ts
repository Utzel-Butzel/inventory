import "server-only";
import { listBookingSchedule } from "@/lib/room-bookings";
import { refreshBookingCalendars } from "@/lib/booking-calendar-sync";
import {
  bookingAvailability,
  matchesBookingSearch,
  type BookingSearch,
  type BookingSearchResult,
} from "@/lib/booking-workplace-contract";
export async function searchBookableResources(
  org: string,
  input: BookingSearch,
  includeLocation: boolean,
) {
  const from = new Date(input.from),
    to = new Date(input.to);
  let schedule = await listBookingSchedule(org, from, to);
  const matches = (room: (typeof schedule.rooms)[number]) => matchesBookingSearch(
    includeLocation ? room : { ...room, location: null, building: "", floor: "" }, input,
  );
  const candidates = schedule.rooms.filter(matches);
  const failed = new Set<string>();
  const remote = candidates.filter((r) => r.calendarMode);
  for (let i = 0; i < remote.length; i += 4) {
    const batch = remote.slice(i, i + 4);
    const results = await Promise.allSettled(
      batch.map((r) => refreshBookingCalendars(org, from, to, [r.resourceId])),
    );
    results.forEach((result, j) => {
      if (result.status === "rejected") failed.add(batch[j].resourceId);
    });
  }
  if (remote.length) schedule = await listBookingSchedule(org, from, to);
  const results: BookingSearchResult[] = schedule.rooms
    .filter(matches)
    .map((room) => ({
      ...room,
      availability:
        failed.has(room.resourceId) || room.calendarError
          ? "unknown"
          : bookingAvailability(room, schedule.bookings, input),
    }));
  return {
    rooms: results.sort(
      (a, b) =>
        Number(b.availability === "available") -
          Number(a.availability === "available") ||
        a.name.localeCompare(b.name),
    ),
    generatedAt: new Date().toISOString(),
  };
}
