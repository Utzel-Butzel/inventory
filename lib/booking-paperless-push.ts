import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";
import {
  bookingPaperConnections,
  bookingPaperEvents,
  bookingPushPairings,
  bookingDisplays,
} from "@/db/booking-schema";
import { db } from "@/lib/db";
import { encryptSecret, decryptSecret } from "@/lib/secret-encryption";
import { writable, BookingError } from "@/lib/room-bookings";
import { equalBookingSecret } from "@/lib/booking-calendar-push";
import { displaySchedule } from "@/lib/booking-displays";
import { signBookingToken } from "@/lib/booking-tokens";
import { displayOptionsSchema } from "@/lib/booking-platform-contract";
import { boundedCalendarText } from "@/lib/booking-calendar-provider";
const base = "https://api.paperlesspaper.de/v1/integration-papers";
class PaperPushError extends Error {
  constructor(public retryMs: number) {
    super("paper-push-failed");
  }
}
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
async function paperApi(
  path: string,
  method: string,
  body?: unknown,
  token?: string,
) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
    redirect: "error",
    cache: "no-store",
  });
  if (response.status === 429) {
    const retry = response.headers.get("retry-after") ?? "60";
    const delay = /^\d+$/.test(retry)
      ? Number(retry) * 1000
      : Date.parse(retry) - Date.now();
    throw new PaperPushError(
      Number.isFinite(delay) ? Math.max(1000, delay) : 60000,
    );
  }
  if (!response.ok)
    throw new BookingError(
      response.status === 429 ? "paper-rate-limited" : "paper-push-failed",
      502,
    );
  const text = await boundedCalendarText(response);
  return text ? JSON.parse(text) : null;
}
export async function createPaperPairing(org: string, displayId: string) {
  const pairCode = randomBytes(32).toString("hex");
  return db.transaction(async (tx) => {
    await writable(tx, org);
    const [display] = await tx
      .select()
      .from(bookingDisplays)
      .where(
        and(
          eq(bookingDisplays.organizationId, org),
          eq(bookingDisplays.id, displayId),
        ),
      );
    if (!display) throw new BookingError("display-not-found", 404);
    await tx.insert(bookingPushPairings).values({
      hash: hash(pairCode),
      organizationId: org,
      displayId,
      expiresAt: new Date(Date.now() + 600000),
    });
    return { pairCode };
  });
}
export async function connectPaper(pairCode: string, grant: string) {
  return db.transaction(async (tx) => {
    const [pair] = await tx
      .select()
      .from(bookingPushPairings)
      .where(
        and(
          eq(bookingPushPairings.hash, hash(pairCode)),
          gt(bookingPushPairings.expiresAt, new Date()),
        ),
      )
      .for("update");
    if (!pair) throw new BookingError("pairing-expired", 403);
    await writable(tx, pair.organizationId);
    const result = z
      .object({
        connectionId: z.string().min(1).max(200),
        paperId: z.string().min(1).max(200),
        name: z.string().max(500),
        token: z.string().min(1),
        callbackToken: z.string().min(1),
      })
      .parse(await paperApi("/exchange", "POST", { grant }));
    const [existing] = await tx
      .select()
      .from(bookingPaperConnections)
      .where(eq(bookingPaperConnections.id, result.connectionId));
    if (existing && existing.organizationId !== pair.organizationId)
      throw new BookingError("paper-already-connected", 409);
    const values = {
      organizationId: pair.organizationId,
      displayId: pair.displayId,
      paperId: result.paperId,
      name: result.name,
      encryptedCredentials: encryptSecret(
        JSON.stringify({
          token: result.token,
          callbackToken: result.callbackToken,
        }),
        "BOOKING_ENCRYPTION_KEY",
      ),
      lastFingerprint: null,
      pendingFingerprint: null,
      lastMessageId: null,
      lastRequestId: null,
      lastState: "connected",
      lastError: null,
      retryAt: null,
    };
    await tx
      .insert(bookingPaperConnections)
      .values({ id: result.connectionId, ...values })
      .onConflictDoUpdate({ target: bookingPaperConnections.id, set: values });
    await tx
      .delete(bookingPushPairings)
      .where(eq(bookingPushPairings.hash, pair.hash));
    return {
      connectionId: result.connectionId,
      name: result.name,
      displayId: pair.displayId,
    };
  });
}
export async function disconnectPaper(org: string, id: string) {
  await db.transaction(async (tx) => {
    await writable(tx, org);
    const [connection] = await tx
      .select()
      .from(bookingPaperConnections)
      .where(
        and(
          eq(bookingPaperConnections.organizationId, org),
          eq(bookingPaperConnections.id, id),
        ),
      )
      .for("update");
    if (!connection) return;
    const credentials = JSON.parse(
      decryptSecret(connection.encryptedCredentials, "BOOKING_ENCRYPTION_KEY"),
    );
    await paperApi(
      `/connections/${encodeURIComponent(id)}`,
      "DELETE",
      undefined,
      credentials.token,
    );
    await tx
      .delete(bookingPaperConnections)
      .where(eq(bookingPaperConnections.id, id));
  });
}
export async function pushBookingPapers(org: string) {
  const connections = await db
    .select()
    .from(bookingPaperConnections)
    .where(eq(bookingPaperConnections.organizationId, org));
  for (const connection of connections) {
    if (connection.retryAt && connection.retryAt > new Date()) continue;
    if (
      connection.lastPushedAt &&
      Date.now() - connection.lastPushedAt.getTime() < 2100
    )
      continue;
    try {
      const [display] = await db
        .select()
        .from(bookingDisplays)
        .where(
          and(
            eq(bookingDisplays.organizationId, org),
            eq(bookingDisplays.id, connection.displayId),
          ),
        );
      if (!display) continue;
      const data = await displaySchedule(
        signBookingToken(
          { ...display, options: displayOptionsSchema.parse(display.options) },
          "display",
        ),
        "display",
      );
      const now = Date.now();
      const fingerprint = hash(
        JSON.stringify({
          name: data.name,
          options: data.options,
          rooms: data.rooms,
          bookings: data.bookings,
          guestUrl: data.guestUrl,
          current: data.bookings
            .filter(
              (b) =>
                Date.parse(b.startsAt) <= now && Date.parse(b.endsAt) > now,
            )
            .map((b) => b.id),
        }),
      );
      if (fingerprint === connection.lastFingerprint) continue;
      const credentials = JSON.parse(
        decryptSecret(
          connection.encryptedCredentials,
          "BOOKING_ENCRYPTION_KEY",
        ),
      );
      const messageId =
        connection.pendingFingerprint === fingerprint &&
        connection.lastMessageId
          ? connection.lastMessageId
          : `booking-${randomUUID()}`;
      // Persist the submission ID before sending so transport retries remain idempotent.
      await db
        .update(bookingPaperConnections)
        .set({ pendingFingerprint: fingerprint, lastMessageId: messageId })
        .where(eq(bookingPaperConnections.id, connection.id));
      const result = z
        .object({ requestId: z.string(), state: z.string() })
        .parse(
          await paperApi(
            `/connections/${encodeURIComponent(connection.id)}/content`,
            "POST",
            {
              messageId,
              text: JSON.stringify({
                kind: "booking-refresh",
                displayId: display.id,
                revision: fingerprint,
              }),
            },
            credentials.token,
          ),
        );
      await db
        .update(bookingPaperConnections)
        .set({
          lastFingerprint: fingerprint,
          pendingFingerprint: null,
          lastMessageId: messageId,
          lastRequestId: result.requestId,
          lastState: result.state,
          lastError: null,
          lastPushedAt: new Date(),
          retryAt: null,
        })
        .where(eq(bookingPaperConnections.id, connection.id));
    } catch (error) {
      await db
        .update(bookingPaperConnections)
        .set({
          lastError: "paper-push-failed",
          retryAt: new Date(
            Date.now() +
              (error instanceof PaperPushError ? error.retryMs : 60000),
          ),
        })
        .where(eq(bookingPaperConnections.id, connection.id));
    }
  }
}
export async function receivePaperStatus(raw: unknown, token: string) {
  const event = z
    .object({
      eventId: z.string().min(1).max(200),
      connectionId: z.string().min(1).max(200),
      paperId: z.string(),
      requestId: z.string(),
      messageId: z.string(),
      state: z.enum([
        "available",
        "prepared",
        "synced",
        "superseded",
        "inactive",
        "failed",
        "unconfirmed",
      ]),
      deviceId: z.string().optional(),
      frameName: z.string().optional(),
      occurredAt: z.string().datetime({ offset: true }),
    })
    .parse(raw);
  return db.transaction(async (tx) => {
    const [connection] = await tx
      .select()
      .from(bookingPaperConnections)
      .where(eq(bookingPaperConnections.id, event.connectionId))
      .for("update");
    if (!connection || connection.paperId !== event.paperId)
      throw new BookingError("paper-callback-forbidden", 403);
    const credentials = JSON.parse(
      decryptSecret(connection.encryptedCredentials, "BOOKING_ENCRYPTION_KEY"),
    );
    if (!equalBookingSecret(token, credentials.callbackToken))
      throw new BookingError("paper-callback-forbidden", 403);
    await tx
      .insert(bookingPaperEvents)
      .values({
        id: event.eventId,
        connectionId: connection.id,
        payload: event,
      })
      .onConflictDoNothing();
    // Keep per-frame events. A late preparation event must not downgrade a synchronized revision.
    if (
      connection.lastRequestId === event.requestId &&
      !(
        connection.lastState === "synced" &&
        ["available", "prepared"].includes(event.state)
      )
    )
      await tx
        .update(bookingPaperConnections)
        .set({ lastState: event.state })
        .where(eq(bookingPaperConnections.id, connection.id));
    return { ok: true };
  });
}
