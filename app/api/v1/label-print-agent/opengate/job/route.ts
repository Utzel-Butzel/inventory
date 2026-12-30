import { boundedPrintJson } from "@/lib/shared-label-print-contract";
import { printFailure, PrintFailure } from "@/lib/shared-label-printing";
import { gateIdentity, gateJob, noStore, startGateJob } from "@/lib/opengate-printing";

export async function POST(request: Request) {
  try {
    const printer = await gateIdentity(request);
    const input = gateJob.safeParse(await boundedPrintJson(request, 256));
    if (!input.success) throw new PrintFailure("Invalid job request.");
    const data = await startGateJob(printer, input.data);
    return new Response(data, { headers: {
      ...noStore, "Content-Type": "application/octet-stream", "Content-Length": String(data.length),
      "Content-Encoding": "identity",
    } });
  } catch (error) { return printFailure(error); }
}
