"use client";
import { useRef, useState } from "react";
import { useT } from "next-i18next/client";
import { Button, Card } from "@/components/ui";
import { fetchJson } from "@/lib/client-types";
import type { Booking, BookableRoom } from "@/lib/room-booking-contract";
const field =
  "mt-1 w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm";
const local = (date: string) => {
  const value = new Date(date);
  return new Date(value.getTime() - value.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
};
export const parseBookingEmails = (value: string) => [
  ...new Set(
    value
      .split(/[\s,;]+/)
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean),
  ),
];
export function BookingCommunicationFields({
  emails,
  onEmails,
  reminder,
  onReminder,
}: {
  emails: string;
  onEmails: (value: string) => void;
  reminder: string;
  onReminder: (value: string) => void;
}) {
  const { t } = useT("bookings");
  return (
    <>
      <label className="block text-sm">
        {t("workflow.emails")}
        <textarea
          className={field}
          value={emails}
          onChange={(e) => onEmails(e.target.value)}
          rows={2}
          maxLength={13000}
          placeholder="alex@example.com, sam@example.com"
        />
      </label>
      <p className="text-xs text-muted">{t("workflow.emailHint")}</p>
      <label className="block text-sm">
        {t("workflow.reminder")}
        <select
          className={field}
          value={reminder}
          onChange={(e) => onReminder(e.target.value)}
        >
          <option value="">{t("workflow.noReminder")}</option>
          {[5, 15, 30, 60, 1440].map((minutes) => (
            <option key={minutes} value={minutes}>
              {t("workflow.minutesBefore", { minutes })}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}
export function BookingEditForm({
  booking,
  rooms,
  onClose,
  onSaved,
}: {
  booking: Booking;
  rooms: BookableRoom[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { t } = useT("bookings");
  const [title, setTitle] = useState(booking.title),
    [start, setStart] = useState(local(booking.startsAt)),
    [end, setEnd] = useState(local(booking.endsAt)),
    [emails, setEmails] = useState((booking.attendeeEmails ?? []).join(", ")),
    [reminder, setReminder] = useState(
      booking.reminderMinutes?.toString() ?? "",
    ),
    [scope, setScope] = useState("single"),
    [attendees, setAttendees] = useState(booking.attendeeCount ?? 1),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [targetResourceId, setTargetResourceId] = useState(booking.resourceId);
  const [changeRule, setChangeRule] = useState(false),
    [frequency, setFrequency] = useState(
      booking.recurrence?.frequency ?? "weekly",
    ),
    [monthlyMode, setMonthlyMode] = useState(
      booking.recurrence?.monthlyMode ?? "date",
    ),
    [count, setCount] = useState(booking.recurrence?.count ?? 4),
    [until, setUntil] = useState(booking.recurrence?.until ?? ""),
    [limit, setLimit] = useState(booking.recurrence?.until ? "until" : "count"),
    [stopSeries, setStopSeries] = useState(false);
  const command = useRef<{ payload: string; id: string } | null>(null);
  return (
    <Card className="p-5" role="region" aria-label={t("workflow.edit")}>
      <form
        className="space-y-4"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError("");
          try {
            const body = {
              action: "edit",
              scope,
              ...(targetResourceId !== booking.resourceId
                ? { targetResourceId }
                : {}),
              ...(scope === "series" && changeRule
                ? {
                    recurrence: stopSeries
                      ? null
                      : {
                          frequency,
                          ...(frequency === "monthly" ? { monthlyMode } : {}),
                          ...(limit === "until" ? { until } : { count }),
                          timeZone:
                            booking.recurrence?.timeZone ??
                            Intl.DateTimeFormat().resolvedOptions().timeZone,
                        },
                  }
                : {}),
              expectedUpdatedAt: booking.updatedAt,
              title,
              startsAt:
                start === local(booking.startsAt)
                  ? booking.startsAt
                  : new Date(start).toISOString(),
              endsAt:
                end === local(booking.endsAt)
                  ? booking.endsAt
                  : new Date(end).toISOString(),
              attendeeCount: attendees,
              attendeeEmails: parseBookingEmails(emails),
              reminderMinutes: reminder ? Number(reminder) : null,
            };
            const payload = JSON.stringify(body);
            if (command.current?.payload !== payload)
              command.current = { payload, id: crypto.randomUUID() };
            await fetchJson(`/api/v1/bookings/${booking.id}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ ...body, commandId: command.current.id }),
            });
            await onSaved();
          } catch (error) {
            setError(
              t(`errors.${error instanceof Error ? error.message : "save"}`, {
                defaultValue: t("errors.save"),
              }),
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        <h2 className="font-semibold">{t("workflow.edit")}</h2>
        <label className="block text-sm">
          {t("manage.targetRoom")}
          <select
            className={field}
            value={targetResourceId}
            onChange={(e) => setTargetResourceId(e.target.value)}
          >
            {rooms
              .filter((r) => r.calendarMode !== "read-only")
              .map((room) => (
                <option key={room.resourceId} value={room.resourceId}>
                  {room.name}
                </option>
              ))}
          </select>
        </label>
        {targetResourceId !== booking.resourceId && (
          <p className="text-xs text-muted">{t("manage.moveHint")}</p>
        )}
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
        <div className="grid gap-3 sm:grid-cols-2">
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
              onChange={(e) => setEnd(e.target.value)}
            />
          </label>
        </div>
        <label className="block text-sm">
          {t("platform.people")}
          <input
            required
            type="number"
            min={1}
            max={10000}
            className={field}
            value={attendees}
            onChange={(e) => setAttendees(Number(e.target.value))}
          />
        </label>
        <BookingCommunicationFields
          emails={emails}
          onEmails={setEmails}
          reminder={reminder}
          onReminder={setReminder}
        />
        {(booking.seriesId || booking.source !== "provider") && (
          <label className="block text-sm">
            {t("workflow.scope")}
            <select
              className={field}
              value={scope}
              onChange={(e) => setScope(e.target.value)}
            >
              <option value="single">{t("workflow.single")}</option>
              <option value="series">{t("workflow.remaining")}</option>
            </select>
          </label>
        )}
        {scope === "series" && (
          <div className="space-y-3">
            <label className="flex gap-2 text-sm">
              <input
                type="checkbox"
                checked={changeRule}
                onChange={(e) => setChangeRule(e.target.checked)}
              />
              {t("manage.changeRule")}
            </label>
            {changeRule && (
              <>
                <label className="flex gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={stopSeries}
                    onChange={(e) => setStopSeries(e.target.checked)}
                  />
                  {t("manage.stopSeries")}
                </label>
                {!stopSeries && (
                  <>
                    <label className="block text-sm">
                      {t("platform.recurrence")}
                      <select
                        className={field}
                        value={frequency}
                        onChange={(e) =>
                          setFrequency(e.target.value as typeof frequency)
                        }
                      >
                        {["daily", "weekly", "monthly"].map((v) => (
                          <option key={v} value={v}>
                            {t(`platform.${v}`)}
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
                          onChange={(e) =>
                            setMonthlyMode(e.target.value as typeof monthlyMode)
                          }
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
                    <label className="block text-sm">
                      {t("manage.seriesEnd")}
                      <select
                        className={field}
                        value={limit}
                        onChange={(e) => setLimit(e.target.value)}
                      >
                        <option value="count">
                          {t("platform.occurrences")}
                        </option>
                        <option value="until">{t("manage.until")}</option>
                      </select>
                    </label>
                    {limit === "count" ? (
                      <label className="block text-sm">
                        {t("manage.remainingCount")}
                        <input
                          className={field}
                          type="number"
                          min={1}
                          max={52}
                          required
                          value={count}
                          onChange={(e) => setCount(Number(e.target.value))}
                        />
                      </label>
                    ) : (
                      <label className="block text-sm">
                        {t("manage.until")}
                        <input
                          className={field}
                          type="date"
                          min={start.slice(0, 10)}
                          required
                          value={until}
                          onChange={(e) => setUntil(e.target.value)}
                        />
                      </label>
                    )}
                    <p className="text-xs text-muted">{t("manage.ruleHint")}</p>
                  </>
                )}
              </>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <div className="flex gap-3">
          <Button
            type="submit"
            disabled={busy || new Date(end) <= new Date(start)}
          >
            {t("workflow.save")}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            onClick={onClose}
          >
            {t("workflow.close")}
          </Button>
        </div>
      </form>
    </Card>
  );
}
