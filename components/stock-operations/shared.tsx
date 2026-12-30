"use client";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useSearchParams } from "next/navigation";
import { useT } from "next-i18next/client";
import {
  ClipboardCheck,
  Boxes,
  Wrench,
  RefreshCw,
  Printer,
  Download,
  ScanBarcode,
  ArrowLeft,
} from "lucide-react";
import { CodeScannerCamera } from "@/components/code-scanner-camera";
import { Alert, Button, Card } from "@/components/ui";
import { Input, Select } from "@/components/form-controls";
import { ApiRequestError, fetchJson } from "@/lib/client-types";
import { newOperationKey } from "@/lib/client-operation-key";
import { resourceIdFromShortCode } from "@/lib/resource-short-link";
import { useOrganizationId } from "@/components/organization-routing";
import type { Module } from "@/lib/stock-operations/contract";
import type { catalog } from "@/lib/stock-operations/common";
import type { readCounts } from "@/lib/stock-operations/stocktakes";
import type { readMaintenance } from "@/lib/stock-operations/maintenance";
import type { readLots } from "@/lib/stock-operations/lots";

type Wire<T> = T extends Date
  ? string
  : T extends object
    ? { [K in keyof T]: Wire<T[K]> }
    : T;
type Readers = {
  stocktakes: typeof readCounts;
  lots: typeof readLots;
  maintenance: typeof readMaintenance;
};
type Item = Awaited<ReturnType<typeof catalog>>[number];
export type Data<M extends Module> = Wire<Awaited<ReturnType<Readers[M]>>> & {
  items: Item[];
  subject: string;
  permissions: { manage: boolean; price: boolean; export: boolean };
};
export const grid = "grid gap-4 sm:grid-cols-2 lg:grid-cols-3 items-end";
export const row = "flex flex-wrap items-center gap-2";
export const sub = "text-sm text-muted";
export const value = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
export const money = (
  cents: number | null,
  currency: string,
  language: string,
) =>
  cents === null
    ? "—"
    : new Intl.NumberFormat(language, { style: "currency", currency }).format(
        cents / 100,
      );
export const itemName = (i?: Item) =>
  i
    ? [i.name, i.sku || i.serial || i.barcode].filter(Boolean).join(" · ")
    : "—";
export const matches = (query: string, ...values: unknown[]) =>
  values.join(" ").toLowerCase().includes(query.trim().toLowerCase());
export function useOperations<M extends Module>(module: M) {
  const { t, i18n } = useT("stockOps");
  const search = useSearchParams();
  const id = search.get("id") ?? "";
  const itemId = search.get("item") ?? "";
  const org = useOrganizationId();
  const endpoint = "/api/v1/stock/" + module;
  const [result, setResult] = useState<{ key: string; data: Data<M> }>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [posting, setPosting] = useState(false);
  const [notice, setNotice] = useState("");
  const [revision, refresh] = useState(0);
  const request = useRef<{ body: string; key: string } | null>(null);
  const key = org + "/" + id;
  const data = result?.key === key ? result.data : undefined;
  const reload = useCallback(() => refresh((r) => r + 1), []);
  const describe = useCallback(
    (e: unknown) =>
      e instanceof ApiRequestError
        ? t("errors." + e.message, {
            defaultValue:
              e.status === 403
                ? t("errors.forbidden")
                : e.status === 422
                  ? t("errors.invalid")
                  : t("errors.failed"),
          })
        : t("errors.failed"),
    [t],
  );
  useEffect(() => {
    const controller = new AbortController();
    fetchJson<Data<M>>(endpoint + (id ? "?id=" + encodeURIComponent(id) : ""), {
      cache: "no-store",
      signal: controller.signal,
      headers: org ? { "X-Organization-ID": org } : {},
    })
      .then((data) => {
        if (!controller.signal.aborted) {
          setPosting(false);
          setResult({ key, data });
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setPosting(false);
          setResult(undefined);
          setError(describe(e));
        }
      });
    return () => controller.abort();
  }, [key, org, id, endpoint, revision, describe]);
  useEffect(() => {
    if (module !== "stocktakes" || !id || pending) return;
    const timer = setInterval(() => {
      if (!document.hidden) reload();
    }, 12000);
    return () => clearInterval(timer);
  }, [id, module, pending, reload]);
  function open(next = "") {
    const url = new URL(window.location.href);
    if (next) url.searchParams.set("id", next);
    else url.searchParams.delete("id");
    window.history.pushState(null, "", url);
    setError("");
    setNotice("");
  }
  async function save(command: object, navigate = true) {
    if (pending || posting) return false;
    setPending(true);
    setError("");
    setNotice("");
    const body = JSON.stringify(command);
    if (request.current?.body !== body)
      request.current = { body, key: newOperationKey() };
    try {
      const response = await fetchJson<{ id: string }>(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": request.current.key,
          ...(org ? { "X-Organization-ID": org } : {}),
        },
        body,
      });
      request.current = null;
      setPosting(true);
      if (navigate && response.id !== id) open(response.id);
      reload();
      setNotice(t("saved"));
      return true;
    } catch (e) {
      setError(describe(e));
      if (e instanceof ApiRequestError && e.status === 409) reload();
      return false;
    } finally {
      setPending(false);
    }
  }
  return {
    module,
    t,
    language: i18n.resolvedLanguage ?? "en",
    id,
    itemId,
    data,
    pending: pending || posting,
    error,
    notice,
    setError,
    reload,
    open,
    save,
    today: new Date().toISOString().slice(0, 10),
  };
}
export type Ops<M extends Module> = ReturnType<typeof useOperations<M>>;
export function Page<M extends Module>({
  ops,
  children,
}: {
  ops: Ops<M>;
  children: ReactNode;
}) {
  const {
    module,
    t,
    error,
    notice,
    data,
    reload,
    id,
    open,
    pending,
    setError,
  } = ops;
  const Icon: typeof Wrench = {
    stocktakes: ClipboardCheck,
    lots: Boxes,
    maintenance: Wrench,
  }[module];
  return (
    <section className="app-page mx-auto w-full max-w-[1400px] space-y-5 px-4 py-6 sm:px-6 lg:px-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="mb-2 flex items-center gap-2 text-sm font-medium text-brand">
            <Icon className="size-4" />
            {t("section")}
          </div>
          <h1 className="text-3xl font-semibold tracking-tight">
            {t(module + ".title")}
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-muted">
            {t(module + ".intro")}
          </p>
        </div>
        <div className={row}>
          {id && (
            <Button variant="secondary" onClick={() => open()}>
              <ArrowLeft className="size-4" />
              {t("back")}
            </Button>
          )}
          <Button
            variant="secondary"
            disabled={pending}
            onClick={() => {
              setError("");
              reload();
            }}
          >
            <RefreshCw className="size-4" />
            {t("reload")}
          </Button>
        </div>
      </header>
      {error ? (
        <Alert className="sticky top-2 z-10 shadow-sm" tone="danger">
          {error}
        </Alert>
      ) : notice ? (
        <Alert tone="success">{notice}</Alert>
      ) : null}
      {!data && !error && <p role="status">{t("loading")}</p>}
      {data && (
        <fieldset
          disabled={pending}
          aria-busy={pending}
          className="min-w-0 space-y-5"
        >
          {children}
        </fieldset>
      )}
    </section>
  );
}
export function Search({
  query,
  setQuery,
}: {
  query: string;
  setQuery: (q: string) => void;
}) {
  const { t } = useT("stockOps");
  const [scanning, scan] = useState(false);
  return (
    <div className="min-w-0 flex-1 space-y-2">
      <div className="flex min-w-0 gap-2">
        <Input
          type="search"
          aria-label={t("search")}
          placeholder={t("search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button
          variant="secondary"
          aria-label={t("scan")}
          aria-pressed={scanning}
          onClick={() => scan(!scanning)}
        >
          <ScanBarcode className="size-5" />
        </Button>
      </div>
      {scanning && (
        <CodeScannerCamera
          startOnMount
          onDetected={(raw) => {
            const path = raw.split(/[?#]/)[0].split("/");
            const index = path.lastIndexOf("inventory");
            const short = path[path.lastIndexOf("r") + 1];
            const code =
              path.includes("r") && short
                ? resourceIdFromShortCode(short) ?? raw
                : index >= 0
                  ? path[index + 1] ?? raw
                  : raw;
            setQuery(code);
            scan(false);
          }}
        />
      )}
    </div>
  );
}

export function Picker({
  items,
  name = "resourceId",
  optional = false,
  initial = "",
  onChange,
}: {
  items: Item[];
  name?: string;
  optional?: boolean;
  initial?: string;
  onChange?: (id: string) => void;
}) {
  const { t } = useT("stockOps");
  return (
    <Select
      required={!optional}
      name={name}
      defaultValue={initial}
      onChange={(e) => onChange?.(e.target.value)}
    >
      <option value="">{t(optional ? "unassigned" : "choose")}</option>
      {items.map((i) => (
        <option key={i.id} value={i.id}>
          {itemName(i)}
        </option>
      ))}
    </Select>
  );
}
export function Empty({ children }: { children?: ReactNode }) {
  const { t } = useT("stockOps");
  return (
    <Card className="p-8 text-center text-sm text-muted">
      {children ?? t("empty")}
    </Card>
  );
}
type Cells = (string | number | null | undefined)[][];
export function Export({ title, rows }: { title: string; rows: Cells }) {
  const { t } = useT("stockOps");
  function csv() {
    const encoded = rows
      .map((r) =>
        r
          .map((cell) => {
            const text = String(cell ?? "");
            const safe =
              typeof cell === "string" && /^[\s]*[=+@-]/.test(text)
                ? "'" + text
                : text;
            return '"' + safe.replaceAll('"', '""') + '"';
          })
          .join(";"),
      )
      .join("\r\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob(["\ufeff" + encoded], { type: "text/csv;charset=utf-8" }),
    );
    link.download = title + ".csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  function print() {
    const popup = window.open("", "_blank");
    if (!popup) return;
    const doc = popup.document;
    doc.title = title;
    const stylesheet = doc.createElement("style");
    stylesheet.textContent =
      "@page{size:landscape;margin:12mm}body{font:11px system-ui;color:#111}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:6px;border-bottom:1px solid #ccc;overflow-wrap:anywhere;white-space:pre-line}tr{break-inside:avoid}";
    doc.head.append(stylesheet);
    const heading = doc.createElement("h1");
    heading.textContent = title;
    const table = doc.createElement("table"),
      head = table.createTHead(),
      body = table.createTBody();
    rows.forEach((r, i) => {
      const tr = (i ? body : head).insertRow();
      for (const cell of r) {
        const el = doc.createElement(i ? "td" : "th");
        el.textContent = String(cell ?? "");
        tr.append(el);
      }
    });
    doc.body.append(heading, table);
    popup.print();
  }
  return (
    <div className={row}>
      <Button size="sm" variant="secondary" onClick={csv}>
        <Download className="size-4" />
        {t("csv")}
      </Button>
      <Button size="sm" variant="secondary" onClick={print}>
        <Printer className="size-4" />
        {t("print")}
      </Button>
    </div>
  );
}
