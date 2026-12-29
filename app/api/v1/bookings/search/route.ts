import { inventoryJson } from "@/lib/inventory-field-access";
import { requirePermission } from "@/lib/api-auth";
import { bookingSearchSchema } from "@/lib/booking-workplace-contract";
import { searchBookableResources } from "@/lib/booking-search";
import { bookingFailure } from "@/lib/room-booking-response";
export async function GET(request: Request) {
  const auth = await requirePermission(request, "assignments.read");
  if (auth.response) return auth.response;
  try {
    const input = bookingSearchSchema.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    return inventoryJson(auth.identity,
      await searchBookableResources(auth.identity.organizationId, input, auth.identity.permissions.includes("inventory.location.read")),
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return bookingFailure(e);
  }
}
