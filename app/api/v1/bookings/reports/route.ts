import { z } from "zod";
import { requirePermission } from "@/lib/api-auth";
import { bookingUsageReport } from "@/lib/booking-reports";
import { bookingCsvCell } from "@/lib/booking-workplace-contract";
import { bookingFailure } from "@/lib/room-booking-response";
export async function GET(request: Request) {
  const auth = await requirePermission(request, "inventory.update");
  if (auth.response) return auth.response;
  const access = await requirePermission(request, "assignments.read");
  if (access.response) return access.response;
  try {
    const input = z
      .object({
        from: z.string().datetime({ offset: true }),
        to: z.string().datetime({ offset: true }),
        building: z.string().max(160).default(""),
        kind: z.enum(["", "room", "desk", "parking", "equipment"]).default(""),
        format: z.enum(["json", "csv"]).default("json"),
      })
      .refine(
        (v) =>
          Date.parse(v.to) > Date.parse(v.from) &&
          Date.parse(v.to) - Date.parse(v.from) <= 366 * 86400000,
      )
      .parse(Object.fromEntries(new URL(request.url).searchParams));
    const canReadLocation = auth.identity.permissions.includes("inventory.location.read");
    if (input.building && !canReadLocation) {
      return Response.json({ error: "Missing permission to filter by building." }, { status: 403 });
    }
    const report = await bookingUsageReport(
      auth.identity.organizationId,
      new Date(input.from),
      new Date(input.to),
      input.building,
      input.kind,
    );
    if (!canReadLocation) report.rooms = report.rooms.map((room) => ({ ...room, building: "", floor: "" }));
    if (input.format === "csv") {
      const keys = [
        "name",
        "building",
        "floor",
        "kind",
        "meetings",
        "reservedMinutes",
        "confirmedMinutes",
        "occupancyPercent",
        "checkedIn",
        "noShows",
        "cancelled",
        "spontaneous",
        "pending",
      ] as const;
      return new Response(
        "\uFEFF" +
          [
            keys.join(","),
            ...report.rooms.map((r) =>
              keys.map((k) => bookingCsvCell(r[k])).join(","),
            ),
          ].join("\r\n"),
        {
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="booking-usage.csv"',
            "Cache-Control": "no-store",
          },
        },
      );
    }
    return Response.json(report, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return bookingFailure(e);
  }
}
