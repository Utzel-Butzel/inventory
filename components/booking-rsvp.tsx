"use client";
import { useEffect, useState } from "react";
import { useT } from "next-i18next/client";
import { fetchJson } from "@/lib/client-types";
export function BookingRsvp({ token }: { token: string }) {
  const { t } = useT("bookings");
  const [data, setData] = useState<{
      title: string;
      startsAt: string;
      endsAt: string;
      response: string;
    } | null>(null),
    [error, setError] = useState(false),
    [busy, setBusy] = useState(false);
  const url = `/api/bookings/rsvp/${encodeURIComponent(token)}`;
  useEffect(() => {
    let active = true;
    fetchJson<typeof data>(url)
      .then((value) => {
        if (active) setData(value);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [url]);
  return (
    <main className="mx-auto max-w-lg space-y-5 p-8">
      <meta name="referrer" content="no-referrer" />
      <h1 className="text-2xl font-semibold">{t("manage.reply")}</h1>
      {error ? (
        <p role="alert">{t("manage.replyExpired")}</p>
      ) : data ? (
        <>
          <h2>{data.title}</h2>
          <p>
            {new Date(data.startsAt).toLocaleString()} –{" "}
            {new Date(data.endsAt).toLocaleString()}
          </p>
          <p role="status">{t(`manage.responses.${data.response}`)}</p>
          <div className="flex flex-wrap gap-3">
            {["accepted", "tentative", "declined"].map((response) => (
              <button
                key={response}
                disabled={busy}
                className="rounded-xl border px-4 py-2"
                onClick={async () => {
                  setBusy(true);
                  try {
                    await fetchJson(url, {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ response }),
                    });
                    setData({ ...data, response });
                  } catch {
                    setError(true);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {t(`manage.responses.${response}`)}
              </button>
            ))}
          </div>
        </>
      ) : (
        <p>{t("loading")}</p>
      )}
    </main>
  );
}
