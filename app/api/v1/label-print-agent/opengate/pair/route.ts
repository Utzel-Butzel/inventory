import { boundedPrintJson } from "@/lib/shared-label-print-contract";
import { printFailure, PrintFailure } from "@/lib/shared-label-printing";
import { gatePair, noStore, redeemPairing } from "@/lib/opengate-printing";

export async function POST(request: Request) {
  try {
    const input = gatePair.safeParse(await boundedPrintJson(request, 128));
    if (!input.success) throw new PrintFailure("Invalid pairing request.");
    return new Response(await redeemPairing(input.data.code), { headers: noStore });
  } catch (error) { return printFailure(error); }
}
