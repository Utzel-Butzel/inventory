import "server-only";
import { and, eq, lt, lte, isNull, sql } from "drizzle-orm";
import { organizations, roomBookings } from "@/db/schema";
import {
  bookingCalendars,
  bookingOAuthStates,
  bookingRateLimits,
  bookingPushPairings,
} from "@/db/booking-schema";
import { db } from "@/lib/db";
import { releaseNoShowBookings } from "@/lib/room-bookings";
import {
  deliverBookingChanges,
  syncBookingCalendar,
} from "@/lib/booking-calendar-sync";
import { deliverBookingMail } from "@/lib/booking-mail";
import { renewBookingCalendarWatch } from "@/lib/booking-calendar-push";
import { pushBookingPapers } from "@/lib/booking-paperless-push";
import { subscribeBookingEvents } from "@/lib/booking-events";
export async function runBookingCycle() {
  // Session-independent workers cooperate through a PostgreSQL advisory transaction lock.
  return db.transaction(async (tx) => {
    const [lock] = await tx.execute(
      sql`select pg_try_advisory_xact_lock(748213608) as acquired`,
    );
    if (!lock?.acquired) return;
    const tenants = await db
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.isReadOnly, false));
    for (const { id: org } of tenants) {
      const calendars = await db
        .select()
        .from(bookingCalendars)
        .where(eq(bookingCalendars.organizationId, org));
      for (const calendar of calendars) {
        try {
          await renewBookingCalendarWatch(org, calendar);
        } catch {
          /* Polling continues if subscription setup fails. */
        }
        const [due] = await db
          .select({ id: roomBookings.id })
          .from(roomBookings)
          .where(
            and(
              eq(roomBookings.calendarId, calendar.id),
              eq(roomBookings.source, "local"),
              eq(roomBookings.status, "confirmed"),
              isNull(roomBookings.checkedInAt),
              isNull(roomBookings.releasedAt),
              lte(roomBookings.checkInDeadline, new Date()),
            ),
          )
          .limit(1);
        if (
          due ||
          !calendar.lastSyncedAt ||
          Date.now() - calendar.lastSyncedAt.getTime() > 300000
        ) {
          try {
            const from = new Date();
            await syncBookingCalendar(
              org,
              calendar.id,
              from,
              new Date(from.getTime() + 31 * 86400000),
              Boolean(due),
            );
          } catch {
            /* Last error is stored on the calendar and shown in settings. */
          }
        }
      }
      await releaseNoShowBookings(org);
      await deliverBookingChanges(org);
      await deliverBookingMail(org);
      await pushBookingPapers(org);
    }
    await tx
      .delete(bookingPushPairings)
      .where(lt(bookingPushPairings.expiresAt, new Date()));
    await tx
      .delete(bookingOAuthStates)
      .where(lt(bookingOAuthStates.expiresAt, new Date()));
    await tx
      .delete(bookingRateLimits)
      .where(lt(bookingRateLimits.resetsAt, new Date(Date.now() - 86400000)));
  });
}
const globalWorker = globalThis as typeof globalThis & {
  inventoryBookingWorker?: {
    timer: ReturnType<typeof setInterval>;
    running: boolean;
  };
};
export function startBookingWorker() {
  if (
    process.env.BOOKING_WORKER_ENABLED === "false" ||
    process.env.NEXT_PHASE === "phase-production-build" ||
    process.env.NODE_ENV === "test" ||
    globalWorker.inventoryBookingWorker
  )
    return;
  const state = {
    timer: null as unknown as ReturnType<typeof setInterval>,
    running: false,
  };
  const tick = async () => {
    if (state.running) return;
    state.running = true;
    try {
      await runBookingCycle();
    } catch {
      console.error(
        "Booking worker failed; verify migrations and calendar settings.",
      );
    } finally {
      state.running = false;
    }
  };
  state.timer = setInterval(() => void tick(), 30000);
  state.timer.unref();
  globalWorker.inventoryBookingWorker = state;
  let queued: ReturnType<typeof setTimeout> | undefined;
  void subscribeBookingEvents(() => {
    if (queued) return;
    queued = setTimeout(() => {
      queued = undefined;
      void tick();
    }, 1000);
  }).catch(() =>
    console.error(
      "Booking live events unavailable; periodic worker remains active.",
    ),
  );
  void tick();
}
