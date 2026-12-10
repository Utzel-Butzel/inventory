"use client";
import { useState, useRef, useEffect } from "react";
import { useT } from "next-i18next/client";
import { fetchJson } from "@/lib/client-types";
import { Button } from "@/components/ui";
import type { BookingSearchResult } from "@/lib/booking-workplace-contract";
export const bookingLocalInput = (date: Date) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
export const bookingField =
  "mt-1 w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm";
export function BookingResourcePanel({
  resourceId,
  canBook,
  initialFrom,
  initialTo,
  initialPeople = 1,
  onBooked,
}: {
  resourceId: string;
  canBook: boolean;
  initialFrom?: string;
  initialTo?: string;
  initialPeople?: number;
  onBooked?: () => void;
}) {
  const { t } = useT("bookings");
  const [from, setFrom] = useState(
      initialFrom ?? bookingLocalInput(new Date(Date.now() + 300000)),
    ),
    [to, setTo] = useState(
      initialTo ?? bookingLocalInput(new Date(Date.now() + 2100000)),
    ),
    [title, setTitle] = useState(""),
    [people, setPeople] = useState(initialPeople),
    [room, setRoom] = useState<BookingSearchResult | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(false),
    [notice, setNotice] = useState("");
  const command = useRef<{ payload: string; id: string } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setRoom(null);
    setNotice("");
    setError("");
    setLoading(false);
    if (!from || !to) return;
    let url: string;
    try {
      url =
        "/api/v1/bookings/search?" +
        new URLSearchParams({
          resourceId,
          from: new Date(from).toISOString(),
          to: new Date(to).toISOString(),
          people: String(people),
        });
    } catch {
      return;
    }
    setLoading(true);
    const timer = setTimeout(() => {
      void fetchJson<{ rooms: BookingSearchResult[] }>(url, {
        signal: controller.signal,
      })
        .then((v) => {
          if (!controller.signal.aborted) setRoom(v.rooms[0] ?? null);
        })
        .catch(() => {
          if (!controller.signal.aborted) setError("load");
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [resourceId, from, to, people]);
  return (
    <section
      aria-label={t("workplace.bookResource")}
      className="space-y-3 rounded-xl border border-border p-4"
    >
      <h3 className="font-semibold">{t("workplace.bookResource")}</h3>
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          setNotice("");
          try {
            const body = {
              resourceId,
              title,
              startsAt: new Date(from).toISOString(),
              endsAt: new Date(to).toISOString(),
              attendeeCount: people,
            };
            const payload = JSON.stringify(body);
            if (command.current?.payload !== payload)
              command.current = { payload, id: crypto.randomUUID() };
            await fetchJson("/api/v1/bookings", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ ...body, id: command.current.id }),
            });
            setNotice(t("saved"));
            setRoom(null);
            onBooked?.();
          } catch (e) {
            setError(e instanceof Error ? e.message : "save");
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="block text-sm">
          {t("workplace.from")}
          <input
            required
            type="datetime-local"
            className={bookingField}
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label className="block text-sm">
          {t("workplace.to")}
          <input
            required
            type="datetime-local"
            className={bookingField}
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
        <label className="block text-sm">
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
        {room ? (
          <p role="status">
            {room.name} · {t("workplace.availability." + room.availability)}
          </p>
        ) : (
          !notice &&
          !error && (
            <p>
              {t(loading ? "workplace.searching" : "workplace.notBookable")}
            </p>
          )
        )}
        {room?.features && (
          <p className="text-sm text-muted">{room.features}</p>
        )}
        {canBook && (
          <>
            <label className="block text-sm">
              {t("workplace.meetingTitle")}
              <input
                required
                maxLength={160}
                className={bookingField}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <Button
              type="submit"
              disabled={busy || room?.availability !== "available"}
            >
              {t("workplace.book")}
            </Button>
          </>
        )}
        {error && (
          <p role="alert">
            {t("errors." + error, { defaultValue: t("errors.save") })}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
      </form>
    </section>
  );
}
