"use client";
import { useState } from "react";
import { Alert, Badge, Button, Card } from "@/components/ui";
import { Input, Select, Textarea } from "@/components/form-controls";
import { OrganizationLink as Link } from "@/components/organization-routing";
import { due } from "@/lib/stock-operations/contract";
import { inspectionRows } from "@/lib/stock-operations/inspection-import";
import {
  Empty,
  Export,
  Search,
  Page,
  Picker,
  grid,
  row,
  sub,
  useOperations,
  value,
  itemName,
  money,
  matches,
  type Data,
  type Ops,
} from "./shared";

type Service = Data<"maintenance">;
type Task = Service["plans"][number];
type Props = { ops: Ops<"maintenance">; data: Service };
function Equipment({
  ops,
  data,
  task,
}: {
  ops: Props["ops"];
  data: Service;
  task: Task;
}) {
  const { t, today, language } = ops;
  const template = data.templates.find((i) => i.id === task.templateId)!;
  const item = data.items.find((i) => i.id === task.resourceId);
  const unit = data.units.find((i) => i.id === task.unitId);
  const status =
    task.state === "scheduled" && due(task, today) ? "due" : task.state;
  return (
    <div className="space-y-1">
      <div className={row}>
        <strong>
          {itemName(item)} {unit?.code}
        </strong>
        <Badge
          tone={
            status === "scheduled"
              ? "success"
              : status === "archived"
                ? "neutral"
                : status === "due"
                  ? "warning"
                  : "danger"
          }
        >
          {t("maintenance." + status)}
        </Badge>
      </div>
      <div>
        {template.title} · {task.assignee}
      </div>
      <div className={sub}>
        {t("maintenance.dueOn")} {task.dueOn}
        {task.nextMeter !== null &&
          ` · ${task.meter} / ${task.nextMeter} ${template.meterUnit}`}
        {data.permissions.price &&
          " · " + money(task.costCents, item?.currency ?? "EUR", language)}
      </div>
    </div>
  );
}
export function Maintenance() {
  const ops = useOperations("maintenance");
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

function Overview({ ops, data }: Props) {
  const { t, save, open, itemId, today } = ops;
  const [query, search] = useState("");
  const [filter, choose] = useState("active");
  const [mode, show] = useState("");
  const [resource, setResource] = useState(itemId);
  const [selected, setSelected] = useState("");
  const template =
    data.templates.find((i) => i.id === selected) ?? data.templates[0];
  const items = new Map(data.items.map((i) => [i.id, i]));
  const units = new Map(data.units.map((u) => [u.id, u.code]));
  const filtered = data.plans
    .filter((p) => {
      const item = items.get(p.resourceId);
      const text = data.templates.find((i) => i.id === p.templateId)?.title;
      return (
        (!itemId || p.resourceId === itemId) &&
        matches(
          query,
          itemName(item),
          p.resourceId,
          item?.barcode,
          item?.aliases,
          item?.serial,
          p.assignee,
          text,
          units.get(p.unitId ?? ""),
        ) &&
        (filter === "archived"
          ? p.state === "archived"
          : p.state !== "archived" &&
            (filter === "active" ||
              filter === p.state ||
              (filter === "mine" && p.assignee === data.subject) ||
              (filter === "due" && due(p, today))))
      );
    })
    .sort((a, b) => Number(due(b, today)) - Number(due(a, today)));
  const report = [
    [
      t("item"),
      t("maintenance.unit"),
      t("maintenance.template"),
      t("maintenance.assignee"),
      t("maintenance.dueOn"),
      t("maintenance.meter"),
      t("status"),
      ...(data.permissions.price ? [t("maintenance.cost")] : []),
    ],
    ...filtered.map((p) => [
      itemName(items.get(p.resourceId)),
      units.get(p.unitId ?? ""),
      data.templates.find((x) => x.id === p.templateId)?.title,
      p.assignee,
      p.dueOn,
      p.meter,
      t(
        "maintenance." +
          (p.state === "scheduled" && due(p, today) ? "due" : p.state),
      ),
      ...(data.permissions.price
        ? [
            money(
              p.costCents,
              items.get(p.resourceId)?.currency ?? "EUR",
              ops.language,
            ),
          ]
        : []),
    ]),
  ];
  return (
    <>
      {data.permissions.manage && (
        <div className={row}>
          {["template", "plan", "import"].map((k) => (
            <Button
              variant={
                mode === k || (!mode && k === (template ? "plan" : "template"))
                  ? "primary"
                  : "secondary"
              }
              key={k}
              disabled={!template && k !== "template"}
              onClick={() => show(mode === k ? "" : k)}
            >
              {t(mode === k ? "dismiss" : "maintenance.new" + k)}
            </Button>
          ))}
        </div>
      )}
      {mode === "template" && (
        <Card className="p-5">
          <form
            className="space-y-4"
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              if (
                await save(
                  {
                    action: "template",
                    title: value(f, "title"),
                    intervalDays: Number(f.get("days")),
                    meterInterval: Number(f.get("interval")) || null,
                    meterUnit: value(f, "unit"),
                    checklist: value(f, "checks")
                      .split("\n")
                      .map((v) => v.trim())
                      .filter(Boolean),
                  },
                  false,
                )
              )
                show("plan");
            }}
          >
            <div className={grid}>
              <label>
                {t("maintenance.template")}
                <Input
                  name="title"
                  required
                  maxLength={160}
                  placeholder={t("maintenance.example")}
                />
              </label>
              <label>
                {t("maintenance.days")}
                <Input
                  name="days"
                  type="number"
                  defaultValue={365}
                  min={1}
                  max={3650}
                  required
                />
              </label>
              <label>
                {t("maintenance.interval")}
                <Input name="interval" type="number" min={1} />
              </label>
              <label>
                {t("maintenance.meterUnit")}
                <Input
                  name="unit"
                  defaultValue={t("maintenance.hours")}
                  maxLength={25}
                  required
                />
              </label>
            </div>
            <label className="block">
              {t("maintenance.checklist")}
              <Textarea
                name="checks"
                required
                rows={4}
                placeholder={t("maintenance.points")}
              />
            </label>
            <Button type="submit">{t("save")}</Button>
          </form>
        </Card>
      )}
      {template && (mode === "plan" || mode === "import") && (
        <Card className="p-5">
          <form
            className="space-y-4"
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const assignee = value(f, "assignee");
              if (mode === "plan") {
                await save({
                  action: "plan",
                  resourceId: resource,
                  unitId: value(f, "unit") || null,
                  templateId: template.id,
                  assignee,
                  dueOn: value(f, "due"),
                  meter: Number(f.get("meter")),
                });
                return;
              }
              const file = f.get("csv");
              try {
                if (!(file instanceof File) || file.size > 2_000_000)
                  throw Error();
                const rows = inspectionRows(
                  await file.text(),
                  data.items,
                  data.units,
                  assignee,
                );
                if (!rows.length) throw Error();
                if (
                  confirm(
                    t("maintenance.confirmImport", {
                      total: rows.length,
                      failed: rows.filter((r) => !r.passed).length,
                    }),
                  )
                )
                  await save({
                    action: "import",
                    templateId: template.id,
                    rows,
                  });
              } catch {
                ops.setError(t("errors.csv"));
              }
            }}
          >
            <div className={grid}>
              <label>
                {t("maintenance.template")}
                <Select
                  required
                  value={template.id}
                  onChange={(e) => setSelected(e.target.value)}
                >
                  {data.templates.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.title} · {i.intervalDays} {t("maintenance.daysShort")}
                    </option>
                  ))}
                </Select>
              </label>
              <label>
                {t("maintenance.assignee")}
                <Input name="assignee" required defaultValue={data.subject} />
              </label>
              {mode === "plan" ? (
                <>
                  <label>
                    {t("item")}
                    <Picker
                      items={data.items}
                      initial={itemId}
                      onChange={setResource}
                    />
                  </label>
                  {items.get(resource)?.mode === "serialized" && (
                    <label>
                      {t("maintenance.unit")}
                      <Select name="unit" required key={resource}>
                        <option value="">{t("choose")}</option>
                        {data.units
                          .filter((u) => u.resourceId === resource)
                          .map((u) => (
                            <option value={u.id} key={u.id}>
                              {u.code}
                            </option>
                          ))}
                      </Select>
                    </label>
                  )}
                  <label>
                    {t("maintenance.dueOn")}
                    <Input
                      type="date"
                      name="due"
                      required
                      defaultValue={today}
                    />
                  </label>
                  {template.meterInterval && (
                    <label>
                      {t("maintenance.meter")} · {template.meterUnit}
                      <Input
                        name="meter"
                        type="number"
                        min={0}
                        required
                        defaultValue={0}
                      />
                    </label>
                  )}
                </>
              ) : (
                <label>
                  {t("maintenance.csv")}
                  <Input name="csv" type="file" accept=".csv,.tsv" required />
                </label>
              )}
            </div>
            <p className={sub}>{template.checklist.join(" · ")}</p>
            {mode === "import" && <Alert>{t("maintenance.csvHelp")}</Alert>}
            <Button type="submit">
              {t(
                mode === "plan"
                  ? "maintenance.newplan"
                  : "maintenance.newimport",
              )}
            </Button>
          </form>
        </Card>
      )}
      <div className="flex flex-wrap gap-3">
        <Search query={query} setQuery={search} />
        <div className={row}>
          <Select
            value={filter}
            aria-label={t("filter")}
            onChange={(e) => choose(e.target.value)}
          >
            {["active", "mine", "due", "repair", "retest", "archived"].map(
              (k) => (
                <option key={k} value={k}>
                  {t("maintenance." + k)}
                </option>
              ),
            )}
          </Select>
        </div>
        {data.permissions.export && (
          <Export title={t("maintenance.title")} rows={report} />
        )}
      </div>
      {!filtered.length ? (
        <Empty>{t(!template ? "maintenance.empty" : "empty")}</Empty>
      ) : (
        <div className="space-y-2">
          {filtered.map((p) => (
            <Card key={p.id}>
              <button
                className="w-full p-4 text-left hover:text-brand"
                onClick={() => open(p.id)}
              >
                <Equipment ops={ops} data={data} task={p} />
              </button>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}

function Detail({ ops, data }: Props) {
  const { t, id, save, language } = ops;
  const p = data.plans.find((p) => p.id === id);
  const [mode, choose] = useState("");
  if (!p) return <Empty />;
  const item = data.items.find((i) => i.id === p.resourceId);
  const template = data.templates.find((i) => i.id === p.templateId)!;
  const action = mode || (p.state === "repair" ? "repair" : "inspect");
  const history = [
    [
      t("date"),
      t("actor"),
      t("maintenance.assignee"),
      t("status"),
      t("maintenance.results"),
      t("maintenance.meter"),
      t("note"),
      ...(data.permissions.price ? [t("maintenance.cost")] : []),
    ],
    ...data.reports.map((r) => [
      r.performedOn,
      r.actor,
      r.assignee,
      t("maintenance." + r.kind),
      r.results
        .map((c) =>
          [
            c.point,
            t(c.ok ? "maintenance.pass" : "maintenance.fail"),
            c.value,
          ].join(" · "),
        )
        .join("\n"),
      r.meter,
      r.note,
      ...(data.permissions.price
        ? [money(r.costCents, r.currency, language)]
        : []),
    ]),
  ];
  return (
    <>
      <Card className="space-y-3 p-5">
        <Equipment task={p} ops={ops} data={data} />
        <Link
          className="text-sm font-medium text-brand"
          href={`/inventory/${p.resourceId}/stock`}
        >
          {t("maintenance.device")}
        </Link>
        {["repair", "retest"].includes(p.state) && (
          <Alert tone="danger">{t("maintenance.hold")}</Alert>
        )}
      </Card>
      {data.permissions.manage && p.state !== "archived" && (
        <Card className="p-5">
          <form
            key={action + p.version}
            className="space-y-4"
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              if (
                action === "archive" &&
                !confirm(t("maintenance.confirmArchive"))
              )
                return;
              if (
                await save({
                  action,
                  id,
                  version: p.version,
                  meter: f.has("meter") ? Number(f.get("meter")) : p.meter,
                  assignee: value(f, "assignee") || p.assignee,
                  note: value(f, "note"),
                  costCents: Math.round(Number(f.get("cost")) * 100),
                  results:
                    action === "inspect"
                      ? template.checklist.map((_, i) => ({
                          ok: value(f, "result" + i) === "ok",
                          value: value(f, "value" + i),
                        }))
                      : [],
                })
              )
                choose("");
            }}
          >
            <div className={grid}>
              <label>
                {t("maintenance.action")}
                <Select value={action} onChange={(e) => choose(e.target.value)}>
                  {[
                    p.state === "repair" ? "repair" : "inspect",
                    "assign",
                    ...(template.meterInterval ? ["meter"] : []),
                    ...(p.state === "scheduled" ? ["defect", "archive"] : []),
                  ].map((k) => (
                    <option key={k} value={k}>
                      {t("maintenance.action" + k)}
                    </option>
                  ))}
                </Select>
              </label>
              {action !== "archive" && (
                <label>
                  {t("maintenance.assignee")}
                  <Input name="assignee" defaultValue={p.assignee} required />
                </label>
              )}
              {template.meterInterval && action !== "archive" && (
                <label>
                  {t("maintenance.meter")} · {template.meterUnit}
                  <Input
                    type="number"
                    name="meter"
                    defaultValue={p.meter}
                    min={p.meter}
                    required
                  />
                </label>
              )}
            </div>
            {action === "inspect" && (
              <div className="divide-y divide-border">
                {template.checklist.map((point, i) => (
                  <div
                    key={i}
                    className="grid items-center gap-2 py-3 sm:grid-cols-[1fr_150px_1fr]"
                  >
                    <span>{point}</span>
                    <Select name={"result" + i} aria-label={point} required>
                      <option value="">{t("choose")}</option>
                      <option value="ok">{t("maintenance.pass")}</option>
                      <option value="fail">{t("maintenance.fail")}</option>
                    </Select>
                    <Input
                      name={"value" + i}
                      aria-label={t("maintenance.measure")}
                      placeholder={t("maintenance.measure")}
                      maxLength={500}
                    />
                  </div>
                ))}
              </div>
            )}
            {action !== "archive" && (
              <div className={grid}>
                <label className="sm:col-span-2">
                  {t("maintenance.notes")}
                  <Input
                    name="note"
                    maxLength={2000}
                    required={action === "defect" || action === "repair"}
                  />
                </label>
                {data.permissions.price &&
                  ["inspect", "repair"].includes(action) && (
                    <label>
                      {t("maintenance.cost")} · {item?.currency}
                      <Input name="cost" type="number" min={0} step="0.01" />
                    </label>
                  )}
              </div>
            )}
            <Button
              type="submit"
              variant={
                ["archive", "defect"].includes(action) ? "danger" : "primary"
              }
            >
              {t("maintenance.action" + action)}
            </Button>
          </form>
        </Card>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-semibold">{t("maintenance.history")}</h2>
        {data.permissions.export && (
          <Export
            title={[
              itemName(item),
              data.units.find((u) => u.id === p.unitId)?.code,
              template.title,
            ]
              .filter(Boolean)
              .join(" · ")}
            rows={history}
          />
        )}
      </div>
      {!data.reports.length ? (
        <Empty />
      ) : (
        <Card className="divide-y divide-border">
          {data.reports.map((r) => (
            <div key={r.id} className="space-y-1 p-4">
              <div className={row}>
                <Badge
                  tone={
                    r.kind === "pass"
                      ? "success"
                      : r.kind === "fail"
                        ? "danger"
                        : "neutral"
                  }
                >
                  {t("maintenance." + r.kind)}
                </Badge>
                <strong>{r.performedOn}</strong>
                {r.actor} · {r.assignee}{" "}
                {r.costCents ? money(r.costCents, r.currency, language) : null}
              </div>
              <p>{r.note}</p>
              {r.results.map((c, i) => (
                <p key={i} className={c.ok ? sub : "text-danger"}>
                  {c.point} ·{" "}
                  {t(c.ok ? "maintenance.pass" : "maintenance.fail")} {c.value}
                </p>
              ))}
            </div>
          ))}
        </Card>
      )}
    </>
  );
}
