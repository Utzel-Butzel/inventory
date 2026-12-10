import "server-only";
import { and, eq, isNull, isNotNull, desc, inArray, or } from "drizzle-orm";
import {
  bookingMailJobs,
  bookingPaperConnections,
  bookingCalendars,
  bookingCalendarWatches,
} from "@/db/booking-schema";
import { roomBookings } from "@/db/schema";
import { db } from "@/lib/db";
import { writable, BookingError } from "@/lib/room-bookings";
export type BookingJobKind = "mail" | "calendar" | "paper" | "sync" | "watch";
export async function listBookingJobs(org: string) {
  const mail = await db
    .select()
    .from(bookingMailJobs)
    .where(
      and(
        eq(bookingMailJobs.organizationId, org),
        isNull(bookingMailJobs.completedAt),
        isNotNull(bookingMailJobs.lastError),
      ),
    )
    .orderBy(desc(bookingMailJobs.dueAt))
    .limit(50);
  const bookings = await db
    .select()
    .from(roomBookings)
    .where(
      and(
        eq(roomBookings.organizationId, org),
        isNotNull(roomBookings.pendingAction),
        isNotNull(roomBookings.syncError),
      ),
    )
    .limit(50);
  const papers = await db
    .select()
    .from(bookingPaperConnections)
    .where(
      and(
        eq(bookingPaperConnections.organizationId, org),
        or(
          isNotNull(bookingPaperConnections.lastError),
          inArray(bookingPaperConnections.lastState, ["failed", "unconfirmed"]),
        ),
      ),
    )
    .limit(50);
  const calendars = await db
    .select()
    .from(bookingCalendars)
    .where(eq(bookingCalendars.organizationId, org));
  const watches = calendars.length
    ? await db
        .select()
        .from(bookingCalendarWatches)
        .where(
          and(
            inArray(
              bookingCalendarWatches.calendarId,
              calendars.map((c) => c.id),
            ),
            isNotNull(bookingCalendarWatches.lastError),
          ),
        )
    : [];
  return [
    ...mail.map((j) => ({
      kind: "mail",
      id: j.id,
      title: j.payload.title,
      recipient: j.recipient,
      error: j.lastError,
      attempts: j.attempts,
      retryAt: j.dueAt,
    })),
    ...bookings.map((j) => ({
      kind: "calendar",
      id: j.id,
      title: j.title,
      recipient: j.pendingAction,
      error: j.syncError,
      attempts: j.syncAttempts,
      retryAt: j.syncAfter,
    })),
    ...papers.map((j) => ({
      kind: "paper",
      id: j.id,
      title: j.name,
      recipient: null,
      error: j.lastError ?? j.lastState,
      attempts: null,
      retryAt: j.retryAt,
    })),
    ...calendars
      .filter((j) => j.lastError)
      .map((j) => ({
        kind: "sync",
        id: j.id,
        title: j.remoteId,
        recipient: null,
        error: j.lastError,
        attempts: null,
        retryAt: null,
      })),
    ...watches.map((j) => ({
      kind: "watch",
      id: j.id,
      title: calendars.find((c) => c.id === j.calendarId)!.remoteId,
      recipient: null,
      error: j.lastError,
      attempts: null,
      retryAt: j.expiresAt,
    })),
  ];
}
export async function retryBookingJob(
  org: string,
  kind: BookingJobKind,
  id: string,
) {
  return db.transaction(async (tx) => {
    await writable(tx, org);
    let updated: unknown[] = [];
    if (kind === "mail")
      updated = await tx
        .update(bookingMailJobs)
        .set({ dueAt: new Date(), lastError: null })
        .where(
          and(
            eq(bookingMailJobs.organizationId, org),
            eq(bookingMailJobs.id, id),
            isNull(bookingMailJobs.completedAt),
          ),
        )
        .returning({ id: bookingMailJobs.id });
    if (kind === "calendar")
      updated = await tx
        .update(roomBookings)
        .set({ syncAfter: new Date(), syncState: "pending", syncError: null })
        .where(
          and(
            eq(roomBookings.organizationId, org),
            eq(roomBookings.id, id),
            isNotNull(roomBookings.pendingAction),
          ),
        )
        .returning({ id: roomBookings.id });
    if (kind === "paper")
      updated = await tx
        .update(bookingPaperConnections)
        .set({
          retryAt: null,
          lastError: null,
          lastFingerprint: null,
          pendingFingerprint: null,
        })
        .where(
          and(
            eq(bookingPaperConnections.organizationId, org),
            eq(bookingPaperConnections.id, id),
          ),
        )
        .returning({ id: bookingPaperConnections.id });
    if (kind === "sync")
      updated = await tx
        .update(bookingCalendars)
        .set({ lastSyncedAt: null, lastError: null })
        .where(
          and(
            eq(bookingCalendars.organizationId, org),
            eq(bookingCalendars.id, id),
          ),
        )
        .returning({ id: bookingCalendars.id });
    if (kind === "watch") {
      const calendars = await tx
        .select({ id: bookingCalendars.id })
        .from(bookingCalendars)
        .where(eq(bookingCalendars.organizationId, org));
      if (calendars.length)
        updated = await tx
          .update(bookingCalendarWatches)
          .set({ expiresAt: new Date(), lastError: null })
          .where(
            and(
              eq(bookingCalendarWatches.id, id),
              inArray(
                bookingCalendarWatches.calendarId,
                calendars.map((c) => c.id),
              ),
            ),
          )
          .returning({ id: bookingCalendarWatches.id });
    }
    if (!updated.length) throw new BookingError("job-not-found", 404);
    return { ok: true };
  });
}
