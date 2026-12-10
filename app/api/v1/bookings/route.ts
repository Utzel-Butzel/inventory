import { inventoryJson } from "@/lib/inventory-field-access";
import { after } from "next/server";
import { runBookingCycle } from "@/lib/booking-worker-runtime";
import { z } from "zod";
import { requirePermission, requireResourcePermission } from "@/lib/api-auth";
import {
  bookingRangeSchema,
  createBookingSchema,
} from "@/lib/room-booking-contract";
import { createRoomBooking, listBookingSchedule } from "@/lib/room-bookings";
import { bookingFailure } from "@/lib/room-booking-response";

import {
  refreshBookingCalendars,
  deliverBookingChanges,
} from "@/lib/booking-calendar-sync";
import { expandBookingOccurrences } from "@/lib/booking-platform-contract";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const auth = await requirePermission(request, "assignments.read");
  if (auth.response) return auth.response;
  const params = new URL(request.url).searchParams;
  const now = new Date();
  const range = bookingRangeSchema.safeParse({
    from: params.get("from") ?? now.toISOString(),
    to: params.get("to") ?? new Date(now.getTime() + 86400000).toISOString(),
  });
  const resourceId = z
    .string()
    .uuid()
    .optional()
    .safeParse(params.get("resourceId") ?? undefined);
  if (!range.success || !resourceId.success)
    return Response.json({ error: "invalid-range" }, { status: 422 });
  try {
    if (!(
      params.get("settings") === "true" &&
      (auth.identity.permissions.includes("inventory.update") ||
        auth.identity.permissions.includes("webhooks.manage"))
    ))
      await refreshBookingCalendars(
        auth.identity.organizationId,
        new Date(range.data.from),
        new Date(range.data.to),
        resourceId.data ? [resourceId.data] : undefined,
      );
    return inventoryJson(auth.identity,
      {
        ...(await listBookingSchedule(
          auth.identity.organizationId,
          new Date(range.data.from),
          new Date(range.data.to),
          resourceId.data,
        )),
        organizationSlug: auth.identity.organization.slug,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return bookingFailure(error);
  }
}
export async function POST(request: Request) {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return Response.json({ error: "invalid-json" }, { status: 400 });
  }
  const parsed = createBookingSchema.safeParse(raw);
  if (!parsed.success)
    return Response.json({ error: "invalid-booking" }, { status: 422 });
  const auth = await requireResourcePermission(
    request,
    "assignments.manage",
    parsed.data.resourceId,
  );
  if (auth.response) return auth.response;
  try {
    const occurrences = expandBookingOccurrences(parsed.data);
    await refreshBookingCalendars(
      auth.identity.organizationId,
      occurrences[0].startsAt,
      occurrences.at(-1)!.endsAt,
      [parsed.data.resourceId],
    );
    const result = await createRoomBooking(
      auth.identity.organizationId,
      parsed.data,
      auth.identity.subject,
      auth.identity.name,
    );
    after(() => runBookingCycle());
    await deliverBookingChanges(
      auth.identity.organizationId,
      parsed.data.resourceId,
    );
    return Response.json(result, {
      status: result.replayed ? 200 : 201,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return bookingFailure(error);
  }
}
