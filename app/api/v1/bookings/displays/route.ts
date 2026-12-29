import { z } from "zod";
import { requirePermission } from "@/lib/api-auth";
import {
  listBookingDisplays,
  revokeBookingDisplay,
  saveBookingDisplay,
} from "@/lib/booking-displays";
import { bookingFailure } from "@/lib/room-booking-response";
export async function GET(request: Request) {
  const auth = await requirePermission(request, "assignments.read");
  if (auth.response) return auth.response;
  try {
    const displays = await listBookingDisplays(auth.identity.organizationId);
    return Response.json(
      {
        displays:
          new URL(request.url).searchParams.get("summary") === "true"
            ? displays.map((d) => ({ id: d.id, name: d.name }))
            : displays,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return bookingFailure(e);
  }
}
export async function POST(request: Request) {
  const auth = await requirePermission(request, "inventory.update");
  if (auth.response) return auth.response;
  try {
    return Response.json(
      await saveBookingDisplay(
        auth.identity.organizationId,
        await request.json(),
      ),
    );
  } catch (e) {
    return bookingFailure(e);
  }
}
export async function DELETE(request: Request) {
  const auth = await requirePermission(request, "inventory.update");
  if (auth.response) return auth.response;
  const input = z
    .object({ id: z.string().uuid(), remove: z.boolean().default(false) })
    .safeParse(await request.json().catch(() => null));
  if (!input.success)
    return Response.json({ error: "invalid-display" }, { status: 422 });
  try {
    await revokeBookingDisplay(
      auth.identity.organizationId,
      input.data.id,
      input.data.remove,
    );
    return Response.json({ ok: true });
  } catch (e) {
    return bookingFailure(e);
  }
}
