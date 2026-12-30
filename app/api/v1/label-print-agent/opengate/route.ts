import { boundedPrintJson } from "@/lib/shared-label-print-contract";
import { printFailure, PrintFailure } from "@/lib/shared-label-printing";
import { gateIdentity, gatePoll, noStore, pollGate } from "@/lib/opengate-printing";

export async function POST(request: Request) {
  try {
    const printer = await gateIdentity(request);
    const input = gatePoll.safeParse(await boundedPrintJson(request, 256));
    if (!input.success) throw new PrintFailure("Invalid poll.");
    const job = await pollGate(printer, input.data);
    return new Response(job, { status: job ? 200 : 204, headers: noStore });
  } catch (error) { return printFailure(error); }
}
