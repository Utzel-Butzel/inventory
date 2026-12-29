import { z } from "zod";
import { readBookingRsvp, replyBookingRsvp } from "@/lib/booking-rsvp";
import { bookingFailure } from "@/lib/room-booking-response";
const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  try {
    return Response.json(await readBookingRsvp((await params).token), {
      headers,
    });
  } catch (error) {
    return bookingFailure(error);
  }
}
export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  try {
    const { response } = z
      .object({ response: z.enum(["accepted", "declined", "tentative"]) })
      .strict()
      .parse(await request.json());
    return Response.json(
      await replyBookingRsvp((await params).token, response),
      { headers },
    );
  } catch (error) {
    return bookingFailure(error);
  }
}
