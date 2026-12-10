import { eq, desc } from "drizzle-orm";
import { z } from "zod";
import {
  bookingPaperConnections,
  bookingPaperEvents,
} from "@/db/booking-schema";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/api-auth";
import {
  createPaperPairing,
  disconnectPaper,
} from "@/lib/booking-paperless-push";
import { bookingFailure } from "@/lib/room-booking-response";
export async function GET(request: Request) {
  const auth = await requirePermission(request, "inventory.update");
  if (auth.response) return auth.response;
  const rows = await db
    .select()
    .from(bookingPaperConnections)
    .where(
      eq(bookingPaperConnections.organizationId, auth.identity.organizationId),
    );
  const connections = [];
  for (const row of rows) {
    const events = await db
      .select({ event: bookingPaperEvents.payload })
      .from(bookingPaperEvents)
      .where(eq(bookingPaperEvents.connectionId, row.id))
      .orderBy(desc(bookingPaperEvents.createdAt))
      .limit(20);
    connections.push({
      id: row.id,
      displayId: row.displayId,
      name: row.name,
      state: row.lastState,
      error: row.lastError,
      pushedAt: row.lastPushedAt,
      events: events.map((e) => e.event),
    });
  }
  return Response.json({
    configured: Boolean(process.env.BOOKING_ENCRYPTION_KEY),
    connections,
  });
}
export async function POST(request: Request) {
  const auth = await requirePermission(request, "inventory.update");
  if (auth.response) return auth.response;
  try {
    const { displayId } = z
      .object({ displayId: z.string().uuid() })
      .parse(await request.json());
    return Response.json(
      await createPaperPairing(auth.identity.organizationId, displayId),
    );
  } catch (e) {
    return bookingFailure(e);
  }
}
export async function DELETE(request: Request) {
  const auth = await requirePermission(request, "inventory.update");
  if (auth.response) return auth.response;
  try {
    const { id } = z
      .object({ id: z.string().min(1).max(200) })
      .parse(await request.json());
    await disconnectPaper(auth.identity.organizationId, id);
    return Response.json({ ok: true });
  } catch (e) {
    return bookingFailure(e);
  }
}
