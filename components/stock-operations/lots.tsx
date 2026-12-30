"use client";
import { useState } from "react";
import { Badge, Button, Card } from "@/components/ui";
import { Input, Select } from "@/components/form-controls";
import { OrganizationLink as Link } from "@/components/organization-routing";
import { plusDays } from "@/lib/stock-operations/contract";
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
type Stock = Data<"lots">;
type Lot = Stock["lots"][number];

export function Lots() {
  const ops = useOperations("lots");
  return (
    <Page ops={ops}>
      {ops.data && <Ledger key={ops.id} ops={ops} data={ops.data} />}
    </Page>
  );
}
function Ledger({ ops, data }: { ops: Ops<"lots">; data: Stock }) {
  const { id, t, save, open, itemId, today, language } = ops;
  const [query, search] = useState("");
  const [filter, choose] = useState("all");
  const [creating, create] = useState(false);
  const [resource, setResource] = useState(itemId);
  const [action, setAction] = useState("issue");
  const [source, setSource] = useState("");
  const items = new Map(data.items.map((i) => [i.id, i]));
  const bins = data.items.filter((i) => i.container);
  const location = (id: string | null) =>
    id ? itemName(items.get(id)) : t("unassigned");
  const balances = new Map<string, Stock["balances"]>();
  for (const b of data.balances) {
    if (!balances.has(b.lotId)) balances.set(b.lotId, []);
    balances.get(b.lotId)!.push(b);
  }
  const positions = (lot: Lot) => balances.get(lot.id) ?? [];
  const total = (lot: Lot) =>
    positions(lot).reduce((sum, b) => sum + b.quantity, 0);
  const expiry = (lot: Lot) =>
    !lot.expiresOn || !total(lot)
      ? ""
      : lot.expiresOn < today
        ? "expired"
        : lot.expiresOn <= plusDays(today, 30)
          ? "soon"
          : "";
  const status = (lot: Lot) => (
    <div className={row}>
      {lot.expiresOn && (
        <Badge
          tone={
            expiry(lot) === "expired"
              ? "danger"
              : expiry(lot)
                ? "warning"
                : "neutral"
          }
        >
          {t("lots.expiry")} {lot.expiresOn}
        </Badge>
      )}
      {total(lot) < lot.minimum && (
        <Badge tone="warning">{t("lots.low")}</Badge>
      )}
    </div>
  );
  const filtered = data.lots.filter((l) => {
    const item = items.get(l.resourceId);
    return (
      (!itemId || l.resourceId === itemId) &&
      matches(
        query,
        l.resourceId,
        l.number,
        l.supplier,
        itemName(item),
        item?.barcode,
        item?.aliases,
        item?.serial,
        ...positions(l).map((b) => location(b.locationResourceId)),
      ) &&
      (filter === "all" ||
        (filter === "low"
          ? total(l) < l.minimum
          : filter === "remaining"
            ? total(l) > 0
            : filter === expiry(l)))
    );
  });
  const lot = data.lots.find((l) => l.id === id);
  const report = [
    [
      t("item"),
      t("number"),
      t("lots.expiry"),
      t("lots.supplier"),
      t("location"),
      t("quantity"),
      ...(data.permissions.price ? [t("lots.unitPrice"), t("lots.worth")] : []),
    ],
    ...filtered.flatMap((l) =>
      (positions(l).length
        ? positions(l)
        : [{ locationResourceId: null, quantity: 0 }]
      ).map((b) => [
        itemName(items.get(l.resourceId)),
        l.number,
        l.expiresOn,
        l.supplier,
        location(b.locationResourceId),
        b.quantity,
        ...(data.permissions.price
          ? [
              money(l.unitPriceCents, l.currency, language),
              money(
                l.unitPriceCents === null
                  ? null
                  : l.unitPriceCents * b.quantity,
                l.currency,
                language,
              ),
            ]
          : []),
      ]),
    ),
  ];
  if (!id)
    return (
      <>
        <div className="flex flex-wrap gap-3">
          <Search query={query} setQuery={search} />
          <div className={row}>
            <Select
              aria-label={t("filter")}
              value={filter}
              onChange={(e) => choose(e.target.value)}
            >
              {["all", "remaining", "soon", "expired", "low"].map((k) => (
                <option key={k} value={k}>
                  {t(k === "all" ? k : "lots." + k)}
                </option>
              ))}
            </Select>
          </div>
          {data.permissions.manage && (
            <Button onClick={() => create(!creating)}>
              {t(creating ? "dismiss" : "lots.new")}
            </Button>
          )}
        </div>
        {creating && (
          <Card className="p-5">
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void save({
                  action: "create",
                  resourceId: resource,
                  number: value(f, "number"),
                  kind: value(f, "kind"),
                  quantity: Number(f.get("quantity")),
                  minimum: Number(f.get("minimum")),
                  locationResourceId: value(f, "location") || null,
                  supplier: value(f, "supplier"),
                  unitPriceCents: value(f, "cost")
                    ? Math.round(Number(f.get("cost")) * 100)
                    : null,
                  expiresOn: value(f, "expiry") || null,
                  note: value(f, "note"),
                });
              }}
            >
              <div className={grid}>
                <label>
                  {t("item")}
                  <Picker
                    items={data.items.filter((i) => i.mode !== "serialized")}
                    initial={itemId}
                    onChange={setResource}
                  />
                </label>
                <label>
                  {t("number")}
                  <Input required name="number" maxLength={120} />
                </label>
                <label>
                  {t("lots.expiry")}
                  <Input type="date" name="expiry" />
                </label>
                <label>
                  {t("lots.supplier")}
                  <Input name="supplier" maxLength={240} />
                </label>
                {data.permissions.price && (
                  <label>
                    {t("lots.unitPrice")} {items.get(resource)?.currency}
                    <Input name="cost" type="number" min={0} step="0.01" />
                  </label>
                )}
                <label>
                  {t("lots.minimum")}
                  <Input
                    type="number"
                    name="minimum"
                    required
                    min={0}
                    defaultValue={0}
                  />
                </label>
                <label>
                  {t("booking")}
                  <Select name="kind">
                    <option value="receipt">{t("lots.receipt")}</option>
                    <option value="allocate">{t("lots.allocate")}</option>
                  </Select>
                </label>
                <label>
                  {t("location")}
                  <Picker
                    name="location"
                    items={bins.filter((i) => i.id !== resource)}
                    optional
                  />
                </label>
                <label>
                  {t("quantity")}
                  <Input type="number" name="quantity" required min={1} />
                </label>
              </div>
              <p className={sub}>{t("lots.help")}</p>
              <Button type="submit">{t("lots.create")}</Button>
            </form>
          </Card>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className={sub}>{t("lots.sorted", { value: filtered.length })}</p>
          {data.permissions.export && (
            <Export title={t("lots.title")} rows={report} />
          )}
        </div>
        {!filtered.length && <Empty>{t("lots.empty")}</Empty>}
        <div className="space-y-2">
          {filtered.map((l) => (
            <Card key={l.id}>
              <button
                className="grid w-full items-center gap-3 p-4 text-left hover:text-brand sm:grid-cols-[1fr_1fr_auto]"
                onClick={() => open(l.id)}
              >
                <div>
                  <h2 className="font-semibold">
                    {itemName(items.get(l.resourceId))}
                  </h2>
                  <p className={sub}>
                    {l.number} · {l.supplier}
                  </p>
                </div>
                <div>
                  {status(l)}
                  <p className={sub}>
                    {positions(l)
                      .map(
                        (b) =>
                          location(b.locationResourceId) + " × " + b.quantity,
                      )
                      .join(" · ")}
                  </p>
                </div>
                <strong className="text-xl tabular-nums">{total(l)}</strong>
              </button>
            </Card>
          ))}
        </div>
      </>
    );
  if (!lot) return <Empty />;
  const inbound = action === "receipt" || action === "allocate";
  const selected =
    positions(lot).find((b) => (b.locationResourceId ?? "") === source) ??
    positions(lot)[0];
  const history = [
    [
      t("date"),
      t("booking"),
      t("location"),
      t("quantity"),
      t("lots.recipient"),
      t("actor"),
      t("note"),
    ],
    ...data.entries.map((e) => [
      new Date(e.createdAt).toLocaleString(language),
      t("lots." + e.kind),
      location(e.locationResourceId),
      e.delta,
      e.recipient,
      e.actor,
      e.note,
    ]),
  ];
  return (
    <>
      <Card className="space-y-3 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <Link
              className="font-semibold text-brand"
              href={`/inventory/${lot.resourceId}/stock`}
            >
              {itemName(items.get(lot.resourceId))}
            </Link>
            <h2 className="text-2xl font-semibold">{lot.number}</h2>
            <p className={sub}>
              {[
                lot.supplier,
                data.permissions.price
                  ? money(lot.unitPriceCents, lot.currency, language)
                  : "",
                t("lots.minimum") + " " + lot.minimum,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          <div className="text-right">
            <strong className="text-3xl">{total(lot)}</strong>
            {status(lot)}
          </div>
        </div>
        <div className={row}>
          {positions(lot).map((b) => (
            <Badge key={b.locationResourceId ?? ""} tone="brand">
              {location(b.locationResourceId)} × {b.quantity}
            </Badge>
          ))}
        </div>
      </Card>
      {data.permissions.manage && (
        <Card className="p-5">
          <form
            className="space-y-4"
            key={action + ":" + data.entries.length}
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              if (
                action === "issue" &&
                expiry(lot) === "expired" &&
                !confirm(t("lots.confirmExpired"))
              )
                return;
              void save({
                action,
                id,
                quantity: Number(f.get("quantity")),
                locationResourceId: value(f, "location") || null,
                destination: value(f, "destination") || null,
                recipient: value(f, "recipient"),
                note: value(f, "note"),
              });
            }}
          >
            <div className={grid}>
              <label>
                {t("booking")}
                <Select
                  value={action}
                  onChange={(e) => setAction(e.target.value)}
                >
                  {[
                    "issue",
                    "transfer",
                    "receipt",
                    "allocate",
                    "release",
                    "waste",
                  ].map((k) => (
                    <option key={k} value={k}>
                      {t("lots." + k)}
                    </option>
                  ))}
                </Select>
              </label>
              <label>
                {t("location")}
                {inbound ? (
                  <Picker
                    items={bins.filter((i) => i.id !== lot.resourceId)}
                    name="location"
                    optional
                  />
                ) : (
                  <Select
                    name="location"
                    value={selected?.locationResourceId ?? ""}
                    onChange={(e) => setSource(e.target.value)}
                  >
                    {positions(lot).map((b) => (
                      <option
                        key={b.locationResourceId ?? ""}
                        value={b.locationResourceId ?? ""}
                      >
                        {location(b.locationResourceId)} × {b.quantity}
                      </option>
                    ))}
                  </Select>
                )}
              </label>
              {action === "transfer" && (
                <label>
                  {t("lots.destination")}
                  <Picker
                    items={bins.filter(
                      (i) =>
                        i.id !== lot.resourceId &&
                        i.id !== selected?.locationResourceId,
                    )}
                    name="destination"
                    optional={!!selected?.locationResourceId}
                  />
                </label>
              )}
              <label>
                {t("quantity")}
                <Input
                  name="quantity"
                  type="number"
                  min={1}
                  required
                  max={inbound ? undefined : selected?.quantity}
                />
              </label>
              {action === "issue" && (
                <label>
                  {t("lots.recipient")}
                  <Input name="recipient" maxLength={240} required />
                </label>
              )}
              <label>
                {t("note")}
                <Input
                  name="note"
                  maxLength={2000}
                  required={["release", "waste"].includes(action)}
                />
              </label>
            </div>
            {["allocate", "release"].includes(action) && (
              <p className={sub}>{t("lots.help")}</p>
            )}
            <Button type="submit" disabled={!inbound && !selected}>
              {t("book")}
            </Button>
          </form>
        </Card>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">{t("lots.trace")}</h2>
        {data.permissions.export && (
          <Export
            title={
              itemName(items.get(lot.resourceId)) +
              " · " +
              lot.number +
              " · " +
              (lot.expiresOn ?? "") +
              " · " +
              lot.supplier
            }
            rows={history}
          />
        )}
      </div>
      <Card className="divide-y divide-border">
        {data.entries.map((e) => (
          <div key={e.id} className="flex justify-between gap-4 p-4">
            <div>
              <strong>
                {t("lots." + e.kind)} · {location(e.locationResourceId)}
              </strong>
              <p>{[e.recipient, e.note].filter(Boolean).join(" · ")}</p>
              <p className={sub}>
                {new Date(e.createdAt).toLocaleString(language)} · {e.actor}
              </p>
            </div>
            <strong className={e.delta < 0 ? "text-danger" : "text-success"}>
              {e.delta > 0 ? "+" : ""}
              {e.delta}
            </strong>
          </div>
        ))}
      </Card>
    </>
  );
}
