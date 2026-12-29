"use client";
import { useState } from "react";
import { useT } from "next-i18next/client";
import { fetchJson } from "@/lib/client-types";
import { Button, Card } from "@/components/ui";
import { OrganizationLink as Link } from "@/components/organization-routing";
import {
  bookingField,
  bookingLocalInput,
} from "@/components/booking-resource-panel";
import type { bookingUsageReport } from "@/lib/booking-reports";
type Report = Awaited<ReturnType<typeof bookingUsageReport>>;
export function BookingReports() {
  const { t } = useT("bookings");
  const [from, setFrom] = useState(() =>
      bookingLocalInput(new Date(Date.now() - 30 * 86400000)).slice(0, 10),
    ),
    [to, setTo] = useState(() => bookingLocalInput(new Date()).slice(0, 10)),
    [building, setBuilding] = useState(""),
    [kind, setKind] = useState(""),
    [report, setReport] = useState<Report | null>(null),
    [query, setQuery] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const columns = [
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
  return (
    <main className="app-page mx-auto max-w-7xl space-y-5 p-6">
      <div className="flex justify-between gap-3">
        <h1 className="text-3xl font-semibold">{t("workplace.reports")}</h1>
        <Link href="/bookings">{t("title")}</Link>
      </div>
      <p className="text-muted">{t("workplace.reportHint")}</p>
      <Card className="p-5">
        <form
          className="flex flex-wrap items-end gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            try {
              const end = new Date(to + "T00:00");
              end.setDate(end.getDate() + 1);
              const params = new URLSearchParams({
                from: new Date(from + "T00:00").toISOString(),
                to: end.toISOString(),
                building,
                kind,
              }).toString();
              setReport(
                await fetchJson<Report>("/api/v1/bookings/reports?" + params),
              );
              setQuery(params);
            } catch (e) {
              setError(e instanceof Error ? e.message : "load");
              setReport(null);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            {t("workplace.from")}
            <input
              required
              type="date"
              className={bookingField}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label>
            {t("workplace.to")}
            <input
              required
              type="date"
              className={bookingField}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          <label>
            {t("workplace.building")}
            <input
              maxLength={160}
              className={bookingField}
              value={building}
              onChange={(e) => setBuilding(e.target.value)}
            />
          </label>
          <label>
            {t("workplace.kind")}
            <select
              className={bookingField}
              value={kind}
              onChange={(e) => setKind(e.target.value)}
            >
              {["", "room", "desk", "parking", "equipment"].map((k) => (
                <option key={k} value={k}>
                  {t("workplace.kinds." + (k || "all"))}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" disabled={busy}>
            {t("workplace.evaluate")}
          </Button>
        </form>
      </Card>
      {error && (
        <p role="alert">
          {t("errors." + error, { defaultValue: t("errors.load") })}
        </p>
      )}
      {report && (
        <>
          <a
            className="inline-block underline"
            href={"/api/v1/bookings/reports?" + query + "&format=csv"}
          >
            {t("workplace.export")}
          </a>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="mb-3 text-left">
                {new Date(report.from).toLocaleDateString()} –{" "}
                {new Date(
                  new Date(report.to).getTime() - 1,
                ).toLocaleDateString()}
              </caption>
              <thead>
                <tr>
                  <th className="p-3 text-left">{t("workplace.resource")}</th>
                  {columns.map((c) => (
                    <th key={c} className="p-3 text-right">
                      {t("workplace.metrics." + c)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.rooms.map((room) => (
                  <tr className="border-t border-border" key={room.resourceId}>
                    <th className="p-3 text-left font-normal">
                      <Link href={"/bookings?room=" + room.resourceId}>
                        {room.name}
                      </Link>
                      <div className="text-muted">
                        {[room.building, room.floor]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </th>
                    {columns.map((c) => (
                      <td className="p-3 text-right tabular-nums" key={c}>
                        {room[c]}
                        {c === "occupancyPercent" ? " %" : ""}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!report.rooms.length && (
            <p>{t("workplace.results", { count: 0 })}</p>
          )}
        </>
      )}
    </main>
  );
}
