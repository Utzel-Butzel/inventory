import "server-only";
import { effectiveBookingPolicy } from "@/lib/booking-policies";
import { and, asc, eq, inArray, sql, gt } from "drizzle-orm";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  bookingDisplays,
  bookingDisplayResources,
  bookingPreferences,
  bookingRateLimits,
} from "@/db/booking-schema";
import { bookableResources, roomBookings } from "@/db/schema";
import { db, type DatabaseTransaction } from "@/lib/db";
import {
  displayInputSchema,
  displayOptionsSchema,
} from "@/lib/booking-platform-contract";
import {
  BookingError,
  listBookingSchedule,
  writable,
  bookingDto,
} from "@/lib/room-bookings";
import {
  bookingTokenId,
  signBookingToken,
  verifyBookingToken,
} from "@/lib/booking-tokens";

export const bookingBaseUrl = () => {
  const url = new URL(
    process.env.BOOKING_BASE_URL ??
      process.env.AUTH_URL ??
      "http://localhost:3000",
  );
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    (process.env.NODE_ENV === "production" && url.protocol !== "https:")
  )
    throw new BookingError("booking-base-url", 503);
  return url.origin;
};
export async function listBookingDisplays(org: string) {
  const displays = await db
    .select()
    .from(bookingDisplays)
    .where(eq(bookingDisplays.organizationId, org))
    .orderBy(asc(bookingDisplays.name));
  const members = await db
    .select()
    .from(bookingDisplayResources)
    .where(eq(bookingDisplayResources.organizationId, org));
  return displays.map((raw) => {
    const display = {
      ...raw,
      options: displayOptionsSchema.parse(raw.options),
    };
    const guestToken = signBookingToken(display, "guest"),
      displayToken = signBookingToken(display, "display");
    return {
      id: display.id,
      name: display.name,
      options: display.options,
      resourceIds: members
        .filter((m) => m.displayId === display.id)
        .map((m) => m.resourceId),
      guestUrl: `${bookingBaseUrl()}/booking/${guestToken}`,
      displayUrl: `${bookingBaseUrl()}/booking/${displayToken}?mode=display`,
      printUrl: display.options.rotateDaily
        ? null
        : `${bookingBaseUrl()}/booking/${guestToken}?mode=print`,
    };
  });
}
export async function saveBookingDisplay(org: string, raw: unknown) {
  const parsed = displayInputSchema.safeParse(raw);
  if (!parsed.success) throw new BookingError("invalid-display", 422);
  const { id = randomUUID(), name, options, resourceIds } = parsed.data;
  return db.transaction(async (tx) => {
    await writable(tx, org);
    const rooms = await tx
      .select()
      .from(bookableResources)
      .where(
        and(
          eq(bookableResources.organizationId, org),
          inArray(bookableResources.resourceId, resourceIds),
          eq(bookableResources.enabled, true),
        ),
      )
      .orderBy(asc(bookableResources.resourceId))
      .for("share");
    if (rooms.length !== resourceIds.length)
      throw new BookingError("room-not-found", 404);
    const [existing] = await tx
      .select()
      .from(bookingDisplays)
      .where(eq(bookingDisplays.id, id))
      .for("update");
    if (existing && existing.organizationId !== org)
      throw new BookingError("display-not-found", 404);
    if (existing)
      await tx
        .update(bookingDisplays)
        .set({ name, options })
        .where(eq(bookingDisplays.id, id));
    else
      await tx.insert(bookingDisplays).values({
        id,
        organizationId: org,
        name,
        options,
        secret: randomBytes(32).toString("hex"),
      });
    await tx
      .delete(bookingDisplayResources)
      .where(eq(bookingDisplayResources.displayId, id));
    await tx.insert(bookingDisplayResources).values(
      resourceIds.map((resourceId) => ({
        organizationId: org,
        displayId: id,
        resourceId,
      })),
    );
    return { id };
  });
}
export async function revokeBookingDisplay(
  org: string,
  id: string,
  remove = false,
) {
  return db.transaction(async (tx) => {
    await writable(tx, org);
    const where = and(
      eq(bookingDisplays.organizationId, org),
      eq(bookingDisplays.id, id),
    );
    if (remove) await tx.delete(bookingDisplays).where(where);
    else
      await tx
        .update(bookingDisplays)
        .set({ secret: randomBytes(32).toString("hex") })
        .where(where);
  });
}
export async function resolveBookingDisplay(
  token: string,
  purpose: "guest" | "display",
  tx: DatabaseTransaction | typeof db = db,
) {
  const id = bookingTokenId(token);
  if (!id) throw new BookingError("link-expired", 404);
  const [raw] = await tx
    .select()
    .from(bookingDisplays)
    .where(eq(bookingDisplays.id, id));
  if (!raw) throw new BookingError("link-expired", 404);
  const display = { ...raw, options: displayOptionsSchema.parse(raw.options) };
  if (!verifyBookingToken(token, display, purpose))
    throw new BookingError("link-expired", 404);
  const members = await tx
    .select({ resourceId: bookingDisplayResources.resourceId })
    .from(bookingDisplayResources)
    .where(
      and(
        eq(bookingDisplayResources.displayId, id),
        eq(bookingDisplayResources.organizationId, display.organizationId),
      ),
    );
  const [prefs] = await tx
    .select()
    .from(bookingPreferences)
    .where(eq(bookingPreferences.organizationId, display.organizationId));
  const publicBooking = Boolean(
    prefs?.publicBookingEnabled && display.options.publicBooking,
  );
  if (purpose === "guest" && !publicBooking)
    throw new BookingError("public-booking-disabled", 403);
  return {
    ...display,
    resourceIds: members.map((m) => m.resourceId),
    publicBooking,
  };
}
export function guestIdentity(key: string | null) {
  if (!key || !/^[a-f0-9]{64}$/.test(key))
    throw new BookingError("guest-key-required", 422);
  return `guest:${createHash("sha256").update(key).digest("hex")}`;
}
export async function authorizeGuest(
  tx: DatabaseTransaction,
  token: string,
  resourceId: string,
  actor: string,
) {
  const display = await resolveBookingDisplay(token, "guest", tx);
  if (!display.resourceIds.includes(resourceId))
    throw new BookingError("room-not-found", 404);
  const [room] = await tx
    .select()
    .from(bookableResources)
    .where(
      and(
        eq(bookableResources.organizationId, display.organizationId),
        eq(bookableResources.resourceId, resourceId),
      ),
    );
  if (
    !room ||
    !(await effectiveBookingPolicy(tx, display.organizationId, room))
      .allowGuests
  )
    throw new BookingError("public-booking-disabled", 403);
  for (const [suffix, max] of [
    ["all", 120],
    [actor, 30],
  ] as const) {
    const key = createHash("sha256")
      .update(`${display.id}:${suffix}`)
      .digest("hex");
    const [limit] = await tx
      .insert(bookingRateLimits)
      .values({ key, count: 1, resetsAt: new Date(Date.now() + 3600000) })
      .onConflictDoUpdate({
        target: bookingRateLimits.key,
        set: {
          count: sql`case when ${bookingRateLimits.resetsAt} < now() then 1 else ${bookingRateLimits.count}+1 end`,
          resetsAt: sql`case when ${bookingRateLimits.resetsAt} < now() then now()+interval '1 hour' else ${bookingRateLimits.resetsAt} end`,
        },
      })
      .returning();
    if (limit.count > max) throw new BookingError("rate-limited", 429);
  }
  return display;
}
export async function displaySchedule(
  token: string,
  purpose: "guest" | "display",
  actor?: string,
) {
  const display = await resolveBookingDisplay(token, purpose);
  const from = new Date(),
    to = new Date(from.getTime() + 86400000);
  const { refreshBookingCalendars } =
    await import("@/lib/booking-calendar-sync");
  await refreshBookingCalendars(
    display.organizationId,
    from,
    to,
    display.resourceIds,
  );
  const all = await listBookingSchedule(display.organizationId, from, to);
  const rooms = all.rooms.filter((r) =>
    display.resourceIds.includes(r.resourceId),
  );
  const owned = actor
    ? await db
        .select()
        .from(roomBookings)
        .where(
          and(
            eq(roomBookings.organizationId, display.organizationId),
            eq(roomBookings.createdBy, actor),
            eq(roomBookings.status, "confirmed"),
            gt(roomBookings.endsAt, from),
            inArray(
              roomBookings.resourceId,
              display.resourceIds.length
                ? display.resourceIds
                : ["00000000-0000-0000-0000-000000000000"],
            ),
          ),
        )
        .limit(200)
    : [];
  const byId = new Map(all.bookings.map((b) => [b.id, b]));
  for (const booking of owned) byId.set(booking.id, bookingDto(booking));
  const mine = new Set(owned.map((b) => b.id));
  const savedDesign = display.options.design;
  const design = purpose === "display" && savedDesign?.enabled
    ? savedDesign.mode === "visual" ? { ...savedDesign, html: " ", css: "" } : savedDesign.visual ? { ...savedDesign, visual: undefined } : savedDesign
    : undefined;
  return {
    name: display.name,
    options: { ...display.options, design },
    rooms,
    generatedAt: all.generatedAt,
    range: all.range,
    publicBooking: display.publicBooking,
    guestUrl:
      display.publicBooking && display.options.showQr
        ? `${bookingBaseUrl()}/booking/${signBookingToken(display, "guest")}`
        : null,
    bookings: [...byId.values()]
      .filter((b) => rooms.some((r) => r.resourceId === b.resourceId))
      .filter(
        (b) =>
          display.options.showCalendar ||
          Date.parse(b.startsAt) <= from.getTime() ||
          mine.has(b.id),
      )
      .map((b) => ({
        ...b,
        title:
          display.options.showTitles || mine.has(b.id)
            ? b.title
            : "Belegt / Occupied",
        organizer: display.options.showOrganizer ? b.organizer : "",
        mine: mine.has(b.id),
        syncError: undefined,
        attendeeEmails: undefined,
        attendeeResponses: undefined,
        providerWritable: undefined,
        reminderMinutes: undefined,
        recurrence: undefined,
      })),
  };
}
