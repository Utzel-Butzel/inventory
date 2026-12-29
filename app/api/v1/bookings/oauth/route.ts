import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { bookingOAuthStates } from "@/db/booking-schema";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/api-auth";
import { bookingBaseUrl } from "@/lib/booking-displays";
import { calendarOAuthUrl } from "@/lib/booking-calendar-provider";
import { encryptSecret } from "@/lib/secret-encryption";
import { writable } from "@/lib/room-bookings";
import { bookingFailure } from "@/lib/room-booking-response";
export async function POST(request: Request) {
  const auth = await requirePermission(request, "webhooks.manage");
  if (auth.response) return auth.response;
  if (auth.identity.kind !== "session")
    return Response.json({ error: "session-required" }, { status: 403 });
  const input = z
    .object({
      provider: z.enum(["google", "microsoft"]),
      workspace: z.boolean(),
    })
    .safeParse(await request.json().catch(() => null));
  if (!input.success)
    return Response.json({ error: "invalid-provider" }, { status: 422 });
  try {
    const state = randomBytes(32).toString("base64url"),
      verifier = randomBytes(48).toString("base64url");
    const redirectUri = `${bookingBaseUrl()}/api/v1/bookings/oauth/${
      input.data.provider
    }/callback`;
    const url = calendarOAuthUrl(
      input.data.provider,
      redirectUri,
      state,
      createHash("sha256").update(verifier).digest("base64url"),
      input.data.workspace,
    );
    await db.transaction(async (tx) => {
      await writable(tx, auth.identity.organizationId);
      await tx.insert(bookingOAuthStates).values({
        hash: createHash("sha256").update(state).digest("hex"),
        organizationId: auth.identity.organizationId,
        actor: auth.identity.subject,
        provider: input.data.provider,
        workspace: input.data.workspace,
        encryptedVerifier: encryptSecret(verifier, "BOOKING_ENCRYPTION_KEY"),
        expiresAt: new Date(Date.now() + 600000),
      });
    });
    return Response.json({ url });
  } catch (e) {
    return bookingFailure(e);
  }
}
