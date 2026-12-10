import "server-only";
import {
  randomBytes,
  randomUUID,
  createHash,
  timingSafeEqual,
} from "node:crypto";
import { eq } from "drizzle-orm";
import { bookingCalendars, bookingCalendarWatches } from "@/db/booking-schema";
import { db } from "@/lib/db";
import { bookingBaseUrl } from "@/lib/booking-displays";
import {
  calendarCredentials,
  calendarErrorCode,
} from "@/lib/booking-calendar-sync";
import { calendarProviderRequest } from "@/lib/booking-calendar-provider";
import {
  microsoftRoomPushConfigured,
  microsoftRoomPushCredentials,
} from "@/lib/booking-microsoft-push";
import { z } from "zod";
export const equalBookingSecret = (a: string, b: string) =>
  timingSafeEqual(
    createHash("sha256").update(a).digest(),
    createHash("sha256").update(b).digest(),
  );
export async function renewBookingCalendarWatch(
  org: string,
  calendar: typeof bookingCalendars.$inferSelect,
) {
  const base = bookingBaseUrl();
  if (!base.startsWith("https://")) return;
  const [existing] = await db
    .select()
    .from(bookingCalendarWatches)
    .where(eq(bookingCalendarWatches.calendarId, calendar.id));
  if (existing && existing.expiresAt.getTime() > Date.now() + 3600000) return;
  const { connection, credentials } = await calendarCredentials(
    org,
    calendar.connectionId,
  );
  if (connection.provider === "ical") return;
  if (
    connection.provider === "microsoft" &&
    calendar.mode !== "direct" &&
    !microsoftRoomPushConfigured(org)
  )
    return;
  const renewingMicrosoft =
    connection.provider === "microsoft" && Boolean(existing?.remoteId);
  const id = renewingMicrosoft ? existing!.id : randomUUID(),
    secret = renewingMicrosoft
      ? existing!.secret
      : randomBytes(32).toString("hex"),
    expiresAt = new Date(Date.now() + 2 * 86400000);
  await db
    .insert(bookingCalendarWatches)
    .values({
      id,
      calendarId: calendar.id,
      provider: connection.provider,
      secret,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: bookingCalendarWatches.calendarId,
      set: {
        id,
        secret,
        remoteId: renewingMicrosoft ? existing!.remoteId : null,
        resourceId: renewingMicrosoft ? existing!.resourceId : null,
        expiresAt,
        lastError: null,
      },
    });
  try {
    const watchCredentials =
      connection.provider === "microsoft" && calendar.mode === "room"
        ? await microsoftRoomPushCredentials(org)
        : credentials;
    const callback = `${base}/api/bookings/calendar-hooks/${id}`;
    // Graph rejects duplicate subscriptions for the same resource/changeType.
    // Renew the existing subscription, keeping its callback capability stable.
    const renewed = renewingMicrosoft
      ? await calendarProviderRequest(
          watchCredentials,
          `https://graph.microsoft.com/v1.0/subscriptions/${encodeURIComponent(existing!.remoteId!)}`,
          "PATCH",
          { expirationDateTime: expiresAt.toISOString() },
          true,
        )
      : null;
    const result =
      renewed ??
      (connection.provider === "google"
        ? await calendarProviderRequest(
            watchCredentials,
            `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(
              calendar.remoteId,
            )}/events/watch`,
            "POST",
            {
              id,
              type: "web_hook",
              address: callback,
              token: secret,
              expiration: String(expiresAt.getTime()),
            },
          )
        : await calendarProviderRequest(
            watchCredentials,
            "https://graph.microsoft.com/v1.0/subscriptions",
            "POST",
            {
              changeType: "created,updated,deleted",
              notificationUrl: callback,
              lifecycleNotificationUrl: callback,
              resource:
                calendar.mode === "room"
                  ? `users/${encodeURIComponent(calendar.remoteId)}/events`
                  : "me/events",
              expirationDateTime: expiresAt.toISOString(),
              clientState: secret,
            },
          ));
    const watch = z
      .object({
        id: z.string(),
        resourceId: z.string().optional(),
        expiration: z.string().optional(),
        expirationDateTime: z.string().optional(),
      })
      .parse(result);
    await db
      .update(bookingCalendarWatches)
      .set({
        remoteId: watch.id,
        resourceId: watch.resourceId ?? null,
        expiresAt: new Date(
          watch.expiration
            ? Number(watch.expiration)
            : (watch.expirationDateTime ?? expiresAt.toISOString()),
        ),
      })
      .where(eq(bookingCalendarWatches.id, id));
    if (existing?.remoteId && !renewed && existing.remoteId !== watch.id) {
      try {
        if (connection.provider === "google")
          await calendarProviderRequest(
            watchCredentials,
            "https://www.googleapis.com/calendar/v3/channels/stop",
            "POST",
            { id: existing.remoteId, resourceId: existing.resourceId },
          );
        else
          await calendarProviderRequest(
            watchCredentials,
            `https://graph.microsoft.com/v1.0/subscriptions/${encodeURIComponent(
              existing.remoteId,
            )}`,
            "DELETE",
            undefined,
            true,
          );
      } catch {
        /* The old subscription expires independently. */
      }
    }
  } catch (e) {
    await db
      .update(bookingCalendarWatches)
      .set({
        lastError: calendarErrorCode(e),
        expiresAt: new Date(Date.now() + 2 * 3600000),
      })
      .where(eq(bookingCalendarWatches.id, id));
  }
}
export async function receiveCalendarHook(id: string, request: Request) {
  const [watch] = await db
    .select()
    .from(bookingCalendarWatches)
    .where(eq(bookingCalendarWatches.id, id));
  if (!watch || watch.expiresAt <= new Date()) return false;
  if (watch.provider === "google") {
    if (
      request.headers.get("x-goog-channel-id") !== watch.id ||
      !equalBookingSecret(
        request.headers.get("x-goog-channel-token") ?? "",
        watch.secret,
      ) ||
      (watch.resourceId &&
        request.headers.get("x-goog-resource-id") !== watch.resourceId)
    )
      return false;
  } else {
    const body = z
      .object({
        value: z
          .array(
            z.object({
              subscriptionId: z.string(),
              clientState: z.string(),
              lifecycleEvent: z.string().optional(),
            }),
          )
          .min(1)
          .max(100),
      })
      .parse(await request.json());
    if (
      body.value.some(
        (n) =>
          !equalBookingSecret(n.clientState, watch.secret) ||
          (watch.remoteId && n.subscriptionId !== watch.remoteId),
      )
    )
      return false;
    if (body.value.some((n) => n.lifecycleEvent))
      await db
        .update(bookingCalendarWatches)
        .set({ expiresAt: new Date() })
        .where(eq(bookingCalendarWatches.id, id));
  }
  await db
    .update(bookingCalendars)
    .set({ lastSyncedAt: null })
    .where(eq(bookingCalendars.id, watch.calendarId));
  return true;
}
