import { after } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/api-auth";
import { listBookingJobs, retryBookingJob } from "@/lib/booking-jobs";
import { bookingFailure } from "@/lib/room-booking-response";
import { runBookingCycle } from "@/lib/booking-worker-runtime";
export async function GET(request: Request) {
  const auth = await requirePermission(request, "inventory.update");
  if (auth.response) return auth.response;
  try {
    return Response.json(
      { jobs: await listBookingJobs(auth.identity.organizationId) },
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
    const { kind, id } = z
      .object({
        kind: z.enum(["mail", "calendar", "paper", "sync", "watch"]),
        id: z.string().min(1).max(200),
      })
      .parse(await request.json());
    if (kind !== "paper") z.string().uuid().parse(id);
    const access = await requirePermission(
      request,
      kind === "sync" || kind === "watch"
        ? "webhooks.manage"
        : "assignments.manage",
    );
    if (access.response) return access.response;
    const result = await retryBookingJob(
      auth.identity.organizationId,
      kind,
      id,
    );
    after(() => runBookingCycle());
    return Response.json(result);
  } catch (e) {
    return bookingFailure(e);
  }
}
