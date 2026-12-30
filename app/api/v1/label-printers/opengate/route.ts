import { z } from "zod";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { requireSessionPermission } from "@/lib/api-auth";
import { boundedPrintJson } from "@/lib/shared-label-print-contract";
import { checkPrintMutation, printFailure, PrintFailure } from "@/lib/shared-label-printing";
import { createPairing, gateSetup, noStore } from "@/lib/opengate-printing";

export async function POST(request: Request) {
  const auth = await requireSessionPermission(request, "tokens.manage");
  if (auth.response) return auth.response;
  try {
    checkPrintMutation(request, auth.identity);
    const input = gateSetup.safeParse(await boundedPrintJson(request, 1024));
    if (!input.success) throw new PrintFailure("Invalid OpenGate printer.");
    return Response.json(await createPairing(auth.identity.organizationId, input.data),
      { status: 201, headers: noStore });
  } catch (error) { return printFailure(error); }
}

export async function DELETE(request: Request) {
  const auth = await requireSessionPermission(request, "tokens.manage");
  if (auth.response) return auth.response;
  try {
    checkPrintMutation(request, auth.identity);
    const input = z.object({ id: z.uuid() }).strict().safeParse(await boundedPrintJson(request, 128));
    if (!input.success) throw new PrintFailure("Invalid pairing.");
    // A late cancellation must not remove a printer which just came online.
    await db.execute(sql`DELETE FROM label_printers WHERE id=${input.data.id}
      AND organization_id=${auth.identity.organizationId} AND opengate AND pairing_expires_at IS NOT NULL`);
    return Response.json({ ok: true });
  } catch (error) { return printFailure(error); }
}
