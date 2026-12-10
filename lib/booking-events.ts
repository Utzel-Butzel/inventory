import "server-only";
import { sqlClient } from "@/lib/db";
const state = globalThis as typeof globalThis & {
  bookingEvents?: {
    listeners: Set<(org: string) => void>;
    ready: Promise<unknown>;
  };
};
export async function subscribeBookingEvents(listener: (org: string) => void) {
  if (!state.bookingEvents) {
    const listeners = new Set<(org: string) => void>();
    state.bookingEvents = {
      listeners,
      ready: sqlClient
        .listen("inventory_booking_changed", (org) => {
          for (const callback of listeners) callback(org);
        })
        .catch((error) => {
          state.bookingEvents = undefined;
          throw error;
        }),
    };
  }
  const current = state.bookingEvents;
  await current.ready;
  current.listeners.add(listener);
  return () => {
    current.listeners.delete(listener);
  };
}
export async function bookingEventStream(
  request: Request,
  org: string,
  authorize: () => Promise<boolean>,
) {
  let cleanup = () => {};
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder();
      let closed = false;
      let stop: (() => void) | undefined;
      let validating = false;
      let queued: ReturnType<typeof setTimeout> | undefined;
      const send = (event: string) => {
        if (!closed)
          controller.enqueue(encoder.encode(`event: ${event}\ndata: {}\n\n`));
      };
      const close = () => {
        if (closed) return;
        closed = true;
        stop?.();
        clearInterval(heartbeat);
        clearTimeout(lifetime);
        clearTimeout(queued);
        request.signal.removeEventListener("abort", close);
        try {
          controller.close();
        } catch {
          /* Reader cancellation already closed the stream. */
        }
      };
      cleanup = close;
      const check = async (event: string) => {
        if (validating || closed) return;
        validating = true;
        try {
          if (!(await authorize())) {
            send("revoked");
            close();
          } else send(event);
        } catch {
          send("unavailable");
          close();
        } finally {
          validating = false;
        }
      };
      const heartbeat = setInterval(() => void check("heartbeat"), 15000);
      const lifetime = setTimeout(close, 55000);
      request.signal.addEventListener("abort", close, { once: true });
      if (request.signal.aborted) close();
      try {
        stop = await subscribeBookingEvents((changed) => {
          if (changed !== org || closed) return;
          clearTimeout(queued);
          queued = setTimeout(() => void check("changed"), 100);
        });
        if (closed) stop();
        else await check("changed");
      } catch {
        close();
      }
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
