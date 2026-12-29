import { BookingRecurrenceError } from "@/lib/booking-platform-contract";
import { ZodError } from "zod";
import { CalendarProviderError } from "@/lib/booking-calendar-provider";
import { BookingError } from "@/lib/room-bookings";

export function bookingFailure(error: unknown) {
  return Response.json(
    {
      error:
        error instanceof BookingError || error instanceof CalendarProviderError
          ? error.code
          : error instanceof BookingRecurrenceError
            ? error.message
            : error instanceof ZodError
              ? "invalid-booking"
              : "booking-failed",
    },
    {
      status:
        error instanceof BookingError || error instanceof CalendarProviderError
          ? error.status
          : error instanceof ZodError || error instanceof BookingRecurrenceError
            ? 422
            : 500,
    },
  );
}
