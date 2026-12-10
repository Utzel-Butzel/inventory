import { inventoryJson } from "@/lib/inventory-field-access";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { bookingDisplays } from "@/db/booking-schema";
import { requirePermission } from "@/lib/api-auth";
import { db } from "@/lib/db";
import { displaySchedule } from "@/lib/booking-displays";
import { signBookingToken } from "@/lib/booking-tokens";
import { displayOptionsSchema } from "@/lib/booking-platform-contract";
import { bookingFailure } from "@/lib/room-booking-response";
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requirePermission(request, "assignments.read");
  if (auth.response) return auth.response;
  const id = z
    .string()
    .uuid()
    .safeParse((await context.params).id);
  if (!id.success)
    return Response.json({ error: "invalid-display" }, { status: 422 });
  const [display] = await db
    .select()
    .from(bookingDisplays)
    .where(
      and(
        eq(bookingDisplays.organizationId, auth.identity.organizationId),
        eq(bookingDisplays.id, id.data),
      ),
    );
  if (!display)
    return Response.json({ error: "display-not-found" }, { status: 404 });
  try {
    return inventoryJson(auth.identity,
      await displaySchedule(
        signBookingToken(
          { ...display, options: displayOptionsSchema.parse(display.options) },
          "display",
        ),
        "display",
      ),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return bookingFailure(e);
  }
}
