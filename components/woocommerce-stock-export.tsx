"use client";

import { useState } from "react";
import { useT } from "next-i18next/client";

import { Button, Card } from "@/components/ui";

type Comparison = {
  sku: string;
  name: string;
  storeUrl: string;
  productId: number;
  current: number;
  target: number;
  token: string | null;
};

export function WooCommerceStockExport({ storeUrl }: { storeUrl: string }) {
  const { t } = useT("settings");
  const [sku, setSku] = useState("");
  const [preview, setPreview] = useState<Comparison | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  async function submit(token?: string) {
    setBusy(true);
    setError("");
    setPreview(null);
    setSaved(false);
    try {
      const response = await fetch(
        "/api/v1/integrations/woocommerce/stock-export",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            token
              ? { action: "confirm", sku, token }
              : { action: "preview", sku },
          ),
        },
      );
      const result = await response.json();
      if (!response.ok) {
        setError(result.error || "unavailable");
      } else if (result.storeUrl !== storeUrl || result.sku !== sku.trim()) {
        setError("stale");
      } else if (token) {
        setSaved(true);
      } else {
        setPreview(result);
      }
    } catch {
      setError(token ? "verify" : "unavailable");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-3 p-5">
      <h2 className="font-semibold">{t("woocommerce.exportStock.title")}</h2>
      <p className="text-sm text-muted">
        {t("woocommerce.exportStock.description")}
      </p>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && sku.trim()) void submit();
        }}
      >
        <input
          className="h-10 min-w-0 flex-1 rounded-xl border border-border bg-surface px-3 text-sm"
          value={sku}
          maxLength={80}
          placeholder={t("woocommerce.exportStock.sku")}
          aria-label={t("woocommerce.exportStock.sku")}
          disabled={busy}
          onChange={(event) => {
            setSku(event.target.value);
            setPreview(null);
            setError("");
            setSaved(false);
          }}
        />
        <Button
          type="submit"
          variant="secondary"
          disabled={busy || !sku.trim()}
        >
          {t("woocommerce.exportStock.preview")}
        </Button>
      </form>
      {busy && <p role="status">{t("woocommerce.exportStock.busy")}</p>}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {t(`woocommerce.exportStock.errors.${error}`, {
            defaultValue: t("woocommerce.exportStock.errors.unavailable"),
          })}
        </p>
      )}
      {saved && <p role="status">{t("woocommerce.exportStock.saved")}</p>}
      {preview && (
        <div className="space-y-3 text-sm" role="status">
          <p className="break-words">
            {preview.name} · {preview.sku} · {preview.storeUrl} #
            {preview.productId}
          </p>
          <p className="font-semibold">
            {t("woocommerce.exportStock.compare", {
              current: preview.current,
              target: preview.target,
            })}
          </p>
          {preview.token ? (
            <>
              <p className="text-muted">
                {t("woocommerce.exportStock.warning")}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  onClick={() => preview.token && void submit(preview.token)}
                >
                  {t("woocommerce.exportStock.confirm", {
                    target: preview.target,
                  })}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setPreview(null)}
                >
                  {t("woocommerce.actions.cancel")}
                </Button>
              </div>
            </>
          ) : (
            <p>{t("woocommerce.exportStock.equal")}</p>
          )}
        </div>
      )}
    </Card>
  );
}
