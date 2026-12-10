import { createHash, timingSafeEqual } from "node:crypto";
import { runBookingCycle } from "@/lib/booking-worker-runtime";
export const maxDuration = 300;
export async function POST(request: Request) {
  const secret = process.env.BOOKING_CRON_SECRET,
    provided =
      request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? "";
  if (
    !secret ||
    secret.length < 32 ||
    !timingSafeEqual(
      createHash("sha256").update(secret).digest(),
      createHash("sha256").update(provided).digest(),
    )
  )
    return Response.json({ error: "unauthorized" }, { status: 401 });
  await runBookingCycle();
  return Response.json({ ok: true });
}
