import { requireResourcePermission } from "@/lib/api-auth";
import { bookableResourceSchema } from "@/lib/room-booking-contract";
import { setBookableResource } from "@/lib/room-bookings";
import { bookingFailure } from "@/lib/room-booking-response";

export async function PUT(request: Request) {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return Response.json({ error: "invalid-json" }, { status: 400 });
  }
  const parsed = bookableResourceSchema.safeParse(raw);
  if (!parsed.success)
    return Response.json({ error: "invalid-room" }, { status: 422 });
  const auth = await requireResourcePermission(
    request,
    "inventory.update",
    parsed.data.resourceId,
  );
  if (auth.response) return auth.response;
  try {
    return Response.json(
      await setBookableResource(
        auth.identity.organizationId,
        parsed.data.resourceId,
        parsed.data.enabled,
        {
          policy: parsed.data.policy,
          inheritPolicy: parsed.data.inheritPolicy,
          ...(auth.identity.permissions.includes("inventory.location.read") && {
            building: parsed.data.building, floor: parsed.data.floor,
          }),
          kind: parsed.data.kind,
          capacity: parsed.data.capacity,
          features: parsed.data.features,
        },
      ),
    );
  } catch (error) {
    return bookingFailure(error);
  }
}
