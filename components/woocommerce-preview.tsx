"use client";

import { Eye, LoaderCircle, RefreshCw, Save } from "lucide-react";
import { useMemo, useState } from "react";
import { useT } from "next-i18next/client";

import { Alert, Badge, Button, Card, cn } from "@/components/ui";
import {
  Catalog, Distribution, OrderList, Shipping, fieldClass,
} from "@/components/woocommerce-preview-tables";
import {
  previewDraftSchema, validateDraftItems, type PreviewDraft,
  type PreviewQuery, type PreviewSnapshot,
} from "@/lib/woocommerce-preview-contract";
import {
  emptySimulation, initialDraft, planPreview, type Simulation,
} from "@/lib/woocommerce-preview-plan";

const endpoint = "/api/v1/integrations/woocommerce/preview";
const tabs = ["products", "split", "shipping", "orders"] as const;

export function WooCommercePreview({ connectionId, storeUrl }: {
  connectionId: string; storeUrl: string;
}) {
  const { t, i18n } = useT("settings");
  const [snapshot, setSnapshot] = useState<PreviewSnapshot>();
  const [draft, setDraft] = useState<PreviewDraft>();
  const [simulation, setSimulation] = useState<Simulation>(emptySimulation);
  const [tab, setTab] = useState<typeof tabs[number]>("products");
  const [scope, setScope] = useState<PreviewQuery["scope"]>("catalog");
  const [orderId, setOrderId] = useState("");
  const [busy, setBusy] = useState<"load" | "save" | null>(null);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const plan = useMemo(() => snapshot && draft ? planPreview(snapshot, draft, simulation) : null,
    [snapshot, draft, simulation]);
  const valid = draft && snapshot && previewDraftSchema.safeParse(draft).success &&
    validateDraftItems(draft, snapshot.items);
  const orderValid = scope !== "order" || (/^[1-9]\d*$/.test(orderId) && Number.isSafeInteger(Number(orderId)));

  function updateDraft(next: PreviewDraft) {
    setDraft(next);
    setDirty(true);
    setSaved(false);
  }

  async function load() {
    setBusy("load");
    setSaved(false);
    setError("");
    try {
      const query = new URLSearchParams({ scope });
      if (scope === "order") query.set("orderId", orderId);
      const response = await fetch(`${endpoint}?${query}`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) {
        setError(data.code ?? "load");
        return;
      }
      const result = data as PreviewSnapshot;
      if (result.connectionId !== connectionId || result.storeUrl !== storeUrl ||
          (dirty && snapshot && snapshot.revision !== result.revision)) {
        setError("conflict");
        return;
      }
      setSnapshot(result);
      if (!dirty) setDraft(result.draft ?? initialDraft(result.items));
      setSimulation(emptySimulation);
      setTab(scope === "catalog" ? "products" : "orders");
    } catch {
      setError("load");
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!snapshot || !draft || !valid) return;
    setBusy("save");
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId, storeUrl, revision: snapshot.revision, draft }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data.code ?? "save");
        return;
      }
      setSnapshot({ ...snapshot, draft, revision: data.revision });
      setDirty(false);
      setSaved(true);
    } catch {
      setError("save");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="min-w-0 text-sm">
      <div className="space-y-4 p-5">
        <div className="flex items-start gap-3">
          <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand">
            <Eye className="size-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold">{t("woocommerce.preview.title")}</h2>
              <Badge tone="brand">{t("woocommerce.preview.mode")}</Badge>
            </div>
            <p className="mt-1 max-w-3xl leading-6 text-muted-strong">{t("woocommerce.preview.description")}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid min-w-0 flex-auto gap-1 text-xs font-medium text-muted-strong">
            {t("woocommerce.preview.scope")}
            <select className={fieldClass} value={scope} disabled={!!busy}
              onChange={event => setScope(event.target.value as PreviewQuery["scope"])}>
              {(["catalog", "recent", "issues", "order"] as const).map(value =>
                <option key={value} value={value}>{t(`woocommerce.preview.scopeNames.${value}`)}</option>)}
            </select>
          </label>
          {scope === "order" && <label className="grid gap-1 text-xs font-medium text-muted-strong">
            {t("woocommerce.stockSync.orderId")}
            <input className={fieldClass} inputMode="numeric" value={orderId} disabled={!!busy}
              onChange={event => setOrderId(event.target.value.trim())} />
          </label>}
          <Button onClick={() => void load()} disabled={!!busy || !orderValid}>
            {busy === "load" ? <LoaderCircle className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
            {t(busy === "load" ? "woocommerce.preview.loading" : "woocommerce.preview.load")}
          </Button>
        </div>
        {error && <Alert tone="danger">{t(`woocommerce.preview.errors.${error}`)}</Alert>}
      </div>
      {snapshot && plan && draft && <fieldset className="min-w-0" disabled={!!busy}>
        <div className="border-y border-border bg-surface-subtle px-5 py-4">
          <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-strong">
            <span>{t(`woocommerce.preview.scopeNames.${snapshot.scope}`)} · {new Date(snapshot.asOf).toLocaleString(i18n.language)}</span>
            <span>{t("woocommerce.preview.snapshot")}</span>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ["matched", plan.rows.filter(row => row.item).length + " / " + plan.rows.length],
              ["check", plan.rows.filter(row => row.warnings.length).length],
              ["different", plan.rows.filter(row => row.delta).length],
              ["orders", plan.orders.filter(row => !row.excluded).length],
            ].map(([label, count]) => <div key={label}>
              <div className="text-xl font-semibold tabular-nums">{count}</div>
              <div className="text-xs text-muted-strong">{t(`woocommerce.preview.${label}`)}</div>
            </div>)}
          </div>
        </div>
        <div className="space-y-3 px-5 pt-4">
          {plan.distribution.map(family => (family.remaining !== 0 || family.invalid) &&
            <Alert key={family.parent.id} tone="warning">
              {t(family.invalid ? "woocommerce.preview.over" : "woocommerce.preview.unallocated",
                { name: family.parent.name, quantity: family.remaining })}
              <button type="button" className="ml-1 font-semibold underline" onClick={() => setTab("split")}>
                {t("woocommerce.preview.split")}
              </button>
            </Alert>)}
          {plan.orders.length > 0 && <Alert tone="warning">{t("woocommerce.preview.history")}</Alert>}
          {plan.materials.filter(row => row.free < 0).map(row =>
            <Alert key={row.item.id} tone="warning">
              {t("woocommerce.preview.materialShort", { name: row.item.name, quantity: -row.free })}
            </Alert>)}
          {(plan.missingRules || !valid) && <Alert tone="warning">{t("woocommerce.preview.errors.invalid")}</Alert>}
          {(plan.staleMappings.length > 0 || plan.staleBuffers.length > 0) && <Alert tone="warning">
            {t("woocommerce.preview.stale")} {[...plan.staleMappings, ...plan.staleBuffers].join(", ")}
            <button type="button" className="ml-2 underline" onClick={() => {
              const mappings = { ...draft.mappings };
              const safety = { ...draft.safety };
              for (const key of plan.staleMappings) delete mappings[key];
              for (const key of plan.staleBuffers) delete safety[key];
              updateDraft({ ...draft, mappings, safety });
            }}>{t("woocommerce.preview.remove")}</button>
          </Alert>}
          <div className="flex flex-wrap gap-1 border-b border-border" role="group"
            aria-label={t("woocommerce.preview.title")}>
            {tabs.map(name => <button key={name} type="button" aria-pressed={tab === name}
              onClick={() => setTab(name)}
              className={cn("border-b-2 px-2.5 py-2.5 font-medium",
                tab === name ? "border-brand text-brand" : "border-transparent text-muted-strong hover:text-foreground")}>
              {t(`woocommerce.preview.${name}`)}
            </button>)}
          </div>
        </div>
        <div className="min-w-0 p-5">
          {tab === "products" && <Catalog plan={plan} items={snapshot.items} draft={draft} update={updateDraft} />}
          {tab === "split" && <Distribution plan={plan} simulation={simulation} update={setSimulation} />}
          {tab === "shipping" && <Shipping plan={plan} items={snapshot.items} draft={draft} update={updateDraft} />}
          {tab === "orders" && <OrderList plan={plan} simulation={simulation} update={setSimulation} />}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-b-xl border-t border-border bg-surface-subtle px-5 py-4">
          <div className="max-w-xl text-xs leading-5 text-muted-strong">
            <p role="status" className="font-semibold text-foreground">
              {t(saved ? "woocommerce.preview.saved" : dirty ? "woocommerce.preview.dirty" :
                snapshot.revision ? "woocommerce.preview.loaded" : "woocommerce.preview.suggested")}
            </p>
            {t("woocommerce.preview.saveHelp")}
          </div>
          <Button variant="secondary" disabled={!valid || !!busy || (!dirty && !!snapshot.revision)} onClick={() => void save()}>
            {busy === "save" ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}
            {t("woocommerce.preview.save")}
          </Button>
        </div>
      </fieldset>}
    </Card>
  );
}
