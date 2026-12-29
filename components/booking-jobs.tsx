"use client";
import { useEffect, useState, useCallback } from "react";
import { useT } from "next-i18next/client";
import { fetchJson } from "@/lib/client-types";
import { Button, Card } from "@/components/ui";
type Job = {
  id: string;
  kind: string;
  title: string;
  recipient: string | null;
  error: string | null;
  attempts: number | null;
  retryAt: string | null;
};
export function BookingJobs() {
  const { t } = useT("bookings");
  const [jobs, setJobs] = useState<Job[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState("");
  const load = useCallback(async () => {
    try {
      const data = await fetchJson<{ jobs: Job[] }>("/api/v1/bookings/jobs");
      setJobs(data.jobs);
      setError("");
    } catch {
      setError("load");
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 15000);
    return () => clearInterval(timer);
  }, [load]);
  return (
    <Card className="space-y-4 p-6">
      <h2 className="text-xl font-semibold">{t("manage.jobs")}</h2>
      <p className="text-sm text-muted">{t("manage.jobsHint")}</p>
      {error && (
        <p role="alert">
          {t(`errors.${error}`, { defaultValue: t("errors.save") })}
        </p>
      )}
      {!jobs.length && <p>{t("manage.noJobs")}</p>}
      {jobs.map((job) => (
        <article
          key={`${job.kind}:${job.id}`}
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
        >
          <div>
            <h3 className="font-semibold">{job.title}</h3>
            <p className="text-sm">
              {t(`manage.jobKinds.${job.kind}`)}
              {job.recipient ? ` · ${job.recipient}` : ""}
            </p>
            <p className="text-sm">
              {t(`errors.${job.error}`, { defaultValue: job.error ?? "" })}
            </p>
            {job.attempts !== null && (
              <p>{t("manage.attempts", { count: job.attempts })}</p>
            )}
            {job.retryAt && (
              <p>
                {t("manage.nextRetry")}:{" "}
                {new Date(job.retryAt).toLocaleString()}
              </p>
            )}
          </div>
          <Button
            disabled={Boolean(busy)}
            onClick={async () => {
              setBusy(job.id);
              setError("");
              try {
                await fetchJson("/api/v1/bookings/jobs", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ id: job.id, kind: job.kind }),
                });
                await load();
              } catch (e) {
                setError(e instanceof Error ? e.message : "save");
              } finally {
                setBusy("");
              }
            }}
          >
            {t("manage.retry")}
          </Button>
        </article>
      ))}
    </Card>
  );
}
