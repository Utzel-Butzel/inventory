import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { organizations, bookableResources } from "@/db/schema";
import { bookingPolicyScopes, bookingCalendars } from "@/db/booking-schema";
import { bookingPolicySchema } from "@/lib/booking-platform-contract";
import { requirePermission } from "@/lib/api-auth";
import { BookingError } from "@/lib/room-bookings";
import { bookingFailure } from "@/lib/room-booking-response";
const override = z
  .object({
    maxAdvanceDays: bookingPolicySchema.shape.maxAdvanceDays
      .removeDefault()
      .optional(),
    maxDurationMinutes: bookingPolicySchema.shape.maxDurationMinutes
      .removeDefault()
      .optional(),
    checkInGraceMinutes: bookingPolicySchema.shape.checkInGraceMinutes
      .removeDefault()
      .optional(),
    timeZone: bookingPolicySchema.shape.timeZone.removeDefault().optional(),
    allowGuests: z.boolean().optional(),
    externalCheckIn: z.boolean().optional(),
  })
  .strict();
export async function GET(request: Request) {
  const auth = await requirePermission(request, "inventory.update");
  if (auth.response) return auth.response;
  return Response.json(
    {
      scopes: await db
        .select()
        .from(bookingPolicyScopes)
        .where(
          eq(bookingPolicyScopes.organizationId, auth.identity.organizationId),
        ),
      defaults: bookingPolicySchema.parse({}),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
export async function PUT(request: Request) {
  const auth = await requirePermission(request, "inventory.update");
  if (auth.response) return auth.response;
  try {
    const input = z
      .object({ building: z.string().trim().max(160), policy: override })
      .strict()
      .parse(await request.json());
    const org = auth.identity.organizationId;
    await db.transaction(async (tx) => {
      const [organization] = await tx
        .select({ readOnly: organizations.isReadOnly })
        .from(organizations)
        .where(eq(organizations.id, org))
        .for("update");
      if (!organization || organization.readOnly)
        throw new BookingError("read-only", 403);
      await tx
        .insert(bookingPolicyScopes)
        .values({ organizationId: org, ...input })
        .onConflictDoUpdate({
          target: [
            bookingPolicyScopes.organizationId,
            bookingPolicyScopes.building,
          ],
          set: { policy: input.policy },
        });
      const rooms = await tx
        .select({ id: bookableResources.resourceId })
        .from(bookableResources)
        .where(
          and(
            eq(bookableResources.organizationId, org),
            input.building
              ? eq(bookableResources.building, input.building)
              : undefined,
          ),
        );
      if (rooms.length)
        await tx
          .update(bookingCalendars)
          .set({ lastSyncedAt: null })
          .where(
            and(
              eq(bookingCalendars.organizationId, org),
              inArray(
                bookingCalendars.resourceId,
                rooms.map((r) => r.id),
              ),
            ),
          );
    });
    return Response.json({ ok: true });
  } catch (e) {
    return bookingFailure(e);
  }
}
