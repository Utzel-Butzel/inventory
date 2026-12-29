"use client";
import { BookingPolicyScopes } from "@/components/booking-policy-scopes";
import { BookingScreenEditor } from "@/components/booking-screen-editor";
import { BookingJobs } from "@/components/booking-jobs";
import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "next-i18next/client";
import { OrganizationLink as Link } from "@/components/organization-routing";
import { Button, Card } from "@/components/ui";
import {
  bookingPolicySchema,
  displayOptionsSchema,
  type BookingDisplayOptions,
} from "@/lib/booking-platform-contract";
import type { BookableRoom } from "@/lib/room-booking-contract";
import type { RemoteCalendar } from "@/lib/booking-calendar-provider";
const field =
  "mt-1 w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm";
type Display = {
  id: string;
  name: string;
  resourceIds: string[];
  options: BookingDisplayOptions;
  guestUrl: string;
  displayUrl: string;
  printUrl: string | null;
};
type Connection = { id: string; name: string; provider: string };
type Calendar = {
  id: string;
  resourceId: string;
  connectionId: string;
  lastSyncedAt: string | null;
  lastError: string | null;
  push?: { active: boolean; error: string | null };
};
type CalendarState = {
  connections: Connection[];
  calendars: Calendar[];
  configured: { google: boolean; microsoft: boolean; ical: boolean };
};
async function call<T>(
  url: string,
  body?: unknown,
  method = "POST",
): Promise<T> {
  const response = await fetch(
    url,
    body !== undefined
      ? {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : { cache: "no-store" },
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "booking-failed");
  return result;
}
export function BookingSettings({
  canConfigure,
  canIntegrate,
}: {
  canConfigure: boolean;
  canIntegrate: boolean;
}) {
  const { t } = useT("bookings");
  const displayForm = useRef<HTMLFormElement>(null);
  const tr = (key: string) => t(`platform.${key}`);
  const [mail, setMail] = useState<{
    configured: boolean;
    pending: number;
    failed: number;
  } | null>(null);
  const [papers, setPapers] = useState<{
    configured: boolean;
    connections: {
      id: string;
      displayId: string;
      name: string;
      state: string | null;
      error: string | null;
      events: {
        eventId: string;
        deviceId?: string;
        frameName?: string;
        state: string;
        occurredAt: string;
      }[];
    }[];
  }>({ configured: false, connections: [] });
  const [pairing, setPairing] = useState<{
    displayId: string;
    pairCode: string;
  } | null>(null);
  const [rooms, setRooms] = useState<BookableRoom[]>([]),
    [displays, setDisplays] = useState<Display[]>([]),
    [publicEnabled, setPublicEnabled] = useState(false),
    [calendars, setCalendars] = useState<CalendarState | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [saved, setSaved] = useState(false),
    [editing, setEditing] = useState<Display | null>(null),
    [discovery, setDiscovery] = useState<{
      id: string;
      items: RemoteCalendar[];
    } | null>(null),
    [selected, setSelected] = useState<string[]>([]);
  const load = useCallback(async () => {
    const schedule = await call<{ rooms: BookableRoom[] }>(
      "/api/v1/bookings?settings=true",
    );
    setRooms(schedule.rooms);
    if (canConfigure) {
      const [displayData, prefs] = await Promise.all([
        call<{ displays: Display[] }>("/api/v1/bookings/displays"),
        call<{ publicBookingEnabled: boolean }>("/api/v1/bookings/preferences"),
      ]);
      setMail(await call("/api/v1/bookings/mail"));
      setPapers(await call("/api/v1/bookings/paperless"));
      setDisplays(displayData.displays);
      setPublicEnabled(prefs.publicBookingEnabled);
    }
    if (canIntegrate)
      setCalendars(await call<CalendarState>("/api/v1/bookings/calendars"));
  }, [canConfigure, canIntegrate]);
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible")
        void load().catch((e) => setError(e.message));
    };
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => clearInterval(timer);
  }, [load]);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      await action();
      await load();
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "booking-failed");
    } finally {
      setBusy(false);
    }
  };
  const label = (key: string, control: React.ReactNode) => (
    <label className="block text-sm">
      {tr(key)}
      {control}
    </label>
  );
  return (
    <div className="space-y-8">
      <header>
        <Link href="/bookings" className="text-sm underline">
          ← {tr("back")}
        </Link>
        <h1 className="mt-4 text-3xl font-semibold">{tr("settings")}</h1>
        <p className="mt-2 text-muted">{tr("settingsHint")}</p>
      </header>
      {error && (
        <p role="alert" className="rounded-xl border border-red-300 p-4">
          {t(`errors.${error}`, { defaultValue: tr("unavailable") })}
        </p>
      )}
      {saved && <p role="status">{tr("saved")}</p>}
      {canConfigure && (
        <>
          <BookingJobs />
          <BookingPolicyScopes onSaved={load} />
        </>
      )}
      {canConfigure && (
        <>
          <Card className="space-y-5 p-6">
            <h2 className="text-xl font-semibold">{tr("publicAccess")}</h2>
            <p className="text-sm text-muted">{tr("publicAccessHint")}</p>
            <label className="flex items-center gap-3">
              <input
                type="checkbox"
                checked={publicEnabled}
                disabled={busy}
                onChange={(e) => {
                  const enabled = e.target.checked,
                    previous = publicEnabled;
                  setPublicEnabled(enabled);
                  void run(async () => {
                    try {
                      await call(
                        "/api/v1/bookings/preferences",
                        { publicBookingEnabled: enabled },
                        "PUT",
                      );
                    } catch (error) {
                      setPublicEnabled(previous);
                      throw error;
                    }
                  });
                }}
              />
              {tr("enablePublic")}
            </label>
          </Card>
          <section className="space-y-4">
            <h2 className="text-xl font-semibold">{tr("roomRules")}</h2>
            {rooms.map((room) => {
              const policy = bookingPolicySchema.parse(room.policy ?? {});
              return (
                <Card
                  key={`${room.resourceId}:${JSON.stringify(room.policy)}`}
                  className="p-6"
                >
                  <form
                    className="space-y-4"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const form = new FormData(e.currentTarget);
                      void run(() =>
                        call(
                          "/api/v1/bookings/rooms",
                          {
                            resourceId: room.resourceId,
                            enabled: true,
                            capacity: form.get("capacity")
                              ? Number(form.get("capacity"))
                              : null,
                            features: String(form.get("features")),
                            building: String(form.get("building") ?? ""),
                            floor: String(form.get("floor") ?? ""),
                            kind: String(form.get("kind") ?? "room"),
                            inheritPolicy: form.has("inherit"),
                            policy: {
                              maxAdvanceDays: Number(form.get("advance")),
                              maxDurationMinutes: Number(form.get("duration")),
                              checkInGraceMinutes: Number(form.get("grace")),
                              timeZone: String(form.get("timezone")),
                              allowGuests: form.has("guests"),
                              externalCheckIn: form.has("externalCheckIn"),
                            },
                          },
                          "PUT",
                        ),
                      );
                    }}
                  >
                    <h3 className="font-semibold">{room.name}</h3>
                    <div className="grid gap-4 sm:grid-cols-3">
                      <label>
                        {t("workplace.building")}
                        <input
                          name="building"
                          maxLength={160}
                          className={field}
                          defaultValue={room.building ?? ""}
                        />
                      </label>
                      <label>
                        {t("workplace.floor")}
                        <input
                          name="floor"
                          maxLength={120}
                          className={field}
                          defaultValue={room.floor ?? ""}
                        />
                      </label>
                      <label>
                        {t("workplace.kind")}
                        <select
                          name="kind"
                          className={field}
                          defaultValue={room.kind ?? "room"}
                        >
                          {["room", "desk", "parking", "equipment"].map((k) => (
                            <option value={k} key={k}>
                              {t("workplace.kinds." + k)}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <label className="flex gap-2">
                      <input
                        name="inherit"
                        type="checkbox"
                        defaultChecked={room.inheritPolicy ?? true}
                      />
                      {t("workplace.inheritRoom")}
                    </label>
                    <label className="flex gap-2">
                      <input
                        name="externalCheckIn"
                        type="checkbox"
                        defaultChecked={policy.externalCheckIn}
                      />
                      {t("workplace.policyFields.externalCheckIn")}
                    </label>

                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                      {label(
                        "capacity",
                        <input
                          name="capacity"
                          type="number"
                          min={1}
                          max={10000}
                          defaultValue={room.capacity ?? ""}
                          className={field}
                        />,
                      )}
                      {label(
                        "features",
                        <input
                          name="features"
                          defaultValue={room.features ?? ""}
                          maxLength={1000}
                          className={field}
                        />,
                      )}
                      {label(
                        "timeZone",
                        <input
                          name="timezone"
                          required
                          defaultValue={policy.timeZone}
                          className={field}
                        />,
                      )}
                      {label(
                        "maxAdvance",
                        <input
                          name="advance"
                          type="number"
                          min={1}
                          max={366}
                          required
                          defaultValue={policy.maxAdvanceDays}
                          className={field}
                        />,
                      )}
                      {label(
                        "maxDuration",
                        <input
                          name="duration"
                          type="number"
                          min={15}
                          max={1440}
                          required
                          defaultValue={policy.maxDurationMinutes}
                          className={field}
                        />,
                      )}
                      {label(
                        "checkInGrace",
                        <input
                          name="grace"
                          type="number"
                          min={0}
                          max={120}
                          required
                          defaultValue={policy.checkInGraceMinutes}
                          className={field}
                        />,
                      )}
                    </div>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        name="guests"
                        defaultChecked={policy.allowGuests}
                      />
                      {tr("allowGuests")}
                    </label>
                    <p className="text-sm text-muted">{tr("noShowHint")}</p>
                    <Button disabled={busy} type="submit">
                      {tr("save")}
                    </Button>
                  </form>
                </Card>
              );
            })}
          </section>
          <Card className="space-y-5 p-6">
            <h2 id="booking-displays" className="scroll-mt-20 text-xl font-semibold">{tr("displays")}</h2>
            {mail && (
              <p className="text-sm text-muted">
                {t(
                  mail.configured
                    ? "workflow.mailStatus"
                    : "workflow.mailSetup",
                  { pending: mail.pending, failed: mail.failed },
                )}
              </p>
            )}
            <p className="text-sm text-muted">{tr("displaysHint")}</p>
            <div className="space-y-4">
              {displays.map((display) => (
                <article
                  key={display.id}
                  className="space-y-3 rounded-xl border border-border p-4"
                >
                  <div className="flex flex-wrap justify-between gap-3">
                    <strong>{display.name}</strong>
                    <div className="flex gap-3">
                      <button
                        className="underline"
                        onClick={() => {
                          setEditing(display);
                          requestAnimationFrame(() => {
                            displayForm.current?.scrollIntoView({ block: "start" });
                            displayForm.current?.querySelector<HTMLInputElement>('[name="name"]')?.focus({ preventScroll: true });
                          });
                        }}
                      >
                        {tr("edit")}
                      </button>
                      <button
                        disabled={busy}
                        className="underline"
                        onClick={() =>
                          void run(() =>
                            call(
                              "/api/v1/bookings/displays",
                              { id: display.id, remove: false },
                              "DELETE",
                            ),
                          )
                        }
                      >
                        {tr("revoke")}
                      </button>
                      <button
                        disabled={busy}
                        className="underline"
                        onClick={() =>
                          void run(() =>
                            call(
                              "/api/v1/bookings/displays",
                              { id: display.id, remove: true },
                              "DELETE",
                            ),
                          )
                        }
                      >
                        {tr("delete")}
                      </button>
                    </div>
                  </div>
                  <div className="space-y-2 text-sm">
                    <p className="text-muted">{t("workflow.pushHint")}</p>
                    <Button
                      size="sm"
                      disabled={busy || !papers.configured}
                      onClick={() =>
                        void run(async () => {
                          const result = await call<{ pairCode: string }>(
                            "/api/v1/bookings/paperless",
                            { displayId: display.id },
                          );
                          setPairing({ displayId: display.id, ...result });
                        })
                      }
                    >
                      {t("workflow.pair")}
                    </Button>
                    {!papers.configured && (
                      <p>{t("workflow.pushUnconfigured")}</p>
                    )}
                    {pairing?.displayId === display.id && (
                      <label className="block">
                        {t("workflow.pairCode")}
                        <input
                          className={field}
                          readOnly
                          value={pairing.pairCode}
                          onFocus={(e) => e.target.select()}
                        />
                      </label>
                    )}
                    {papers.connections
                      .filter((p) => p.displayId === display.id)
                      .map((p) => (
                        <div key={p.id} className="rounded-lg border p-3">
                          <p>
                            {p.name} ·{" "}
                            {t(`workflow.states.${p.state}`, {
                              defaultValue: p.state ?? "—",
                            })}
                          </p>
                          {p.error && (
                            <p className="text-danger">
                              {t(`errors.${p.error}`, {
                                defaultValue: t("errors.save"),
                              })}
                            </p>
                          )}
                          <button
                            className="underline"
                            disabled={busy}
                            onClick={() =>
                              void run(() =>
                                call(
                                  "/api/v1/bookings/paperless",
                                  { id: p.id },
                                  "DELETE",
                                ),
                              )
                            }
                          >
                            {t("workflow.disconnect")}
                          </button>
                          {p.events.length > 0 && (
                            <details>
                              <summary>{t("workflow.delivery")}</summary>
                              <ul>
                                {p.events.map((event) => (
                                  <li key={event.eventId}>
                                    {event.frameName ??
                                      event.deviceId ??
                                      p.name}
                                    :{" "}
                                    {t(`workflow.states.${event.state}`, {
                                      defaultValue: event.state,
                                    })}{" "}
                                    ·{" "}
                                    {new Date(
                                      event.occurredAt,
                                    ).toLocaleString()}
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                        </div>
                      ))}
                  </div>
                  <div className="flex flex-wrap gap-4 text-sm">
                    <a
                      href={display.displayUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="underline"
                    >
                      {tr("openKiosk")}
                    </a>
                    {publicEnabled && display.options.publicBooking && (
                      <>
                        <a
                          href={display.guestUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="underline"
                        >
                          {tr("guestLink")}
                        </a>
                        {display.printUrl && display.options.showQr && (
                          <a
                            href={display.printUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="underline"
                          >
                            {tr("printSign")}
                          </a>
                        )}
                      </>
                    )}
                  </div>
                </article>
              ))}
            </div>
            <form
              key={editing?.id ?? "new"}
              ref={displayForm}
              className="space-y-4 border-t border-border pt-5"
              onSubmit={(e) => {
                e.preventDefault();
                const form = new FormData(e.currentTarget);
                void run(async () => {
                  const file = form.get("logo") as File;
                  let logo = editing?.options.logo ?? "";
                  if (form.has("removeLogo")) logo = "";
                  if (file?.size) {
                    if (
                      file.size > 200000 ||
                      !["image/png", "image/jpeg", "image/webp"].includes(
                        file.type,
                      )
                    )
                      throw new Error("invalid-logo");
                    logo = await new Promise<string>((resolve, reject) => {
                      const reader = new FileReader();
                      reader.onload = () => resolve(String(reader.result));
                      reader.onerror = reject;
                      reader.readAsDataURL(file);
                    });
                  }
                  const options = displayOptionsSchema.parse({
                    design: form.has("customDesign") || (editing?.options.design && form.get("designHtml"))
                      ? { enabled: form.has("customDesign"), html: String(form.get("designHtml") || " "), css: String(form.get("designCss")),
                          mode: form.get("designMode"), visual: JSON.parse(String(form.get("designVisual"))) }
                      : undefined,
                    layout: form.get("layout"),
                    theme: form.get("theme"),
                    timeZone: form.get("timezone"),
                    timeFormat: form.get("timeFormat"),
                    showQr: form.has("qr"),
                    publicBooking: form.has("public"),
                    rotateDaily: form.has("rotate"),
                    showCalendar: form.has("calendar"),
                    showTitles: form.has("titles"),
                    showOrganizer: form.has("organizer"),
                    logo,
                  });
                  await call("/api/v1/bookings/displays", {
                    ...(editing ? { id: editing.id } : {}),
                    name: String(form.get("name")),
                    resourceIds: form.getAll("rooms"),
                    options,
                  });
                  setEditing(null);
                });
              }}
            >
              <h3 className="font-semibold">
                {editing ? tr("editDisplay") : tr("newDisplay")}
              </h3>
              {label(
                "name",
                <input
                  name="name"
                  defaultValue={editing?.name ?? ""}
                  className={field}
                  maxLength={160}
                  required
                />,
              )}
              <fieldset className="space-y-2">
                <legend className="mb-2 text-sm">{tr("rooms")}</legend>
                <div className="grid gap-3 sm:grid-cols-2">
                  {rooms.map((room) => (
                    <label key={room.resourceId} className="flex gap-2">
                      <input
                        name="rooms"
                        type="checkbox"
                        value={room.resourceId}
                        defaultChecked={editing?.resourceIds.includes(
                          room.resourceId,
                        )}
                      />
                      {room.name}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {label(
                  "layout",
                  <select
                    name="layout"
                    defaultValue={editing?.options.layout ?? "single"}
                    className={field}
                  >
                    {["single", "list", "grid"].map((value) => (
                      <option key={value} value={value}>
                        {tr(value)}
                      </option>
                    ))}
                  </select>,
                )}
                {label(
                  "theme",
                  <select
                    name="theme"
                    defaultValue={editing?.options.theme ?? "light"}
                    className={field}
                  >
                    <option value="light">{tr("light")}</option>
                    <option value="dark">{tr("dark")}</option>
                  </select>,
                )}
                {label(
                  "timeZone",
                  <input
                    name="timezone"
                    className={field}
                    required
                    defaultValue={editing?.options.timeZone ?? "Europe/Berlin"}
                  />,
                )}
                {label(
                  "timeFormat",
                  <select
                    name="timeFormat"
                    defaultValue={editing?.options.timeFormat ?? "24"}
                    className={field}
                  >
                    <option value="24">{tr("clock24")}</option>
                    <option value="12">{tr("clock12")}</option>
                  </select>,
                )}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {(
                  [
                    ["qr", "showQr"],
                    ["public", "publicBooking"],
                    ["rotate", "rotateDaily"],
                    ["calendar", "showCalendar"],
                    ["titles", "showTitles"],
                    ["organizer", "showOrganizer"],
                  ] as const
                ).map(([name, key]) => (
                  <label key={name} className="flex gap-2">
                    <input
                      name={name}
                      type="checkbox"
                      defaultChecked={
                        editing?.options[key] ??
                        displayOptionsSchema.parse({})[key]
                      }
                    />
                    {tr(key)}
                  </label>
                ))}
              </div>
              {label(
                "logo",
                <input
                  name="logo"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className={field}
                />,
              )}
              {editing?.options.logo && (
                <label className="flex gap-2">
                  <input type="checkbox" name="removeLogo" />
                  {tr("removeLogo")}
                </label>
              )}
              <BookingScreenEditor options={editing?.options} rooms={rooms} publicEnabled={publicEnabled} />
              <p className="text-sm text-muted">{tr("rotationHint")}</p>
              <div className="flex gap-3">
                <Button type="submit" disabled={busy || !rooms.length}>
                  {tr("save")}
                </Button>
                {editing && (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => setEditing(null)}
                  >
                    {tr("cancel")}
                  </Button>
                )}
              </div>
            </form>
          </Card>
        </>
      )}
      {canIntegrate && (
        <Card className="space-y-6 p-6">
          <h2 className="text-xl font-semibold">{tr("calendars")}</h2>
          <p className="text-sm text-muted">{tr("calendarsHint")}</p>
          <form
            className="flex flex-wrap items-end gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              void run(async () => {
                const { url } = await call<{ url: string }>(
                  "/api/v1/bookings/oauth",
                  {
                    provider: form.get("provider"),
                    workspace: form.has("workspace"),
                  },
                );
                window.location.assign(url);
              });
            }}
          >
            {label(
              "provider",
              <select name="provider" className={field}>
                <option value="google" disabled={!calendars?.configured.google}>
                  {tr("googleCalendar")}
                </option>
                <option
                  value="microsoft"
                  disabled={!calendars?.configured.microsoft}
                >
                  {tr("microsoftCalendar")}
                </option>
              </select>,
            )}
            <label className="flex gap-2 pb-2">
              <input name="workspace" type="checkbox" />
              {tr("directory")}
            </label>
            <Button
              disabled={
                busy ||
                (!calendars?.configured.google &&
                  !calendars?.configured.microsoft)
              }
              type="submit"
            >
              {tr("connect")}
            </Button>
          </form>
          {(!calendars?.configured.google ||
            !calendars?.configured.microsoft) && (
            <p className="text-sm text-muted">{tr("oauthConfigHint")}</p>
          )}
          <form
            className="grid gap-3 sm:grid-cols-[1fr_2fr_auto]"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              void run(() =>
                call("/api/v1/bookings/calendars", {
                  action: "ical",
                  name: String(form.get("name")),
                  url: String(form.get("url")),
                }),
              );
            }}
          >
            {label(
              "name",
              <input
                name="name"
                required
                maxLength={160}
                className={field}
                placeholder="iCalendar"
              />,
            )}
            {label(
              "icalUrl",
              <input
                name="url"
                type="password"
                required
                autoComplete="off"
                className={field}
                placeholder="https://…"
              />,
            )}
            <Button
              className="self-end"
              disabled={busy || !calendars?.configured.ical}
              type="submit"
            >
              {tr("add")}
            </Button>
          </form>
          <div className="space-y-4">
            {calendars?.connections.map((connection) => (
              <article
                key={connection.id}
                className="space-y-3 rounded-xl border border-border p-4"
              >
                <div className="flex flex-wrap justify-between gap-3">
                  <h3 className="font-semibold">{connection.name}</h3>
                  <div className="flex gap-3">
                    <button
                      disabled={busy}
                      className="underline"
                      onClick={() =>
                        void run(async () => {
                          const result = await call<{
                            calendars: RemoteCalendar[];
                          }>(
                            `/api/v1/bookings/calendars?discover=${connection.id}`,
                          );
                          setDiscovery({
                            id: connection.id,
                            items: result.calendars,
                          });
                          setSelected([]);
                        })
                      }
                    >
                      {tr("discover")}
                    </button>
                    <button
                      disabled={busy}
                      className="underline"
                      onClick={() =>
                        void run(() =>
                          call("/api/v1/bookings/calendars", {
                            action: "disconnect",
                            connectionId: connection.id,
                          }),
                        )
                      }
                    >
                      {tr("disconnect")}
                    </button>
                  </div>
                </div>
                {calendars.calendars
                  .filter((c) => c.connectionId === connection.id)
                  .map((calendar) => (
                    <div
                      key={calendar.id}
                      className="flex flex-wrap justify-between gap-3 border-t border-border pt-3 text-sm"
                    >
                      <span>
                        {rooms.find((r) => r.resourceId === calendar.resourceId)
                          ?.name ?? tr("room")}{" "}
                        ·{" "}
                        {t(
                          calendar.push?.active
                            ? "workflow.pushActive"
                            : "workflow.pushFallback",
                        )}{" "}
                        ·{" "}
                        {calendar.push?.error
                          ? t(`errors.${calendar.push.error}`, {
                              defaultValue: calendar.push.error,
                            })
                          : ""}
                        {calendar.lastError
                          ? t(`errors.${calendar.lastError}`, {
                              defaultValue: tr("syncFailed"),
                            })
                          : calendar.lastSyncedAt
                            ? new Date(calendar.lastSyncedAt).toLocaleString()
                            : tr("syncPending")}
                      </span>
                      <button
                        disabled={busy}
                        className="underline"
                        onClick={() =>
                          void run(() =>
                            call("/api/v1/bookings/calendars", {
                              action: "sync",
                              calendarId: calendar.id,
                            }),
                          )
                        }
                      >
                        {tr("sync")}
                      </button>
                    </div>
                  ))}
              </article>
            ))}
          </div>
          {discovery && (
            <form
              className="space-y-4 border-t border-border pt-4"
              onSubmit={(e) => {
                e.preventDefault();
                const form = new FormData(e.currentTarget);
                void run(async () => {
                  await call("/api/v1/bookings/calendars", {
                    action: "import",
                    connectionId: discovery.id,
                    remoteIds: selected,
                    ...(form.get("resource")
                      ? { resourceId: form.get("resource") }
                      : {}),
                  });
                  setDiscovery(null);
                });
              }}
            >
              <h3 className="font-semibold">{tr("selectCalendars")}</h3>
              <div className="max-h-96 space-y-3 overflow-auto">
                {discovery.items.map((item) => (
                  <label key={item.id} className="flex gap-3">
                    <input
                      type="checkbox"
                      checked={selected.includes(item.id)}
                      onChange={(e) =>
                        setSelected((previous) =>
                          e.target.checked
                            ? [...previous, item.id]
                            : previous.filter((id) => id !== item.id),
                        )
                      }
                    />
                    <span>
                      {item.name}
                      <small className="block text-muted">
                        {[
                          item.location,
                          item.capacity
                            ? `${item.capacity} ${tr("people")}`
                            : "",
                          item.mode === "read-only" ? tr("readOnly") : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                    </span>
                  </label>
                ))}
              </div>
              {label(
                "importTarget",
                <select
                  name="resource"
                  className={field}
                  disabled={selected.length !== 1}
                >
                  <option value="">{tr("createRooms")}</option>
                  {rooms
                    .filter((r) => !r.calendarMode)
                    .map((r) => (
                      <option key={r.resourceId} value={r.resourceId}>
                        {r.name}
                      </option>
                    ))}
                </select>,
              )}
              <Button type="submit" disabled={busy || !selected.length}>
                {tr("import")}
              </Button>
            </form>
          )}
        </Card>
      )}
    </div>
  );
}
