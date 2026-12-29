import { and, eq, gt } from "drizzle-orm";
import { createHash } from "node:crypto";
import { z } from "zod";
import { bookingOAuthStates, bookingConnections } from "@/db/booking-schema";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/api-auth";
import { bookingBaseUrl } from "@/lib/booking-displays";
import { calendarOAuthToken } from "@/lib/booking-calendar-provider";
import { encryptCalendarCredentials } from "@/lib/booking-calendar-sync";
import { decryptSecret } from "@/lib/secret-encryption";
import { BookingError, writable } from "@/lib/room-bookings";
import { bookingFailure } from "@/lib/room-booking-response";
import { organizationPath } from "@/lib/organization-path";
export async function GET(
  request: Request,
  context: { params: Promise<{ provider: string }> },
) {
  const auth = await requirePermission(request, "webhooks.manage");
  if (auth.response) return auth.response;
  if (auth.identity.kind !== "session")
    return Response.json({ error: "session-required" }, { status: 403 });
  try {
    const provider = z
        .enum(["google", "microsoft"])
        .parse((await context.params).provider),
      params = new URL(request.url).searchParams;
    const state = z.string().min(40).max(100).parse(params.get("state")),
      code = z.string().min(1).max(4096).parse(params.get("code"));
    const [pending] = await db
      .delete(bookingOAuthStates)
      .where(
        and(
          eq(
            bookingOAuthStates.hash,
            createHash("sha256").update(state).digest("hex"),
          ),
          eq(bookingOAuthStates.actor, auth.identity.subject),
          eq(bookingOAuthStates.organizationId, auth.identity.organizationId),
          eq(bookingOAuthStates.provider, provider),
          gt(bookingOAuthStates.expiresAt, new Date()),
        ),
      )
      .returning();
    if (!pending) throw new BookingError("oauth-state-invalid", 403);
    const credentials = await calendarOAuthToken(provider, {
      grant_type: "authorization_code",
      code,
      redirect_uri: `${bookingBaseUrl()}/api/v1/bookings/oauth/${provider}/callback`,
      code_verifier: decryptSecret(
        pending.encryptedVerifier,
        "BOOKING_ENCRYPTION_KEY",
      ),
    });
    if (!credentials.refreshToken)
      throw new BookingError("calendar-reconnect-required", 422);
    await db.transaction(async (tx) => {
      await writable(tx, auth.identity.organizationId);
      await tx.insert(bookingConnections).values({
        organizationId: auth.identity.organizationId,
        name: provider === "google" ? "Google Calendar" : "Microsoft 365",
        provider,
        workspace: pending.workspace,
        encryptedCredentials: encryptCalendarCredentials(credentials),
      });
    });
    return Response.redirect(
      `${bookingBaseUrl()}${organizationPath(
        auth.identity.organization.slug,
        "/bookings/settings",
      )}`,
      303,
    );
  } catch (e) {
    return bookingFailure(e);
  }
}
