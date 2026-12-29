import "server-only";
import { effectiveBookingPolicy } from "@/lib/booking-policies";
import {
  and,
  eq,
  gt,
  lt,
  inArray,
  isNotNull,
  isNull,
  ne,
  lte,
  or,
  sql,
  asc,
} from "drizzle-orm";
import { randomUUID } from "node:crypto";
import {
  bookingCalendars,
  bookingConnections,
  bookingRoomTransfers,
} from "@/db/booking-schema";
import { bookableResources, organizations, roomBookings } from "@/db/schema";
import { db } from "@/lib/db";
import { decryptSecret, encryptSecret } from "@/lib/secret-encryption";
import { BookingError } from "@/lib/room-bookings";
import {
  calendarOAuthToken,
  CalendarProviderError,
  readRemoteEvents,
  writeRemoteBooking,
  readNativeRemoteBooking,
  type CalendarCredentials,
} from "@/lib/booking-calendar-provider";

export const encryptCalendarCredentials = (value: CalendarCredentials) =>
  encryptSecret(JSON.stringify(value), "BOOKING_ENCRYPTION_KEY");
export async function calendarCredentials(org: string, id: string) {
  return db.transaction(async (tx) => {
    const [connection] = await tx
      .select()
      .from(bookingConnections)
      .where(
        and(
          eq(bookingConnections.organizationId, org),
          eq(bookingConnections.id, id),
        ),
      )
      .for("update");
    if (!connection) throw new BookingError("calendar-not-found", 404);
    let credentials = JSON.parse(
      decryptSecret(connection.encryptedCredentials, "BOOKING_ENCRYPTION_KEY"),
    ) as CalendarCredentials;
    if (
      connection.provider !== "ical" &&
      (!credentials.expiresAt || credentials.expiresAt < Date.now() + 60000)
    ) {
      if (!credentials.refreshToken)
        throw new CalendarProviderError("calendar-reconnect-required", 401);
      const refreshed = await calendarOAuthToken(connection.provider, {
        grant_type: "refresh_token",
        refresh_token: credentials.refreshToken,
      });
      credentials = {
        ...refreshed,
        refreshToken: refreshed.refreshToken ?? credentials.refreshToken,
      };
      await tx
        .update(bookingConnections)
        .set({ encryptedCredentials: encryptCalendarCredentials(credentials) })
        .where(eq(bookingConnections.id, id));
    }
    return { connection, credentials };
  });
}
export function calendarErrorCode(error: unknown) {
  return error instanceof CalendarProviderError || error instanceof BookingError
    ? error.code
    : "calendar-sync-failed";
}
export async function syncBookingCalendar(
  org: string,
  id: string,
  from: Date,
  to: Date,
  force = false,
) {
  const [calendar] = await db
    .select()
    .from(bookingCalendars)
    .where(
      and(
        eq(bookingCalendars.organizationId, org),
        eq(bookingCalendars.id, id),
      ),
    );
  if (!calendar) throw new BookingError("calendar-not-found", 404);
  if (
    !force &&
    calendar.lastSyncedAt &&
    Date.now() - calendar.lastSyncedAt.getTime() < 60000 &&
    !calendar.lastError &&
    calendar.syncedFrom &&
    calendar.syncedFrom <= from &&
    calendar.syncedTo &&
    calendar.syncedTo >= to
  )
    return;
  try {
    const { connection, credentials } = await calendarCredentials(
      org,
      calendar.connectionId,
    );
    await db.transaction(async (tx) => {
      const [organization] = await tx
        .select({ readOnly: organizations.isReadOnly })
        .from(organizations)
        .where(eq(organizations.id, org))
        .for("share");
      if (!organization || organization.readOnly)
        throw new BookingError("read-only", 403);
      // Shared lock order with native booking changes. No half-written remote schedule is exposed.
      const [policyRoom] = await tx
        .select()
        .from(bookableResources)
        .where(
          and(
            eq(bookableResources.organizationId, org),
            eq(bookableResources.resourceId, calendar.resourceId),
          ),
        )
        .for("update");
      const [current] = await tx
        .select()
        .from(bookingCalendars)
        .where(eq(bookingCalendars.id, id));
      if (
        !force &&
        current.lastSyncedAt &&
        Date.now() - current.lastSyncedAt.getTime() < 60000 &&
        !current.lastError &&
        current.syncedFrom &&
        current.syncedFrom <= from &&
        current.syncedTo &&
        current.syncedTo >= to
      )
        return;
      const rangeFrom = new Date(
        Math.min(
          from.getTime(),
          current.syncedFrom?.getTime() ?? from.getTime(),
        ),
      );
      const rangeTo = new Date(
        Math.max(to.getTime(), current.syncedTo?.getTime() ?? to.getTime()),
      );
      // Retain forward coverage, but do not fetch an ever-growing archive.
      rangeFrom.setTime(Math.max(rangeFrom.getTime(), Date.now() - 86400000));
      const events = await readRemoteEvents(
        connection.provider,
        credentials,
        calendar,
        rangeFrom,
        rangeTo,
      );
      const local = await tx
        .select()
        .from(roomBookings)
        .where(
          and(
            eq(roomBookings.organizationId, org),
            eq(roomBookings.calendarId, id),
            eq(roomBookings.source, "local"),
          ),
        );
      const transfers = await tx
        .select()
        .from(bookingRoomTransfers)
        .where(
          and(
            eq(bookingRoomTransfers.organizationId, org),
            or(
              eq(bookingRoomTransfers.oldCalendarId, id),
              local.length
                ? inArray(
                    bookingRoomTransfers.bookingId,
                    local.map((b) => b.id),
                  )
                : undefined,
            ),
          ),
        );
      if (connection.provider !== "ical")
        for (const booking of local.filter(
          (b) =>
            b.remoteId &&
            !b.pendingAction &&
            b.status === "confirmed" &&
            b.endsAt > rangeFrom,
        )) {
          const event = await readNativeRemoteBooking(
            connection.provider,
            credentials,
            calendar,
            booking.remoteId!,
          );
          if (
            event &&
            event.title.slice(0, 160) === booking.title &&
            event.startsAt.getTime() === booking.startsAt.getTime() &&
            event.endsAt.getTime() === booking.endsAt.getTime() &&
            event.organizer.slice(0, 240) === booking.organizer &&
            event.attendeeCount === booking.attendeeCount &&
            JSON.stringify(event.attendeeResponses ?? {}) ===
              JSON.stringify(booking.attendeeResponses) &&
            JSON.stringify(event.attendeeEmails ?? []) ===
              JSON.stringify(booking.attendeeEmails)
          )
            continue;
          await tx
            .update(roomBookings)
            .set(
              event
                ? {
                    title: event.title.slice(0, 160),
                    startsAt: event.startsAt,
                    endsAt: event.endsAt,
                    organizer: event.organizer.slice(0, 240),
                    attendeeCount: event.attendeeCount,
                    attendeeEmails: event.attendeeEmails ?? [],
                    attendeeResponses: event.attendeeResponses ?? {},
                    checkInDeadline: booking.checkInDeadline
                      ? new Date(
                          event.startsAt.getTime() +
                            booking.checkInDeadline.getTime() -
                            booking.startsAt.getTime(),
                        )
                      : null,
                    checkedInAt:
                      event.startsAt.getTime() === booking.startsAt.getTime()
                        ? booking.checkedInAt
                        : null,
                    updatedAt: new Date(),
                  }
                : { status: "cancelled", updatedAt: new Date() },
            )
            .where(eq(roomBookings.id, booking.id));
        }
      const policy = await effectiveBookingPolicy(tx, org, policyRoom);
      const seen: string[] = [];
      for (const event of events) {
        const own = local.find(
          (b) =>
            b.id === event.ownId ||
            b.remoteId === event.id ||
            (b.remoteUid && b.remoteUid === event.uid),
        );
        // Native records were reconciled against their organizer's calendar above.
        // Pending mutations retain their reserved interval until acknowledgement.
        if (
          own ||
          transfers.some(
            (m) =>
              (m.oldCalendarId === id &&
                (event.id === m.oldRemoteId ||
                  Boolean(event.uid && event.uid === m.oldRemoteUid))) ||
              event.ownId === m.id ||
              event.id === m.id.replaceAll("-", "") ||
              event.id === m.destinationRemoteId ||
              Boolean(event.uid && event.uid === m.destinationRemoteUid),
          )
        )
          continue;
        seen.push(event.id);
        const [existing] = await tx
          .select()
          .from(roomBookings)
          .where(
            and(
              eq(roomBookings.calendarId, id),
              eq(roomBookings.remoteId, event.id),
            ),
          );
        if (existing?.pendingAction) continue;
        const values = {
          title: event.title.slice(0, 160),
          organizer: event.organizer.slice(0, 240),
          attendeeCount: event.attendeeCount,
          attendeeEmails: event.attendeeEmails ?? [],
          attendeeResponses: event.attendeeResponses ?? {},
          providerWritable:
            calendar.mode === "direct" && Boolean(event.editable),
          startsAt: event.startsAt,
          endsAt: event.endsAt,
          status: "confirmed" as const,
          checkInDeadline:
            policy.externalCheckIn &&
            policy.checkInGraceMinutes &&
            calendar.mode === "direct" &&
            event.editable &&
            (event.startsAt > new Date() || existing?.checkInDeadline)
              ? new Date(
                  event.startsAt.getTime() + policy.checkInGraceMinutes * 60000,
                )
              : null,
          checkedInAt:
            existing?.startsAt.getTime() === event.startsAt.getTime()
              ? existing.checkedInAt
              : null,
          releasedAt:
            existing?.startsAt.getTime() === event.startsAt.getTime()
              ? existing.releasedAt
              : null,
          updatedAt: new Date(),
          remoteUid: event.uid,
        };
        if (
          existing &&
          Object.entries(values).every(
            ([key, value]) =>
              key === "updatedAt" ||
              (value instanceof Date
                ? value.getTime() ===
                  (existing[key as keyof typeof existing] as Date)?.getTime()
                : typeof value === "object"
                  ? JSON.stringify(value) ===
                    JSON.stringify(existing[key as keyof typeof existing])
                  : value === existing[key as keyof typeof existing]),
          )
        )
          continue;
        if (existing)
          await tx
            .update(roomBookings)
            .set(values)
            .where(eq(roomBookings.id, existing.id));
        else
          await tx.insert(roomBookings).values({
            ...values,
            id: randomUUID(),
            organizationId: org,
            resourceId: calendar.resourceId,
            source: "provider",
            calendarId: id,
            remoteId: event.id,
            syncState: "synced",
            createdBy: "calendar",
            requestHash: "provider",
          });
      }
      const imported = await tx
        .select({ id: roomBookings.id, remoteId: roomBookings.remoteId })
        .from(roomBookings)
        .where(
          and(
            eq(roomBookings.calendarId, id),
            eq(roomBookings.source, "provider"),
            isNull(roomBookings.pendingAction),
            eq(roomBookings.status, "confirmed"),
            lt(roomBookings.startsAt, rangeTo),
            gt(roomBookings.endsAt, rangeFrom),
          ),
        );
      const missing = imported
        .filter((b) => !seen.includes(b.remoteId!))
        .map((b) => b.id);
      if (missing.length)
        await tx
          .update(roomBookings)
          .set({ status: "cancelled", updatedAt: new Date() })
          .where(inArray(roomBookings.id, missing));
      await tx
        .update(bookingCalendars)
        .set({
          lastSyncedAt: new Date(),
          lastError: null,
          syncedFrom: rangeFrom,
          syncedTo: rangeTo,
        })
        .where(eq(bookingCalendars.id, id));
    });
  } catch (error) {
    const code = calendarErrorCode(error);
    await db
      .update(bookingCalendars)
      .set({ lastError: code })
      .where(
        and(
          eq(bookingCalendars.organizationId, org),
          eq(bookingCalendars.id, id),
        ),
      );
    throw new BookingError(code, 503);
  }
}
export async function refreshBookingCalendars(
  org: string,
  from: Date,
  to: Date,
  resourceIds?: string[],
) {
  if (resourceIds && !resourceIds.length) return;
  const calendars = await db
    .select({ id: bookingCalendars.id })
    .from(bookingCalendars)
    .where(
      and(
        eq(bookingCalendars.organizationId, org),
        resourceIds
          ? inArray(bookingCalendars.resourceId, resourceIds)
          : undefined,
      ),
    );
  for (const calendar of calendars)
    await syncBookingCalendar(org, calendar.id, from, to);
}
export async function deliverBookingChanges(org: string, resourceId?: string) {
  const { deliverBookingTransfers } = await import("@/lib/booking-transfers");
  await deliverBookingTransfers(org, resourceId);
  const jobs = await db
    .select()
    .from(roomBookings)
    .where(
      and(
        eq(roomBookings.organizationId, org),
        ne(roomBookings.pendingAction, "move"),
        isNotNull(roomBookings.pendingAction),
        or(
          lte(roomBookings.syncAfter, new Date()),
          eq(roomBookings.syncState, "pending"),
        ),
        resourceId ? eq(roomBookings.resourceId, resourceId) : undefined,
      ),
    )
    .orderBy(asc(roomBookings.createdAt))
    .limit(100);
  for (const job of jobs) {
    try {
      const [calendar] = await db
        .select()
        .from(bookingCalendars)
        .where(
          and(
            eq(bookingCalendars.organizationId, org),
            eq(bookingCalendars.id, job.calendarId!),
          ),
        );
      if (!calendar) continue;
      const { connection, credentials } = await calendarCredentials(
        org,
        calendar.connectionId,
      );
      if (connection.provider === "ical") continue;
      await db.transaction(async (tx) => {
        const [organization] = await tx
          .select({ readOnly: organizations.isReadOnly })
          .from(organizations)
          .where(eq(organizations.id, org))
          .for("share");
        if (!organization || organization.readOnly) return;
        await tx
          .select()
          .from(bookableResources)
          .where(
            and(
              eq(bookableResources.organizationId, org),
              eq(bookableResources.resourceId, job.resourceId),
            ),
          )
          .for("update");
        const [current] = await tx
          .select()
          .from(roomBookings)
          .where(eq(roomBookings.id, job.id));
        if (
          !current.pendingAction ||
          (current.syncAfter && current.syncAfter > new Date())
        )
          return;
        const outbound =
          current.pendingAction === "edit" && current.pendingEdit
            ? {
                ...current,
                ...current.pendingEdit,
                startsAt: new Date(current.pendingEdit.startsAt),
                endsAt: new Date(current.pendingEdit.endsAt),
              }
            : current;
        if (["create", "extend", "edit"].includes(current.pendingAction)) {
          const latest = await readRemoteEvents(
            connection.provider,
            credentials,
            calendar,
            outbound.startsAt,
            outbound.endsAt,
          );
          const conflicts = latest.filter(
            (event) =>
              event.ownId !== current.id &&
              event.id !== current.remoteId &&
              event.id !== current.id.replaceAll("-", "") &&
              !(event.uid && event.uid === current.remoteUid),
          );
          if (
            conflicts.some(
              (event) =>
                event.startsAt < outbound.endsAt &&
                event.endsAt > outbound.startsAt,
            )
          )
            throw new BookingError("booking-conflict");
        }
        const remote = await writeRemoteBooking(
          connection.provider as "google" | "microsoft",
          credentials,
          calendar,
          outbound,
        );
        if (
          "accepted" in remote &&
          !remote.accepted &&
          ["create", "extend", "edit"].includes(current.pendingAction)
        ) {
          await tx
            .update(roomBookings)
            .set({
              remoteId: remote.id,
              remoteUid: remote.uid,
              syncState: "pending",
              syncError: "calendar-awaiting-room",
              remoteWriteApplied: true,
              syncAfter: new Date(Date.now() + 30000),
            })
            .where(eq(roomBookings.id, job.id));
          return;
        }
        const patch: Partial<typeof roomBookings.$inferInsert> = {
          remoteId: remote.id,
          remoteUid: remote.uid ?? current.remoteUid,
          syncState: "synced",
          syncError: null,
          syncAttempts: 0,
          syncAfter: null,
          pendingAction: null,
          pendingEndsAt: null,
          pendingEdit: null,
          remoteWriteApplied: false,
          updatedAt: new Date(),
        };
        if (current.pendingAction === "edit" && current.pendingEdit) {
          const [room] = await tx
            .select()
            .from(bookableResources)
            .where(
              and(
                eq(bookableResources.organizationId, org),
                eq(bookableResources.resourceId, current.resourceId),
              ),
            );
          const policy = await effectiveBookingPolicy(tx, org, room);
          Object.assign(patch, {
            ...current.pendingEdit,
            startsAt: outbound.startsAt,
            endsAt: outbound.endsAt,
            checkedInAt:
              outbound.startsAt.getTime() === current.startsAt.getTime()
                ? current.checkedInAt
                : null,
            checkInDeadline: policy.checkInGraceMinutes
              ? new Date(
                  outbound.startsAt.getTime() +
                    policy.checkInGraceMinutes * 60000,
                )
              : null,
          });
        }
        if (current.pendingAction === "cancel") patch.status = "cancelled";
        if (current.pendingAction === "end") {
          patch.status = "ended";
          patch.endsAt = current.pendingEndsAt!;
        }
        await tx
          .update(roomBookings)
          .set(patch)
          .where(eq(roomBookings.id, job.id));
        // Make the next schedule request observe the provider's authoritative result.
        await tx
          .update(bookingCalendars)
          .set({ lastSyncedAt: null })
          .where(eq(bookingCalendars.id, calendar.id));
      });
    } catch (error) {
      await db
        .update(roomBookings)
        .set({
          syncState: "error",
          syncError: calendarErrorCode(error),
          syncAttempts: sql`${roomBookings.syncAttempts}+1`,
          syncAfter: new Date(
            Date.now() +
              Math.min(3600000, 30000 * 2 ** Math.min(job.syncAttempts, 7)),
          ),
        })
        .where(
          and(
            eq(roomBookings.id, job.id),
            eq(roomBookings.organizationId, org),
            eq(roomBookings.updatedAt, job.updatedAt),
          ),
        );
    }
  }
}
