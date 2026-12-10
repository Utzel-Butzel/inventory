import { after } from "next/server";
import { z } from "zod";
import { receiveCalendarHook } from "@/lib/booking-calendar-push";
import { runBookingCycle } from "@/lib/booking-worker-runtime";
export const maxDuration = 300;
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const id = z
    .string()
    .uuid()
    .safeParse((await context.params).id);
  if (!id.success) return new Response(null, { status: 404 });
  const validation = new URL(request.url).searchParams.get("validationToken");
  if (validation && validation.length <= 2048)
    return new Response(validation, {
      headers: { "Content-Type": "text/plain" },
    });
  try {
    if (!(await receiveCalendarHook(id.data, request)))
      return new Response(null, { status: 403 });
    after(() => runBookingCycle());
    return new Response(null, { status: 202 });
  } catch {
    return new Response(null, { status: 400 });
  }
}
