import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { roomBookings } from "@/db/schema";
import { db } from "@/lib/db";
import { BookingError, writable } from "@/lib/room-bookings";
const tokenData = z.object({
  id: z.string().uuid(),
  email: z.string().email().max(254),
});
export function bookingRsvpToken(
  booking: { id: string; rsvpSecret: string },
  email: string,
) {
  const payload = Buffer.from(
    JSON.stringify({ id: booking.id, email }),
  ).toString("base64url");
  return `${payload}.${createHmac("sha256", booking.rsvpSecret)
    .update(payload)
    .digest("base64url")}`;
}
function parts(token: string) {
  if (token.length > 1024) throw new BookingError("link-expired", 404);
  const [payload, signature, ...extra] = token.split(".");
  if (!payload || !signature || extra.length)
    throw new BookingError("link-expired", 404);
  try {
    return {
      ...tokenData.parse(
        JSON.parse(Buffer.from(payload, "base64url").toString()),
      ),
      payload,
      signature,
    };
  } catch {
    throw new BookingError("link-expired", 404);
  }
}
function valid(
  row: typeof roomBookings.$inferSelect | undefined,
  data: ReturnType<typeof parts>,
) {
  if (
    !row ||
    row.calendarId ||
    row.source !== "local" ||
    row.pendingAction ||
    row.status !== "confirmed" ||
    row.endsAt <= new Date() ||
    !row.attendeeEmails.includes(data.email)
  )
    throw new BookingError("link-expired", 404);
  const expected = createHmac("sha256", row.rsvpSecret)
    .update(data.payload)
    .digest("base64url");
  if (
    expected.length !== data.signature.length ||
    !timingSafeEqual(Buffer.from(expected), Buffer.from(data.signature))
  )
    throw new BookingError("link-expired", 404);
  return row;
}
export async function readBookingRsvp(token: string) {
  const data = parts(token);
  const [booking] = await db
    .select()
    .from(roomBookings)
    .where(eq(roomBookings.id, data.id));
  const row = valid(booking, data);
  return {
    title: row.title,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    response: row.attendeeResponses[data.email] ?? "pending",
  };
}
export async function replyBookingRsvp(
  token: string,
  response: "accepted" | "declined" | "tentative",
) {
  const data = parts(token);
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(roomBookings)
      .where(eq(roomBookings.id, data.id));
    valid(before, data);
    await writable(tx, before.organizationId);
    const [row] = await tx
      .select()
      .from(roomBookings)
      .where(
        and(
          eq(roomBookings.organizationId, before.organizationId),
          eq(roomBookings.id, data.id),
        ),
      )
      .for("update");
    valid(row, data);
    await tx
      .update(roomBookings)
      .set({
        attendeeResponses: { ...row.attendeeResponses, [data.email]: response },
      })
      .where(eq(roomBookings.id, row.id));
    return { response };
  });
}
