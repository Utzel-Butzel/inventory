"use client";
import { ScreenArtwork } from "@/components/screen-artwork";
import { bookingArtworkResource } from "@/lib/screen-artwork";
import Image from "next/image";
import { useCallback, useEffect, useState, useRef, useMemo } from "react";
import { useT } from "next-i18next/client";
import { Temporal } from "@js-temporal/polyfill";
import { screenDocument } from "@/integrations/paperlesspaper/assets/screen-document.js";
import { QrCode, canEncodeQr, makeQrMatrix } from "@/components/label-codes";
import {
  bookingStatus,
  type Booking,
  type BookableRoom,
} from "@/lib/room-booking-contract";
import type { BookingDisplayOptions } from "@/lib/booking-platform-contract";
export type PublicBookingSchedule = {
  name: string;
  options: BookingDisplayOptions;
  rooms: BookableRoom[];
  bookings: Booking[];
  generatedAt: string;
  publicBooking: boolean;
  guestUrl: string | null;
};
const field = "w-full rounded-lg border border-current/25 bg-transparent p-3";
export function BookingPublic({
  token,
  mode,
}: {
  token: string;
  mode: "guest" | "display" | "print";
}) {
  const { t, i18n } = useT("bookings");
  const tr = (key: string) => t(`platform.${key}`);
  const [data, setData] = useState<PublicBookingSchedule | null>(null),
    [loadError, setLoadError] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [key, setKey] = useState(""),
    [now, setNow] = useState(() => new Date()),
    [roomId, setRoomId] = useState(""),
    [success, setSuccess] = useState(false);
  useEffect(() => {
    if (mode !== "guest") return;
    try {
      const storageKey = `booking-guest:${token.slice(0, 36)}`;
      let value = localStorage.getItem(storageKey);
      if (!value || !/^[a-f0-9]{64}$/.test(value)) {
        value = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
        localStorage.setItem(storageKey, value);
      }
      setKey(value);
    } catch {
      setError(tr("storageRequired"));
    }
  }, [token, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const endpoint = `/api/booking/${encodeURIComponent(token)}${
    mode === "display" ? "?mode=display" : ""
  }`;
  const revision = useRef(0);
  const load = useCallback(async () => {
    const current = ++revision.current;
    try {
      const response = await fetch(endpoint, {
        headers: key ? { "X-Booking-Guest": key } : {},
        cache: "no-store",
        signal: AbortSignal.timeout(20000),
      });
      const next = await response.json();
      if (!response.ok) throw new Error(next.error);
      if (current !== revision.current) return;
      setData(next);
      setLoadError("");
      setNow(new Date());
    } catch (e) {
      if (current !== revision.current) return;
      setLoadError(e instanceof Error ? e.message : "booking-failed");
    }
  }, [endpoint, key]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 30000);
    const events = new EventSource(
      `/api/booking/${encodeURIComponent(token)}/events?mode=${mode}`,
    );
    events.addEventListener("changed", () => void load());
    events.addEventListener("revoked", () => {
      events.close();
      void load();
    });
    return () => {
      clearInterval(timer);
      events.close();
      // This is a request sequence counter, intentionally invalidated at cleanup.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      revision.current++;
    };
  }, [load, token, mode]);
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);
  const pending = useRef<{ payload: string; id: string } | null>(null);
  const mutate = async (body: unknown, method = "POST") => {
    if (method === "POST") {
      const { id: _id, ...fields } = body as Record<string, unknown>;
      void _id;
      const payload = JSON.stringify(fields);
      if (pending.current?.payload !== payload)
        pending.current = { payload, id: crypto.randomUUID() };
      body = { ...fields, id: pending.current.id };
    }
    setBusy(true);
    setError("");
    setSuccess(false);
    try {
      const response = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json", "X-Booking-Guest": key },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (method === "POST") pending.current = null;
      setSuccess(true);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "booking-failed");
    } finally {
      setBusy(false);
    }
  };
  const opts = data?.options;
  const language = i18n.language;
  const minute = Math.floor(now.getTime() / 60000);
  const screen = useMemo(() => {
    if (mode !== "display" || !data?.options.design?.enabled || loadError) return null;
    const at = new Date(Math.max(minute * 60000, Date.parse(data.generatedAt)));
    try {
      const rooms = data.rooms.map(room => ({
        room,
        current: bookingStatus(data.bookings, room.resourceId, at).current,
        upcoming: data.bookings.filter(b => b.resourceId === room.resourceId && b.status === "confirmed" && Date.parse(b.startsAt) > at.getTime())
          .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt)).slice(0, 5),
      }));
      const url = data.guestUrl;
      if (data.options.design.mode === "visual" && data.options.design.visual) {
        return { visual: data.options.design.visual, resource: bookingArtworkResource({...data, language, rooms, qrMatrix:null}, url ?? "") };
      }
      return { doc: screenDocument(data.options.design, {
        ...data, language, rooms, qrMatrix: url && canEncodeQr(url) ? makeQrMatrix(url) : null,
      }) };
    } catch {
      return { doc: null };
    }
  }, [data, mode, language, minute, loadError]);
  if (screen?.visual) return <main className="h-dvh w-full"><ScreenArtwork template={screen.visual} resource={screen.resource} /></main>;
  if (screen) {
    return screen.doc
      ? <iframe sandbox="" referrerPolicy="no-referrer" title={data!.name} srcDoc={screen.doc} className="block h-dvh w-full border-0" />
      : <main role="alert" className="p-8">{t("screenEditor.renderError")}</main>;
  }
  const format = (date: string | Date) =>
    new Intl.DateTimeFormat(i18n.language, {
      timeZone: opts?.timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: opts?.timeFormat === "12",
    }).format(new Date(date));
  const actualRoom = roomId || data?.rooms[0]?.resourceId || "";
  const selected = data?.rooms.find((r) => r.resourceId === actualRoom);
  const errorText = (code: string) =>
    t(`errors.${code}`, { defaultValue: tr("unavailable") });
  return (
    <main
      className="min-h-dvh p-5 sm:p-10"
      style={{
        background: opts?.theme === "dark" ? "#111" : "#fff",
        color: opts?.theme === "dark" ? "#fff" : "#111",
      }}
    >
      <div className="mx-auto max-w-7xl space-y-8">
        <header className="flex flex-wrap items-center justify-between gap-5">
          <div>
            {opts?.logo && (
              <Image
                unoptimized
                width={256}
                height={80}
                src={opts.logo}
                alt=""
                className="mb-4 max-h-20 max-w-64 object-contain"
              />
            )}
            <h1 className="text-3xl font-semibold sm:text-5xl">
              {data?.name ?? tr("rooms")}
            </h1>
          </div>
          <time className="text-2xl tabular-nums">
            {data ? format(now) : "–:–"}
          </time>
        </header>
        {loadError ? (
          <div role="alert" className="rounded-2xl border-2 p-8 text-xl">
            {errorText(loadError)}
            <button className="ml-4 underline" onClick={() => void load()}>
              {tr("retry")}
            </button>
          </div>
        ) : !data ? (
          <p>{tr("loading")}</p>
        ) : (
          <>
            {mode === "print" && opts?.rotateDaily ? (
              <p>{tr("rotationHint")}</p>
            ) : mode === "print" ? (
              <section className="mx-auto max-w-2xl space-y-8 text-center">
                <h2 className="text-3xl">{tr("scanToBook")}</h2>
                <p>{data.rooms.map((r) => r.name).join(" · ")}</p>
                {data.guestUrl && canEncodeQr(data.guestUrl) ? (
                  <QrCode
                    value={data.guestUrl}
                    className="mx-auto size-72 bg-white p-3 text-black"
                  />
                ) : (
                  <p>{tr("qrUnavailable")}</p>
                )}
                <button
                  className="print:hidden rounded-lg border px-5 py-3"
                  onClick={() => window.print()}
                >
                  {tr("print")}
                </button>
              </section>
            ) : (
              <>
                <section
                  className={`grid gap-5 ${
                    opts?.layout === "grid"
                      ? "sm:grid-cols-2 xl:grid-cols-3"
                      : ""
                  }`}
                >
                  {data.rooms.map((room) => {
                    const { current, next } = bookingStatus(
                      data.bookings,
                      room.resourceId,
                      now,
                    );
                    return (
                      <article
                        key={room.resourceId}
                        className="rounded-2xl border-2 p-6"
                      >
                        <div className="flex flex-wrap justify-between gap-4">
                          <h2 className="text-2xl font-semibold">
                            {room.name}
                          </h2>
                          <strong className="rounded-full border-2 px-4 py-1 text-lg">
                            {room.resourceStatus &&
                            room.resourceStatus !== "available"
                              ? t("workplace.availability.unavailable")
                              : current
                                ? tr("occupied")
                                : tr("free")}
                          </strong>
                        </div>
                        <p className="mt-2 opacity-70">
                          {[
                            room.location,
                            room.capacity
                              ? `${room.capacity} ${tr("people")}`
                              : "",
                            room.features,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                        {current ? (
                          <div className="mt-6">
                            <h3 className="text-2xl">{current.title}</h3>
                            <p>
                              {format(current.startsAt)} –{" "}
                              {format(current.endsAt)}
                            </p>
                            {current.organizer && <p>{current.organizer}</p>}
                            {Boolean(current.attendeeCount) && (
                              <p>
                                {current.attendeeCount} {tr("people")}
                              </p>
                            )}
                          </div>
                        ) : (
                          <p className="mt-6 text-xl">
                            {next
                              ? `${tr("freeUntil")} ${format(next.startsAt)}`
                              : tr("freeToday")}
                          </p>
                        )}
                        {opts?.showCalendar && (
                          <ul className="mt-5 space-y-2">
                            {data.bookings
                              .filter(
                                (b) =>
                                  b.resourceId === room.resourceId &&
                                  Date.parse(b.startsAt) > now.getTime(),
                              )
                              .slice(0, 5)
                              .map((b) => (
                                <li
                                  key={b.id}
                                  className="flex justify-between gap-4 border-t pt-2"
                                >
                                  <span>{b.title}</span>
                                  <time className="shrink-0">
                                    {format(b.startsAt)}–{format(b.endsAt)}
                                  </time>
                                </li>
                              ))}
                          </ul>
                        )}
                      </article>
                    );
                  })}
                </section>
                {mode === "display" && opts?.showQr && data.guestUrl && (
                  <aside className="flex items-center gap-5 rounded-2xl border p-5">
                    {canEncodeQr(data.guestUrl) ? (
                      <QrCode
                        value={data.guestUrl}
                        className="size-36 shrink-0 bg-white p-2 text-black"
                      />
                    ) : (
                      <p>{tr("qrUnavailable")}</p>
                    )}
                    <div>
                      <h2 className="text-xl font-semibold">
                        {tr("scanToBook")}
                      </h2>
                      <p>{tr("scanHint")}</p>
                    </div>
                  </aside>
                )}
                {mode === "guest" && (
                  <section className="grid gap-8 lg:grid-cols-2">
                    <form
                      className="space-y-4 rounded-2xl border p-6"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const values = new FormData(event.currentTarget);
                        try {
                          const start = Temporal.PlainDateTime.from(
                            String(values.get("start")),
                          ).toZonedDateTime(opts!.timeZone);
                          const end = start.add({
                            minutes: Number(values.get("duration")),
                          });
                          void mutate({
                            id: crypto.randomUUID(),
                            resourceId: actualRoom,
                            title: String(values.get("title")),
                            startsAt: start.toInstant().toString(),
                            endsAt: end.toInstant().toString(),
                            attendeeCount: Number(values.get("attendees")),
                          });
                        } catch {
                          setError("invalid-booking-time");
                        }
                      }}
                    >
                      <h2 className="text-2xl font-semibold">
                        {tr("bookRoom")}
                      </h2>
                      <label className="block">
                        {tr("room")}
                        <select
                          className={field}
                          value={actualRoom}
                          onChange={(e) => setRoomId(e.target.value)}
                        >
                          {data.rooms.map((room) => (
                            <option
                              key={room.resourceId}
                              value={room.resourceId}
                            >
                              {room.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      {!selected?.policy?.allowGuests ||
                      selected?.calendarMode === "read-only" ||
                      (selected?.resourceStatus &&
                        selected.resourceStatus !== "available") ? (
                        <p>{tr("guestRoomDisabled")}</p>
                      ) : (
                        <>
                          <label className="block">
                            {tr("meetingTitle")}
                            <input
                              name="title"
                              className={field}
                              required
                              maxLength={160}
                            />
                          </label>
                          <label className="block">
                            {tr("start")} ({opts?.timeZone})
                            <input
                              key={data.name}
                              name="start"
                              type="datetime-local"
                              className={field}
                              required
                              defaultValue={Temporal.Now.zonedDateTimeISO(
                                opts!.timeZone,
                              )
                                .add({ minutes: 1 })
                                .toPlainDateTime()
                                .toString({ smallestUnit: "minute" })}
                            />
                          </label>
                          <label className="block">
                            {tr("duration")}
                            <input
                              name="duration"
                              type="number"
                              min={15}
                              max={selected.policy.maxDurationMinutes}
                              defaultValue={Math.min(
                                30,
                                selected.policy.maxDurationMinutes,
                              )}
                              className={field}
                              required
                            />
                          </label>
                          <label className="block">
                            {tr("attendees")}
                            <input
                              name="attendees"
                              type="number"
                              min={1}
                              max={selected.capacity ?? 10000}
                              defaultValue={1}
                              className={field}
                              required
                            />
                          </label>
                          <p className="text-sm opacity-70">
                            {tr("maxAdvance")}: {selected.policy.maxAdvanceDays}{" "}
                            {tr("days")}
                            {selected.policy.checkInGraceMinutes
                              ? ` · ${tr("checkInWithin")}: ${
                                  selected.policy.checkInGraceMinutes
                                } min`
                              : ""}
                          </p>
                          <button
                            disabled={busy || !key}
                            className="rounded-xl border-2 px-6 py-3 font-semibold disabled:opacity-40"
                          >
                            {tr("book")}
                          </button>
                        </>
                      )}
                      {error && <p role="alert">{errorText(error)}</p>}
                      {success && <p role="status">{tr("saved")}</p>}
                    </form>
                    <div className="space-y-4">
                      <h2 className="text-2xl font-semibold">
                        {tr("yourBookings")}
                      </h2>
                      {data.bookings
                        .filter((b) => b.mine)
                        .map((b) => (
                          <article
                            key={b.id}
                            className="space-y-3 rounded-2xl border p-5"
                          >
                            <h3 className="font-semibold">{b.title}</h3>
                            <p>
                              {new Intl.DateTimeFormat(i18n.language, {
                                timeZone: opts?.timeZone,
                                dateStyle: "medium",
                              }).format(new Date(b.startsAt))}{" "}
                              · {format(b.startsAt)}–{format(b.endsAt)}
                            </p>
                            {b.syncState === "pending" ||
                            b.syncState === "error" ? (
                              <p>{tr("syncPending")}</p>
                            ) : null}
                            <div className="flex flex-wrap gap-3">
                              {Date.parse(b.startsAt) <= now.getTime() &&
                                Date.parse(b.endsAt) > now.getTime() && (
                                  <>
                                    <button
                                      className="rounded-lg border p-2"
                                      disabled={
                                        busy || Boolean(b.pendingAction)
                                      }
                                      onClick={() =>
                                        void mutate(
                                          {
                                            id: b.id,
                                            action: {
                                              action: "extend",
                                              endsAt: new Date(
                                                Date.parse(b.endsAt) +
                                                  15 * 60000,
                                              ).toISOString(),
                                            },
                                          },
                                          "PATCH",
                                        )
                                      }
                                    >
                                      {t("extend")}
                                    </button>
                                    <button
                                      className="rounded-lg border p-2"
                                      disabled={
                                        busy || Boolean(b.pendingAction)
                                      }
                                      onClick={() =>
                                        void mutate(
                                          {
                                            id: b.id,
                                            action: { action: "end" },
                                          },
                                          "PATCH",
                                        )
                                      }
                                    >
                                      {t("end")}
                                    </button>
                                  </>
                                )}
                              {Date.parse(b.startsAt) <= now.getTime() &&
                                !b.checkedInAt && (
                                  <button
                                    disabled={busy}
                                    className="rounded-lg border p-2"
                                    onClick={() =>
                                      void mutate(
                                        {
                                          id: b.id,
                                          action: { action: "check-in" },
                                        },
                                        "PATCH",
                                      )
                                    }
                                  >
                                    {tr("checkIn")}
                                  </button>
                                )}
                              <button
                                disabled={busy}
                                className="rounded-lg border p-2"
                                onClick={() =>
                                  void mutate(
                                    { id: b.id, action: { action: "cancel" } },
                                    "PATCH",
                                  )
                                }
                              >
                                {tr("cancel")}
                              </button>
                            </div>
                          </article>
                        ))}
                    </div>
                  </section>
                )}
              </>
            )}
          </>
        )}
        <footer className="text-sm opacity-60">
          Open Inventory
          {data ? ` · ${tr("updated")}: ${format(data.generatedAt)}` : ""}
        </footer>
      </div>
    </main>
  );
}
