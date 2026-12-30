"use client";

import { Check, Plus, Undo2, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import Select from "react-select";
import { useT } from "next-i18next/client";

import { OrganizationLink } from "@/components/organization-routing";
import { Badge, Button, IconButton, cn } from "@/components/ui";
import type { InventoryItem, PreviewDraft, ShippingRule } from "@/lib/woocommerce-preview-contract";
import type { PreviewPlan, Simulation } from "@/lib/woocommerce-preview-plan";

export const fieldClass = "h-10 min-w-0 rounded-lg border border-border bg-surface px-3 text-sm text-foreground outline-none focus:border-focus focus:ring-2 focus:ring-focus/20";
const tableClass = "w-full text-left text-sm tabular-nums [&_th]:bg-surface-subtle [&_th]:text-xs [&_th]:text-muted-strong [&_th]:font-medium [&_th]:px-3 [&_th]:py-2.5 [&_td]:p-3 [&_td]:align-top [&_tr]:border-b [&_tr]:border-border";
const scrollClass = "overflow-x-auto rounded-lg border border-border";
const hint = "text-xs leading-5 text-muted-strong";

type DraftProps = {
  plan: PreviewPlan;
  items: InventoryItem[];
  draft: PreviewDraft;
  update: (next: PreviewDraft) => void;
};
type SimulationProps = {
  plan: PreviewPlan;
  simulation: Simulation;
  update: (next: Simulation) => void;
};

function NumberField({ label, value, onChange, min = 0, max = 100000 }: {
  label: string; value: number; onChange: (value: number) => void; min?: number; max?: number;
}) {
  return <input type="number" inputMode="numeric" min={min} max={max} aria-label={label}
    className={cn(fieldClass, "w-20 px-2 tabular-nums")} value={value}
    onChange={event => onChange(Math.min(max, Math.max(min, Math.trunc(Number(event.target.value)))))} />;
}

function InventoryPicker({ items, value, onChange, label }: {
  items: InventoryItem[]; value?: string | null; label: string;
  onChange: (id: string | null) => void;
}) {
  const { t } = useT("settings");
  const id = useId();
  return <Select<InventoryItem>
    instanceId={id} aria-label={label} options={items} isClearable
    value={items.find(item => item.id === value) ?? null}
    getOptionLabel={item => [item.name, item.sku].filter(Boolean).join(" · ")}
    getOptionValue={item => item.id}
    onChange={item => onChange(item?.id ?? null)} placeholder={t("woocommerce.preview.choose")}
    noOptionsMessage={() => t("woocommerce.preview.empty")}
    menuPlacement="auto" menuPosition="fixed" menuPortalTarget={document.body}
    unstyled classNames={{
      control: () => "min-h-10 rounded-lg border border-border bg-surface focus-within:border-focus",
      valueContainer: () => "px-2 py-1", indicatorsContainer: () => "pr-1 text-muted",
      placeholder: () => "text-muted", menu: () => "my-1 rounded-lg border border-border bg-surface p-1 text-sm shadow-lg",
      option: ({ isFocused, isSelected }) => cn("rounded-md p-2", isFocused && "bg-surface-muted", isSelected && "text-brand"),
    }}
    styles={{ menuPortal: base => ({ ...base, zIndex: 100 }) }}
    formatOptionLabel={(item, { context }) => context === "value" ? item.name :
      <span>{item.name} · {item.sku || item.id.slice(0, 8)} · {item.quantity}</span>}
  />;
}

function StockLink({ item }: { item: InventoryItem }) {
  return <OrganizationLink className="font-medium text-brand hover:underline" target="_blank" rel="noreferrer"
    href={`/inventory/${item.id}/stock`}>{item.name}</OrganizationLink>;
}

function Headers({ fields }: { fields: string[] }) {
  const { t } = useT("settings");
  return <thead><tr>{fields.map(key => <th key={key} scope="col">{t(`woocommerce.preview.${key}`)}</th>)}</tr></thead>;
}

export function Catalog({ plan, items, draft, update }: DraftProps) {
  const { t } = useT("settings");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [limit, setLimit] = useState(20);
  const rows = useMemo(() => plan.rows.filter(row => {
    if (filter === "mapped" && !row.item) return false;
    if (filter === "different" && !row.delta) return false;
    if (filter === "check" && !row.warnings.length) return false;
    const { shop, item } = row;
    return [shop.name, shop.sku, shop.productId, shop.variationId, shop.parentSku, item?.name, item?.sku,
      ...shop.attributes.map(attribute => attribute.option)].join(" ").toLowerCase().includes(query.trim().toLowerCase());
  }), [filter, plan.rows, query]);
  function map(key: string, value?: string | null) {
    const mappings = { ...draft.mappings };
    if (value === undefined) delete mappings[key];
    else mappings[key] = value;
    update({ ...draft, mappings });
  }
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2">
      <input type="search" className={cn(fieldClass, "flex-auto")} value={query} aria-label={t("woocommerce.preview.search")}
        placeholder={t("woocommerce.preview.search")} onChange={event => { setQuery(event.target.value); setLimit(20); }} />
      <select className={fieldClass} value={filter} aria-label={t("woocommerce.preview.filter")}
        onChange={event => { setFilter(event.target.value); setLimit(20); }}>
        {["all", "mapped", "different", "check"].map(key =>
          <option key={key} value={key}>{t(`woocommerce.preview.${key}`)}</option>)}
      </select>
    </div>
    <p className={hint}>{t("woocommerce.preview.formula")}</p>
    {rows.slice(0, limit).map(({ key, shop, source, item, balance, warnings, target, delta }) =>
      <article key={key} className="rounded-xl border border-border">
        <div className="grid gap-3 p-3 sm:grid-cols-2 sm:gap-5 sm:p-4">
          <div className="min-w-0 break-words">
            <div className={hint}>{t("woocommerce.preview.woo")} · #{key}</div>
            <h3 className="font-semibold">{shop.name}</h3>
            {shop.attributes.map((attr, index) => <div key={index}>{attr.name} · <strong>{attr.option}</strong></div>)}
            <p className={hint}>{shop.sku || t("woocommerce.stockSync.missingSku")}</p>
            {shop.status !== "publish" && <Badge>{shop.status}</Badge>}
          </div>
          <div className="min-w-0">
            <div className="mb-1 flex flex-wrap items-center gap-1">
              <Badge tone={source === "manual" ? "success" : "neutral"}>{t(`woocommerce.preview.sources.${source}`)}</Badge>
              {item && source !== "manual" && <Button variant="ghost" size="sm" onClick={() => map(key, item.id)}>
                <Check className="size-3.5" />{t("woocommerce.preview.pin")}
              </Button>}
              {draft.mappings[key] !== undefined ?
                <IconButton className="ml-auto" size="sm" variant="ghost" aria-label={t("woocommerce.preview.reset")} onClick={() => map(key)}>
                  <Undo2 className="size-4" />
                </IconButton> :
                <IconButton className="ml-auto" size="sm" variant="ghost" aria-label={t("woocommerce.preview.skip")} onClick={() => map(key, null)}>
                  <X className="size-4" />
                </IconButton>}
            </div>
            <InventoryPicker items={items} value={item?.id} label={`${t("woocommerce.preview.choose")} ${key}`}
              onChange={id => map(key, id)} />
            {item && <div className={cn(hint, "mt-1 break-words")}><StockLink item={item} /> · {item.sku ?? item.id.slice(0, 8)}</div>}
          </div>
        </div>
        {warnings.length > 0 && <p className="px-4 pb-3 text-xs leading-5 text-warning">
          {warnings.map(code => t(`woocommerce.preview.warnings.${code}`)).join(" ")}
        </p>}
        <dl className="grid grid-cols-3 gap-x-1 gap-y-3 rounded-b-xl border-t border-border bg-surface-subtle p-3 tabular-nums sm:grid-cols-6">
          <div><dt className={hint}>{t("woocommerce.preview.stock")}</dt>
            <dd>{item?.quantity ?? "—"}{balance && balance.allocation !== 0 &&
              <span className="ml-1 text-brand">{balance.allocation > 0 && "+"}{balance.allocation}</span>}</dd>
          </div>
          <div><dt className={hint}>{t("woocommerce.preview.reserve")}</dt><dd>{balance?.reserved ?? "—"}</dd></div>
          <div><dt className={hint}>{t("woocommerce.preview.issue")}</dt><dd>{balance?.issued ?? "—"}</dd></div>
          <div><dt className={hint}>{t("woocommerce.preview.safety")}</dt>
            <dd>{item && balance ? <NumberField label={t("woocommerce.preview.safety") + " " + item.name}
              max={1000000} value={balance.safety} onChange={quantity =>
                update({ ...draft, safety: { ...draft.safety, [item.id]: quantity } })} /> : "—"}</dd>
          </div>
          <div><dt className={hint}>{t("woocommerce.preview.shopNow")}</dt>
            <dd className={cn("font-semibold", (shop.stock ?? 0) < 0 && "text-danger")}>{shop.stock ?? "—"}</dd></div>
          <div><dt className={hint}>{t("woocommerce.preview.target")}</dt><dd className="font-semibold">{target ?? "—"}
            {delta !== null && delta !== 0 && <span className={cn("ml-1 text-xs", delta > 0 ? "text-success" : "text-danger")}>
              {delta > 0 && "+"}{delta}</span>}
          </dd></div>
        </dl>
      </article>)}
    {!rows.length && <p className={hint}>{t("woocommerce.preview.empty")}</p>}
    {rows.length > limit && <Button variant="secondary" onClick={() => setLimit(limit + 20)}>
      {t("woocommerce.preview.more")} · {limit} / {rows.length}
    </Button>}
  </div>;
}

export function Distribution({ plan, simulation, update }: SimulationProps) {
  const { t } = useT("settings");
  return <div className="space-y-4">
    <p className={hint}>{t("woocommerce.preview.splitHelp")}</p>
    {!plan.distribution.length && <p>{t("woocommerce.preview.noSplit")}</p>}
    {plan.distribution.map(({ parent, children, remaining, invalid }) =>
      <div key={parent.id} className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div><StockLink item={parent} /> · {parent.quantity}</div>
          <Badge tone={invalid ? "danger" : remaining ? "warning" : "success"}>
            {t("woocommerce.preview.remaining", { quantity: remaining })}
          </Badge>
        </div>
        <div className={scrollClass}>
          <table className={tableClass}>
            <Headers fields={["inventory", "stock", "addition", "after"]} />
            <tbody>{children.map(item => {
              const amount = simulation.split[item.id] ?? 0;
              return <tr key={item.id}>
                <td><StockLink item={item} /></td>
                <td>{item.quantity}</td>
                <td>{parent.trackingMode === "serialized" || item.trackingMode === "serialized"
                  ? t("woocommerce.preview.warnings.serialized") :
                  <NumberField label={item.name} value={amount} max={parent.quantity}
                    onChange={value => update({ ...simulation, split: { ...simulation.split, [item.id]: value } })} />}</td>
                <td>{invalid ? "—" : item.quantity + amount}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
      </div>)}
  </div>;
}

export function Shipping({ plan, items, draft, update }: DraftProps) {
  const { t } = useT("settings");
  function edit(index: number, patch: Partial<ShippingRule>) {
    update({ ...draft, shipping: draft.shipping.map((rule, i) => i === index ? { ...rule, ...patch } : rule) });
  }
  return <div className="space-y-4">
    <p className={hint}>{t("woocommerce.preview.shippingHelp")}</p>
    {draft.shipping.map((rule, index) => <div key={index} className="space-y-3 rounded-xl border border-border p-3">
      <div className="grid gap-3 md:grid-cols-2">
        {(["product", "material"] as const).map(field => <div className="min-w-0" key={field}>
          <div className={hint}>{t(`woocommerce.preview.${field}`)}</div>
          <InventoryPicker items={items} label={t(`woocommerce.preview.${field}`)} value={rule[field]}
            onChange={id => edit(index, { [field]: id ?? "" })} />
        </div>)}
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className={cn("grid", hint)}>{t("woocommerce.preview.quantity")}
          <NumberField label={t("woocommerce.preview.quantity")} min={1} value={rule.quantity} onChange={quantity => edit(index, { quantity })} />
        </label>
        <label className={cn("grid", hint)}>{t("woocommerce.preview.basis")}
          <select className={fieldClass} value={rule.basis}
            onChange={event => edit(index, { basis: event.target.value as ShippingRule["basis"] })}>
            {["unit", "parcel", "order"].map(kind =>
              <option key={kind} value={kind}>{t(`woocommerce.preview.bases.${kind}`)}</option>)}
          </select>
        </label>
        <label className={cn("grid", hint)}>{t("woocommerce.preview.minimum")}
          <NumberField label={t("woocommerce.preview.minimum")} min={1} value={rule.minimum} onChange={minimum => edit(index, { minimum })} />
        </label>
        <label className={cn("grid", hint)}>{t("woocommerce.preview.maximum")}
          <input type="number" className={cn(fieldClass, "w-24")} min={1} max={100000} placeholder="∞"
            value={rule.maximum ?? ""} onChange={event => edit(index, { maximum: event.target.value ? Number(event.target.value) : null })} />
        </label>
        <Button className="ml-auto" variant="ghost" onClick={() =>
          update({ ...draft, shipping: draft.shipping.filter((_, i) => i !== index) })}>
          <X className="size-4" />{t("woocommerce.preview.remove")}
        </Button>
      </div>
    </div>)}
    <Button variant="secondary" onClick={() => update({ ...draft, shipping: [...draft.shipping,
      { product: "", material: "", quantity: 1, basis: "unit", minimum: 1, maximum: null }] })}>
      <Plus className="size-4" />{t("woocommerce.preview.add")}
    </Button>
    {!!plan.materials.length && <div className={scrollClass}>
      <table className={tableClass}>
        <Headers fields={["material", "stock", "consumption", "after"]} />
        <tbody>{plan.materials.map(({ item, packaging, physical }) => <tr key={item.id}>
          <td><StockLink item={item} /></td>
          <td>{item.quantity}</td><td>{packaging}</td>
          <td className={cn(physical < 0 && "font-semibold text-danger")}>{physical}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </div>;
}

export function OrderList({ plan, simulation, update }: SimulationProps) {
  const { t } = useT("settings");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(20);
  if (!plan.orders.length) return <p className={hint}>{t("woocommerce.preview.noOrders")}</p>;
  const filtered = plan.orders.filter(({ order, lines }) =>
    [order.id, order.number, order.status, ...lines.flatMap(({ line, item }) => [line.sku, line.name, item?.name])]
      .join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="space-y-3">
    <p className={hint}>{t("woocommerce.preview.orderHelp")}</p>
    <input type="search" value={query} className={cn(fieldClass, "w-full")} placeholder={t("woocommerce.preview.orderSearch")}
      aria-label={t("woocommerce.preview.orderSearch")} onChange={event => { setQuery(event.target.value); setLimit(20); }} />
    {filtered.slice(0, limit).map(({ order, lines, materials, excluded, reserve }) =>
      <div key={order.id} className="divide-y divide-border rounded-xl border border-border">
        <div className="flex flex-wrap items-center gap-3 bg-surface-subtle p-3">
          <label className="flex items-center gap-2 font-semibold">
            <input type="checkbox" checked={!excluded} aria-label={t("woocommerce.preview.include") + " " + order.number}
              onChange={() => update({ ...simulation, excluded: { ...simulation.excluded, [order.id]: !excluded } })} />
            #{order.number}
          </label>
          <Badge>{order.status}</Badge>
          <span className={hint}>{order.date?.slice(0, 10)}</span>
          <span className={hint}>{order.shippingMethods.join(" · ")}</span>
          {excluded && <Badge>{t("woocommerce.preview.excluded")}</Badge>}
          {reserve && !excluded && <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={!!simulation.ship[order.id]}
              onChange={event => update({ ...simulation, ship: { ...simulation.ship, [order.id]: event.target.checked } })} />
            {t("woocommerce.preview.ship")}
          </label>}
          {!!materials.length && <label className="ml-auto flex items-center gap-2 text-xs">
            {t("woocommerce.preview.parcels")}
            <NumberField label={t("woocommerce.preview.parcels")} value={simulation.parcels[order.id] ?? 1}
              min={1} max={1000} onChange={count => update({ ...simulation, parcels: { ...simulation.parcels, [order.id]: count } })} />
          </label>}
        </div>
        {lines.map(({ line, item, issued, reserved, review, skipped }) => <div key={line.id} className="space-y-1 p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <strong>{line.ordered} × {line.name || line.sku}</strong>
              <p className={hint}>#{line.productId}:{line.variationId} · {line.sku}
                {line.total && <> · {line.subtotal && line.subtotal !== line.total &&
                  <del>{line.subtotal}</del>} {line.total} {order.currency}</>}
              </p>
              {item ? <StockLink item={item} /> :
                <Badge tone={skipped ? "neutral" : "warning"}>{t(skipped ? "woocommerce.preview.sources.skip" : "woocommerce.preview.sources.unmapped")}</Badge>}
            </div>
            <div className="flex flex-wrap gap-1">
              {!!line.applied && <Badge>{t("woocommerce.preview.applied")} {line.applied}</Badge>}
              {!!line.refunded && <Badge>{t("woocommerce.preview.refund")} {line.refunded}</Badge>}
              {!!issued && <Badge tone="brand">{t("woocommerce.preview.issue")} {issued}</Badge>}
              {!!reserved && <Badge tone="brand">{t("woocommerce.preview.reserve")} {reserved}</Badge>}
            </div>
          </div>
          {review && <p className="text-xs text-warning">{t("woocommerce.preview.review")}</p>}
          {!!line.metadata.length && <dl className="flex flex-wrap gap-x-4 gap-y-1 break-all text-xs">
            {line.metadata.map((meta, index) => <div key={index} className="flex gap-1">
              <dt className="text-muted">{meta.key}</dt><dd>{meta.value}</dd>
            </div>)}
          </dl>}
        </div>)}
        {!!materials.length && <div className="flex flex-wrap gap-2 p-3 text-xs">
          {materials.map(({ item, quantity }, index) => <Badge key={index}>−{quantity} {item.name}</Badge>)}
        </div>}
      </div>)}
    {!filtered.length && <p className={hint}>{t("woocommerce.preview.empty")}</p>}
    {filtered.length > limit && <Button variant="secondary" onClick={() => setLimit(limit + 20)}>
      {t("woocommerce.preview.more")} · {limit} / {filtered.length}
    </Button>}
  </div>;
}
