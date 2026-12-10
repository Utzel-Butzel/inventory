"use client";

import {
  CalendarDays,
  Clock3,
  DoorOpen,
  Monitor,
  Plus,
  RefreshCw,
} from "lucide-react";
import { useT } from "next-i18next/client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  OrganizationLink as Link,
  useOrganizationHref,
} from "@/components/organization-routing";
import { Button, Card, cn } from "@/components/ui";
import { QrCode, canEncodeQr } from "@/components/label-codes";
import {
  BookingEditForm,
  BookingCommunicationFields,
  parseBookingEmails,
} from "@/components/booking-edit-form";
import { fetchJson } from "@/lib/client-types";
import {
  bookingStatus,
  type Booking,
  type BookingAction,
  type BookingSchedule,
} from "@/lib/room-booking-contract";

const localInput = (date: Date) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
const field =
  "mt-1 w-full rounded-xl border border-border bg-surface px-3 py-2.5 text-sm text-foreground";
const emptySchedule: BookingSchedule = {
  rooms: [],
  bookings: [],
  generatedAt: "",
  organizationSlug: "",
  range: { from: "", to: "" },
};

export function RoomBookingManager({
  initialRoom,
  canBook,
  canConfigure,
}: {
  initialRoom: string;
  canBook: boolean;
  canConfigure: boolean;
}) {
  const { t, i18n } = useT("bookings");
  const href = useOrganizationHref();
  const [schedule, setSchedule] = useState(emptySchedule);
  const [roomId, setRoomId] = useState(initialRoom);
  const [day, setDay] = useState(() => localInput(new Date()).slice(0, 10));
  const [now, setNow] = useState(() => new Date());
  const [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false);
  const [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [loadError, setLoadError] = useState("");
  const [title, setTitle] = useState("");
  const [editing, setEditing] = useState<Booking | null>(null);
  const [emails, setEmails] = useState("");
  const [reminder, setReminder] = useState("");
  const [monthlyMode, setMonthlyMode] = useState("date");
  const [frequency, setFrequency] = useState("once"),
    [count, setCount] = useState(4),
    [attendees, setAttendees] = useState(1);
  const [start, setStart] = useState(() =>
    localInput(new Date(Date.now() + 5 * 60000)),
  );
  const [end, setEnd] = useState(() =>
    localInput(new Date(Date.now() + 35 * 60000)),
  );
  const [configure, setConfigure] = useState(false),
    [display, setDisplay] = useState(false);
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<
    { id: string; name: string; location: string | null }[]
  >([]);
  const [searchError, setSearchError] = useState(false);
  const [origin, setOrigin] = useState("");
  const requestRevision = useRef(0);
  const pendingBooking = useRef<{ payload: string; id: string } | null>(null);
  const locale = i18n.resolvedLanguage ?? "en";
  const format = (date: string) =>
    new Intl.DateTimeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
      day: "2-digit",
      month: "short",
    }).format(new Date(date));
  const room = schedule.rooms.find((r) => r.resourceId === roomId);
  const status = bookingStatus(schedule.bookings, roomId, now);
  const visibleBookings = schedule.bookings.filter(
    (b) =>
      b.resourceId === roomId &&
      Date.parse(b.startsAt) < new Date(`${day}T23:59:59.999`).getTime() &&
      Date.parse(b.endsAt) > new Date(`${day}T00:00`).getTime(),
  );
  const bookingUrl = origin
    ? `${origin}${href(`/bookings?room=${roomId}`)}`
    : "";

  const load = useCallback(async () => {
    const revision = ++requestRevision.current;
    const from = new Date(`${day}T00:00`),
      to = new Date(from);
    to.setDate(to.getDate() + 1);
    // Include today as well, so a future-day selection never changes the live status.
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    try {
      const selected = await fetchJson<BookingSchedule>(
        `/api/v1/bookings?${new URLSearchParams({
          from: from.toISOString(),
          to: to.toISOString(),
        })}`,
        { cache: "no-store" },
      );
      const current =
        from.getTime() === today.getTime()
          ? selected
          : await fetchJson<BookingSchedule>(
              `/api/v1/bookings?${new URLSearchParams({
                from: today.toISOString(),
                to: tomorrow.toISOString(),
              })}`,
              { cache: "no-store" },
            );
      if (revision !== requestRevision.current) return;
      const bookings = [
        ...new Map(
          [...selected.bookings, ...current.bookings].map((b) => [b.id, b]),
        ).values(),
      ].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
      setSchedule({ ...current, bookings });
      setRoomId((id) => id || selected.rooms[0]?.resourceId || "");
      setNow(new Date());
      setLoadError("");
    } catch {
      if (revision === requestRevision.current) {
        setLoadError(t("errors.load"));
        setSchedule(emptySchedule);
      }
    } finally {
      if (revision === requestRevision.current) setLoading(false);
    }
  }, [day, t]);

  useEffect(() => {
    const revision = requestRevision;
    setOrigin(window.location.origin);
    void load();
    const interval = setInterval(() => void load(), 30000);
    const events = new EventSource("/api/v1/bookings/events");
    events.addEventListener("changed", () => void load());
    events.addEventListener("revoked", () => {
      events.close();
      void load();
    });
    return () => {
      clearInterval(interval);
      events.close();
      revision.current++;
    };
  }, [load]);
  useEffect(() => {
    if (!configure) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      setSearchError(false);
      void fetchJson<{ resources: typeof results }>(
        `/api/v1/resources?${new URLSearchParams({
          q: search,
          pageSize: "20",
          media: "cover",
        })}`,
        { signal: abort.signal },
      )
        .then((data) => {
          if (!abort.signal.aborted) setResults(data.resources);
        })
        .catch(() => {
          if (!abort.signal.aborted) {
            setResults([]);
            setSearchError(true);
          }
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [configure, search]);

  async function mutate(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      await load();
      setNotice(t("saved"));
    } catch (failure) {
      const code = failure instanceof Error ? failure.message : "";
      setError(t(`errors.${code}`, { defaultValue: t("errors.save") }));
    } finally {
      setBusy(false);
    }
  }
  function create(startsAt: string, endsAt: string, planned = false) {
    const body = {
      resourceId: roomId,
      title: title.trim() || t("quickTitle"),
      startsAt,
      endsAt,
      attendeeCount: attendees,
      attendeeEmails: parseBookingEmails(emails),
      reminderMinutes: reminder ? Number(reminder) : null,
      ...(planned && frequency !== "once"
        ? {
            recurrence: {
              frequency,
              ...(frequency === "monthly" ? { monthlyMode } : {}),
              count,
              timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            },
          }
        : {}),
    };
    const payload = JSON.stringify(body);
    if (pendingBooking.current?.payload !== payload)
      pendingBooking.current = { payload, id: crypto.randomUUID() };
    const id = pendingBooking.current.id;
    return mutate(async () => {
      await fetchJson("/api/v1/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, id }),
      });
      pendingBooking.current = null;
      setTitle("");
    });
  }
  const update = (booking: Booking, action: BookingAction) =>
    mutate(() =>
      fetchJson(`/api/v1/bookings/${booking.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action),
      }),
    );
  const enable = (resourceId: string, enabled: boolean) =>
    mutate(() =>
      fetchJson("/api/v1/bookings/rooms", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resourceId, enabled }),
      }),
    );

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-brand">
            {t("eyebrow")}
          </p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight">
            {t("title")}
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-muted">
            {t("description")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            onClick={() => void load()}
            disabled={busy}
            aria-label={t("refresh")}
          >
            <RefreshCw className="size-4" />
          </Button>
          <Button
            variant="secondary"
            onClick={() => setDisplay(!display)}
            aria-expanded={display}
          >
            <Monitor className="size-4" />
            {t("display.title")}
          </Button>
          <a
            href={href("/bookings/settings")}
            className="inline-flex items-center rounded-xl border border-border px-4 py-2 text-sm"
          >
            {t("platform.settings")}
          </a>
          <Link
            className="rounded-xl border border-border px-4 py-2 text-sm"
            href="/bookings/find"
          >
            {t("workplace.finder")}
          </Link>
          {canConfigure && (
            <Link
              className="rounded-xl border border-border px-4 py-2 text-sm"
              href="/bookings/reports"
            >
              {t("workplace.reports")}
            </Link>
          )}
          {canConfigure && (
            <Button
              variant="secondary"
              onClick={() => setConfigure(!configure)}
              aria-expanded={configure}
            >
              <Plus className="size-4" />
              {t("configure")}
            </Button>
          )}
        </div>
      </header>
      {(error || loadError) && (
        <p
          role="alert"
          className="rounded-xl border border-danger-border bg-danger-soft p-4 text-sm text-danger"
        >
          {error || loadError}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-success">
          {notice}
        </p>
      )}
      {editing && (
        <BookingEditForm
          key={editing.id}
          booking={editing}
          rooms={schedule.rooms}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      )}
      {display && (
        <Card className="space-y-3 p-5">
          <h2 className="font-semibold">{t("display.title")}</h2>
          <p className="text-sm text-muted">{t("display.setup")}</p>
          <p className="text-sm text-muted">{t("display.refresh")}</p>
          {room && (
            <div className="flex items-center gap-4">
              {bookingUrl && canEncodeQr(bookingUrl) && (
                <QrCode
                  value={bookingUrl}
                  quietZoneModules={4}
                  className="size-28 shrink-0"
                  ariaLabel={t("display.qr")}
                />
              )}
              <div className="min-w-0">
                <p className="font-medium">{room.name}</p>
                <a href={bookingUrl} className="break-all text-sm text-brand">
                  {bookingUrl}
                </a>
                <p className="mt-1 text-xs text-muted">{t("display.login")}</p>
              </div>
            </div>
          )}
        </Card>
      )}
      {configure && canConfigure && (
        <Card className="space-y-3 p-5">
          <h2 className="font-semibold">{t("configure")}</h2>
          <p className="text-sm text-muted">{t("configureHint")}</p>
          <label className="block text-sm">
            {t("search")}
            <input
              className={field}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          {searchError && (
            <p role="alert" className="text-sm text-danger">
              {t("errors.load")}
            </p>
          )}
          <div className="max-h-64 divide-y divide-border overflow-y-auto">
            {results.map((r) => {
              const enabled = schedule.rooms.some(
                (room) => room.resourceId === r.id,
              );
              return (
                <div
                  key={r.id}
                  className="flex items-center justify-between gap-3 py-3"
                >
                  <div>
                    <p className="text-sm font-medium">{r.name}</p>
                    <p className="text-xs text-muted">{r.location}</p>
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void enable(r.id, !enabled)}
                  >
                    {t(enabled ? "disable" : "enable")}
                  </Button>
                </div>
              );
            })}
          </div>
        </Card>
      )}
      {loading ? (
        <p role="status" className="py-12 text-center text-muted">
          {t("loading")}
        </p>
      ) : !schedule.rooms.length ? (
        <Card className="p-12 text-center">
          <DoorOpen className="mx-auto mb-4 size-10 text-muted" />
          <h2 className="font-semibold">{t("empty")}</h2>
          <p className="mt-2 text-sm text-muted">{t("emptyHint")}</p>
        </Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
          <aside className="space-y-3" aria-label={t("rooms")}>
            {schedule.rooms.map((r) => {
              const current = bookingStatus(
                schedule.bookings,
                r.resourceId,
                now,
              ).current;
              return (
                <button
                  key={r.resourceId}
                  onClick={() => {
                    setRoomId(r.resourceId);
                    setNotice("");
                  }}
                  aria-pressed={roomId === r.resourceId}
                  className={cn(
                    "w-full rounded-2xl border p-4 text-left transition",
                    roomId === r.resourceId
                      ? "border-brand bg-brand-soft"
                      : "border-border bg-surface hover:border-border-strong",
                  )}
                >
                  <p className="font-semibold">{r.name}</p>
                  <p className="mt-1 truncate text-xs text-muted">
                    {r.location || t("resource")}
                  </p>
                  <span
                    className={cn(
                      "mt-3 inline-flex items-center gap-2 text-xs font-semibold",
                      current ? "text-danger" : "text-success",
                    )}
                  >
                    <span className="size-2 rounded-full bg-current" />
                    {r.resourceStatus && r.resourceStatus !== "available"
                      ? t("workplace.availability.unavailable")
                      : t(current ? "occupied" : "available")}
                  </span>
                </button>
              );
            })}
          </aside>
          {!room ? (
            <p role="alert">{t("roomMissing")}</p>
          ) : (
            <div className="min-w-0 space-y-5">
              <Card
                className={cn(
                  "overflow-hidden border-t-4",
                  status.current ? "border-t-danger" : "border-t-success",
                )}
              >
                <div className="p-5 sm:p-7">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <Link
                        href={`/inventory/${room.resourceId}`}
                        className="text-sm text-muted hover:underline"
                      >
                        {room.name}
                      </Link>
                      <h2
                        className={cn(
                          "mt-2 text-4xl font-semibold tracking-tight",
                          status.current ? "text-danger" : "text-success",
                        )}
                      >
                        {room.resourceStatus &&
                        room.resourceStatus !== "available"
                          ? t("workplace.availability.unavailable")
                          : t(status.current ? "occupied" : "available")}
                      </h2>
                    </div>
                    <DoorOpen className="size-9 text-muted" />
                  </div>
                  <p className="mt-4 text-lg font-medium">
                    {status.current?.title ?? t("ready")}
                  </p>
                  <p className="mt-1 text-sm text-muted">
                    {status.current
                      ? t("until", { time: format(status.current.endsAt) })
                      : status.next
                        ? t("freeUntil", { time: format(status.next.startsAt) })
                        : t("freeToday")}
                  </p>
                  {canBook &&
                    !loadError &&
                    room.calendarMode !== "read-only" &&
                    (status.current?.source !== "provider" ||
                      status.current.providerWritable) &&
                    !status.current?.transferHold &&
                    !status.current?.pendingAction && (
                      <div className="mt-5 flex flex-wrap gap-2">
                        {status.current ? (
                          <>
                            {!status.current.checkedInAt && (
                              <Button
                                disabled={busy}
                                onClick={() =>
                                  void update(status.current!, {
                                    action: "check-in",
                                  })
                                }
                              >
                                {t("checkIn")}
                              </Button>
                            )}
                            <Button
                              variant="secondary"
                              disabled={busy}
                              onClick={() =>
                                void update(status.current!, {
                                  action: "extend",
                                  endsAt: new Date(
                                    Date.parse(status.current!.endsAt) +
                                      15 * 60000,
                                  ).toISOString(),
                                })
                              }
                            >
                              {t("extend")}
                            </Button>
                            <Button
                              variant="secondary"
                              disabled={busy}
                              onClick={() =>
                                void update(status.current!, { action: "end" })
                              }
                            >
                              {t("end")}
                            </Button>
                          </>
                        ) : (
                          [15, 30, 60].map((minutes) => (
                            <Button
                              key={minutes}
                              variant="secondary"
                              disabled={
                                busy ||
                                (room.resourceStatus != null &&
                                  room.resourceStatus !== "available") ||
                                Boolean(
                                  status.next &&
                                  Date.now() + minutes * 60000 >
                                    Date.parse(status.next.startsAt),
                                )
                              }
                              onClick={() => {
                                const start = new Date();
                                void create(
                                  start.toISOString(),
                                  new Date(
                                    start.getTime() + minutes * 60000,
                                  ).toISOString(),
                                );
                              }}
                            >
                              <Clock3 className="size-4" />
                              {t("meetNow", { minutes })}
                            </Button>
                          ))
                        )}
                      </div>
                    )}
                </div>
              </Card>
              <div className="grid gap-5 xl:grid-cols-2">
                <Card className="p-5">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                    <h2 className="flex items-center gap-2 font-semibold">
                      <CalendarDays className="size-4" />
                      {t("schedule")}
                    </h2>
                    <input
                      type="date"
                      aria-label={t("date")}
                      value={day}
                      onChange={(e) => {
                        if (e.target.value) setDay(e.target.value);
                      }}
                      className="rounded-lg border border-border bg-surface px-2 py-1 text-sm"
                    />
                  </div>
                  <div className="divide-y divide-border">
                    {visibleBookings.length ? (
                      visibleBookings.map((b) => (
                        <article key={b.id} className="py-4">
                          <p className="text-xs font-medium text-muted">
                            {format(b.startsAt)} – {format(b.endsAt)}
                          </p>
                          <h3 className="mt-1 font-semibold">{b.title}</h3>
                          <p className="mt-1 text-xs text-muted">
                            {b.organizer}
                            {b.checkedInAt ? ` · ${t("checkedIn")}` : ""}
                          </p>
                          {b.source === "provider" && !b.providerWritable && (
                            <p className="mt-2 text-xs text-muted">
                              {t("platform.externalEvent")}
                            </p>
                          )}
                          {(b.syncState === "pending" ||
                            b.syncState === "error") && (
                            <p className="mt-2 text-xs">
                              {b.syncError
                                ? t(`errors.${b.syncError}`, {
                                    defaultValue: t("platform.syncPending"),
                                  })
                                : t("platform.syncPending")}
                            </p>
                          )}
                          {Boolean(b.attendeeEmails?.length) && (
                            <details className="mt-2 text-sm">
                              <summary>{t("manage.participantStatus")}</summary>
                              <ul>
                                {b.attendeeEmails!.map((email) => (
                                  <li key={email}>
                                    {email} ·{" "}
                                    {t(
                                      `manage.responses.${
                                        b.attendeeResponses?.[email] ??
                                        "pending"
                                      }`,
                                    )}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                          {canBook &&
                            b.pendingAction === "move" &&
                            !b.transferHold && (
                              <button
                                className="mr-4 mt-2 text-xs underline"
                                disabled={busy}
                                onClick={() =>
                                  void update(b, { action: "abort-move" })
                                }
                              >
                                {t("workplace.abortMove")}
                              </button>
                            )}
                          {Boolean(b.attendeeCount) && (
                            <p className="text-xs text-muted">
                              {b.attendeeCount} {t("platform.people")}
                            </p>
                          )}
                          {canBook &&
                            (b.source !== "provider" || b.providerWritable) &&
                            !b.transferHold &&
                            !b.pendingAction &&
                            Date.parse(b.endsAt) > now.getTime() && (
                              <button
                                className="mr-4 mt-2 text-xs underline"
                                disabled={busy}
                                onClick={() => setEditing(b)}
                              >
                                {t("workflow.edit")}
                              </button>
                            )}
                          {canBook &&
                            b.seriesId &&
                            (b.source !== "provider" || b.providerWritable) &&
                            !b.transferHold &&
                            Date.parse(b.endsAt) > now.getTime() && (
                              <button
                                className="mr-4 mt-2 text-xs underline"
                                disabled={busy}
                                onClick={() =>
                                  void update(b, {
                                    action: "cancel-series",
                                    scope: "following",
                                  })
                                }
                              >
                                {t("manage.cancelFollowing")}
                              </button>
                            )}
                          {canBook &&
                            b.seriesId &&
                            !b.transferHold &&
                            !b.pendingAction &&
                            (b.source !== "provider" || b.providerWritable) &&
                            Date.parse(b.endsAt) > now.getTime() && (
                              <button
                                disabled={busy}
                                className="mr-4 mt-2 text-xs underline"
                                onClick={() =>
                                  void update(b, {
                                    action: "cancel-series",
                                    scope: "future",
                                  })
                                }
                              >
                                {t("manage.cancelFuture")}
                              </button>
                            )}
                          {canBook &&
                            (b.source !== "provider" || b.providerWritable) &&
                            !b.transferHold &&
                            Date.parse(b.endsAt) > now.getTime() && (
                              <button
                                disabled={busy}
                                onClick={() =>
                                  void update(b, { action: "cancel" })
                                }
                                className="mt-2 text-xs font-semibold text-danger disabled:opacity-50"
                              >
                                {t("cancel")}
                              </button>
                            )}
                        </article>
                      ))
                    ) : (
                      <p className="py-7 text-sm text-muted">
                        {t("noBookings")}
                      </p>
                    )}
                  </div>
                </Card>
                {canBook &&
                  room.calendarMode !== "read-only" &&
                  (!room.resourceStatus ||
                    room.resourceStatus === "available") && (
                    <Card className="p-5">
                      <h2 className="font-semibold">{t("plan")}</h2>
                      <form
                        className="mt-4 space-y-4"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void create(
                            new Date(start).toISOString(),
                            new Date(end).toISOString(),
                            true,
                          );
                        }}
                      >
                        <label className="block text-sm">
                          {t("meetingTitle")}
                          <input
                            required
                            maxLength={160}
                            className={field}
                            value={title}
                            onChange={(e) => setTitle(e.target.value)}
                          />
                        </label>
                        <label className="block text-sm">
                          {t("start")}
                          <input
                            required
                            type="datetime-local"
                            className={field}
                            value={start}
                            onChange={(e) => setStart(e.target.value)}
                          />
                        </label>
                        <label className="block text-sm">
                          {t("endTime")}
                          <input
                            required
                            type="datetime-local"
                            className={field}
                            value={end}
                            min={start}
                            onChange={(e) => setEnd(e.target.value)}
                          />
                        </label>
                        <label className="block text-sm">
                          {t("platform.attendees")}
                          <input
                            className={field}
                            type="number"
                            min={1}
                            max={room.capacity ?? 10000}
                            required
                            value={attendees}
                            onChange={(e) =>
                              setAttendees(Number(e.target.value))
                            }
                          />
                        </label>
                        <label className="block text-sm">
                          {t("platform.recurrence")}
                          <select
                            className={field}
                            value={frequency}
                            onChange={(e) => setFrequency(e.target.value)}
                          >
                            {["once", "daily", "weekly", "monthly"].map((f) => (
                              <option key={f} value={f}>
                                {t(`platform.${f}`)}
                              </option>
                            ))}
                          </select>
                        </label>
                        {frequency === "monthly" && (
                          <label className="block text-sm">
                            {t("workflow.monthlyMode")}
                            <select
                              className={field}
                              value={monthlyMode}
                              onChange={(e) => setMonthlyMode(e.target.value)}
                            >
                              <option value="date">
                                {t("workflow.monthlyDate")}
                              </option>
                              <option value="weekday">
                                {t("workflow.monthlyWeekday")}
                              </option>
                            </select>
                          </label>
                        )}
                        <BookingCommunicationFields
                          emails={emails}
                          onEmails={setEmails}
                          reminder={reminder}
                          onReminder={setReminder}
                        />
                        {frequency !== "once" && (
                          <label className="block text-sm">
                            {t("platform.occurrences")}
                            <input
                              className={field}
                              type="number"
                              min={2}
                              max={52}
                              required
                              value={count}
                              onChange={(e) => setCount(Number(e.target.value))}
                            />
                          </label>
                        )}
                        <p className="text-xs text-muted">
                          {t("timeHint", {
                            zone: Intl.DateTimeFormat().resolvedOptions()
                              .timeZone,
                          })}
                        </p>
                        <Button
                          type="submit"
                          disabled={
                            busy || !room || new Date(end) <= new Date(start)
                          }
                          className="w-full"
                        >
                          {t("book")}
                        </Button>
                      </form>
                    </Card>
                  )}
              </div>
              <p className="text-xs text-muted">
                {schedule.generatedAt &&
                  t("updated", { time: format(schedule.generatedAt) })}
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
