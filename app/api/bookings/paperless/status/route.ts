import { receivePaperStatus } from "@/lib/booking-paperless-push";
import { bookingFailure } from "@/lib/room-booking-response";
export async function POST(request: Request) {
  try {
    return Response.json(
      await receivePaperStatus(
        await request.json(),
        request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? "",
      ),
    );
  } catch (e) {
    return bookingFailure(e);
  }
}
