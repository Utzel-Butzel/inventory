import "server-only";
import { effectiveBookingPolicy } from "@/lib/booking-policies";
import { randomUUID } from "node:crypto";
import { and, asc, eq, gt, gte, inArray, notInArray, lt } from "drizzle-orm";
import {
  bookingCalendars,
  bookingCommands,
  bookingRoomTransfers,
} from "@/db/booking-schema";
import { bookableResources, roomBookings, resources } from "@/db/schema";
import { db } from "@/lib/db";
import {
  BookingError,
  assertBookingResourceAvailable,
  bookingDto,
  writable,
  validateBookingCommunication,
} from "@/lib/room-bookings";
import {
  moveSeriesOccurrence,
  assertBookingPolicy,
  expandBookingOccurrences,
  type BookingEditValues,
} from "@/lib/booking-platform-contract";
import type { BookingAction } from "@/lib/room-booking-contract";
import { hashIdempotentPayload } from "@/lib/idempotency";
import { refreshBookingCalendars } from "@/lib/booking-calendar-sync";
type Edit = Extract<BookingAction, { action: "edit" }>;
type Row = typeof roomBookings.$inferSelect;
const selector = (org: string, anchor: Row, input: Edit) =>
  and(
    eq(roomBookings.organizationId, org),
    input.scope === "series" && anchor.seriesId
      ? and(
          eq(roomBookings.seriesId, anchor.seriesId),
          gte(roomBookings.startsAt, anchor.startsAt),
          gt(roomBookings.startsAt, new Date()),
          eq(roomBookings.status, "confirmed"),
        )
      : eq(roomBookings.id, anchor.id),
  );
function proposals(rows: Row[], anchor: Row, input: Edit) {
  const dates =
    input.recurrence !== undefined
      ? expandBookingOccurrences({
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          recurrence: input.recurrence ?? undefined,
        })
      : rows.map((row) => {
          const start =
            input.scope === "series"
              ? moveSeriesOccurrence(
                  row.startsAt.toISOString(),
                  anchor.startsAt.toISOString(),
                  input.startsAt,
                  row.recurrence?.timeZone ?? "Europe/Berlin",
                  row.recurrence,
                )
              : input.startsAt;
          return {
            startsAt: new Date(start),
            endsAt: new Date(
              Date.parse(start) +
                Date.parse(input.endsAt) -
                Date.parse(input.startsAt),
            ),
          };
        });
  return dates.map((date, index) => ({
    row: rows[index],
    resourceId:
      input.targetResourceId ?? rows[index]?.resourceId ?? anchor.resourceId,
    values: {
      title: input.title,
      startsAt: date.startsAt.toISOString(),
      endsAt: date.endsAt.toISOString(),
      attendeeEmails: input.attendeeEmails,
      attendeeCount: Math.max(input.attendeeCount, input.attendeeEmails.length),
      reminderMinutes: input.reminderMinutes,
    } satisfies BookingEditValues,
  }));
}
export async function editRoomBookings(
  org: string,
  resourceId: string,
  id: string,
  input: Edit,
  allowedRooms?: Set<string>,
) {
  const requestHash = hashIdempotentPayload({ org, id, input });
  const replay = async () => {
    const [entry] = await db
      .select()
      .from(bookingCommands)
      .where(eq(bookingCommands.id, input.commandId));
    if (entry) {
      if (entry.organizationId !== org || entry.requestHash !== requestHash)
        throw new BookingError("idempotency-conflict");
      return entry.result as ReturnType<typeof bookingDto>;
    }
  };
  const previous = await replay();
  if (previous) return previous;
  const [initial] = await db
    .select()
    .from(roomBookings)
    .where(
      and(
        eq(roomBookings.organizationId, org),
        eq(roomBookings.resourceId, resourceId),
        eq(roomBookings.id, id),
      ),
    );
  if (!initial) throw new BookingError("booking-not-found", 404);
  if (input.recurrence !== undefined && input.scope !== "series")
    throw new BookingError("series-rule-scope", 422);
  const before = await db
    .select()
    .from(roomBookings)
    .where(selector(org, initial, input))
    .orderBy(asc(roomBookings.startsAt));
  const roomIds = [
    ...new Set([
      resourceId,
      ...before.map((b) => b.resourceId),
      ...(input.targetResourceId ? [input.targetResourceId] : []),
    ]),
  ].sort();
  if (allowedRooms && roomIds.some((id) => !allowedRooms.has(id)))
    throw new BookingError("booking-forbidden", 403);
  const preview = proposals(before, initial, input);
  if (!preview.length) throw new BookingError("invalid-booking", 422);
  await refreshBookingCalendars(
    org,
    new Date(Math.min(...preview.map((v) => Date.parse(v.values.startsAt)))),
    new Date(Math.max(...preview.map((v) => Date.parse(v.values.endsAt)))),
    roomIds,
  );
  return db.transaction(async (tx) => {
    await writable(tx, org);
    const rooms = await tx
      .select()
      .from(bookableResources)
      .where(
        and(
          eq(bookableResources.organizationId, org),
          inArray(bookableResources.resourceId, roomIds),
        ),
      )
      .orderBy(asc(bookableResources.resourceId))
      .for("update");
    const [command] = await tx
      .select()
      .from(bookingCommands)
      .where(eq(bookingCommands.id, input.commandId));
    if (command) {
      if (command.organizationId !== org || command.requestHash !== requestHash)
        throw new BookingError("idempotency-conflict");
      return command.result as ReturnType<typeof bookingDto>;
    }
    const [anchor] = await tx
      .select()
      .from(roomBookings)
      .where(
        and(eq(roomBookings.organizationId, org), eq(roomBookings.id, id)),
      );
    if (
      !anchor ||
      anchor.resourceId !== resourceId ||
      anchor.updatedAt.getTime() !== Date.parse(input.expectedUpdatedAt)
    )
      throw new BookingError("booking-changed");
    if (anchor.status !== "confirmed" || anchor.endsAt <= new Date())
      throw new BookingError("booking-finished");
    if (input.scope === "series" && anchor.startsAt <= new Date())
      throw new BookingError("series-future-only", 422);
    const targets = await tx
      .select()
      .from(roomBookings)
      .where(selector(org, anchor, input))
      .orderBy(asc(roomBookings.startsAt));
    if (targets.some((row) => !roomIds.includes(row.resourceId)))
      throw new BookingError("booking-changed");
    for (const row of targets) {
      if (row.pendingAction) throw new BookingError("calendar-pending");
      if (row.source === "provider" && !row.providerWritable)
        throw new BookingError("calendar-read-only", 403);
    }
    const plan = proposals(targets, anchor, input),
      ids = targets.map((r) => r.id);
    const calendars = await tx
      .select()
      .from(bookingCalendars)
      .where(
        and(
          eq(bookingCalendars.organizationId, org),
          inArray(bookingCalendars.resourceId, roomIds),
        ),
      );
    for (const p of plan) {
      const room = rooms.find((r) => r.resourceId === p.resourceId);
      if (!room?.enabled) throw new BookingError("room-disabled", 422);
      await assertBookingResourceAvailable(tx, org, p.resourceId);
      const calendar = calendars.find((c) => c.resourceId === p.resourceId);
      if (calendar?.mode === "read-only")
        throw new BookingError("calendar-read-only", 403);
      const { values } = p,
        start = new Date(values.startsAt),
        end = new Date(values.endsAt),
        policy = await effectiveBookingPolicy(tx, org, room);
      if (
        calendar &&
        (!calendar.lastSyncedAt ||
          calendar.lastError ||
          Date.now() - calendar.lastSyncedAt.getTime() > 300000 ||
          !calendar.syncedFrom ||
          !calendar.syncedTo ||
          start < calendar.syncedFrom ||
          end > calendar.syncedTo)
      )
        throw new BookingError("calendar-not-synced", 503);
      if (
        p.row?.startsAt.getTime() === start.getTime() &&
        start <= new Date()
      ) {
        if (
          end <= new Date() ||
          end <= start ||
          end.getTime() - start.getTime() > policy.maxDurationMinutes * 60000
        )
          throw new BookingError("booking-policy", 422);
      } else {
        try {
          assertBookingPolicy(policy, start, end);
        } catch {
          throw new BookingError("booking-policy", 422);
        }
      }
      validateBookingCommunication(
        values.attendeeEmails,
        values.reminderMinutes,
        Boolean(calendar),
      );
      if (room.capacity && values.attendeeCount > room.capacity)
        throw new BookingError("room-capacity", 422);
      const [conflict] = await tx
        .select({ id: roomBookings.id })
        .from(roomBookings)
        .where(
          and(
            eq(roomBookings.organizationId, org),
            eq(roomBookings.resourceId, p.resourceId),
            eq(roomBookings.status, "confirmed"),
            notInArray(roomBookings.id, ids),
            lt(roomBookings.startsAt, end),
            gt(roomBookings.endsAt, start),
          ),
        )
        .limit(1);
      const [held] = await tx
        .select({ id: bookingRoomTransfers.id })
        .from(bookingRoomTransfers)
        .where(
          and(
            eq(bookingRoomTransfers.organizationId, org),
            eq(bookingRoomTransfers.resourceId, p.resourceId),
            lt(bookingRoomTransfers.startsAt, end),
            gt(bookingRoomTransfers.endsAt, start),
          ),
        )
        .limit(1);
      if (conflict || held) throw new BookingError("booking-conflict");
    }
    for (let i = 0; i < plan.length; i++)
      for (let j = i + 1; j < plan.length; j++)
        if (
          plan[i].resourceId === plan[j].resourceId &&
          Date.parse(plan[i].values.startsAt) <
            Date.parse(plan[j].values.endsAt) &&
          Date.parse(plan[j].values.startsAt) <
            Date.parse(plan[i].values.endsAt)
        )
          throw new BookingError("booking-conflict");
    const seriesId =
      input.scope === "series"
        ? input.recurrence === null
          ? null
          : (anchor.seriesId ?? anchor.id)
        : anchor.seriesId;
    for (const [index, p] of plan.entries()) {
      const { row, values } = p,
        calendar = calendars.find((c) => c.resourceId === p.resourceId),
        room = rooms.find((r) => r.resourceId === p.resourceId)!,
        policy = await effectiveBookingPolicy(tx, org, room),
        now = new Date();
      const start = new Date(values.startsAt),
        end = new Date(values.endsAt);
      const shared = {
        ...values,
        resourceId: p.resourceId,
        startsAt: start,
        endsAt: end,
        recurrence:
          input.recurrence !== undefined
            ? input.recurrence
            : (row?.recurrence ?? anchor.recurrence),
        seriesId,
        checkedInAt:
          row?.resourceId === p.resourceId &&
          row.startsAt.getTime() === start.getTime()
            ? row.checkedInAt
            : null,
        checkInDeadline: policy.checkInGraceMinutes
          ? new Date(start.getTime() + policy.checkInGraceMinutes * 60000)
          : null,
        updatedAt: now,
      };
      if (!row) {
        await tx.insert(roomBookings).values({
          ...shared,
          id: randomUUID(),
          organizationId: org,
          createdBy: anchor.createdBy,
          organizer: anchor.organizer,
          requestHash: hashIdempotentPayload({
            commandId: input.commandId,
            index,
          }),
          calendarId: calendar?.id ?? null,
          pendingAction: calendar ? "create" : null,
          syncState: calendar ? "pending" : "local",
          syncAfter: calendar ? now : null,
        });
        continue;
      }
      if (row.resourceId !== p.resourceId && (row.calendarId || calendar)) {
        const [oldRoom] = !row.calendarId
          ? await tx
              .select({ name: resources.name })
              .from(resources)
              .where(
                and(
                  eq(resources.organizationId, org),
                  eq(resources.id, row.resourceId),
                ),
              )
          : [];
        await tx.insert(bookingRoomTransfers).values({
          organizationId: org,
          bookingId: row.id,
          resourceId: row.resourceId,
          startsAt: row.startsAt,
          endsAt: row.endsAt,
          oldCalendarId: row.calendarId,
          oldRemoteId: row.remoteId,
          oldRemoteUid: row.remoteUid,
          originalBooking: bookingDto(row),
          oldLocalInvitation: !row.calendarId
            ? {
                recipients: row.attendeeEmails,
                payload: {
                  id: row.id,
                  title: row.title,
                  startsAt: row.startsAt.toISOString(),
                  endsAt: row.endsAt.toISOString(),
                  organizer: row.organizer,
                  room: oldRoom?.name ?? "",
                  revision: row.mailRevision,
                },
              }
            : null,
        });
        await tx
          .update(roomBookings)
          .set({
            ...shared,
            calendarId: calendar?.id ?? null,
            remoteId: null,
            remoteUid: null,
            source: "local",
            providerWritable: false,
            pendingAction: "move",
            pendingEdit: null,
            remoteWriteApplied: false,
            syncState: "pending",
            syncAfter: now,
            syncError: null,
            syncAttempts: 0,
          })
          .where(eq(roomBookings.id, row.id));
      } else if (row.calendarId) {
        await tx
          .update(roomBookings)
          .set({
            recurrence: shared.recurrence,
            seriesId,
            pendingAction: "edit",
            pendingEdit: values,
            remoteWriteApplied: false,
            startsAt: new Date(
              Math.min(row.startsAt.getTime(), start.getTime()),
            ),
            endsAt: new Date(Math.max(row.endsAt.getTime(), end.getTime())),
            syncState: "pending",
            syncAfter: now,
            syncAttempts: 0,
            syncError: null,
            updatedAt: now,
          })
          .where(eq(roomBookings.id, row.id));
      } else
        await tx
          .update(roomBookings)
          .set(shared)
          .where(eq(roomBookings.id, row.id));
    }
    for (const row of targets.slice(plan.length))
      await tx
        .update(roomBookings)
        .set(
          row.calendarId
            ? {
                pendingAction: "cancel",
                syncState: "pending",
                syncAfter: new Date(),
                syncError: null,
                syncAttempts: 0,
                updatedAt: new Date(),
              }
            : { status: "cancelled", updatedAt: new Date() },
        )
        .where(eq(roomBookings.id, row.id));
    const [result] = await tx
      .select()
      .from(roomBookings)
      .where(eq(roomBookings.id, id));
    const dto = bookingDto(result);
    await tx.insert(bookingCommands).values({
      id: input.commandId,
      organizationId: org,
      requestHash,
      result: dto,
    });
    return dto;
  });
}
