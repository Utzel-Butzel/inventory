import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  boolean,
  timestamp,
  integer,
  jsonb,
  primaryKey,
  unique,
  foreignKey,
  varchar,
  index,
} from "drizzle-orm/pg-core";
import { organizations, bookableResources, roomBookings } from "@/db/schema";
import type { BookingDisplayOptions } from "@/lib/booking-platform-contract";

export const bookingPreferences = pgTable("booking_preferences", {
  organizationId: uuid("organization_id")
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  publicBookingEnabled: boolean("public_booking_enabled")
    .notNull()
    .default(false),
});
export const bookingDisplays = pgTable(
  "booking_displays",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 160 }).notNull(),
    secret: text("secret").notNull(),
    options: jsonb("options")
      .$type<BookingDisplayOptions>()
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (t) => [unique().on(t.organizationId, t.id)],
);
export const bookingDisplayResources = pgTable(
  "booking_display_resources",
  {
    organizationId: uuid("organization_id").notNull(),
    displayId: uuid("display_id").notNull(),
    resourceId: uuid("resource_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.displayId, t.resourceId] }),
    foreignKey({
      columns: [t.organizationId, t.displayId],
      foreignColumns: [bookingDisplays.organizationId, bookingDisplays.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.organizationId, t.resourceId],
      foreignColumns: [
        bookableResources.organizationId,
        bookableResources.resourceId,
      ],
    }).onDelete("cascade"),
  ],
);
export const bookingConnections = pgTable(
  "booking_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 160 }).notNull(),
    provider: varchar("provider", { length: 16 })
      .$type<"google" | "microsoft" | "ical">()
      .notNull(),
    workspace: boolean("workspace").notNull().default(false),
    encryptedCredentials: text("encrypted_credentials").notNull(),
  },
  (t) => [unique().on(t.organizationId, t.id)],
);
export const bookingCalendars = pgTable(
  "booking_calendars",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    resourceId: uuid("resource_id").notNull(),
    remoteId: text("remote_id").notNull(),
    mode: varchar("mode", { length: 16 })
      .$type<"direct" | "room" | "read-only">()
      .notNull(),
    timeZone: text("time_zone").notNull().default("Europe/Berlin"),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastError: text("last_error"),
    syncedFrom: timestamp("synced_from", { withTimezone: true }),
    syncedTo: timestamp("synced_to", { withTimezone: true }),
  },
  (t) => [
    unique().on(t.organizationId, t.id),
    unique().on(t.organizationId, t.resourceId),
    unique().on(t.connectionId, t.remoteId),
    foreignKey({
      columns: [t.organizationId, t.connectionId],
      foreignColumns: [
        bookingConnections.organizationId,
        bookingConnections.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.organizationId, t.resourceId],
      foreignColumns: [
        bookableResources.organizationId,
        bookableResources.resourceId,
      ],
    }).onDelete("cascade"),
  ],
);
export const bookingOAuthStates = pgTable("booking_oauth_states", {
  hash: varchar("hash", { length: 64 }).primaryKey(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  actor: text("actor").notNull(),
  provider: varchar("provider", { length: 16 })
    .$type<"google" | "microsoft">()
    .notNull(),
  workspace: boolean("workspace").notNull(),
  encryptedVerifier: text("encrypted_verifier").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});
export const bookingRateLimits = pgTable("booking_rate_limits", {
  key: varchar("key", { length: 64 }).primaryKey(),
  count: integer("count").notNull().default(1),
  resetsAt: timestamp("resets_at", { withTimezone: true }).notNull(),
});

export const bookingCommands = pgTable("booking_commands", {
  id: uuid("id").primaryKey(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  requestHash: text("request_hash").notNull(),
  result: jsonb("result").notNull(),
});
export const bookingMailJobs = pgTable(
  "booking_mail_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    bookingId: uuid("booking_id")
      .notNull()
      .references(() => roomBookings.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    kind: text("kind").notNull(),
    recipient: text("recipient").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    payload: jsonb("payload")
      .$type<{
        id: string;
        title: string;
        startsAt: string;
        endsAt: string;
        organizer: string;
        room: string;
        revision: number;
      }>()
      .notNull(),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    unique().on(t.bookingId, t.revision, t.kind, t.recipient),
    index("booking_mail_due_idx")
      .on(t.dueAt)
      .where(sql`${t.completedAt} IS NULL`),
  ],
);
export const bookingCalendarWatches = pgTable("booking_calendar_watches", {
  id: uuid("id").primaryKey().defaultRandom(),
  calendarId: uuid("calendar_id")
    .notNull()
    .unique()
    .references(() => bookingCalendars.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  secret: text("secret").notNull(),
  remoteId: text("remote_id"),
  resourceId: text("resource_id"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  lastError: text("last_error"),
});
export const bookingPushPairings = pgTable("booking_push_pairings", {
  hash: text("hash").primaryKey(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  displayId: uuid("display_id")
    .notNull()
    .references(() => bookingDisplays.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});
export const bookingPaperConnections = pgTable("booking_paper_connections", {
  id: text("id").primaryKey(),
  organizationId: uuid("organization_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  displayId: uuid("display_id")
    .notNull()
    .references(() => bookingDisplays.id, { onDelete: "cascade" }),
  paperId: text("paper_id").notNull(),
  name: text("name").notNull(),
  encryptedCredentials: text("encrypted_credentials").notNull(),
  lastFingerprint: text("last_fingerprint"),
  pendingFingerprint: text("pending_fingerprint"),
  lastMessageId: text("last_message_id"),
  lastRequestId: text("last_request_id"),
  lastState: text("last_state"),
  lastError: text("last_error"),
  retryAt: timestamp("retry_at", { withTimezone: true }),
  lastPushedAt: timestamp("last_pushed_at", { withTimezone: true }),
});
export const bookingPaperEvents = pgTable("booking_paper_events", {
  id: text("id").primaryKey(),
  connectionId: text("connection_id")
    .notNull()
    .references(() => bookingPaperConnections.id, { onDelete: "cascade" }),
  payload: jsonb("payload").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const bookingRoomTransfers = pgTable(
  "booking_room_transfers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    bookingId: uuid("booking_id")
      .notNull()
      .unique()
      .references(() => roomBookings.id, { onDelete: "cascade" }),
    resourceId: uuid("resource_id").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    oldCalendarId: uuid("old_calendar_id").references(
      () => bookingCalendars.id,
      { onDelete: "restrict" },
    ),
    oldRemoteId: text("old_remote_id"),
    oldRemoteUid: text("old_remote_uid"),
    oldLocalInvitation: jsonb("old_local_invitation").$type<{
      recipients: string[];
      payload: typeof bookingMailJobs.$inferSelect.payload;
    }>(),
    disposition: text("disposition")
      .$type<"complete" | "rollback" | "cancel">()
      .notNull()
      .default("complete"),
    originalBooking:
      jsonb("original_booking").$type<
        import("@/lib/room-booking-contract").Booking
      >(),
    destinationRemoteId: text("destination_remote_id"),
    destinationRemoteUid: text("destination_remote_uid"),
    destinationApplied: boolean("destination_applied").notNull().default(false),
    destinationAccepted: boolean("destination_accepted")
      .notNull()
      .default(false),
  },
  (t) => [
    foreignKey({
      columns: [t.organizationId, t.resourceId],
      foreignColumns: [
        bookableResources.organizationId,
        bookableResources.resourceId,
      ],
    }).onDelete("restrict"),
    index("booking_transfers_room_idx").on(
      t.organizationId,
      t.resourceId,
      t.startsAt,
      t.endsAt,
    ),
  ],
);

export const bookingPolicyScopes = pgTable(
  "booking_policy_scopes",
  {
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    building: text("building").notNull().default(""),
    policy: jsonb("policy")
      .$type<Partial<import("@/lib/booking-platform-contract").BookingPolicy>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.building] })],
);
