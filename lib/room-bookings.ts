import "server-only";
import {
  effectiveBookingPolicy,
  resolveBookingPolicy,
} from "@/lib/booking-policies";
import { createHash } from "node:crypto";
import {
  bookingCalendars,
  bookingRoomTransfers,
  bookingPolicyScopes,
} from "@/db/booking-schema";
import {
  assertBookingPolicy,
  expandBookingOccurrences,
  type BookingPolicy,
} from "@/lib/booking-platform-contract";
import { and, asc, eq, gt, lt, ne, isNull, lte, or } from "drizzle-orm";
import {
  bookableResources,
  organizations,
  resources,
  roomBookings,
} from "@/db/schema";
import { db, type DatabaseTransaction } from "@/lib/db";
import { hashIdempotentPayload } from "@/lib/idempotency";
import {
  createBookingSchema,
  type BookingAction,
  type BookingInput,
} from "@/lib/room-booking-contract";

export class BookingError extends Error {
  constructor(
    public code: string,
    public status = 409,
  ) {
    super(code);
  }
}
const scope = (org: string, resourceId: string) =>
  and(
    eq(bookableResources.organizationId, org),
    eq(bookableResources.resourceId, resourceId),
  );
export const bookingDto = (row: typeof roomBookings.$inferSelect) => ({
  id: row.id,
  updatedAt: row.updatedAt.toISOString(),
  attendeeEmails: row.attendeeEmails,
  attendeeResponses: row.attendeeResponses,
  providerWritable: row.providerWritable,
  reminderMinutes: row.reminderMinutes,
  recurrence: row.recurrence,
  resourceId: row.resourceId,
  title: row.title,
  organizer: row.organizer,
  startsAt: row.startsAt.toISOString(),
  endsAt: row.endsAt.toISOString(),
  status: row.status,
  checkedInAt: row.checkedInAt?.toISOString() ?? null,
  seriesId: row.seriesId,
  source: row.source,
  syncState: row.syncState,
  syncError: row.syncError,
  pendingAction: row.pendingAction,
  attendeeCount: row.attendeeCount,
  checkInDeadline: row.checkInDeadline?.toISOString() ?? null,
});
export function validateBookingCommunication(
  emails: string[],
  reminder: number | null,
  external: boolean,
) {
  if (reminder !== null && !emails.length)
    throw new BookingError("reminder-needs-attendees", 422);
  if (
    ((emails.length && !external) || reminder !== null) &&
    (!process.env.SMTP_HOST?.trim() ||
      !process.env.NOTIFICATION_EMAIL_FROM?.trim())
  )
    throw new BookingError("booking-mail-not-configured", 422);
}
export async function writable(tx: DatabaseTransaction, org: string) {
  const [organization] = await tx
    .select({ isReadOnly: organizations.isReadOnly })
    .from(organizations)
    .where(eq(organizations.id, org))
    .for("share");
  if (!organization || organization.isReadOnly)
    throw new BookingError("read-only", 403);
}
async function lockRoom(
  tx: DatabaseTransaction,
  org: string,
  resourceId: string,
) {
  const [room] = await tx
    .select()
    .from(bookableResources)
    .where(scope(org, resourceId))
    .for("update");
  if (!room) throw new BookingError("room-not-found", 404);
  return room;
}
export async function assertAvailable(
  tx: DatabaseTransaction,
  org: string,
  resourceId: string,
  startsAt: Date,
  endsAt: Date,
  except?: string,
) {
  const [conflict] = await tx
    .select({ id: roomBookings.id })
    .from(roomBookings)
    .where(
      and(
        eq(roomBookings.organizationId, org),
        eq(roomBookings.resourceId, resourceId),
        eq(roomBookings.status, "confirmed"),
        lt(roomBookings.startsAt, endsAt),
        gt(roomBookings.endsAt, startsAt),
        except ? ne(roomBookings.id, except) : undefined,
      ),
    )
    .limit(1);
  const [held] = await tx
    .select({ id: bookingRoomTransfers.id })
    .from(bookingRoomTransfers)
    .where(
      and(
        eq(bookingRoomTransfers.organizationId, org),
        eq(bookingRoomTransfers.resourceId, resourceId),
        lt(bookingRoomTransfers.startsAt, endsAt),
        gt(bookingRoomTransfers.endsAt, startsAt),
        except ? ne(bookingRoomTransfers.bookingId, except) : undefined,
      ),
    )
    .limit(1);
  if (conflict || held) throw new BookingError("booking-conflict");
}

export async function setBookableResource(
  org: string,
  resourceId: string,
  enabled: boolean,
  settings?: {
    policy?: BookingPolicy;
    inheritPolicy?: boolean;
    building?: string;
    floor?: string;
    kind?: "room" | "desk" | "parking" | "equipment";
    capacity?: number | null;
    features?: string;
  },
) {
  return db.transaction(async (tx) => {
    await writable(tx, org);
    // The tenant FK also guards configuration against cross-organization resource IDs.
    await tx
      .insert(bookableResources)
      .values({ organizationId: org, resourceId, enabled })
      .onConflictDoNothing();
    await lockRoom(tx, org, resourceId);
    if (!enabled) {
      const [future] = await tx
        .select({ id: roomBookings.id })
        .from(roomBookings)
        .where(
          and(
            eq(roomBookings.organizationId, org),
            eq(roomBookings.resourceId, resourceId),
            eq(roomBookings.status, "confirmed"),
            gt(roomBookings.endsAt, new Date()),
          ),
        )
        .limit(1);
      const [transfer] = await tx
        .select({ id: bookingRoomTransfers.id })
        .from(bookingRoomTransfers)
        .where(
          and(
            eq(bookingRoomTransfers.organizationId, org),
            eq(bookingRoomTransfers.resourceId, resourceId),
          ),
        )
        .limit(1);
      if (future || transfer) throw new BookingError("room-has-bookings");
    }
    await tx
      .update(bookableResources)
      .set({
        enabled,
        ...settings,
        ...(settings?.policy && settings.inheritPolicy === undefined
          ? { inheritPolicy: false }
          : {}),
      })
      .where(scope(org, resourceId));
    return { resourceId, enabled };
  });
}

export async function listBookingSchedule(
  org: string,
  from: Date,
  to: Date,
  resourceId?: string,
) {
  const rooms = await db
    .select({
      resourceId: resources.id,
      name: resources.name,
      location: resources.location,
      resourceStatus: resources.status,
      enabled: bookableResources.enabled,
      policy: bookableResources.policy,
      inheritPolicy: bookableResources.inheritPolicy,
      building: bookableResources.building,
      floor: bookableResources.floor,
      kind: bookableResources.kind,
      capacity: bookableResources.capacity,
      features: bookableResources.features,
      calendarMode: bookingCalendars.mode,
      calendarError: bookingCalendars.lastError,
    })
    .from(bookableResources)
    .leftJoin(
      bookingCalendars,
      and(
        eq(bookingCalendars.organizationId, org),
        eq(bookingCalendars.resourceId, bookableResources.resourceId),
      ),
    )
    .innerJoin(
      resources,
      and(
        eq(resources.organizationId, org),
        eq(resources.id, bookableResources.resourceId),
      ),
    )
    .where(
      and(
        eq(bookableResources.organizationId, org),
        eq(bookableResources.enabled, true),
        resourceId ? eq(resources.id, resourceId) : undefined,
      ),
    )
    .orderBy(asc(resources.name))
    .limit(501);
  const bookings = await db
    .select()
    .from(roomBookings)
    .where(
      and(
        eq(roomBookings.organizationId, org),
        resourceId ? eq(roomBookings.resourceId, resourceId) : undefined,
        eq(roomBookings.status, "confirmed"),
        lt(roomBookings.startsAt, to),
        gt(roomBookings.endsAt, from),
      ),
    )
    .orderBy(asc(roomBookings.startsAt))
    .limit(5001);
  const holds = await db
    .select({ hold: bookingRoomTransfers, booking: roomBookings })
    .from(bookingRoomTransfers)
    .innerJoin(
      roomBookings,
      eq(roomBookings.id, bookingRoomTransfers.bookingId),
    )
    .where(
      and(
        eq(bookingRoomTransfers.organizationId, org),
        resourceId
          ? eq(bookingRoomTransfers.resourceId, resourceId)
          : undefined,
        lt(bookingRoomTransfers.startsAt, to),
        gt(bookingRoomTransfers.endsAt, from),
      ),
    )
    .limit(5001);
  if (rooms.length > 500 || bookings.length + holds.length > 5000)
    throw new BookingError("schedule-too-large", 422);
  const scopes = await db
    .select()
    .from(bookingPolicyScopes)
    .where(eq(bookingPolicyScopes.organizationId, org));
  return {
    rooms: rooms.map((room) => ({
      ...room,
      policy: resolveBookingPolicy(room, scopes),
    })),
    bookings: [
      ...bookings.map(bookingDto),
      ...holds.map(({ hold, booking }) => ({
        ...bookingDto(booking),
        id: hold.id,
        resourceId: hold.resourceId,
        startsAt: hold.startsAt.toISOString(),
        endsAt: hold.endsAt.toISOString(),
        transferHold: true,
      })),
    ],
    generatedAt: new Date().toISOString(),
    range: { from: from.toISOString(), to: to.toISOString() },
  };
}

export async function createRoomBooking(
  org: string,
  raw: BookingInput,
  actor: string,
  organizer: string,
  guestToken?: string,
) {
  const parsed = createBookingSchema.safeParse(raw);
  if (!parsed.success) throw new BookingError("invalid-booking", 422);
  const input = parsed.data;
  const requestHash = hashIdempotentPayload(input);
  return db.transaction(async (tx) => {
    await writable(tx, org);
    const room = await lockRoom(tx, org, input.resourceId);
    const [previous] = await tx
      .select()
      .from(roomBookings)
      .where(eq(roomBookings.id, input.id));
    if (previous) {
      if (
        previous.organizationId !== org ||
        previous.createdBy !== actor ||
        previous.requestHash !== requestHash
      )
        throw new BookingError("idempotency-conflict");
      return { booking: bookingDto(previous), replayed: true };
    }
    if (guestToken) {
      if (input.attendeeEmails?.length || input.reminderMinutes != null)
        throw new BookingError("booking-forbidden", 403);
      if (input.recurrence)
        throw new BookingError("guest-series-disabled", 403);
      const { authorizeGuest } = await import("@/lib/booking-displays");
      const display = await authorizeGuest(
        tx,
        guestToken,
        input.resourceId,
        actor,
      );
      if (display.organizationId !== org)
        throw new BookingError("room-not-found", 404);
    }
    if (!room.enabled) throw new BookingError("room-disabled", 422);
    await assertBookingResourceAvailable(tx, org, input.resourceId);
    const policy = await effectiveBookingPolicy(tx, org, room);
    const [calendar] = await tx
      .select()
      .from(bookingCalendars)
      .where(
        and(
          eq(bookingCalendars.organizationId, org),
          eq(bookingCalendars.resourceId, input.resourceId),
        ),
      );
    if (calendar?.mode === "read-only")
      throw new BookingError("calendar-read-only", 403);
    validateBookingCommunication(
      input.attendeeEmails ?? [],
      input.reminderMinutes ?? null,
      Boolean(calendar),
    );
    const occurrences = expandBookingOccurrences(input);
    if (!occurrences.length) throw new BookingError("invalid-booking", 422);
    if (
      calendar &&
      (!calendar.lastSyncedAt ||
        Date.now() - calendar.lastSyncedAt.getTime() > 300000 ||
        calendar.lastError ||
        !calendar.syncedFrom ||
        !calendar.syncedTo ||
        occurrences.some(
          (o) =>
            o.startsAt < calendar.syncedFrom! || o.endsAt > calendar.syncedTo!,
        ))
    )
      throw new BookingError("calendar-not-synced", 503);
    if (
      room.capacity &&
      Math.max(input.attendeeCount ?? 0, input.attendeeEmails?.length ?? 0) >
        room.capacity
    )
      throw new BookingError("room-capacity", 422);
    for (const occurrence of occurrences) {
      try {
        assertBookingPolicy(policy, occurrence.startsAt, occurrence.endsAt);
      } catch {
        throw new BookingError("booking-policy", 422);
      }
      await assertAvailable(
        tx,
        org,
        input.resourceId,
        occurrence.startsAt,
        occurrence.endsAt,
      );
    }
    const rows = occurrences.map((occurrence, index) => {
      const hex = createHash("sha256")
        .update(`${input.id}:${index}`)
        .digest("hex");
      const id =
        index === 0
          ? input.id
          : `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(
              13,
              16,
            )}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
      return {
        id,
        resourceId: input.resourceId,
        title: input.title,
        attendeeCount: Math.max(
          input.attendeeCount ?? 0,
          input.attendeeEmails?.length ?? 0,
        ),
        attendeeEmails: input.attendeeEmails ?? [],
        reminderMinutes: input.reminderMinutes ?? null,
        recurrence: input.recurrence ?? null,
        organizationId: org,
        ...occurrence,
        updatedAt: new Date(),
        createdBy: actor,
        organizer: organizer.slice(0, 240),
        requestHash,
        seriesId: input.recurrence ? input.id : null,
        calendarId: calendar?.id ?? null,
        syncState: calendar ? ("pending" as const) : ("local" as const),
        pendingAction: calendar ? ("create" as const) : null,
        syncAfter: calendar ? new Date() : null,
        checkInDeadline: policy.checkInGraceMinutes
          ? new Date(
              occurrence.startsAt.getTime() +
                policy.checkInGraceMinutes * 60000,
            )
          : null,
      };
    });
    const bookings = await tx.insert(roomBookings).values(rows).returning();
    return {
      booking: bookingDto(bookings[0]),
      bookings: bookings.map(bookingDto),
      replayed: false,
    };
  });
}

export async function updateRoomBooking(
  org: string,
  resourceId: string,
  id: string,
  action: BookingAction,
  guest?: { token: string; actor: string },
  allowedRooms?: Set<string>,
) {
  if (action.action === "abort-move" || action.action === "cancel") {
    const { requestBookingTransferDisposition } =
      await import("@/lib/booking-transfers");
    const result = await requestBookingTransferDisposition(
      org,
      id,
      action.action === "cancel" ? "cancel" : "rollback",
      allowedRooms,
      Boolean(guest),
    );
    if (result) return result;
    if (action.action === "abort-move")
      throw new BookingError("transfer-not-found", 404);
  }
  if (action.action === "cancel-series") {
    if (guest) throw new BookingError("booking-forbidden", 403);
    const { cancelBookingSeries } = await import("@/lib/booking-series");
    return cancelBookingSeries(org, id, action.scope, allowedRooms);
  }
  if (action.action === "edit") {
    if (guest) throw new BookingError("booking-forbidden", 403);
    const { editRoomBookings } = await import("@/lib/booking-edits");
    return editRoomBookings(org, resourceId, id, action, allowedRooms);
  }
  return db.transaction(async (tx) => {
    await writable(tx, org);
    const room = await lockRoom(tx, org, resourceId);
    const where = and(
      eq(roomBookings.organizationId, org),
      eq(roomBookings.resourceId, resourceId),
      eq(roomBookings.id, id),
    );
    const [booking] = await tx.select().from(roomBookings).where(where);
    if (!booking) throw new BookingError("booking-not-found", 404);
    if (guest) {
      const { authorizeGuest } = await import("@/lib/booking-displays");
      const display = await authorizeGuest(
        tx,
        guest.token,
        resourceId,
        guest.actor,
      );
      if (display.organizationId !== org || booking.createdBy !== guest.actor)
        throw new BookingError("booking-forbidden", 403);
    }
    const now = new Date();
    if (
      booking.source === "provider" &&
      !booking.providerWritable &&
      action.action !== "check-in"
    )
      throw new BookingError("calendar-read-only", 403);
    if (
      booking.pendingAction &&
      action.action !== "check-in" &&
      (action.action !== "cancel" || booking.pendingAction === "move")
    )
      throw new BookingError("calendar-pending");
    if (
      (action.action === "cancel" && booking.status === "cancelled") ||
      (action.action === "end" && booking.status === "ended")
    )
      return bookingDto(booking);
    if (booking.status !== "confirmed" || booking.endsAt <= now)
      throw new BookingError("booking-finished");
    const patch: Partial<typeof roomBookings.$inferInsert> = { updatedAt: now };
    if (action.action === "cancel") patch.status = "cancelled";
    else if (action.action === "extend") {
      const endsAt = new Date(action.endsAt);
      if (
        !Number.isFinite(endsAt.getTime()) ||
        endsAt < booking.endsAt ||
        endsAt.getTime() - booking.startsAt.getTime() >
          (await effectiveBookingPolicy(tx, org, room)).maxDurationMinutes *
            60000
      )
        throw new BookingError("invalid-booking-time", 422);
      await assertAvailable(tx, org, resourceId, booking.startsAt, endsAt, id);
      patch.endsAt = endsAt;
    } else {
      if (booking.startsAt > now) throw new BookingError("booking-not-started");
      if (action.action === "check-in")
        patch.checkedInAt = booking.checkedInAt ?? now;
      else {
        patch.status = "ended";
        patch.endsAt = new Date(
          Math.max(now.getTime(), booking.startsAt.getTime() + 1),
        );
      }
    }
    if (booking.calendarId && action.action !== "check-in") {
      patch.remoteWriteApplied = false;
      patch.pendingAction = action.action;
      patch.syncState = "pending";
      patch.syncAfter = now;
      patch.syncAttempts = 0;
      patch.syncError = null;
      if (action.action === "end") {
        patch.pendingEndsAt = patch.endsAt;
        delete patch.endsAt;
      }
      delete patch.status;
    }
    const [updated] = await tx
      .update(roomBookings)
      .set(patch)
      .where(where)
      .returning();
    return bookingDto(updated);
  });
}

// External no-show release requires explicit opt-in and provider write permission.
export async function releaseNoShowBookings(org: string, now = new Date()) {
  return db.transaction(async (tx) => {
    await writable(tx, org);
    const rooms = await tx
      .select()
      .from(bookableResources)
      .where(eq(bookableResources.organizationId, org))
      .orderBy(asc(bookableResources.resourceId))
      .for("update");
    if (!rooms.length) return 0;
    const due = await tx
      .select()
      .from(roomBookings)
      .where(
        and(
          eq(roomBookings.organizationId, org),
          or(
            eq(roomBookings.source, "local"),
            eq(roomBookings.providerWritable, true),
          ),
          eq(roomBookings.status, "confirmed"),
          isNull(roomBookings.checkedInAt),
          isNull(roomBookings.pendingAction),
          isNull(roomBookings.releasedAt),
          lte(roomBookings.checkInDeadline, now),
          gt(roomBookings.endsAt, now),
        ),
      );
    let released = 0;
    for (const booking of due) {
      const room = rooms.find((r) => r.resourceId === booking.resourceId)!;
      const policy = await effectiveBookingPolicy(tx, org, room);
      if (
        !policy.checkInGraceMinutes ||
        booking.startsAt.getTime() + policy.checkInGraceMinutes * 60000 >
          now.getTime() ||
        (booking.source === "provider" && !policy.externalCheckIn)
      )
        continue;
      if (booking.calendarId) {
        const [calendar] = await tx
          .select()
          .from(bookingCalendars)
          .where(
            and(
              eq(bookingCalendars.organizationId, org),
              eq(bookingCalendars.id, booking.calendarId),
            ),
          );
        if (
          !calendar?.lastSyncedAt ||
          calendar.lastError ||
          now.getTime() - calendar.lastSyncedAt.getTime() > 60000
        )
          continue;
      }
      released++;
      await tx
        .update(roomBookings)
        .set({
          releasedAt: now,
          updatedAt: now,
          ...(booking.calendarId
            ? {
                pendingAction: "cancel" as const,
                syncState: "pending" as const,
                syncAfter: now,
                syncAttempts: 0,
              }
            : { status: "cancelled" as const }),
        })
        .where(eq(roomBookings.id, booking.id));
    }
    return released;
  });
}

export async function assertBookingResourceAvailable(
  tx: DatabaseTransaction,
  org: string,
  id: string,
) {
  const [resource] = await tx
    .select({ status: resources.status })
    .from(resources)
    .where(and(eq(resources.organizationId, org), eq(resources.id, id)));
  if (!resource || resource.status !== "available")
    throw new BookingError("resource-unavailable", 422);
}
