"use client";
import { useEffect, useState } from "react";
import { useT } from "next-i18next/client";
import { Button } from "@/components/ui";
import { fetchJson } from "@/lib/client-types";
import { PTOUCH_TAPES } from "@/lib/ptouch-raster";
import type { SharedPrinter } from "@/lib/shared-label-print-contract";

type Pairing = { id: string; code: string; expiresAt: string };

export function OpenGatePairing({ printers, disabled, onSelect }: {
  printers: SharedPrinter[];
  disabled: boolean;
  onSelect: (printer: SharedPrinter) => void;
}) {
  const { t } = useT("labels");
  const [name, setName] = useState("P-touch CUBE");
  const [tape, setTape] = useState(24);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!pairing) return;
    const paired = printers.find(p => p.id === pairing.id);
    if (paired) {
      setPairing(null);
      setNotice(t("gate.paired", { name: paired.name }));
      if (!disabled) onSelect(paired);
      return;
    }
    const timer = setTimeout(() => {
      setPairing(null);
      setNotice(t("gate.expired"));
    }, Math.max(0, Date.parse(pairing.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [pairing, printers, disabled, onSelect, t]);

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setNotice(t("gate.copied"));
    } catch { setNotice(t("gate.manual")); }
  }

  async function changePairing() {
    setBusy(true);
    setNotice("");
    try {
      if (pairing) {
        await fetchJson("/api/v1/label-printers/opengate", {
          method: "DELETE", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: pairing.id }),
        });
        setPairing(null);
      } else {
        setPairing(await fetchJson<Pairing>("/api/v1/label-printers/opengate", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, tape }),
        }));
      }
    } catch { setNotice(t("gate.error")); }
    finally { setBusy(false); }
  }

  return <details className="rounded-xl border border-border p-3">
    <summary className="cursor-pointer text-sm font-medium">{t("gate.setup")}</summary>
    <p className="mt-2 text-sm text-muted">{t("gate.help")}</p>
    {!pairing ? <div className="mt-3 flex flex-wrap items-end gap-3">
      <label className="grid gap-1 text-sm">{t("shared.name")}
        <input value={name} onChange={event => setName(event.target.value)} maxLength={120}
          className="min-w-0 rounded-lg border border-border bg-surface p-2" />
      </label>
      <label className="grid gap-1 text-sm">{t("direct.tape")}
        <select value={tape} onChange={event => setTape(Number(event.target.value))}
          className="rounded-lg border border-border bg-surface p-2">
          {PTOUCH_TAPES.map(width => <option key={width} value={width}>{width} mm</option>)}
        </select>
      </label>
      <Button disabled={busy || disabled || !name.trim()} onClick={() => void changePairing()}>{t("gate.generate")}</Button>
    </div> : <div className="mt-3 space-y-2 text-sm">
      <p>{t("gate.code", { time: new Date(pairing.expiresAt).toLocaleTimeString() })}</p>
      <code className="block select-all break-words font-mono text-lg font-bold tracking-wide">{pairing.code.match(/.{4}/g)?.join("-")}</code>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void copyCode(pairing.code)}>{t("gate.copy")}</Button>
      <p>{t("gate.instructions", { host: window.location.hostname })}{" "}
        <a className="underline" target="_blank" rel="noreferrer" href="http://192.168.4.1/inventory">{t("gate.open")}</a>
      </p>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void changePairing()}>{t("gate.cancel")}</Button>
    </div>}
    <p role="status" className="mt-2 text-sm">{notice}</p>
  </details>;
}
