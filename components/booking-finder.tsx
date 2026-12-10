"use client";
import { useEffect, useState, useRef } from "react";
import { useT } from "next-i18next/client";
import { fetchJson } from "@/lib/client-types";
import { Button, Card } from "@/components/ui";
import { OrganizationLink as Link } from "@/components/organization-routing";
import {
  BookingResourcePanel,
  bookingField,
  bookingLocalInput,
} from "@/components/booking-resource-panel";
import type { BookingSearchResult } from "@/lib/booking-workplace-contract";
export function BookingFinder({ canBook }: { canBook: boolean }) {
  const { t } = useT("bookings");
  const [from, setFrom] = useState(() =>
      bookingLocalInput(new Date(Date.now() + 300000)),
    ),
    [to, setTo] = useState(() =>
      bookingLocalInput(new Date(Date.now() + 2100000)),
    ),
    [q, setQ] = useState(""),
    [building, setBuilding] = useState(""),
    [floor, setFloor] = useState(""),
    [kind, setKind] = useState(""),
    [features, setFeatures] = useState(""),
    [people, setPeople] = useState(1),
    [onlyFree, setOnlyFree] = useState(true),
    [rooms, setRooms] = useState<BookingSearchResult[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [selected, setSelected] = useState(""),
    [searched, setSearched] = useState(false);
  const revision = useRef(0);
  const controller = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      controller.current?.abort();
    },
    [],
  );
  async function search() {
    const current = ++revision.current;
    controller.current?.abort();
    controller.current = new AbortController();
    setBusy(true);
    setError("");
    setNotice("");
    setSelected("");
    try {
      const params = new URLSearchParams({
        from: new Date(from).toISOString(),
        to: new Date(to).toISOString(),
        q,
        building,
        floor,
        kind,
        features,
        people: String(people),
      });
      const result = await fetchJson<{ rooms: BookingSearchResult[] }>(
        "/api/v1/bookings/search?" + params,
        { signal: controller.current.signal },
      );
      if (current === revision.current) {
        setRooms(result.rooms);
        setSearched(true);
      }
    } catch {
      if (current === revision.current) {
        setRooms([]);
        setError("load");
      }
    } finally {
      if (current === revision.current) setBusy(false);
    }
  }
  const filtered = rooms.filter(
    (r) => !onlyFree || r.availability === "available",
  );
  return (
    <main className="app-page mx-auto max-w-7xl space-y-6 px-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">{t("workplace.finder")}</h1>
          <p className="text-muted">{t("workplace.finderHint")}</p>
        </div>
        <div className="flex gap-4">
          <Link href="/map">{t("workplace.map")}</Link>
          <Link href="/bookings">{t("title")}</Link>
        </div>
      </div>
      <Card className="p-5">
        <form
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            void search();
          }}
        >
          <label>
            {t("workplace.from")}
            <input
              required
              type="datetime-local"
              className={bookingField}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </label>
          <label>
            {t("workplace.to")}
            <input
              required
              type="datetime-local"
              className={bookingField}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          <label>
            {t("workplace.people")}
            <input
              required
              type="number"
              min={1}
              max={10000}
              className={bookingField}
              value={people}
              onChange={(e) => setPeople(Number(e.target.value))}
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
          <label>
            {t("workplace.query")}
            <input
              maxLength={160}
              className={bookingField}
              value={q}
              onChange={(e) => setQ(e.target.value)}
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
            {t("workplace.floor")}
            <input
              maxLength={120}
              className={bookingField}
              value={floor}
              onChange={(e) => setFloor(e.target.value)}
            />
          </label>
          <label>
            {t("workplace.features")}
            <input
              maxLength={1000}
              className={bookingField}
              value={features}
              onChange={(e) => setFeatures(e.target.value)}
            />
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={onlyFree}
              onChange={(e) => setOnlyFree(e.target.checked)}
            />
            {t("workplace.onlyFree")}
          </label>
          <Button type="submit" disabled={busy}>
            {busy ? t("loading") : t("workplace.search")}
          </Button>
        </form>
      </Card>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{t("errors." + error)}</p>}
      {searched && !busy && (
        <p role="status">
          {t("workplace.results", { count: filtered.length })}
          {rooms.some((r) => r.availability === "unknown") &&
            " " + t("workplace.unknownHint")}
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {filtered.map((room) => (
          <Card className="space-y-3 p-5" key={room.resourceId}>
            <h2 className="text-xl font-semibold">{room.name}</h2>
            <p>
              {[room.building, room.floor, room.location]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <p>
              {t("workplace.kinds." + room.kind)}
              {room.capacity
                ? " · " + t("workplace.capacity", { count: room.capacity })
                : ""}
            </p>
            <p className="text-sm text-muted">{room.features}</p>
            <p>{t("workplace.availability." + room.availability)}</p>
            <div className="flex flex-wrap gap-3">
              <Button
                disabled={busy || room.availability !== "available"}
                onClick={() =>
                  setSelected(
                    selected === room.resourceId ? "" : room.resourceId,
                  )
                }
              >
                {t("workplace.select")}
              </Button>
              <Link href={"/bookings?room=" + room.resourceId}>
                {t("workplace.schedule")}
              </Link>
              <Link href={"/map?resource=" + room.resourceId}>
                {t("workplace.map")}
              </Link>
            </div>
            {selected === room.resourceId && (
              <BookingResourcePanel
                key={room.resourceId + from + to}
                resourceId={room.resourceId}
                canBook={canBook}
                initialFrom={from}
                initialTo={to}
                initialPeople={people}
                onBooked={() => {
                  void search();
                  setNotice(t("saved"));
                }}
              />
            )}
          </Card>
        ))}
      </div>
    </main>
  );
}
