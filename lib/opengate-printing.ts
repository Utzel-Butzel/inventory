import "server-only";
import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import {
  agentPrinter, claimSharedPrint, controlSharedPrint, printHash, PrintFailure,
} from "@/lib/shared-label-printing";
import { printerCreateSchema } from "@/lib/shared-label-print-contract";
import { PTOUCH_MAX_JOB_BYTES } from "@/lib/ptouch-raster";

export const gateSetup = printerCreateSchema.pick({ name: true, location: true, tape: true });
export const gatePair = z.object({ code: z.string().regex(/^[A-F0-9]{20}$/) }).strict();
export const gatePoll = z.object({
  claimId: z.uuid(),
  state: z.enum(["ready", "busy", "unreachable", "error"]),
}).strict();
export const gateJob = z.object({ id: z.uuid(), claimId: z.uuid() }).strict();
export const noStore = { "Cache-Control": "no-store" };

export async function createPairing(organizationId: string, input: z.output<typeof gateSetup>) {
  const id = randomUUID();
  const code = randomBytes(10).toString("hex").toUpperCase();
  // Pending printers are invisible and cannot accept work. The code and the
  // permanent agent credential never coexist, even during concurrent redemption.
  await db.execute(sql`DELETE FROM label_printers WHERE opengate AND pairing_expires_at <= now()`);
  const [row] = await db.execute(sql`
    INSERT INTO label_printers (id, organization_id, name, location, kind, tape_width,
      opengate, token_hash, pairing_expires_at, agent_version)
    VALUES (${id},${organizationId},${input.name},${input.location},'ptouch',${input.tape},
      true,${printHash("opengate:" + code)},now()+interval '10 minutes',2)
    RETURNING pairing_expires_at`);
  return { id, code, expiresAt: row.pairing_expires_at };
}

export async function redeemPairing(code: string) {
  const token = "iprt_" + randomBytes(32).toString("base64url");
  const [updated] = await db.execute(sql`
    UPDATE label_printers p SET token_hash=${printHash(token)}, pairing_expires_at=NULL
    FROM organizations o WHERE p.organization_id=o.id AND NOT o.is_read_only
      AND p.enabled AND p.opengate AND p.pairing_expires_at>now()
      AND p.token_hash=${printHash("opengate:" + code)}
    RETURNING p.id`);
  if (!updated) throw new PrintFailure("Invalid or expired pairing code.", 403);
  return token;
}

export async function gateIdentity(request: Request) {
  const printer = await agentPrinter(request);
  if (!printer.opengate || printer.kind !== "ptouch") throw new PrintFailure("OpenGate required.", 403);
  return String(printer.id);
}

export async function pollGate(printerId: string, { state, claimId }: z.output<typeof gatePoll>) {
  const telemetry = {
    host: "OpenGate", transport: "opengate", device: "Brother PT-P710BT", state,
    tape: null, cancellation: "transfer",
    detail: state === "error" ? "device_error" : state === "unreachable" ? "connection" : "none",
  };
  // Do not run queue cleanup or read raster payloads on every idle heartbeat.
  await db.execute(sql`UPDATE label_printers SET last_seen_at=now(),status_checked_at=now(),
    agent_status=${JSON.stringify(telemetry)}::jsonb
    WHERE id=${printerId} AND enabled AND (last_seen_at IS NULL OR last_seen_at<now()-interval '12 seconds'
      OR status_requested_at>status_checked_at OR agent_status->>'state' IS DISTINCT FROM ${state})`);
  if (state !== "ready") return null;
  const [work] = await db.execute(sql`SELECT 1 FROM label_print_jobs WHERE printer_id=${printerId}
    AND (status='queued' OR (status='claimed' AND (claim_id=${claimId} OR claimed_at<now()-interval '5 minutes'))) LIMIT 1`);
  if (!work) return null;
  const job = await claimSharedPrint(printerId, claimId, 2);
  if (!job) return null;
  // Only return small, fixed-format metadata here. USB is reserved before start.
  return String(job.id) + " " + Buffer.byteLength(String(job.data), "base64");
}

export async function startGateJob(printerId: string, { id, claimId }: z.output<typeof gateJob>) {
  const control = await controlSharedPrint(printerId, id, claimId, "start");
  if (!control.mayPrint) throw new PrintFailure("Job cancelled or already started.", 409);
  const [job] = await db.execute(sql`SELECT j.payload,j.payload_hash FROM label_print_jobs j
    JOIN label_printers p ON p.id=j.printer_id
    WHERE j.id=${id} AND j.printer_id=${printerId} AND j.claim_id=${claimId} AND j.status='claimed'
      AND j.format='ptouch' AND j.expires_at>now() AND p.enabled AND p.opengate`);
  if (!job || typeof job.payload !== "string") throw new PrintFailure("Job unavailable.", 409);
  const data = Buffer.from(job.payload, "base64");
  if (!data.length || data.length > PTOUCH_MAX_JOB_BYTES || printHash(data) !== job.payload_hash)
    throw new PrintFailure("Invalid print payload.", 422);
  return data;
}
