import { eq } from "drizzle-orm";
import { z } from "zod";
import { bookingPreferences } from "@/db/booking-schema";
import { requirePermission } from "@/lib/api-auth";
import { db } from "@/lib/db";
import { writable } from "@/lib/room-bookings";
import { bookingFailure } from "@/lib/room-booking-response";
export async function GET(request: Request) {
  const auth = await requirePermission(request, "inventory.update");
  if (auth.response) return auth.response;
  const [prefs] = await db
    .select()
    .from(bookingPreferences)
    .where(eq(bookingPreferences.organizationId, auth.identity.organizationId));
  return Response.json({
    publicBookingEnabled: prefs?.publicBookingEnabled ?? false,
  });
}
export async function PUT(request: Request) {
  const auth = await requirePermission(request, "inventory.update");
  if (auth.response) return auth.response;
  const input = z
    .object({ publicBookingEnabled: z.boolean() })
    .strict()
    .safeParse(await request.json().catch(() => null));
  if (!input.success)
    return Response.json({ error: "invalid-preferences" }, { status: 422 });
  try {
    await db.transaction(async (tx) => {
      await writable(tx, auth.identity.organizationId);
      await tx
        .insert(bookingPreferences)
        .values({ organizationId: auth.identity.organizationId, ...input.data })
        .onConflictDoUpdate({
          target: bookingPreferences.organizationId,
          set: input.data,
        });
    });
    return Response.json(input.data);
  } catch (e) {
    return bookingFailure(e);
  }
}
