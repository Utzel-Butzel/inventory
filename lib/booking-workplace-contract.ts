import { z } from "zod";
import {
  assertBookingPolicy,
  bookingPolicySchema,
} from "@/lib/booking-platform-contract";
import type { Booking, BookableRoom } from "@/lib/room-booking-contract";
export const bookingSearchSchema = z
  .object({
    from: z.string().datetime({ offset: true }),
    to: z.string().datetime({ offset: true }),
    q: z.string().trim().max(160).default(""),
    building: z.string().trim().max(160).default(""),
    floor: z.string().trim().max(120).default(""),
    kind: z.enum(["", "room", "desk", "parking", "equipment"]).default(""),
    people: z.coerce.number().int().min(1).max(10000).default(1),
    features: z.string().trim().max(1000).default(""),
    resourceId: z.string().uuid().optional(),
  })
  .refine(
    (v) =>
      Date.parse(v.to) > Date.parse(v.from) &&
      Date.parse(v.to) - Date.parse(v.from) <= 86400000,
  );
export type BookingSearch = z.infer<typeof bookingSearchSchema>;
export function matchesBookingSearch(room: BookableRoom, input: BookingSearch) {
  const text = [
    room.name,
    room.location,
    room.features,
    room.building,
    room.floor,
  ]
    .join(" ")
    .toLocaleLowerCase();
  return (
    (!input.resourceId || room.resourceId === input.resourceId) &&
    (!input.q || text.includes(input.q.toLocaleLowerCase())) &&
    (!input.building || room.building === input.building) &&
    (!input.floor || room.floor === input.floor) &&
    (!input.kind || room.kind === input.kind) &&
    (!room.capacity || room.capacity >= input.people) &&
    input.features
      .split(",")
      .map((v) => v.trim().toLocaleLowerCase())
      .filter(Boolean)
      .every((v) => (room.features ?? "").toLocaleLowerCase().includes(v))
  );
}
export function bookingAvailability(
  room: BookableRoom,
  bookings: Booking[],
  input: BookingSearch,
  now = new Date(),
): "available" | "occupied" | "policy" | "read-only" | "unavailable" {
  if (room.resourceStatus && room.resourceStatus !== "available")
    return "unavailable";
  if (room.calendarMode === "read-only") return "read-only";
  try {
    assertBookingPolicy(
      bookingPolicySchema.parse(room.policy ?? {}),
      new Date(input.from),
      new Date(input.to),
      now,
    );
  } catch {
    return "policy";
  }
  return bookings.some(
    (b) =>
      b.resourceId === room.resourceId &&
      b.status === "confirmed" &&
      Date.parse(b.startsAt) < Date.parse(input.to) &&
      Date.parse(b.endsAt) > Date.parse(input.from),
  )
    ? "occupied"
    : "available";
}
export type BookingSearchResult = BookableRoom & {
  availability: ReturnType<typeof bookingAvailability> | "unknown";
};
export function unionMinutes(intervals: [number, number][]) {
  let end = -Infinity,
    total = 0;
  for (const [a, b] of intervals.sort((a, b) => a[0] - b[0])) {
    total += Math.max(0, b - Math.max(a, end));
    end = Math.max(end, b);
  }
  return total / 60000;
}
export type ReportBooking = {
  resourceId: string;
  source?: string;
  startsAt: Date;
  endsAt: Date;
  status: string;
  checkedInAt: Date | null;
  releasedAt: Date | null;
  pendingAction: string | null;
  createdAt: Date;
};
export function summarizeBookingUsage(
  rows: ReportBooking[],
  from: Date,
  to: Date,
) {
  const reserved: [number, number][] = [],
    checked: [number, number][] = [];
  let meetings = 0,
    cancelled = 0,
    noShows = 0,
    checkedIn = 0,
    spontaneous = 0,
    pending = 0;
  for (const b of rows) {
    const a = Math.max(+from, +b.startsAt),
      z = Math.min(+to, +b.endsAt);
    if (z <= a) continue;
    if (b.pendingAction) {
      pending++;
      continue;
    }
    if (b.releasedAt) {
      noShows++;
      continue;
    }
    if (b.status === "cancelled") {
      cancelled++;
      continue;
    }
    meetings++;
    if (b.source !== "provider" && +b.startsAt - +b.createdAt <= 15 * 60000)
      spontaneous++;
    reserved.push([a, z]);
    if (b.checkedInAt) {
      checkedIn++;
      checked.push([Math.max(a, +b.checkedInAt), z]);
    }
  }
  const minutes = Math.round(unionMinutes(reserved)),
    confirmedMinutes = Math.round(unionMinutes(checked));
  return {
    meetings,
    cancelled,
    noShows,
    checkedIn,
    spontaneous,
    pending,
    reservedMinutes: minutes,
    confirmedMinutes,
    occupancyPercent:
      Math.round((minutes / ((+to - +from) / 60000)) * 1000) / 10,
  };
}
export function bookingCsvCell(value: string | number) {
  let text = String(value);
  if (/^[\s]*[=+@-]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}
