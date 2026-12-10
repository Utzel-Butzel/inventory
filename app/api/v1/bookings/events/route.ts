import { requirePermission } from "@/lib/api-auth";
import { bookingEventStream } from "@/lib/booking-events";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(request: Request) {
  const auth = await requirePermission(request, "assignments.read");
  if (auth.response) return auth.response;
  return bookingEventStream(request, auth.identity.organizationId, async () => {
    const current = await requirePermission(request, "assignments.read");
    return Boolean(
      current.identity?.organizationId === auth.identity.organizationId,
    );
  });
}
