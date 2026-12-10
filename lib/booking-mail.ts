import "server-only";
import { bookingRsvpToken } from "@/lib/booking-rsvp";
import { bookingBaseUrl } from "@/lib/booking-displays";
import nodemailer from "nodemailer";
import { and, eq, isNull, lte, sql } from "drizzle-orm";
import { bookingMailJobs } from "@/db/booking-schema";
import { organizations, roomBookings } from "@/db/schema";
import { db } from "@/lib/db";
type Payload = typeof bookingMailJobs.$inferSelect.payload;
const escapeIcs = (text: string) =>
  text
    .replace(/\\/g, "\\\\")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
const stamp = (date: string) =>
  new Date(date)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
// Fold by UTF-8 octets, never split a Unicode code point.
const fold = (line: string) => {
  const parts: string[] = [];
  let current = "";
  for (const char of line) {
    if (Buffer.byteLength(current + char) > 74) {
      parts.push(current);
      current = " ";
    }
    current += char;
  }
  parts.push(current);
  return parts.join("\r\n");
};
export function bookingInvitation(
  payload: Payload,
  recipient: string,
  from: string,
  cancel = false,
  responseUrl?: string,
) {
  const organizer = /^[^<>\s]+@[^<>\s]+$/.test(from)
    ? from
    : from.match(/<([^<>]+)>/)?.[1];
  if (!organizer || /[\r\n]/.test(organizer + recipient))
    throw new Error("booking-mail-from-invalid");
  return (
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Open Inventory//Room Booking//EN",
      `METHOD:${cancel ? "CANCEL" : "REQUEST"}`,
      "BEGIN:VEVENT",
      `UID:${payload.id}@open-inventory`,
      `SEQUENCE:${payload.revision}`,
      `DTSTAMP:${stamp(new Date().toISOString())}`,
      `DTSTART:${stamp(payload.startsAt)}`,
      `DTEND:${stamp(payload.endsAt)}`,
      `SUMMARY:${escapeIcs(payload.title)}`,
      `LOCATION:${escapeIcs(payload.room)}`,
      `DESCRIPTION:${escapeIcs(payload.organizer + (responseUrl ? `\nAntwort / RSVP: ${responseUrl}` : ""))}`,
      ...(responseUrl ? [`URL:${responseUrl}`] : []),
      `ORGANIZER:mailto:${organizer}`,
      `ATTENDEE;RSVP=${responseUrl ? "FALSE" : "TRUE"}:mailto:${recipient}`,
      `STATUS:${cancel ? "CANCELLED" : "CONFIRMED"}`,
      "END:VEVENT",
      "END:VCALENDAR",
    ]
      .map(fold)
      .join("\r\n") + "\r\n"
  );
}
export async function deliverBookingMail(
  org: string,
  send?: (
    message: Parameters<
      ReturnType<typeof nodemailer.createTransport>["sendMail"]
    >[0],
  ) => Promise<unknown>,
) {
  if (!process.env.SMTP_HOST || !process.env.NOTIFICATION_EMAIL_FROM) return;
  const transport = send
    ? null
    : nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT ?? 587),
        secure: process.env.SMTP_SECURE === "true",
        auth: process.env.SMTP_USER
          ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD }
          : undefined,
        connectionTimeout: 10000,
        socketTimeout: 15000,
      });
  const sender = send ?? ((message) => transport!.sendMail(message));
  for (let n = 0; n < 100; n++) {
    const processed = await db.transaction(async (tx) => {
      const [organization] = await tx
        .select({ readOnly: organizations.isReadOnly })
        .from(organizations)
        .where(eq(organizations.id, org))
        .for("share");
      if (!organization || organization.readOnly) return false;
      const [job] = await tx
        .select()
        .from(bookingMailJobs)
        .where(
          and(
            eq(bookingMailJobs.organizationId, org),
            isNull(bookingMailJobs.completedAt),
            lte(bookingMailJobs.dueAt, sql`now()`),
          ),
        )
        .orderBy(bookingMailJobs.dueAt)
        .limit(1)
        .for("update", { skipLocked: true });
      if (!job) return false;
      const [booking] = await tx
        .select()
        .from(roomBookings)
        .where(
          and(
            eq(roomBookings.organizationId, org),
            eq(roomBookings.id, job.bookingId),
          ),
        );
      const obsolete =
        !booking ||
        (job.kind === "cancel"
          ? booking.status === "confirmed" &&
            !booking.calendarId &&
            booking.attendeeEmails.includes(job.recipient)
          : booking.mailRevision !== job.revision ||
            booking.status !== "confirmed" ||
            !booking.attendeeEmails.includes(job.recipient) ||
            (job.kind === "reminder" && booking.startsAt <= new Date()));
      if (obsolete) {
        await tx
          .update(bookingMailJobs)
          .set({ completedAt: new Date(), lastError: "superseded" })
          .where(eq(bookingMailJobs.id, job.id));
        return true;
      }
      if (booking.pendingAction) {
        await tx
          .update(bookingMailJobs)
          .set({ dueAt: new Date(Date.now() + 30000) })
          .where(eq(bookingMailJobs.id, job.id));
        return true;
      }
      try {
        const prefix =
          job.kind === "cancel"
            ? "Abgesagt / Cancelled"
            : job.kind === "reminder"
              ? "Erinnerung / Reminder"
              : "Einladung / Invitation";
        await sender({
          from: process.env.NOTIFICATION_EMAIL_FROM,
          to: job.recipient,
          messageId: `<booking-${job.id}@open-inventory>`,
          subject: `${prefix}: ${job.payload.title}`,
          text: `${job.payload.title}\n${job.payload.room}\n${new Date(
            job.payload.startsAt,
          ).toISOString()} – ${new Date(
            job.payload.endsAt,
          ).toISOString()} (UTC)\n${job.payload.organizer}${
            job.kind !== "cancel" && !booking.calendarId
              ? `\n\nAntwort / RSVP: ${bookingBaseUrl()}/booking-response/${bookingRsvpToken(
                  booking,
                  job.recipient,
                )}`
              : ""
          }`,
          ...(job.kind !== "reminder"
            ? {
                icalEvent: {
                  filename: "meeting.ics",
                  method: job.kind === "cancel" ? "CANCEL" : "REQUEST",
                  content: bookingInvitation(
                    job.payload,
                    job.recipient,
                    process.env.NOTIFICATION_EMAIL_FROM!,
                    job.kind === "cancel",
                    job.kind !== "cancel" && !booking.calendarId
                      ? `${bookingBaseUrl()}/booking-response/${bookingRsvpToken(booking, job.recipient)}`
                      : undefined,
                  ),
                },
              }
            : {}),
        });
        await tx
          .update(bookingMailJobs)
          .set({ completedAt: new Date(), lastError: null })
          .where(eq(bookingMailJobs.id, job.id));
      } catch {
        await tx
          .update(bookingMailJobs)
          .set({
            attempts: sql`${bookingMailJobs.attempts}+1`,
            lastError: "booking-mail-failed",
            dueAt: new Date(
              Date.now() +
                Math.min(3600000, 30000 * 2 ** Math.min(job.attempts, 7)),
            ),
          })
          .where(eq(bookingMailJobs.id, job.id));
      }
      return true;
    });
    if (!processed) break;
  }
  transport?.close();
}
