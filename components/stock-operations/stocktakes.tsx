"use client";
import { useState } from "react";
import { Badge, Button, Card } from "@/components/ui";
import { Input, Select } from "@/components/form-controls";
import { OrganizationLink as Link } from "@/components/organization-routing";
import {
  Empty,
  Export,
  Search,
  Page,
  grid,
  row,
  sub,
  useOperations,
  value,
  itemName,
  matches,
  type Data,
  type Ops,
} from "./shared";

type StockOps = Ops<"stocktakes">;
type Counts = Data<"stocktakes">;
export function Stocktakes() {
  const ops = useOperations("stocktakes");
  return (
    <Page ops={ops}>
      {ops.data &&
        (ops.id ? (
          <Detail key={ops.id} ops={ops} data={ops.data} />
        ) : (
          <Overview ops={ops} data={ops.data} />
        ))}
    </Page>
  );
}
function Overview({ ops, data }: { ops: StockOps; data: Counts }) {
  const { t, open, save, itemId } = ops;
  const [creating, create] = useState(!!itemId);
  const [kind, choose] = useState(itemId ? "spot" : "full");
  const [query, filter] = useState("");
  const [selected, select] = useState<string[]>(itemId ? [itemId] : []);
  return (
    <>
      {data.permissions.manage && (
        <div className={row}>
          <Button onClick={() => create(!creating)}>
            {t(creating ? "dismiss" : "stocktakes.new")}
          </Button>
        </div>
      )}
      {creating && data.permissions.manage && (
        <Card className="p-5">
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void save({
                action: "create",
                title: value(f, "title"),
                kind,
                locationResourceId: value(f, "location") || null,
                resourceIds: kind === "spot" ? selected : [],
                blind: f.has("blind"),
                participants: value(f, "members")
                  .split(/[,;\s]+/)
                  .filter(Boolean),
                toleranceUnits: Number(f.get("units")),
                tolerancePercent: Number(f.get("percent")),
              });
            }}
          >
            <div className={grid}>
              <label>
                {t("name")}
                <Input name="title" required maxLength={160} />
              </label>
              <label>
                {t("stocktakes.scope")}
                <Select value={kind} onChange={(e) => choose(e.target.value)}>
                  {["full", "cycle", "spot"].map((k) => (
                    <option key={k} value={k}>
                      {t("stocktakes." + k)}
                    </option>
                  ))}
                </Select>
              </label>
              <label>
                {t("location")}
                <Select name="location">
                  <option value="">{t("all")}</option>
                  {data.items
                    .filter((i) => i.container)
                    .map((i) => (
                      <option key={i.id} value={i.id}>
                        {itemName(i)}
                      </option>
                    ))}
                </Select>
              </label>
              <label>
                {t("stocktakes.units")}
                <Input
                  type="number"
                  name="units"
                  required
                  min={0}
                  defaultValue={0}
                />
              </label>
              <label>
                {t("stocktakes.percent")}
                <Input
                  type="number"
                  name="percent"
                  required
                  min={0}
                  max={100}
                  step="0.01"
                  defaultValue={0}
                />
              </label>
              <label className="flex h-10 items-center gap-2">
                <input type="checkbox" name="blind" />
                {t("stocktakes.blind")}
              </label>
            </div>
            <p className={sub}>{t("stocktakes.rules")}</p>
            <label className="block">
              {t("stocktakes.members")}
              <Input name="members" placeholder={t("stocktakes.everyone")} />
            </label>
            {kind === "spot" && (
              <>
                <Search query={query} setQuery={filter} />
                <div className="grid max-h-52 gap-1 overflow-y-auto sm:grid-cols-2">
                  {data.items
                    .filter((i) =>
                      matches(
                        query,
                        i.id,
                        i.name,
                        i.barcode,
                        i.sku,
                        i.serial,
                        i.aliases,
                      ),
                    )
                    .map((i) => (
                      <label key={i.id} className={row}>
                        <input
                          type="checkbox"
                          checked={selected.includes(i.id)}
                          onChange={(e) =>
                            select(
                              e.target.checked
                                ? [...selected, i.id]
                                : selected.filter((id) => id !== i.id),
                            )
                          }
                        />
                        {itemName(i)}
                      </label>
                    ))}
                </div>
                <p className={sub}>
                  {t("stocktakes.selected", { value: selected.length })}
                </p>
              </>
            )}
            <Button
              type="submit"
              disabled={kind === "spot" && !selected.length}
            >
              {t("stocktakes.start")}
            </Button>
          </form>
        </Card>
      )}
      {!data.sessions.length && <Empty>{t("stocktakes.empty")}</Empty>}
      {data.sessions.map((s) => (
        <Card key={s.id}>
          <button
            onClick={() => open(s.id)}
            className="flex w-full flex-wrap items-center justify-between gap-3 p-5 text-left hover:text-brand"
          >
            <div>
              <h2 className="font-semibold">{s.title}</h2>
              <p className={sub}>
                {t("stocktakes." + s.kind)} · {s.lead} ·{" "}
                {new Date(s.createdAt).toLocaleDateString(ops.language)}
              </p>
            </div>
            <Badge
              tone={
                s.state === "open"
                  ? "brand"
                  : s.state === "closed"
                    ? "success"
                    : "neutral"
              }
            >
              {t("stocktakes." + s.state)}
            </Badge>
          </button>
        </Card>
      ))}
    </>
  );
}
function Detail({ ops, data }: { ops: StockOps; data: Counts }) {
  const { id, t, save, language } = ops;
  const [query, search] = useState("");
  const [filter, choose] = useState("all");
  const [page, setPage] = useState(0);
  const s = data.sessions.find((s) => s.id === id);
  if (!s) return <Empty />;
  const lines = data.lines;
  const aliases = new Map(data.items.map((item) => [item.id, item.aliases]));
  const stale = lines.filter((l) => l.stale).length;
  const done = lines.filter((l) => l.counted !== null).length;
  const review = lines.filter((l) => l.review && !l.approvedBy).length;
  const lead = s.lead === data.subject && data.permissions.manage;
  const active = s.state === "open";
  const report = [
    [
      t("item"),
      t("location"),
      t("number"),
      t("stocktakes.expected"),
      t("stocktakes.actual"),
      t("stocktakes.delta"),
      t("stocktakes.counter"),
      t("date"),
      t("stocktakes.approver"),
      t("stocktakes.approvalTime"),
      t("note"),
    ],
    ...lines.map((l) => [
      l.label,
      l.locationName,
      l.lotNumber,
      l.expected,
      l.counted,
      l.expected === null || l.counted === null ? null : l.counted - l.expected,
      l.countedBy,
      l.countedAt,
      l.approvedBy,
      l.approvedAt,
      l.note,
    ]),
  ];
  const filtered = lines.filter(
    (l) =>
      matches(
        query,
        l.resourceId,
        aliases.get(l.resourceId),
        l.code,
        l.label,
        l.lotNumber,
        l.locationName,
      ) &&
      (filter === "all" ||
        (filter === "stale"
          ? l.stale
          : filter === "pending"
            ? l.counted === null
            : l.review && !l.approvedBy)),
  );
  const current = Math.min(
    page,
    Math.max(0, Math.ceil(filtered.length / 40) - 1),
  );
  return (
    <>
      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className={row}>
              <h2 className="text-xl font-semibold">{s.title}</h2>
              <Badge tone="brand">{t("stocktakes." + s.state)}</Badge>
              {s.blind && <Badge>{t("stocktakes.blind")}</Badge>}
            </div>
            <p className={sub}>
              {s.lead} · {new Date(s.createdAt).toLocaleString(language)}{" "}
              {s.closedAt &&
                " – " + new Date(s.closedAt).toLocaleString(language)}
            </p>
            <p className={sub}>
              {t("stocktakes." + s.kind)} · {t("stocktakes.units")}{" "}
              {s.toleranceUnits} · {t("stocktakes.percent")}{" "}
              {s.tolerancePercent}
            </p>
          </div>
          {data.permissions.export && s.state === "closed" && (
            <Export
              title={
                s.title + " · " + s.lead + " · " + s.closedAt?.slice(0, 10)
              }
              rows={report}
            />
          )}
        </div>
        <div className={row}>
          <strong>
            {t("stocktakes.progress", { done, total: lines.length })}
          </strong>
          {stale > 0 && (
            <button
              type="button"
              onClick={() => {
                choose("stale");
                search("");
                setPage(0);
              }}
            >
              <Badge tone="danger">
                {t("stocktakes.stale")} · {stale}
              </Badge>
            </button>
          )}
          {review > 0 && (
            <Badge tone="warning">
              {t("stocktakes.review")} · {review}
            </Badge>
          )}
        </div>
        <progress
          className="block h-2 w-full accent-brand"
          max={lines.length || 1}
          value={done}
        />
        {lead && (active || s.state === "paused") && (
          <div className={row}>
            <Button
              variant="secondary"
              onClick={() => save({ action: active ? "pause" : "resume", id })}
            >
              {t(active ? "stocktakes.pause" : "stocktakes.resume")}
            </Button>
            <Button
              disabled={
                !active || done !== lines.length || review > 0 || stale > 0
              }
              onClick={() => {
                if (confirm(t("stocktakes.closeConfirm")))
                  void save({ action: "close", id });
              }}
            >
              {t("stocktakes.close")}
            </Button>
            <Button
              variant="danger-ghost"
              onClick={() => {
                if (confirm(t("stocktakes.cancelConfirm")))
                  void save({ action: "cancel", id });
              }}
            >
              {t("stocktakes.cancel")}
            </Button>
          </div>
        )}
      </Card>
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <Search
          query={query}
          setQuery={(q) => {
            search(q);
            setPage(0);
          }}
        />
        <Select
          aria-label={t("filter")}
          value={filter}
          onChange={(e) => {
            choose(e.target.value);
            setPage(0);
          }}
        >
          {["all", "pending", "review", ...(lead ? ["stale"] : [])].map((k) => (
            <option key={k} value={k}>
              {t(k === "all" ? k : "stocktakes." + k)}
            </option>
          ))}
        </Select>
      </div>
      {!filtered.length && <Empty />}
      <div className="space-y-2">
        {filtered.slice(current * 40, current * 40 + 40).map((l) => {
          const version = { id: l.id, version: l.version };
          return (
            <Card
              className="flex flex-wrap items-center justify-between gap-4 p-4"
              key={l.id + ":" + l.version}
            >
              <div className="min-w-0">
                <Link
                  className="font-semibold hover:text-brand"
                  href={`/inventory/${l.resourceId}/stock`}
                >
                  {l.label}
                </Link>
                <p className={sub}>
                  {[l.locationName || t("unassigned"), l.lotNumber, l.code]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {l.stale && (
                  <Badge tone="danger">{t("stocktakes.stale")}</Badge>
                )}
                {l.expected !== null && (
                  <div className={sub}>
                    {t("stocktakes.expected")} {l.expected}
                    {l.counted !== null &&
                      " · " +
                        t("stocktakes.delta") +
                        " " +
                        (l.counted - l.expected)}
                  </div>
                )}
                {l.serialized && (
                  <p className="text-xs text-muted">{t("stocktakes.serial")}</p>
                )}
              </div>
              {l.counted === null &&
              active &&
              data.permissions.manage &&
              !l.stale ? (
                <form
                  className="flex flex-wrap gap-2"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    if (
                      await save({
                        action: "count",
                        ...version,
                        counted: Number(f.get("count")),
                        note: value(f, "note"),
                      })
                    )
                      search("");
                  }}
                >
                  <Input
                    name="count"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    required
                    className="max-w-28"
                    placeholder={t("stocktakes.actual")}
                    aria-label={t("stocktakes.actual")}
                  />
                  <Input
                    name="note"
                    maxLength={2000}
                    className="max-w-48"
                    placeholder={t("note")}
                    aria-label={t("note")}
                  />
                  <Button type="submit">{t("save")}</Button>
                </form>
              ) : (
                <div className={row}>
                  {l.counted !== null ? (
                    <div>
                      <strong>
                        {t("stocktakes.actual")} {l.counted}
                      </strong>
                      <p className={sub}>
                        {l.countedBy} ·{" "}
                        {new Date(l.countedAt!).toLocaleString(language)}
                      </p>
                      <p className={sub}>{l.note}</p>
                    </div>
                  ) : (
                    <Badge>{t("stocktakes.pending")}</Badge>
                  )}
                  {l.approvedBy ? (
                    <Badge tone="success">
                      {t("stocktakes.approved")} · {l.approvedBy}
                    </Badge>
                  ) : (
                    l.review && (
                      <Badge tone="warning">{t("stocktakes.review")}</Badge>
                    )
                  )}
                  {lead && active && (
                    <>
                      {l.review && !l.approvedBy && !l.stale && (
                        <Button
                          size="sm"
                          onClick={() =>
                            save({ action: "approve", ...version })
                          }
                        >
                          {t("stocktakes.approve")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          if (confirm(t("stocktakes.recountConfirm")))
                            void save({ action: "recount", ...version });
                        }}
                      >
                        {t("stocktakes.recount")}
                      </Button>
                    </>
                  )}
                </div>
              )}
            </Card>
          );
        })}
      </div>
      {filtered.length > 40 && (
        <div className={row}>
          <Button
            variant="secondary"
            disabled={!current}
            onClick={() => setPage(current - 1)}
          >
            {t("previous")}
          </Button>
          {current + 1} / {Math.ceil(filtered.length / 40)}
          <Button
            variant="secondary"
            disabled={(current + 1) * 40 >= filtered.length}
            onClick={() => setPage(current + 1)}
          >
            {t("next")}
          </Button>
        </div>
      )}
    </>
  );
}
