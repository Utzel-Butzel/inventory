import { and, eq, isNull, isNotNull, sql } from "drizzle-orm";
import { bookingMailJobs } from "@/db/booking-schema";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/api-auth";
export async function GET(request: Request) {
  const auth = await requirePermission(request, "inventory.update");
  if (auth.response) return auth.response;
  const [counts] = await db
    .select({
      pending: sql<number>`count(*)::int`,
      failed: sql<number>`count(*) filter (where ${isNotNull(
        bookingMailJobs.lastError,
      )})::int`,
    })
    .from(bookingMailJobs)
    .where(
      and(
        eq(bookingMailJobs.organizationId, auth.identity.organizationId),
        isNull(bookingMailJobs.completedAt),
      ),
    );
  return Response.json(
    {
      configured: Boolean(
        process.env.SMTP_HOST && process.env.NOTIFICATION_EMAIL_FROM,
      ),
      ...counts,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
