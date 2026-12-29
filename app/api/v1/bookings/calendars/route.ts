import { microsoftRoomPushConfigured } from "@/lib/booking-microsoft-push";
import { and, eq, gt, inArray, isNull, isNotNull, or } from "drizzle-orm";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  bookingConnections,
  bookingCalendars,
  bookingCalendarWatches,
  bookingRoomTransfers,
} from "@/db/booking-schema";
import {
  resources,
  bookableResources,
  roomBookings,
  inventoryTypeDefinitions,
} from "@/db/schema";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/api-auth";
import { BookingError, writable } from "@/lib/room-bookings";
import { bookingFailure } from "@/lib/room-booking-response";
import {
  calendarProviderConfigured,
  discoverRemoteCalendars,
  fetchCalendarFeed,
  parseCalendarFeed,
} from "@/lib/booking-calendar-provider";
import {
  calendarCredentials,
  encryptCalendarCredentials,
  syncBookingCalendar,
  deliverBookingChanges,
} from "@/lib/booking-calendar-sync";
export async function GET(request: Request) {
  const auth = await requirePermission(request, "webhooks.manage");
  if (auth.response) return auth.response;
  try {
    const id = new URL(request.url).searchParams.get("discover");
    if (id) {
      const connectionId = z.string().uuid().parse(id);
      const { connection, credentials } = await calendarCredentials(
        auth.identity.organizationId,
        connectionId,
      );
      return Response.json(
        {
          calendars: await discoverRemoteCalendars(
            connection.provider,
            credentials,
            connection.workspace,
          ),
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    }
    const connections = await db
      .select({
        id: bookingConnections.id,
        name: bookingConnections.name,
        provider: bookingConnections.provider,
        workspace: bookingConnections.workspace,
      })
      .from(bookingConnections)
      .where(
        eq(bookingConnections.organizationId, auth.identity.organizationId),
      );
    const calendars = await db
      .select()
      .from(bookingCalendars)
      .where(eq(bookingCalendars.organizationId, auth.identity.organizationId));
    return Response.json(
      {
        connections,
        calendars: await Promise.all(
          calendars.map(async (calendar) => {
            const [watch] = await db
              .select({
                remoteId: bookingCalendarWatches.remoteId,
                expiresAt: bookingCalendarWatches.expiresAt,
                lastError: bookingCalendarWatches.lastError,
              })
              .from(bookingCalendarWatches)
              .where(eq(bookingCalendarWatches.calendarId, calendar.id));
            return {
              ...calendar,
              push: {
                active: Boolean(
                  watch?.remoteId &&
                  watch.expiresAt > new Date() &&
                  !watch.lastError,
                ),
                error: watch?.lastError ?? null,
              },
            };
          }),
        ),
        configured: {
          microsoftRoomPush: microsoftRoomPushConfigured(
            auth.identity.organizationId,
          ),
          google: calendarProviderConfigured("google"),
          microsoft: calendarProviderConfigured("microsoft"),
          ical: Boolean(process.env.BOOKING_ENCRYPTION_KEY),
        },
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return bookingFailure(e);
  }
}
const inputSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("ical"),
      name: z.string().trim().min(1).max(160),
      url: z.string().url().max(4096),
    })
    .strict(),
  z
    .object({
      action: z.literal("import"),
      connectionId: z.string().uuid(),
      remoteIds: z.array(z.string().min(1).max(1024)).min(1).max(50),
      resourceId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({ action: z.literal("sync"), calendarId: z.string().uuid() })
    .strict(),
  z
    .object({
      action: z.literal("disconnect"),
      connectionId: z.string().uuid(),
    })
    .strict(),
]);
export async function POST(request: Request) {
  const auth = await requirePermission(request, "webhooks.manage");
  if (auth.response) return auth.response;
  const parsed = inputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return Response.json({ error: "invalid-calendar" }, { status: 422 });
  const input = parsed.data,
    org = auth.identity.organizationId;
  try {
    if (input.action === "ical") {
      const from = new Date();
      await parseCalendarFeed(
        await fetchCalendarFeed(input.url),
        from,
        new Date(from.getTime() + 86400000),
      );
      const connection = await db.transaction(async (tx) => {
        await writable(tx, org);
        return (
          await tx
            .insert(bookingConnections)
            .values({
              organizationId: org,
              name: input.name,
              provider: "ical",
              encryptedCredentials: encryptCalendarCredentials({
                url: input.url,
              }),
            })
            .returning({ id: bookingConnections.id })
        )[0];
      });
      return Response.json(connection);
    }
    if (input.action === "sync") {
      await deliverBookingChanges(org);
      const from = new Date();
      await syncBookingCalendar(
        org,
        input.calendarId,
        from,
        new Date(from.getTime() + 31 * 86400000),
        true,
      );
      return Response.json({ ok: true });
    }
    if (input.action === "disconnect") {
      await db.transaction(async (tx) => {
        await writable(tx, org);
        const maps = await tx
          .select()
          .from(bookingCalendars)
          .where(
            and(
              eq(bookingCalendars.organizationId, org),
              eq(bookingCalendars.connectionId, input.connectionId),
            ),
          );
        if (maps.length) {
          const ids = maps.map((m) => m.id);
          for (const map of [...maps].sort((a, b) =>
            a.resourceId.localeCompare(b.resourceId),
          ))
            await tx
              .select()
              .from(bookableResources)
              .where(
                and(
                  eq(bookableResources.organizationId, org),
                  eq(bookableResources.resourceId, map.resourceId),
                ),
              )
              .for("update");
          const [future] = await tx
            .select({ id: roomBookings.id })
            .from(roomBookings)
            .where(
              and(
                eq(roomBookings.organizationId, org),
                inArray(roomBookings.calendarId, ids),
                or(
                  isNotNull(roomBookings.pendingAction),
                  and(
                    eq(roomBookings.source, "local"),
                    eq(roomBookings.status, "confirmed"),
                    gt(roomBookings.endsAt, new Date()),
                  ),
                ),
              ),
            )
            .limit(1);
          const [transfer] = await tx
            .select({ id: bookingRoomTransfers.id })
            .from(bookingRoomTransfers)
            .where(
              and(
                eq(bookingRoomTransfers.organizationId, org),
                inArray(bookingRoomTransfers.oldCalendarId, ids),
              ),
            )
            .limit(1);
          if (future || transfer)
            throw new BookingError("calendar-has-bookings");
          await tx
            .delete(roomBookings)
            .where(
              and(
                eq(roomBookings.organizationId, org),
                inArray(roomBookings.calendarId, ids),
                eq(roomBookings.source, "provider"),
              ),
            );
          await tx
            .update(roomBookings)
            .set({
              calendarId: null,
              remoteId: null,
              remoteUid: null,
              syncState: "local",
              pendingAction: null,
              syncAfter: null,
              syncError: null,
            })
            .where(
              and(
                eq(roomBookings.organizationId, org),
                inArray(roomBookings.calendarId, ids),
              ),
            );
          await tx
            .delete(bookingCalendars)
            .where(
              and(
                eq(bookingCalendars.organizationId, org),
                eq(bookingCalendars.connectionId, input.connectionId),
              ),
            );
        }
        await tx
          .delete(bookingConnections)
          .where(
            and(
              eq(bookingConnections.organizationId, org),
              eq(bookingConnections.id, input.connectionId),
            ),
          );
      });
      return Response.json({ ok: true });
    }
    const permission = await requirePermission(
      request,
      input.resourceId ? "inventory.update" : "inventory.create",
    );
    if (permission.response) return permission.response;
    if (input.resourceId && input.remoteIds.length !== 1)
      throw new BookingError("invalid-calendar", 422);
    const { connection, credentials } = await calendarCredentials(
      org,
      input.connectionId,
    );
    const available = await discoverRemoteCalendars(
      connection.provider,
      credentials,
      connection.workspace,
    );
    const selected = available.filter((c) => input.remoteIds.includes(c.id));
    if (selected.length !== new Set(input.remoteIds).size)
      throw new BookingError("calendar-not-found", 404);
    const imported = await db.transaction(async (tx) => {
      await writable(tx, org);
      await tx
        .select()
        .from(bookingConnections)
        .where(
          and(
            eq(bookingConnections.organizationId, org),
            eq(bookingConnections.id, connection.id),
          ),
        )
        .for("update");
      const result: string[] = [];
      for (const remote of selected) {
        const [existing] = await tx
          .select()
          .from(bookingCalendars)
          .where(
            and(
              eq(bookingCalendars.organizationId, org),
              eq(bookingCalendars.connectionId, connection.id),
              eq(bookingCalendars.remoteId, remote.id),
            ),
          );
        if (existing) {
          result.push(existing.id);
          continue;
        }
        const resourceId = input.resourceId ?? randomUUID();
        if (input.resourceId) {
          const [room] = await tx
            .select()
            .from(bookableResources)
            .where(
              and(
                eq(bookableResources.organizationId, org),
                eq(bookableResources.resourceId, resourceId),
              ),
            )
            .for("update");
          if (!room) throw new BookingError("room-not-found", 404);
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
          if (future) throw new BookingError("room-has-bookings");
        } else {
          const [type] = await tx
            .select()
            .from(inventoryTypeDefinitions)
            .where(
              and(
                eq(inventoryTypeDefinitions.organizationId, org),
                eq(inventoryTypeDefinitions.key, "place"),
                isNull(inventoryTypeDefinitions.archivedAt),
              ),
            );
          if (!type) throw new BookingError("room-type-unavailable", 422);
          await tx.insert(resources).values({
            id: resourceId,
            organizationId: org,
            name: remote.name.slice(0, 240),
            type: "place",
            location: remote.location.slice(0, 240),
            description: remote.features,
            createdBy: auth.identity.subject,
          });
          await tx.insert(bookableResources).values({
            organizationId: org,
            resourceId,
            enabled: true,
            capacity: remote.capacity,
            features: remote.features.slice(0, 1000),
          });
        }
        const [calendar] = await tx
          .insert(bookingCalendars)
          .values({
            organizationId: org,
            resourceId,
            connectionId: connection.id,
            remoteId: remote.id,
            mode: remote.mode,
            timeZone: remote.timeZone,
          })
          .returning();
        result.push(calendar.id);
      }
      return result;
    });
    const failures: string[] = [];
    for (const id of imported) {
      try {
        const from = new Date();
        await syncBookingCalendar(
          org,
          id,
          from,
          new Date(from.getTime() + 31 * 86400000),
          true,
        );
      } catch {
        failures.push(id);
      }
    }
    return Response.json({ imported, failures });
  } catch (e) {
    return bookingFailure(e);
  }
}
