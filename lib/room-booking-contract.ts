import { z } from "zod";
import {
  bookingPolicySchema,
  recurrenceSchema,
  type BookingPolicy,
} from "@/lib/booking-platform-contract";

export const bookingRangeSchema = z
  .object({
    from: z.string().datetime({ offset: true }),
    to: z.string().datetime({ offset: true }),
  })
  .refine(
    (v) =>
      Date.parse(v.to) > Date.parse(v.from) &&
      Date.parse(v.to) - Date.parse(v.from) <= 31 * 86400000,
  );

export const attendeeEmailsSchema = z
  .array(
    z
      .string()
      .trim()
      .email()
      .max(254)
      .transform((s) => s.toLowerCase()),
  )
  .max(50)
  .refine((v) => new Set(v).size === v.length);
export const reminderMinutesSchema = z
  .number()
  .int()
  .min(1)
  .max(10080)
  .nullable();
const editableFields = {
  title: z.string().trim().min(1).max(160),
  startsAt: z.string().datetime({ offset: true }),
  endsAt: z.string().datetime({ offset: true }),
  attendeeCount: z.number().int().min(0).max(10000),
  attendeeEmails: attendeeEmailsSchema,
  reminderMinutes: reminderMinutesSchema,
};
export const createBookingSchema = z
  .object({
    attendeeEmails: attendeeEmailsSchema.optional(),
    reminderMinutes: reminderMinutesSchema.optional(),
    recurrence: recurrenceSchema.optional(),
    attendeeCount: z.number().int().min(0).max(10000).optional(),
    id: z.string().uuid(),
    resourceId: z.string().uuid(),
    title: z.string().trim().min(1).max(160),
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .refine(
    (v) =>
      Date.parse(v.endsAt) > Date.parse(v.startsAt) &&
      Date.parse(v.endsAt) - Date.parse(v.startsAt) <= 24 * 3600000,
  );

export const updateBookingSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("edit"),
      scope: z.enum(["single", "series"]).default("single"),
      commandId: z.string().uuid(),
      targetResourceId: z.string().uuid().optional(),
      recurrence: recurrenceSchema.nullable().optional(),
      expectedUpdatedAt: z.string().datetime({ offset: true }),
      ...editableFields,
    })
    .strict(),
  z.object({ action: z.literal("cancel") }).strict(),
  z.object({ action: z.literal("abort-move") }).strict(),
  z
    .object({
      action: z.literal("cancel-series"),
      scope: z.enum(["following", "future"]).default("following"),
    })
    .strict(),
  z.object({ action: z.literal("end") }).strict(),
  z.object({ action: z.literal("check-in") }).strict(),
  z
    .object({
      action: z.literal("extend"),
      endsAt: z.string().datetime({ offset: true }),
    })
    .strict(),
]);
export const bookableResourceSchema = z
  .object({
    resourceId: z.string().uuid(),
    enabled: z.boolean(),
    policy: bookingPolicySchema.optional(),
    inheritPolicy: z.boolean().optional(),
    building: z.string().trim().max(160).optional(),
    floor: z.string().trim().max(120).optional(),
    kind: z.enum(["room", "desk", "parking", "equipment"]).optional(),
    capacity: z.number().int().min(1).max(10000).nullable().optional(),
    features: z.string().trim().max(1000).optional(),
  })
  .strict();

export type BookingInput = z.infer<typeof createBookingSchema>;
export type BookingAction = z.infer<typeof updateBookingSchema>;
export type Booking = {
  id: string;
  resourceId: string;
  title: string;
  startsAt: string;
  endsAt: string;
  checkedInAt: string | null;
  status: "confirmed" | "cancelled" | "ended";
  organizer: string;
  seriesId?: string | null;
  source?: "local" | "provider";
  syncState?: "local" | "pending" | "synced" | "error";
  syncError?: string | null;
  pendingAction?: string | null;
  attendeeCount?: number;
  checkInDeadline?: string | null;
  mine?: boolean;
  updatedAt?: string;
  attendeeEmails?: string[];
  attendeeResponses?: Record<
    string,
    "accepted" | "declined" | "tentative" | "pending"
  >;
  providerWritable?: boolean;
  transferHold?: boolean;
  reminderMinutes?: number | null;
  recurrence?:
    import("@/lib/booking-platform-contract").BookingRecurrence | null;
};
export type BookableRoom = {
  resourceId: string;
  name: string;
  location: string | null;
  resourceStatus?: string;
  enabled: boolean;
  building?: string;
  floor?: string;
  kind?: "room" | "desk" | "parking" | "equipment";
  inheritPolicy?: boolean;
  policy?: BookingPolicy;
  capacity?: number | null;
  features?: string;
  calendarMode?: string | null;
  calendarError?: string | null;
};
export type BookingSchedule = {
  rooms: BookableRoom[];
  bookings: Booking[];
  generatedAt: string;
  organizationSlug: string;
  range: { from: string; to: string };
};

// Half-open intervals permit adjacent meetings, including at exact boundaries.
export function bookingStatus(
  bookings: Booking[],
  resourceId: string,
  now: Date,
) {
  const active = bookings
    .filter(
      (b) =>
        b.resourceId === resourceId &&
        b.status === "confirmed" &&
        Date.parse(b.endsAt) > now.getTime(),
    )
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  const current =
    active.find((b) => Date.parse(b.startsAt) <= now.getTime()) ?? null;
  return {
    current,
    next: active.find((b) => Date.parse(b.startsAt) > now.getTime()) ?? null,
  };
}
