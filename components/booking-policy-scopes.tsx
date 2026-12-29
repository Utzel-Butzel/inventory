"use client";
import { useEffect, useState, useCallback } from "react";
import { useT } from "next-i18next/client";
import { fetchJson } from "@/lib/client-types";
import { Card, Button } from "@/components/ui";
import { bookingField } from "@/components/booking-resource-panel";
import type { BookingPolicy } from "@/lib/booking-platform-contract";
export function BookingPolicyScopes({
  onSaved,
}: {
  onSaved: () => Promise<void>;
}) {
  const { t } = useT("bookings");
  const [scopes, setScopes] = useState<
      { building: string; policy: Partial<BookingPolicy> }[]
    >([]),
    [building, setBuilding] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(true),
    [version, setVersion] = useState(0),
    [saved, setSaved] = useState(false);
  const load = useCallback(async () => {
    try {
      const data = await fetchJson<{ scopes: typeof scopes }>(
        "/api/v1/bookings/policies",
      );
      setScopes(data.scopes);
      setVersion((n) => n + 1);
    } catch {
      setError("load");
    }
  }, []);
  useEffect(() => {
    void load().finally(() => setBusy(false));
  }, [load]);
  const policy = scopes.find((s) => s.building === building)?.policy ?? {};
  return (
    <Card className="space-y-4 p-6">
      <h2 className="text-xl font-semibold">{t("workplace.policies")}</h2>
      <p className="text-sm text-muted">{t("workplace.policyHint")}</p>
      <label className="block">
        {t("workplace.scope")}
        <select
          disabled={busy}
          className={bookingField}
          value={building}
          onChange={(e) => {
            setBuilding(e.target.value);
            setSaved(false);
          }}
        >
          <option value="">{t("workplace.organization")}</option>
          {scopes
            .filter((s) => s.building)
            .map((s) => (
              <option key={s.building}>{s.building}</option>
            ))}
          {building && !scopes.some((s) => s.building === building) && (
            <option>{building}</option>
          )}
        </select>
      </label>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const value = String(
            new FormData(e.currentTarget).get("building") ?? "",
          ).trim();
          if (value) setBuilding(value);
        }}
      >
        <input
          disabled={busy}
          aria-label={t("workplace.newBuilding")}
          name="building"
          className={bookingField}
          maxLength={160}
          required
        />
        <Button type="submit" disabled={busy} variant="secondary">
          {t("workplace.newBuilding")}
        </Button>
      </form>
      <form
        key={building + version}
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          setSaved(false);
          const form = new FormData(e.currentTarget);
          const next: Record<string, number | string | boolean> = {};
          for (const key of [
            "maxAdvanceDays",
            "maxDurationMinutes",
            "checkInGraceMinutes",
          ]) {
            const v = String(form.get(key) ?? "");
            if (v !== "") next[key] = Number(v);
          }
          const timeZone = String(form.get("timeZone") ?? "").trim();
          if (timeZone) next.timeZone = timeZone;
          for (const key of ["allowGuests", "externalCheckIn"]) {
            const v = form.get(key);
            if (v === "true" || v === "false") next[key] = v === "true";
          }
          try {
            await fetchJson("/api/v1/bookings/policies", {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ building, policy: next }),
            });
            await load();
            await onSaved();
            setSaved(true);
          } catch (e) {
            setError(e instanceof Error ? e.message : "save");
          } finally {
            setBusy(false);
          }
        }}
      >
        {(
          [
            "maxAdvanceDays",
            "maxDurationMinutes",
            "checkInGraceMinutes",
          ] as const
        ).map((key) => (
          <label key={key}>
            {t("workplace.policyFields." + key)}
            <input
              disabled={busy}
              name={key}
              type="number"
              min={
                key === "checkInGraceMinutes"
                  ? 0
                  : key === "maxDurationMinutes"
                    ? 15
                    : 1
              }
              max={
                key === "maxAdvanceDays"
                  ? 366
                  : key === "maxDurationMinutes"
                    ? 1440
                    : 120
              }
              className={bookingField}
              placeholder={t("workplace.inherited")}
              defaultValue={policy[key] ?? ""}
            />
          </label>
        ))}
        <label>
          {t("workplace.policyFields.timeZone")}
          <input
            disabled={busy}
            name="timeZone"
            maxLength={100}
            className={bookingField}
            placeholder={t("workplace.inherited")}
            defaultValue={policy.timeZone ?? ""}
          />
        </label>
        {(["allowGuests", "externalCheckIn"] as const).map((key) => (
          <label key={key}>
            {t("workplace.policyFields." + key)}
            <select
              disabled={busy}
              name={key}
              className={bookingField}
              defaultValue={
                policy[key] === undefined ? "" : String(policy[key])
              }
            >
              <option value="">{t("workplace.inherited")}</option>
              <option value="true">{t("workplace.enabled")}</option>
              <option value="false">{t("workplace.disabled")}</option>
            </select>
          </label>
        ))}
        <Button type="submit" disabled={busy}>
          {t("workplace.savePolicy")}
        </Button>
      </form>
      {error && (
        <p role="alert">
          {t("errors." + error, { defaultValue: t("errors.save") })}
        </p>
      )}
      {saved && <p role="status">{t("saved")}</p>}
    </Card>
  );
}
