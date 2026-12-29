import "server-only";
import { and, eq, inArray, asc, lte, or, sql, ne, isNull } from "drizzle-orm";
import {
  bookingRoomTransfers,
  bookingCalendars,
  bookingMailJobs,
} from "@/db/booking-schema";
import { roomBookings, bookableResources } from "@/db/schema";
import { db } from "@/lib/db";
import { writable, BookingError, bookingDto } from "@/lib/room-bookings";
import {
  calendarCredentials,
  calendarErrorCode,
} from "@/lib/booking-calendar-sync";
import {
  writeRemoteBooking,
  readRemoteEvents,
} from "@/lib/booking-calendar-provider";
export async function deliverBookingTransfers(
  org: string,
  resourceId?: string,
) {
  const jobs = await db
    .select({ transfer: bookingRoomTransfers, booking: roomBookings })
    .from(bookingRoomTransfers)
    .innerJoin(
      roomBookings,
      eq(roomBookings.id, bookingRoomTransfers.bookingId),
    )
    .where(
      and(
        eq(bookingRoomTransfers.organizationId, org),
        lte(roomBookings.syncAfter, sql`now()`),
        resourceId
          ? or(
              eq(bookingRoomTransfers.resourceId, resourceId),
              eq(roomBookings.resourceId, resourceId),
            )
          : undefined,
      ),
    )
    .limit(100);
  for (const { transfer, booking } of jobs) {
    try {
      const ids = [booking.calendarId, transfer.oldCalendarId].filter(
        (v): v is string => Boolean(v),
      );
      const calendars = ids.length
        ? await db
            .select()
            .from(bookingCalendars)
            .where(
              and(
                eq(bookingCalendars.organizationId, org),
                inArray(bookingCalendars.id, ids),
              ),
            )
        : [];
      const credentials = new Map(
        await Promise.all(
          calendars.map(
            async (c) =>
              [c.id, await calendarCredentials(org, c.connectionId)] as const,
          ),
        ),
      );
      await db.transaction(async (tx) => {
        await writable(tx, org);
        await tx
          .select()
          .from(bookableResources)
          .where(
            and(
              eq(bookableResources.organizationId, org),
              inArray(bookableResources.resourceId, [
                transfer.resourceId,
                booking.resourceId,
              ]),
            ),
          )
          .orderBy(asc(bookableResources.resourceId))
          .for("update");
        const [move] = await tx
          .select()
          .from(bookingRoomTransfers)
          .where(eq(bookingRoomTransfers.id, transfer.id))
          .for("update");
        if (!move) return;
        const [current] = await tx
          .select()
          .from(roomBookings)
          .where(eq(roomBookings.id, booking.id));
        if (
          current.pendingAction !== "move" ||
          (current.syncAfter && current.syncAfter > new Date())
        )
          return;
        const destination = calendars.find((c) => c.id === current.calendarId),
          old = calendars.find((c) => c.id === move.oldCalendarId);
        if (
          (current.calendarId && !destination) ||
          (move.oldCalendarId && !old)
        )
          throw new BookingError("calendar-not-found", 404);
        let remoteId = move.destinationRemoteId,
          remoteUid = move.destinationRemoteUid;
        if (move.disposition !== "complete") {
          const snapshot = move.originalBooking;
          let restoredId = move.oldRemoteId,
            restoredUid = move.oldRemoteUid;
          if (move.disposition === "rollback") {
            if (!snapshot)
              throw new BookingError("transfer-cannot-rollback", 409);
            if (old) {
              const auth = credentials.get(old.id)!;
              if (auth.connection.provider === "ical")
                throw new BookingError("calendar-read-only", 403);
              const oldStart = new Date(snapshot.startsAt),
                oldEnd = new Date(snapshot.endsAt);
              const events = await readRemoteEvents(
                auth.connection.provider,
                auth.credentials,
                old,
                oldStart,
                oldEnd,
              );
              if (
                events.some(
                  (e) =>
                    e.id !== move.oldRemoteId &&
                    e.ownId !== current.id &&
                    !(e.uid && e.uid === move.oldRemoteUid) &&
                    e.startsAt < oldEnd &&
                    e.endsAt > oldStart,
                )
              )
                throw new BookingError("booking-conflict");
              const restored = await writeRemoteBooking(
                auth.connection.provider,
                auth.credentials,
                old,
                {
                  ...current,
                  ...snapshot,
                  startsAt: oldStart,
                  endsAt: oldEnd,
                  remoteId:
                    events.find((event) => event.ownId === current.id)?.id ??
                    move.oldRemoteId,
                  pendingAction: "create",
                  remoteWriteApplied: false,
                },
              );
              restoredId = restored.id;
              restoredUid = restored.uid ?? null;
              if (!restored.accepted)
                throw new BookingError("calendar-awaiting-room");
            }
          }
          // Recover an unacknowledged destination write by the transfer's deterministic ID.
          if (destination) {
            const auth = credentials.get(destination.id)!;
            if (auth.connection.provider === "ical")
              throw new BookingError("calendar-read-only", 403);
            await writeRemoteBooking(
              auth.connection.provider,
              auth.credentials,
              destination,
              {
                ...current,
                id: move.id,
                remoteId: move.destinationRemoteId,
                pendingAction: "cancel",
              },
            );
          }
          if (move.disposition === "cancel" && old) {
            const auth = credentials.get(old.id)!;
            if (auth.connection.provider === "ical")
              throw new BookingError("calendar-read-only", 403);
            await writeRemoteBooking(
              auth.connection.provider,
              auth.credentials,
              old,
              {
                ...current,
                remoteId: move.oldRemoteId,
                pendingAction: "cancel",
              },
            );
            // A previous rollback may have restored an imported event with a new
            // provider ID before another remote operation failed. Clean that up too.
            if (snapshot?.source === "provider")
              await writeRemoteBooking(
                auth.connection.provider,
                auth.credentials,
                old,
                {
                  ...current,
                  remoteId: null,
                  pendingAction: "cancel",
                },
              );
          }
          const original = snapshot
            ? {
                resourceId: move.resourceId,
                title: snapshot.title,
                organizer: snapshot.organizer,
                startsAt: new Date(snapshot.startsAt),
                endsAt: new Date(snapshot.endsAt),
                attendeeEmails: snapshot.attendeeEmails ?? [],
                attendeeResponses: snapshot.attendeeResponses ?? {},
                attendeeCount: snapshot.attendeeCount ?? 0,
                reminderMinutes: snapshot.reminderMinutes ?? null,
                recurrence: snapshot.recurrence ?? null,
                seriesId: snapshot.seriesId ?? null,
                source: snapshot.source ?? "local",
                providerWritable: snapshot.providerWritable ?? false,
                checkedInAt: snapshot.checkedInAt
                  ? new Date(snapshot.checkedInAt)
                  : null,
                checkInDeadline: snapshot.checkInDeadline
                  ? new Date(snapshot.checkInDeadline)
                  : null,
                calendarId: move.oldCalendarId,
                remoteId: restoredId,
                remoteUid: restoredUid,
              }
            : {};
          if (snapshot && move.oldCalendarId && restoredId)
            await tx
              .delete(roomBookings)
              .where(
                and(
                  eq(roomBookings.organizationId, org),
                  eq(roomBookings.calendarId, move.oldCalendarId),
                  eq(roomBookings.remoteId, restoredId),
                  eq(roomBookings.source, "provider"),
                  ne(roomBookings.id, current.id),
                  isNull(roomBookings.pendingAction),
                ),
              );
          await tx
            .update(roomBookings)
            .set({
              ...original,
              status: move.disposition === "cancel" ? "cancelled" : "confirmed",
              pendingAction: null,
              pendingEdit: null,
              pendingEndsAt: null,
              remoteWriteApplied: false,
              syncState: move.oldCalendarId ? "synced" : "local",
              syncError: null,
              syncAfter: null,
              syncAttempts: 0,
              updatedAt: new Date(),
            })
            .where(eq(roomBookings.id, current.id));
          await tx
            .delete(bookingRoomTransfers)
            .where(eq(bookingRoomTransfers.id, move.id));
          if (ids.length)
            await tx
              .update(bookingCalendars)
              .set({ lastSyncedAt: null })
              .where(inArray(bookingCalendars.id, ids));
          return;
        }
        if (destination && !move.destinationAccepted) {
          const auth = credentials.get(destination.id)!;
          if (auth.connection.provider === "ical")
            throw new BookingError("calendar-read-only", 403);
          const events = await readRemoteEvents(
            auth.connection.provider,
            auth.credentials,
            destination,
            current.startsAt,
            current.endsAt,
          );
          if (
            events.some(
              (e) =>
                e.id !== remoteId &&
                e.id !== move.oldRemoteId &&
                e.ownId !== move.id &&
                !(e.uid && [remoteUid, move.oldRemoteUid].includes(e.uid)) &&
                e.startsAt < current.endsAt &&
                e.endsAt > current.startsAt,
            )
          )
            throw new BookingError("booking-conflict");
          const remote = await writeRemoteBooking(
            auth.connection.provider,
            auth.credentials,
            destination,
            {
              ...current,
              id: move.id,
              pendingAction: "create",
              remoteId,
              remoteWriteApplied: move.destinationApplied,
            },
          );
          remoteId = remote.id;
          remoteUid = remote.uid ?? null;
          await tx
            .update(bookingRoomTransfers)
            .set({
              destinationRemoteId: remoteId,
              destinationRemoteUid: remoteUid,
              destinationApplied: true,
              destinationAccepted: remote.accepted,
            })
            .where(eq(bookingRoomTransfers.id, move.id));
          if (!remote.accepted) {
            await tx
              .update(roomBookings)
              .set({
                syncError: "calendar-awaiting-room",
                syncAfter: new Date(Date.now() + 30000),
              })
              .where(eq(roomBookings.id, current.id));
            return;
          }
        }
        // Destination acknowledgement is persisted even if deleting the old event fails.
        // Catch inside this transaction so a retry never creates a second target event.
        try {
          if (old && move.oldRemoteId) {
            const auth = credentials.get(old.id)!;
            if (auth.connection.provider === "ical")
              throw new BookingError("calendar-read-only", 403);
            await writeRemoteBooking(
              auth.connection.provider,
              auth.credentials,
              old,
              {
                ...current,
                id: current.id,
                remoteId: move.oldRemoteId,
                pendingAction: "cancel",
              },
            );
          }
        } catch (error) {
          await tx
            .update(roomBookings)
            .set({
              syncState: "error",
              syncError: calendarErrorCode(error),
              syncAttempts: current.syncAttempts + 1,
              syncAfter: new Date(Date.now() + 60000),
            })
            .where(eq(roomBookings.id, current.id));
          return;
        }
        await tx
          .update(roomBookings)
          .set({
            remoteId,
            remoteUid,
            pendingAction: null,
            syncState: destination ? "synced" : "local",
            syncError: null,
            syncAttempts: 0,
            syncAfter: null,
            updatedAt: new Date(),
          })
          .where(eq(roomBookings.id, current.id));
        if (move.oldLocalInvitation) {
          const revision = current.mailRevision + 1;
          for (const recipient of move.oldLocalInvitation.recipients)
            await tx
              .insert(bookingMailJobs)
              .values({
                organizationId: org,
                bookingId: current.id,
                revision,
                kind: "cancel",
                recipient,
                dueAt: new Date(),
                payload: { ...move.oldLocalInvitation.payload, revision },
              })
              .onConflictDoNothing();
        }
        await tx
          .delete(bookingRoomTransfers)
          .where(eq(bookingRoomTransfers.id, move.id));
        if (ids.length)
          await tx
            .update(bookingCalendars)
            .set({ lastSyncedAt: null })
            .where(inArray(bookingCalendars.id, ids));
      });
    } catch (error) {
      await db
        .update(roomBookings)
        .set({
          syncState: "error",
          syncError: calendarErrorCode(error),
          syncAttempts: sql`${roomBookings.syncAttempts}+1`,
          syncAfter: new Date(Date.now() + 60000),
        })
        .where(
          and(
            eq(roomBookings.id, booking.id),
            eq(roomBookings.pendingAction, "move"),
          ),
        );
    }
  }
}

export async function requestBookingTransferDisposition(
  org: string,
  id: string,
  disposition: "rollback" | "cancel",
  allowedRooms?: Set<string>,
  guest = false,
) {
  const [before] = await db
    .select({ move: bookingRoomTransfers, booking: roomBookings })
    .from(bookingRoomTransfers)
    .innerJoin(
      roomBookings,
      eq(roomBookings.id, bookingRoomTransfers.bookingId),
    )
    .where(
      and(
        eq(bookingRoomTransfers.organizationId, org),
        eq(bookingRoomTransfers.bookingId, id),
      ),
    );
  if (!before) return null;
  if (
    guest ||
    (allowedRooms &&
      [before.move.resourceId, before.booking.resourceId].some(
        (r) => !allowedRooms.has(r),
      ))
  )
    throw new BookingError("booking-forbidden", 403);
  return db.transaction(async (tx) => {
    await writable(tx, org);
    await tx
      .select()
      .from(bookableResources)
      .where(
        and(
          eq(bookableResources.organizationId, org),
          inArray(bookableResources.resourceId, [
            before.move.resourceId,
            before.booking.resourceId,
          ]),
        ),
      )
      .orderBy(asc(bookableResources.resourceId))
      .for("update");
    const [move] = await tx
      .select()
      .from(bookingRoomTransfers)
      .where(eq(bookingRoomTransfers.id, before.move.id))
      .for("update");
    if (!move) throw new BookingError("booking-changed");
    if (disposition === "rollback" && !move.originalBooking)
      throw new BookingError("transfer-cannot-rollback");
    // Once cancellation starts, it cannot be turned into a rollback.
    if (move.disposition === "cancel" && disposition !== "cancel")
      throw new BookingError("calendar-pending");
    await tx
      .update(bookingRoomTransfers)
      .set({ disposition })
      .where(eq(bookingRoomTransfers.id, move.id));
    const [booking] = await tx
      .update(roomBookings)
      .set({
        pendingAction: "move",
        syncState: "pending",
        syncAfter: new Date(),
        syncError: null,
        updatedAt: new Date(),
      })
      .where(eq(roomBookings.id, id))
      .returning();
    return bookingDto(booking);
  });
}
