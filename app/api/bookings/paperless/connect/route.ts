import { after } from "next/server";
import { z } from "zod";
import { connectPaper } from "@/lib/booking-paperless-push";
import { bookingFailure } from "@/lib/room-booking-response";
import { runBookingCycle } from "@/lib/booking-worker-runtime";
export const maxDuration = 300;
export async function POST(request: Request) {
  try {
    const { pairCode, grant } = z
      .object({
        pairCode: z.string().regex(/^[a-f0-9]{64}$/),
        grant: z.string().min(1).max(8192),
      })
      .parse(await request.json());
    const result = await connectPaper(pairCode, grant);
    after(() => runBookingCycle());
    return Response.json(result);
  } catch (e) {
    return bookingFailure(e);
  }
}
