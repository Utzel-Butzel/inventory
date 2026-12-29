import { z } from "zod";
import { labelSetupCreateSchema } from "@/lib/label-setup-contract";
import { Temporal } from "@js-temporal/polyfill";

export const timeZoneSchema = z
  .string()
  .min(1)
  .max(100)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value }).format();
      return true;
    } catch {
      return false;
    }
  });
export const bookingPolicySchema = z
  .object({
    maxAdvanceDays: z.number().int().min(1).max(366).default(366),
    maxDurationMinutes: z.number().int().min(15).max(1440).default(1440),
    checkInGraceMinutes: z.number().int().min(0).max(120).default(0),
    timeZone: timeZoneSchema.default("Europe/Berlin"),
    allowGuests: z.boolean().default(false),
    externalCheckIn: z.boolean().default(false),
  })
  .strict();
export type BookingPolicy = z.infer<typeof bookingPolicySchema>;
export const displayOptionsSchema = z
  .object({
    design: z.object({
      enabled: z.boolean(),
      mode: z.enum(["html", "visual"]).optional(),
      visual: labelSetupCreateSchema.optional(),
      html: z.string().min(1).max(16000),
      css: z.string().max(16000),
    }).strict().refine(v => v.mode !== "visual" || !!v.visual)
      .refine(v => !v.visual || JSON.stringify(v.visual).length <= 1_500_000).optional(),
    layout: z.enum(["single", "list", "grid"]).default("single"),
    theme: z.enum(["light", "dark"]).default("light"),
    timeZone: timeZoneSchema.default("Europe/Berlin"),
    timeFormat: z.enum(["12", "24"]).default("24"),
    showQr: z.boolean().default(true),
    publicBooking: z.boolean().default(false),
    rotateDaily: z.boolean().default(false),
    showCalendar: z.boolean().default(true),
    showTitles: z.boolean().default(true),
    showOrganizer: z.boolean().default(false),
    logo: z
      .string()
      .max(280000)
      .regex(/^$|^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/)
      .default(""),
  })
  .strict();
export type BookingDisplayOptions = z.infer<typeof displayOptionsSchema>;
export const displayInputSchema = z
  .object({
    id: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(160),
    resourceIds: z
      .array(z.string().uuid())
      .min(1)
      .max(20)
      .refine((ids) => new Set(ids).size === ids.length),
    options: displayOptionsSchema,
  })
  .strict()
  .refine((v) => v.options.layout !== "single" || v.resourceIds.length === 1);
export const recurrenceSchema = z
  .object({
    frequency: z.enum(["daily", "weekly", "monthly"]),
    monthlyMode: z.enum(["date", "weekday"]).optional(),
    count: z.number().int().min(1).max(52).optional(),
    until: z.string().date().optional(),
    timeZone: timeZoneSchema,
  })
  .strict()
  .refine((v) => v.count !== undefined || v.until !== undefined);
export type BookingRecurrence = z.infer<typeof recurrenceSchema>;
export type BookingEditValues = {
  title: string;
  startsAt: string;
  endsAt: string;
  attendeeCount: number;
  attendeeEmails: string[];
  reminderMinutes: number | null;
};
export class BookingRecurrenceError extends Error {
  constructor() {
    super("series-too-long");
  }
}
export function expandBookingOccurrences(input: {
  startsAt: string;
  endsAt: string;
  recurrence?: z.infer<typeof recurrenceSchema>;
}) {
  const first = Temporal.Instant.from(input.startsAt),
    end = Temporal.Instant.from(input.endsAt);
  const duration = end.epochMilliseconds - first.epochMilliseconds;
  const rule = input.recurrence;
  if (!rule)
    return [
      {
        startsAt: new Date(first.epochMilliseconds),
        endsAt: new Date(end.epochMilliseconds),
      },
    ];
  const start = first.toZonedDateTimeISO(rule.timeZone);
  const occurrences = Array.from({ length: rule.count ?? 53 }, (_, index) => {
    let occurrence =
      rule.frequency === "monthly"
        ? start.add({ months: index })
        : start.add({ days: index * (rule.frequency === "weekly" ? 7 : 1) });
    if (rule.frequency === "monthly" && rule.monthlyMode === "weekday") {
      const first = occurrence.with({ day: 1 });
      const ordinal = Math.floor((start.day - 1) / 7);
      let day = 1 + ((start.dayOfWeek - first.dayOfWeek + 7) % 7) + ordinal * 7;
      if (day > first.daysInMonth) day -= 7;
      occurrence = first.with({ day });
    }
    return {
      startsAt: new Date(occurrence.epochMilliseconds),
      endsAt: new Date(occurrence.epochMilliseconds + duration),
    };
  }).filter(
    (v) =>
      !rule.until ||
      Temporal.Instant.from(v.startsAt.toISOString())
        .toZonedDateTimeISO(rule.timeZone)
        .toPlainDate()
        .toString() <= rule.until,
  );
  if (occurrences.length > 52) throw new BookingRecurrenceError();
  return occurrences;
}
export function assertBookingPolicy(
  policy: BookingPolicy,
  start: Date,
  end: Date,
  now = new Date(),
) {
  if (
    start.getTime() < now.getTime() - 60000 ||
    end <= now ||
    end <= start ||
    end.getTime() - start.getTime() > policy.maxDurationMinutes * 60000 ||
    start.getTime() > now.getTime() + policy.maxAdvanceDays * 86400000
  )
    throw new Error("booking-policy");
}

export function moveSeriesOccurrence(
  original: string,
  anchor: string,
  target: string,
  timeZone: string,
  recurrence?: BookingRecurrence | null,
) {
  const current = Temporal.Instant.from(original).toZonedDateTimeISO(timeZone);
  const before = Temporal.Instant.from(anchor).toZonedDateTimeISO(timeZone);
  const after = Temporal.Instant.from(target).toZonedDateTimeISO(timeZone);
  if (recurrence?.frequency === "monthly") {
    const offset =
      (current.year - before.year) * 12 + current.month - before.month;
    if (offset >= 0)
      return expandBookingOccurrences({
        startsAt: target,
        endsAt: new Date(Date.parse(target) + 60000).toISOString(),
        recurrence: { ...recurrence, count: offset + 1, timeZone },
      })[offset].startsAt.toISOString();
  }
  const days = before
    .toPlainDate()
    .until(after.toPlainDate(), { largestUnit: "day" }).days;
  return current
    .toPlainDate()
    .add({ days })
    .toPlainDateTime(after.toPlainTime())
    .toZonedDateTime(timeZone)
    .toInstant()
    .toString();
}
