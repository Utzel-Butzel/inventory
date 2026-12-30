"use client";

import { ResourceTitle } from "@/components/resource-title";
import { ListViewToolbar, ListViewResults, useListView } from "@/components/list-view";
import { orderListItems } from "@/lib/list-view-contract";


import {
  dateInput,
  formatDate,
  formatMoney,
  localDateTime,
  moneyToCents,
  toIsoDate,
  toIsoDateTime,
} from "@/lib/client-formatters";

import { OrganizationLink as Link } from "@/components/organization-routing";
import {
  AlertTriangle,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  Clock3,
  LoaderCircle,
  Package,
  PackageCheck,
  Plus,
  RefreshCw,
  Search,
  ShoppingCart,
  Truck,
  X,
} from "lucide-react";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { useT } from "next-i18next/client";

import {
  CurrencyInput,
  Field,
  Input,
  NumberInput,
  SearchInput,
  Select,
  Textarea,
} from "@/components/form-controls";
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  IconButton,
  Skeleton,
  cn,
} from "@/components/ui";
import { ApiRequestError, fetchJson, type ClientResource } from "@/lib/client-types";

type PurchaseOrderStatus =
  | "draft"
  | "ordered"
  | "partially-received"
  | "received"
  | "cancelled";
type TrackingMode = "bulk" | "serialized";
type OrderFilter = "incoming" | "late" | "active" | "all" | "received" | "cancelled";

type PurchaseOrderLine = {
  id: string;
  resourceId: string;
  resourceName: string;
  resourceSubtitle?: string | null;
  resourceSku: string | null;
  resourceCurrency: string;
  baseUnitName: string;
  orderedQuantity: number;
  receivedQuantity: number;
  openQuantity: number;
  purchaseUnitName: string | null;
  purchaseUnitFactor: number;
  orderedPurchaseQuantity: number | null;
  receivedPurchaseQuantity: number | null;
  openPurchaseQuantity: number | null;
  expectedAt: string | null;
  note: string | null;
  trackingMode: TrackingMode;
  unitPriceCents: number | null;
  priceCurrency: string | null;
  totalPriceCents: number | null;
};

type PurchaseOrder = {
  id: string;
  contactId: string | null;
  reference: string | null;
  supplier: string | null;
  status: PurchaseOrderStatus;
  orderedAt: string;
  expectedAt: string | null;
  note: string | null;
  createdBy: string | null;
  lines: PurchaseOrderLine[];
  totalOrdered: number;
  totalReceived: number;
  totalOpen: number;
};

type OrdersEnvelope = {
  orders?: PurchaseOrder[];
  data?: { orders?: PurchaseOrder[] } | PurchaseOrder[];
};

type DraftLine = {
  resourceId: string;
  resourceName: string;
  resourceSubtitle?: string | null;
  resourceSku: string | null;
  orderedQuantity: string;
  expectedAt: string;
  note: string;
  unitPrice: string;
  priceCurrency: string;
  baseUnitName: string;
  purchaseUnitName: string | null;
  purchaseUnitFactor: number;
};

type StockPurchaseConfig = {
  resourceId: string;
  unitName: string;
  purchaseUnitName: string | null;
  purchaseUnitFactor: number | null;
};

type StockOverviewEnvelope = {
  items?: StockPurchaseConfig[];
};

type PurchaseOrderForm = {
  reference: string;
  contactId: string;
  supplier: string;
  orderedAt: string;
  expectedAt: string;
  note: string;
  lines: DraftLine[];
};

type ReceiptForm = {
  orderId: string;
  lineId: string;
  resourceName: string;
  resourceSubtitle?: string | null;
  trackingMode: TrackingMode;
  maxQuantity: number;
  quantity: string;
  baseUnitName: string;
  purchaseUnitName: string | null;
  purchaseUnitFactor: number;
  receivedAt: string;
  location: string;
  note: string;
  unitCodes: string;
  totalPrice: string;
  priceCurrency: string;
};

type SupplierContact = {
  id: string;
  name: string;
  company: string | null;
};

const statusLabelKeys: Record<PurchaseOrderStatus, string> = {
  draft: "orders.status.draft",
  ordered: "orders.status.ordered",
  "partially-received": "orders.status.partiallyReceived",
  received: "orders.status.received",
  cancelled: "orders.status.cancelled",
};

const filterLabelKeys: Record<OrderFilter, string> = {
  incoming: "orders.filters.incoming",
  late: "orders.filters.late",
  active: "orders.filters.open",
  all: "orders.filters.all",
  received: "orders.filters.received",
  cancelled: "orders.filters.cancelled",
};

function statusTone(status: PurchaseOrderStatus) {
  if (status === "received") return "success" as const;
  if (status === "ordered" || status === "partially-received") return "brand" as const;
  if (status === "cancelled") return "danger" as const;
  return "neutral" as const;
}

function normalizeOrders(payload: OrdersEnvelope | PurchaseOrder[]) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload.data)) return payload.data;
  return payload.orders ?? payload.data?.orders ?? [];
}

function parsedCodes(value: string) {
  return value
    .split(/[\n,]+/)
    .map((code) => code.trim())
    .filter(Boolean);
}

function newOrderForm(lines: DraftLine[] = []): PurchaseOrderForm {
  return {
    reference: "",
    contactId: "",
    supplier: "",
    orderedAt: localDateTime(),
    expectedAt: "",
    note: "",
    lines,
  };
}

function lineFromResource(
  resource: ClientResource,
  config?: StockPurchaseConfig,
): DraftLine {
  const purchaseUnitFactor =
    config?.purchaseUnitName && config.purchaseUnitFactor
      ? config.purchaseUnitFactor
      : 1;
  return {
    resourceId: resource.id,
    resourceName: resource.name,
    resourceSubtitle: resource.subtitle,
    resourceSku: resource.sku,
    orderedQuantity: "1",
    expectedAt: "",
    note: "",
    unitPrice:
      resource.valueCents === null
        ? ""
        : ((resource.valueCents * purchaseUnitFactor) / 100).toFixed(2),
    priceCurrency: resource.currency,
    baseUnitName: config?.unitName ?? "unit",
    purchaseUnitName: config?.purchaseUnitName ?? null,
    purchaseUnitFactor,
  };
}

function isActive(status: PurchaseOrderStatus) {
  return status === "draft" || status === "ordered" || status === "partially-received";
}

function effectiveLineOpen(line: PurchaseOrderLine) {
  return Math.max(0, line.openQuantity ?? line.orderedQuantity - line.receivedQuantity);
}

export function PurchaseOrdersManager({
  canManage, canReadContacts,
  resourceId,
  deliveries,
  compact = false,
  onStockChanged,
}: {
  canManage: boolean;
  canReadContacts: boolean;
  resourceId?: string;
  deliveries?: "incoming" | "late";
  compact?: boolean;
  onStockChanged?: () => void;
}) {
  const { t, i18n } = useT("stock");
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";
  const numberFormat = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const list = useListView(resourceId ? "purchases.resource" : "purchases", { sort: "orderedAt", direction: "desc", filters: { status: "active" } });
  const { patch } = list;
  useEffect(() => {
    if (deliveries) patch({ query: "", filters: {status: deliveries} });
  }, [deliveries, patch]);
  const filter = list.config.filters.status ?? "all";
  const unitLabel = (name: string) => name === "unit" ? t("resource.unit") : name;
  const query = list.config.query;
  const [createOpen, setCreateOpen] = useState(false);
  const [expandedOrders, setExpandedOrders] = useState<Set<string>>(new Set());
  const [scopedResource, setScopedResource] = useState<ClientResource | null>(null);
  const [stockConfigs, setStockConfigs] = useState<
    Record<string, StockPurchaseConfig>
  >({});
  const [stockConfigsLoaded, setStockConfigsLoaded] = useState(false);
  const [supplierContacts, setSupplierContacts] = useState<SupplierContact[]>([]);

  const [itemQuery, setItemQuery] = useState("");
  const [itemResults, setItemResults] = useState<ClientResource[]>([]);
  const [searchingItems, setSearchingItems] = useState(false);
  const [itemSearchOpen, setItemSearchOpen] = useState(false);
  const [receiptForm, setReceiptForm] = useState<ReceiptForm | null>(null);
  const {
    control,
    formState: { errors: formErrors },
    handleSubmit,
    register,
    reset,
    setValue,
  } = useForm<PurchaseOrderForm>({
    defaultValues: newOrderForm(),
    mode: "onBlur",
  });
  const {
    append: appendLine,
    fields: lineFields,
    remove: removeLine,
  } = useFieldArray({ control, name: "lines" });
  const contactId = useWatch({ control, name: "contactId" });
  const draftLines = useWatch({ control, name: "lines" });
  const createRequestRef = useRef<{ key: string; fingerprint: string } | null>(null);
  const receiptRequestRef = useRef<{ key: string; fingerprint: string } | null>(null);

  const deliveryFilter = filter === "incoming" || filter === "late" ? filter : null;
  const orderRequest = useRef(0);
  const loadOrders = useCallback(async (quiet = false) => {
    const request = ++orderRequest.current;
    setError(null);
    if (quiet) setRefreshing(true);
    else setLoading(true);
    try {
      const payload = await fetchJson<OrdersEnvelope | PurchaseOrder[]>(
        "/api/v1/purchase-orders?limit=100" + (deliveryFilter ? `&deliveries=${deliveryFilter}` : ""),
        { cache: "no-store" },
      );
      if (request === orderRequest.current) setOrders(normalizeOrders(payload));
    } catch (loadError) {
      if (request !== orderRequest.current) return;
      setError(
        loadError instanceof Error
          ? loadError.message
          : t("orders.errors.loadOrders"),
      );
    } finally {
      if (request === orderRequest.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [deliveryFilter, t]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchJson<StockOverviewEnvelope>("/api/v1/stock", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((payload) => {
        setStockConfigs(
          Object.fromEntries(
            (payload.items ?? []).map((item) => [item.resourceId, item]),
          ),
        );
      })
      .catch((loadError: unknown) => {
        if (!(loadError instanceof DOMException && loadError.name === "AbortError")) {
          setStockConfigs({});
        }
      })
      .finally(() => setStockConfigsLoaded(true));
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    if (!canManage || !canReadContacts || !createOpen) return;
    void fetchJson<{ contacts: SupplierContact[] }>(
      "/api/v1/contacts?role=supplier",
      { cache: "no-store", signal: controller.signal },
    )
      .then((payload) => setSupplierContacts(payload.contacts ?? []))
      .catch((loadError: unknown) => {
        if (!(loadError instanceof DOMException && loadError.name === "AbortError")) {
          setSupplierContacts([]);
        }
      });
    return () => controller.abort();
  }, [canManage, canReadContacts, createOpen]);

  useEffect(() => {
    if (!resourceId) {
      setScopedResource(null);
      return;
    }
    const controller = new AbortController();
    void fetchJson<{ resource: ClientResource }>(`/api/v1/resources/${resourceId}`, {
      signal: controller.signal,
    })
      .then((payload) => setScopedResource(payload.resource))
      .catch((loadError: unknown) => {
        if (!(loadError instanceof DOMException && loadError.name === "AbortError")) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : t("orders.errors.loadItem"),
          );
        }
      });
    return () => controller.abort();
  }, [resourceId, t]);

  useEffect(() => {
    if (!scopedResource || !stockConfigsLoaded || draftLines.length) return;
    appendLine(lineFromResource(scopedResource, stockConfigs[scopedResource.id]));
  }, [appendLine, draftLines.length, scopedResource, stockConfigs, stockConfigsLoaded]);

  useEffect(() => {
    if (resourceId) return;
    const cleanQuery = itemQuery.trim();
    if (cleanQuery.length < 2) {
      setItemResults([]);
      setSearchingItems(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearchingItems(true);
      try {
        const search = new URLSearchParams({ q: cleanQuery, page: "1", pageSize: "8" });
        const payload = await fetchJson<{ resources: ClientResource[] }>(
          `/api/v1/resources?${search}`,
          { signal: controller.signal },
        );
        const selected = new Set(draftLines.map((line) => line.resourceId));
        setItemResults(payload.resources.filter((resource) => !selected.has(resource.id)));
      } catch (searchError) {
        if (!(searchError instanceof DOMException && searchError.name === "AbortError")) {
          setItemResults([]);
        }
      } finally {
        setSearchingItems(false);
      }
    }, 250);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [draftLines, itemQuery, resourceId]);

  const scopedOrders = useMemo(
    () =>
      resourceId
        ? orders.filter((order) =>
            order.lines.some((line) => line.resourceId === resourceId),
          )
        : orders,
    [orders, resourceId],
  );

  const filteredOrders = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase(locale);
    return orderListItems(scopedOrders.filter((order) => {
      const matchesFilter =
        filter === "all"
          ? true
          : filter === "active"
            ? isActive(order.status)
            : filter === "incoming" || filter === "late"
              ? (order.status === "ordered" || order.status === "partially-received") && order.lines.some((line) => {
                  const due = line.expectedAt ?? order.expectedAt;
                  return effectiveLineOpen(line) > 0 && (filter === "incoming" || Boolean(due && Date.parse(due) < Date.now()));
                })
              : order.status === filter;
      if (!matchesFilter) return false;
      if (!normalizedQuery) return true;
      return [
        order.reference,
        order.supplier,
        ...order.lines.map((line) => `$<ResourceTitle resource={{ name: line.resourceName, subtitle: line.resourceSubtitle }} /> ${line.resourceSku ?? ""}`),
      ]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase(locale)
        .includes(normalizedQuery);
    }), list.config, { reference: (order) => order.reference, contactName: (order) => order.supplier, orderedAt: (order) => order.orderedAt, expectedAt: (order) => order.expectedAt, status: (order) => order.status }, locale);
  }, [filter, locale, query, scopedOrders, list.config]);

  const showFilterReset = Boolean(deliveryFilter || scopedOrders.length);
  const metrics = useMemo(() => {
    const activeOrders = scopedOrders.filter((order) => isActive(order.status));
    const openUnits = activeOrders.reduce(
      (total, order) =>
        total +
        order.lines
          .filter((line) => !resourceId || line.resourceId === resourceId)
          .reduce((lineTotal, line) => lineTotal + effectiveLineOpen(line), 0),
      0,
    );
    const overdue = activeOrders.filter((order) => {
      return order.status !== "draft" && order.lines.some((line) => {
        const due = line.expectedAt ?? order.expectedAt;
        return (!resourceId || line.resourceId === resourceId) && effectiveLineOpen(line) > 0 &&
          Boolean(due && Date.parse(due) < Date.now());
      });
    }).length;
    return { active: activeOrders.length, openUnits, overdue };
  }, [resourceId, scopedOrders]);

  function resetCreateForm() {
    reset(newOrderForm(
      scopedResource
        ? [lineFromResource(scopedResource, stockConfigs[scopedResource.id])]
        : [],
    ));
    setItemQuery("");
    setItemResults([]);
  }

  function addDraftLine(resource: ClientResource) {
    appendLine(lineFromResource(resource, stockConfigs[resource.id]));
    setItemQuery("");
    setItemResults([]);
    setItemSearchOpen(false);
  }

  async function createOrder(form: PurchaseOrderForm) {
    setError(null);
    setNotice(null);
    if (!form.lines.length) {
      setError(t("orders.errors.addLine"));
      return;
    }
    const invalidLine = form.lines.find((line) => {
      const quantity = Number(line.orderedQuantity);
      return !Number.isInteger(quantity) || quantity < 1;
    });
    if (invalidLine) {
      setError(
        t("orders.errors.wholeQuantity", { name: invalidLine.resourceName }),
      );
      return;
    }
    const invalidPriceLine = form.lines.find((line) =>
      Number.isNaN(moneyToCents(line.unitPrice)),
    );
    if (invalidPriceLine) {
      setError(t("orders.errors.validPrice", { name: invalidPriceLine.resourceName }));
      return;
    }
    const orderedAt = toIsoDateTime(form.orderedAt);
    if (!orderedAt) {
      setError(t("orders.errors.validOrderDate"));
      return;
    }

    setCreating(true);
    try {
      const requestBody = {
        reference: form.reference.trim() || null,
        contactId: form.contactId || undefined,
        supplier: form.supplier.trim() || undefined,
        status: "ordered" as const,
        orderedAt,
        expectedAt: toIsoDate(form.expectedAt),
        note: form.note.trim() || undefined,
        lines: form.lines.map((line) => ({
          resourceId: line.resourceId,
          ...(line.purchaseUnitName
            ? { purchaseQuantity: Number(line.orderedQuantity) }
            : { orderedQuantity: Number(line.orderedQuantity) }),
          expectedAt: toIsoDate(line.expectedAt),
          note: line.note.trim() || undefined,
          ...(moneyToCents(line.unitPrice) === null
            ? {}
            : {
                unitPriceCents: moneyToCents(line.unitPrice),
                priceCurrency: line.priceCurrency,
              }),
        })),
      };
      const fingerprint = JSON.stringify(requestBody);
      const request =
        createRequestRef.current?.fingerprint === fingerprint
          ? createRequestRef.current
          : { key: crypto.randomUUID(), fingerprint };
      createRequestRef.current = request;
      await fetchJson("/api/v1/purchase-orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": request.key,
        },
        body: fingerprint,
      });
      createRequestRef.current = null;
      await loadOrders(true);
      resetCreateForm();
      setCreateOpen(false);
      setNotice(t("orders.notices.created"));
    } catch (createError) {
      setError(
        createError instanceof Error
          ? createError.message
          : t("orders.errors.create"),
      );
    } finally {
      setCreating(false);
    }
  }

  function beginReceipt(order: PurchaseOrder, line: PurchaseOrderLine) {
    const openQuantity = effectiveLineOpen(line);
    const usesPurchaseUnit =
      Boolean(line.purchaseUnitName) && line.openPurchaseQuantity !== null;
    const displayedOpenQuantity = usesPurchaseUnit
      ? line.openPurchaseQuantity!
      : openQuantity;
    const receiptLimit =
      line.trackingMode === "serialized"
        ? Math.floor(1_000 / (usesPurchaseUnit ? line.purchaseUnitFactor : 1))
        : 1_000;
    const initialQuantity = Math.min(receiptLimit, displayedOpenQuantity);
    setReceiptForm({
      orderId: order.id,
      lineId: line.id,
      resourceName: line.resourceName,
      resourceSubtitle: line.resourceSubtitle,
      trackingMode: line.trackingMode,
      maxQuantity: initialQuantity,
      quantity: String(initialQuantity),
      baseUnitName: line.baseUnitName,
      purchaseUnitName: usesPurchaseUnit ? line.purchaseUnitName : null,
      purchaseUnitFactor: usesPurchaseUnit ? line.purchaseUnitFactor : 1,
      receivedAt: localDateTime(),
      location: "",
      note: "",
      unitCodes: "",
      totalPrice:
        line.unitPriceCents === null
          ? ""
          : ((line.unitPriceCents * initialQuantity) / 100).toFixed(2),
      priceCurrency: line.priceCurrency ?? line.resourceCurrency,
    });
  }

  async function receiveLine(event: FormEvent) {
    event.preventDefault();
    if (!receiptForm) return;
    setError(null);
    setNotice(null);
    const quantity = Number(receiptForm.quantity);
    if (
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > receiptForm.maxQuantity
    ) {
      setError(
        t("orders.errors.receiptRange", {
          maximum: numberFormat.format(receiptForm.maxQuantity),
        }),
      );
      return;
    }
    const receivedAt = toIsoDateTime(receiptForm.receivedAt);
    if (!receivedAt) {
      setError(t("orders.errors.validReceiptDate"));
      return;
    }
    const unitCodes = parsedCodes(receiptForm.unitCodes);
    const baseQuantity = quantity * receiptForm.purchaseUnitFactor;
    if (
      receiptForm.trackingMode === "serialized" &&
      unitCodes.length !== baseQuantity
    ) {
      setError(
        t("orders.errors.unitCodeCount", {
          count: baseQuantity,
          value: numberFormat.format(baseQuantity),
        }),
      );
      return;
    }
    const totalPriceCents = moneyToCents(receiptForm.totalPrice);
    if (Number.isNaN(totalPriceCents)) {
      setError(t("orders.errors.validReceiptPrice"));
      return;
    }
    if (new Set(unitCodes).size !== unitCodes.length) {
      setError(t("orders.errors.uniqueCodes"));
      return;
    }

    setReceiving(true);
    try {
      const requestBody = {
        ...(receiptForm.purchaseUnitName
          ? { purchaseQuantity: quantity }
          : { quantity }),
        receivedAt,
        location: receiptForm.location.trim() || undefined,
        note: receiptForm.note.trim() || undefined,
        unitCodes:
          receiptForm.trackingMode === "serialized" ? unitCodes : undefined,
        ...(totalPriceCents === null
          ? {}
          : { totalPriceCents, priceCurrency: receiptForm.priceCurrency }),
      };
      const fingerprint = JSON.stringify(requestBody);
      const request =
        receiptRequestRef.current?.fingerprint === fingerprint
          ? receiptRequestRef.current
          : { key: crypto.randomUUID(), fingerprint };
      receiptRequestRef.current = request;
      await fetchJson(
        `/api/v1/purchase-orders/${receiptForm.orderId}/lines/${receiptForm.lineId}/receipts`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": request.key,
          },
          body: fingerprint,
        },
      );
      receiptRequestRef.current = null;
      const receivedName = receiptForm.resourceName;
      setReceiptForm(null);
      await loadOrders(true);
      onStockChanged?.();
      setNotice(
        t("orders.notices.received", {
          count: quantity,
          value: numberFormat.format(quantity),
          name: receivedName,
          unit: receiptForm.purchaseUnitName ?? unitLabel(receiptForm.baseUnitName),
        }),
      );
    } catch (receiptError) {
      setError(
        receiptError instanceof ApiRequestError && receiptError.status === 403
          ? t("orders.actions.writeDenied")
          : receiptError instanceof Error ? receiptError.message
          : t("orders.errors.receive"),
      );
    } finally {
      setReceiving(false);
    }
  }

  function toggleExpanded(orderId: string) {
    setExpandedOrders((current) => {
      const next = new Set(current);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  }


  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mb-2 flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.13em] text-brand">
            <Truck className="size-3.5" aria-hidden="true" />{" "}
            {t("orders.eyebrow")}
          </div>
          <h1 className={cn("font-semibold tracking-[-0.04em] text-foreground", compact ? "text-xl" : "text-[29px] sm:text-[33px]")}>{resourceId ? t("orders.titleForItem") : t("orders.title")}</h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-6 text-muted">{t("orders.description")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => void loadOrders(true)} disabled={refreshing || loading}>
            <RefreshCw className={cn("size-4", refreshing && "animate-spin")} aria-hidden="true" />
            <span className="hidden sm:inline">{refreshing ? t("orders.actions.refreshing") : t("orders.actions.refresh")}</span>
          </Button>
          {canManage && <Button onClick={() => setCreateOpen((current) => !current)}>
            {createOpen ? <X className="size-4" aria-hidden="true" /> : <Plus className="size-4" aria-hidden="true" />}
            {createOpen ? t("orders.actions.closeForm") : t("orders.actions.newOrder")}
          </Button>}
        </div>
      </div>

      {error ? (
        <Alert
          tone="danger"
          action={<IconButton size="sm" variant="danger-ghost" onClick={() => setError(null)} aria-label={t("orders.actions.dismissError")}><X className="size-4" aria-hidden="true" /></IconButton>}
        >
          {error}
        </Alert>
      ) : null}
      {notice ? (
        <Alert
          tone="success"
          action={<IconButton size="sm" variant="ghost" onClick={() => setNotice(null)} aria-label={t("orders.actions.dismissMessage")}><X className="size-4" aria-hidden="true" /></IconButton>}
        >
          {notice}
        </Alert>
      ) : null}

      {!compact ? (
        <div className="grid gap-3 sm:grid-cols-3">
          <Card className="p-5">
            <div className="flex items-center justify-between"><p className="text-[13px] font-semibold text-muted">{t("orders.metrics.openOrders")}</p><span className="grid size-9 place-items-center rounded-xl bg-brand-soft text-brand"><ShoppingCart className="size-[17px]" aria-hidden="true" /></span></div>
            <p className="mt-5 text-[29px] font-semibold tracking-[-0.04em] text-foreground">{metrics.active}</p>
            <p className="mt-1 text-[12px] text-muted">{t("orders.metrics.openOrdersDetail")}</p>
          </Card>
          <Card className="p-5">
            <div className="flex items-center justify-between"><p className="text-[13px] font-semibold text-muted">{t("orders.metrics.unitsIncoming")}</p><span className="grid size-9 place-items-center rounded-xl bg-success-soft text-success"><PackageCheck className="size-[17px]" aria-hidden="true" /></span></div>
            <p className="mt-5 text-[29px] font-semibold tracking-[-0.04em] text-foreground">{numberFormat.format(metrics.openUnits)}</p>
            <p className="mt-1 text-[12px] text-muted">{t("orders.metrics.unitsIncomingDetail")}</p>
          </Card>
          <Card className={cn("p-5", metrics.overdue > 0 && "border-warning-border bg-warning-soft")}>
            <div className="flex items-center justify-between"><p className="text-[13px] font-semibold text-muted">{t("orders.metrics.overdue")}</p><span className={cn("grid size-9 place-items-center rounded-xl", metrics.overdue ? "bg-warning-soft text-warning" : "bg-surface-muted text-muted")}><Clock3 className="size-[17px]" aria-hidden="true" /></span></div>
            <p className="mt-5 text-[29px] font-semibold tracking-[-0.04em] text-foreground">{metrics.overdue}</p>
            <p className="mt-1 text-[12px] text-muted">{t("orders.metrics.overdueDetail")}</p>
          </Card>
        </div>
      ) : null}

      {canManage && createOpen ? (
        <Card className="overflow-visible">
          <div className="flex items-start gap-3 border-b border-border px-4 py-4 sm:px-5">
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand"><ShoppingCart className="size-4" aria-hidden="true" /></span>
            <div><h2 className="text-sm font-semibold text-foreground">{t("orders.create.title")}</h2><p className="mt-0.5 text-[13px] text-muted">{t("orders.create.description")}</p></div>
          </div>
          <form onSubmit={(event) => void handleSubmit(createOrder)(event)} noValidate>
            <div className="grid gap-4 border-b border-border p-4 sm:grid-cols-2 sm:p-5 lg:grid-cols-4">
              <Field label={t("orders.create.supplier")} error={formErrors.supplier?.message}>
                <Select {...register("contactId", { onChange: (event) => { const contact = supplierContacts.find((candidate) => candidate.id === event.target.value); setValue("supplier", contact ? (contact.company ?? contact.name) : "", { shouldDirty: true, shouldValidate: true }); } })}><option value="">{t("orders.create.supplierManual")}</option>{supplierContacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.company ? `${contact.company} · ${contact.name}` : contact.name}</option>)}</Select>
                {!contactId ? <Input id="purchase-order-supplier-name" aria-label={t("orders.create.supplierPlaceholder")} {...register("supplier", { maxLength: { value: 240, message: t("orders.validation.maxLength", { max: 240 }) }, validate: (value) => value.trim().length > 0 || t("orders.validation.supplierRequired") })} placeholder={t("orders.create.supplierPlaceholder")} maxLength={240} className="mt-2" /> : null}
              </Field>
              <Field label={t("orders.create.reference")} error={formErrors.reference?.message} optionalLabel={t("orders.optional")}><Input {...register("reference", { maxLength: { value: 160, message: t("orders.validation.maxLength", { max: 160 }) } })} placeholder="PO-1048" maxLength={160} /></Field>
              <Field label={t("orders.create.orderedAt")} error={formErrors.orderedAt?.message} required><Input type="datetime-local" {...register("orderedAt", { required: t("orders.validation.orderedAtRequired"), validate: (value) => Boolean(toIsoDateTime(value)) || t("orders.errors.validOrderDate") })} /></Field>
              <Field label={t("orders.create.expectedArrival")} error={formErrors.expectedAt?.message} optionalLabel={t("orders.optional")}><Input type="date" min={dateInput()} {...register("expectedAt")} /></Field>
              <Field label={t("orders.create.orderNote")} error={formErrors.note?.message} optionalLabel={t("orders.optional")} className="sm:col-span-2 lg:col-span-4"><Textarea rows={2} {...register("note", { maxLength: { value: 20_000, message: t("orders.validation.maxLength", { max: 20_000 }) } })} maxLength={20000} placeholder={t("orders.create.orderNotePlaceholder")} /></Field>
            </div>

            {!resourceId ? (
              <div className="relative border-b border-border p-4 sm:p-5">
                <SearchInput aria-label={t("orders.create.searchItemsLabel")} loading={searchingItems} value={itemQuery} onFocus={() => setItemSearchOpen(true)} onChange={(event) => { setItemQuery(event.target.value); setItemSearchOpen(true); }} placeholder={t("orders.create.searchItemsPlaceholder")} />
                {itemSearchOpen && itemQuery.trim().length >= 2 ? (
                  <div className="absolute inset-x-4 top-[calc(100%-14px)] z-30 overflow-hidden rounded-xl border border-border bg-surface shadow-[var(--shadow-md)] sm:inset-x-5">
                    {itemResults.length ? <div className="max-h-72 overflow-y-auto p-1.5">{itemResults.map((resource) => <button key={resource.id} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => addDraftLine(resource)} className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-surface-hover"><span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-muted text-muted"><Package className="size-4" aria-hidden="true" /></span><span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-semibold text-foreground"><ResourceTitle resource={resource} /></span><span className="mt-0.5 block truncate text-[11px] text-muted">{resource.sku || t("orders.noSku")} · {t("orders.create.available", { quantity: numberFormat.format(resource.quantity) })}</span></span><Plus className="size-4 text-brand" aria-hidden="true" /></button>)}</div> : <div className="px-4 py-5 text-center text-[13px] text-muted">{searchingItems ? t("orders.create.searching") : t("orders.create.noItemsFound")}</div>}
                  </div>
                ) : null}
              </div>
            ) : null}

            {draftLines.length ? (
              <div className="divide-y divide-border">
                {lineFields.map((line, index) => (
                  <div key={line.id} className="grid gap-4 p-4 sm:p-5 lg:grid-cols-[minmax(190px,1fr)_110px_140px_160px_minmax(160px,1fr)_auto] lg:items-start">
                    <div className="flex min-w-0 items-start gap-3"><span className="grid size-10 shrink-0 place-items-center rounded-xl bg-surface-muted text-muted"><Package className="size-[18px]" aria-hidden="true" /></span><div className="min-w-0 pt-0.5"><Link href={`/inventory/${line.resourceId}`} className="block truncate text-[14px] font-semibold text-foreground hover:text-brand"><ResourceTitle resource={{ name: line.resourceName, subtitle: line.resourceSubtitle }} /></Link><p className="mt-1 truncate text-[11px] text-muted">{line.resourceSku || t("orders.noSku")}</p></div></div>
                    <Field label={t("orders.create.orderQuantity")} error={formErrors.lines?.[index]?.orderedQuantity?.message} required description={line.purchaseUnitName ? t("orders.create.purchaseUnitConversion", { factor: numberFormat.format(line.purchaseUnitFactor), unit: unitLabel(line.baseUnitName) }) : undefined}><NumberInput min="1" max="2000000000" step="1" inputMode="numeric" {...register(`lines.${index}.orderedQuantity`, { required: t("orders.validation.quantityRequired"), validate: (value) => Number.isInteger(Number(value)) && Number(value) >= 1 || t("orders.validation.quantityInvalid") })} unit={line.purchaseUnitName ?? unitLabel(line.baseUnitName)} className="pr-20 tabular-nums" /></Field>
                    <Field label={t("orders.create.unitPrice")} error={formErrors.lines?.[index]?.unitPrice?.message} optionalLabel={t("orders.optional")}><CurrencyInput currency={line.priceCurrency} max="20000000" {...register(`lines.${index}.unitPrice`, { validate: (value) => !Number.isNaN(moneyToCents(value)) || t("orders.validation.priceInvalid") })} placeholder="0.00" className="tabular-nums" /></Field>
                    <Field label={t("orders.create.lineEta")} error={formErrors.lines?.[index]?.expectedAt?.message} optionalLabel={t("orders.optional")}><Input type="date" {...register(`lines.${index}.expectedAt`)} /></Field>
                    <Field label={t("orders.create.lineNote")} error={formErrors.lines?.[index]?.note?.message} optionalLabel={t("orders.optional")}><Input {...register(`lines.${index}.note`, { maxLength: { value: 20_000, message: t("orders.validation.maxLength", { max: 20_000 }) } })} maxLength={20000} placeholder={t("orders.create.lineNotePlaceholder")} /></Field>
                    {!resourceId ? <IconButton size="sm" variant="danger" onClick={() => removeLine(index)} className="lg:mt-[22px]" aria-label={t("orders.create.removeLine", { name: line.resourceName })}><X className="size-3.5" aria-hidden="true" /></IconButton> : null}
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState icon={<Package className="size-5" aria-hidden="true" />} title={t("orders.create.addLineTitle")} description={t("orders.create.addLineDescription")} className="min-h-48" />
            )}

            <div className="flex flex-col gap-3 border-t border-border bg-surface-subtle px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <p className="text-[12px] text-muted">{t("orders.create.summary", { itemCount: draftLines.length, count: draftLines.reduce((total, line) => total + (Number(line.orderedQuantity) || 0), 0), items: numberFormat.format(draftLines.length), units: numberFormat.format(draftLines.reduce((total, line) => total + (Number(line.orderedQuantity) || 0), 0)) })}</p>
              <div className="flex items-center justify-end gap-2"><Button variant="ghost" size="sm" onClick={() => { resetCreateForm(); setCreateOpen(false); }}>{t("orders.actions.cancel")}</Button><Button type="submit" disabled={creating || !draftLines.length}>{creating ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> : <ShoppingCart className="size-4" aria-hidden="true" />}{creating ? t("orders.actions.creating") : t("orders.actions.createOrder")}</Button></div>
            </div>
          </form>
        </Card>
      ) : null}

      <ListViewToolbar list={list} total={filteredOrders.length} loadedOnly searchPlaceholder={t("orders.search.placeholder")}
        sorts={["orderedAt", "expectedAt", "reference", "contactName", "status"].map((value) => ({ value, label: t("common:listView.fields." + value) }))}
        filters={[{ key: "status", label: t("common:listView.fields.status"), options: Object.entries(filterLabelKeys).map(([value, key]) => ({ value, label: t(key) })) }]} />
      <ListViewResults list={list}>
      <Card className="overflow-hidden">
        {loading ? (
          <div className="space-y-3 p-5"><Skeleton className="h-24 w-full" /><Skeleton className="h-24 w-full" /><Skeleton className="h-24 w-full" /></div>
        ) : filteredOrders.length ? (
          <div className="divide-y divide-border">
            {filteredOrders.map((order) => {
              const visibleLines = resourceId ? order.lines.filter((line) => line.resourceId === resourceId) : order.lines;
              const totalOrdered = visibleLines.reduce((total, line) => total + line.orderedQuantity, 0);
              const totalReceived = visibleLines.reduce((total, line) => total + line.receivedQuantity, 0);
              const totalOpen = visibleLines.reduce((total, line) => total + effectiveLineOpen(line), 0);
              const progress = totalOrdered ? Math.min(100, (totalReceived / totalOrdered) * 100) : 0;
              const expanded = expandedOrders.has(order.id) || compact || filteredOrders.length <= 3;
              return (
                <article data-list-card key={order.id} className={cn("transition", isActive(order.status) && totalOpen > 0 && "bg-surface-subtle")}>
                  <button data-list-row type="button" onClick={() => toggleExpanded(order.id)} className="flex w-full flex-col gap-4 px-4 py-4 text-left sm:flex-row sm:items-start sm:justify-between sm:px-5">
                    <div className="flex min-w-0 items-start gap-3"><span className={cn("grid size-10 shrink-0 place-items-center rounded-xl", order.status === "received" ? "bg-success-soft text-success" : order.status === "cancelled" ? "bg-danger-soft text-danger" : "bg-brand-soft text-brand")}>{order.status === "received" ? <CircleCheck className="size-[18px]" aria-hidden="true" /> : <Truck className="size-[18px]" aria-hidden="true" />}</span><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="truncate text-[14px] font-semibold text-foreground">{order.supplier || t("orders.list.supplierNotSet")}</h3><Badge tone={statusTone(order.status)}>{t(statusLabelKeys[order.status])}</Badge></div><p className="mt-1 text-[11px] text-muted">{order.reference || t("orders.list.orderFallback", { id: order.id.slice(0, 8) })} · {t("orders.list.orderedDate", { date: formatDate(order.orderedAt, locale) })}</p><div className="mt-3 h-1.5 w-52 max-w-full overflow-hidden rounded-full bg-border"><div className="h-full rounded-full bg-brand-solid transition-all" style={{ width: `${progress}%` }} /></div><p className="mt-1.5 text-[10px] text-muted">{t("orders.list.progress", { received: numberFormat.format(totalReceived), open: numberFormat.format(totalOpen), ordered: numberFormat.format(totalOrdered) })}</p></div></div>
                    <div className="flex items-center justify-between gap-4 pl-[52px] sm:justify-end sm:pl-0"><div className="text-right"><p className="text-[11px] font-medium text-muted">{order.expectedAt ? t("orders.list.expected", { date: formatDate(order.expectedAt, locale) }) : t("orders.list.noEta")}</p><p className="mt-1 text-[10px] text-muted">{t("orders.list.lines", { count: visibleLines.length, value: numberFormat.format(visibleLines.length) })}</p></div>{expanded ? <ChevronUp className="size-4 text-muted" aria-hidden="true" /> : <ChevronDown className="size-4 text-muted" aria-hidden="true" />}</div>
                  </button>

                  {expanded ? (
                    <div className="border-t border-border bg-surface">
                      {order.note ? <p className="border-b border-border px-5 py-3 text-[12px] leading-5 text-muted">{order.note}</p> : null}
                      <div className="divide-y divide-border">
                        {visibleLines.map((line) => {
                          const openQuantity = effectiveLineOpen(line);
                          const displayedOrderedQuantity =
                            line.orderedPurchaseQuantity ?? line.orderedQuantity;
                          const displayedOpenQuantity =
                            line.openPurchaseQuantity ?? openQuantity;
                          const displayedUnitName =
                            line.purchaseUnitName ?? unitLabel(line.baseUnitName);
                          const lineReceiptOpen = receiptForm?.orderId === order.id && receiptForm.lineId === line.id;
                          return (
                            <div key={line.id}>
                              <div className="grid gap-4 px-4 py-4 sm:px-5 lg:grid-cols-[minmax(220px,1fr)_95px_95px_130px_140px_auto] lg:items-center">
                                <div className="flex min-w-0 items-start gap-3"><span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface-muted text-muted"><Package className="size-4" aria-hidden="true" /></span><div className="min-w-0"><Link href={`/inventory/${line.resourceId}/stock`} className="block truncate text-[13px] font-semibold text-foreground hover:text-brand"><ResourceTitle resource={{ name: line.resourceName, subtitle: line.resourceSubtitle }} /></Link><p className="mt-0.5 truncate text-[10px] text-muted">{line.resourceSku || t("orders.noSku")} · {t(`orders.tracking.${line.trackingMode}`)}</p>{line.purchaseUnitName ? <p className="mt-1 text-[10px] text-muted">{t("orders.list.purchaseUnitConversion", { purchaseUnit: line.purchaseUnitName, factor: numberFormat.format(line.purchaseUnitFactor), baseUnit: unitLabel(line.baseUnitName) })}</p> : null}{line.note ? <p className="mt-1.5 text-[11px] text-muted">{line.note}</p> : null}</div></div>
                                <div className="flex items-center justify-between lg:block"><span className="text-[10px] font-semibold uppercase tracking-wide text-muted">{t("orders.list.ordered")}</span><p className="mt-0.5 text-[13px] font-semibold tabular-nums text-foreground">{numberFormat.format(displayedOrderedQuantity)} {displayedUnitName}</p></div>
                                <div className="flex items-center justify-between lg:block"><span className="text-[10px] font-semibold uppercase tracking-wide text-muted">{t("orders.list.open")}</span><p className={cn("mt-0.5 text-[13px] font-semibold tabular-nums", openQuantity ? "text-brand" : "text-success")}>{numberFormat.format(displayedOpenQuantity)} {displayedUnitName}</p></div>
                                <div className="flex items-center justify-between lg:block"><span className="text-[10px] font-semibold uppercase tracking-wide text-muted">{t("orders.list.eta")}</span><p className="mt-0.5 text-[12px] font-medium text-muted">{formatDate(line.expectedAt ?? order.expectedAt, locale)}</p></div>
                                <div className="flex items-center justify-between lg:block"><span className="text-[10px] font-semibold uppercase tracking-wide text-muted">{t("orders.list.price")}</span><p className="mt-0.5 text-[12px] font-semibold tabular-nums text-foreground">{line.totalPriceCents !== null && line.priceCurrency ? formatMoney(line.totalPriceCents, line.priceCurrency, locale) : "—"}</p>{line.unitPriceCents !== null && line.priceCurrency ? <p className="mt-0.5 text-[10px] text-muted">{formatMoney(line.unitPriceCents, line.priceCurrency, locale)} / {displayedUnitName}</p> : null}</div>
                                {canManage && openQuantity > 0 && (order.status === "ordered" || order.status === "partially-received") ? <Button size="sm" variant={lineReceiptOpen ? "ghost" : "secondary"} onClick={() => lineReceiptOpen ? setReceiptForm(null) : beginReceipt(order, line)}>{lineReceiptOpen ? <X className="size-3.5" aria-hidden="true" /> : <PackageCheck className="size-3.5" aria-hidden="true" />}{lineReceiptOpen ? t("orders.actions.close") : t("orders.actions.receive")}</Button> : <Badge tone={order.status === "cancelled" ? "danger" : openQuantity ? "neutral" : "success"}>{order.status === "cancelled" ? t("orders.status.cancelled") : openQuantity ? t("orders.status.pending") : t("orders.status.complete")}</Badge>}
                              </div>

                              {canManage && lineReceiptOpen && receiptForm ? (
                                <form onSubmit={receiveLine} className="border-t border-brand-border bg-brand-soft px-4 py-4 sm:px-5">
                                  <div className="mb-4 flex items-start gap-2 rounded-lg bg-surface/80 px-3 py-2.5 text-[11px] leading-4 text-muted"><PackageCheck className="mt-0.5 size-3.5 shrink-0 text-brand" aria-hidden="true" /><span>{t("orders.receipt.description", { name: receiptForm.resourceName })}</span></div>
                                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                                    <Field label={t("orders.receipt.quantity")} required description={`${t("orders.receipt.maximum", { maximum: numberFormat.format(receiptForm.maxQuantity) })}${receiptForm.purchaseUnitName ? ` · ${t("orders.receipt.baseQuantity", { quantity: numberFormat.format(Number(receiptForm.quantity || 0) * receiptForm.purchaseUnitFactor), unit: unitLabel(receiptForm.baseUnitName) })}` : ""}`}><NumberInput min="1" max={receiptForm.maxQuantity} step="1" inputMode="numeric" value={receiptForm.quantity} onChange={(event) => setReceiptForm((current) => current ? { ...current, quantity: event.target.value } : current)} unit={receiptForm.purchaseUnitName ?? unitLabel(receiptForm.baseUnitName)} className="pr-20 tabular-nums" /></Field>
                                    <Field label={t("orders.receipt.receivedAt")} required><Input type="datetime-local" value={receiptForm.receivedAt} onChange={(event) => setReceiptForm((current) => current ? { ...current, receivedAt: event.target.value } : current)} /></Field>
                                    <Field label={t("orders.receipt.location")} optionalLabel={t("orders.optional")}><Input value={receiptForm.location} maxLength={240} onChange={(event) => setReceiptForm((current) => current ? { ...current, location: event.target.value } : current)} placeholder={t("orders.receipt.locationPlaceholder")} /></Field>
                                    <Field label={t("orders.receipt.note")} optionalLabel={t("orders.optional")}><Input value={receiptForm.note} maxLength={20000} onChange={(event) => setReceiptForm((current) => current ? { ...current, note: event.target.value } : current)} placeholder={t("orders.receipt.notePlaceholder")} /></Field>
                                    <Field label={t("orders.receipt.totalPrice")} optionalLabel={t("orders.optional")}><CurrencyInput currency={receiptForm.priceCurrency} max="20000000" value={receiptForm.totalPrice} onChange={(event) => setReceiptForm((current) => current ? { ...current, totalPrice: event.target.value } : current)} placeholder="0.00" className="tabular-nums" /></Field>
                                    {receiptForm.trackingMode === "serialized" ? <Field label={t("orders.receipt.unitCodes")} description={t("orders.receipt.exactCodes", { count: (Number(receiptForm.quantity) || 0) * receiptForm.purchaseUnitFactor, value: numberFormat.format((Number(receiptForm.quantity) || 0) * receiptForm.purchaseUnitFactor) })} className="sm:col-span-2 lg:col-span-4"><Textarea rows={4} value={receiptForm.unitCodes} onChange={(event) => setReceiptForm((current) => current ? { ...current, unitCodes: event.target.value } : current)} placeholder={t("orders.receipt.unitCodesPlaceholder")} className="font-mono text-xs" /></Field> : null}
                                  </div>
                                  {error ? <p role="alert" className="mt-3 text-sm text-danger">{error}</p> : null}
                                  <div className="mt-4 flex justify-end gap-2 border-t border-brand-border pt-4"><Button type="button" variant="ghost" size="sm" onClick={() => setReceiptForm(null)}>{t("orders.actions.cancel")}</Button><Button type="submit" size="sm" disabled={receiving}>{receiving ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" /> : <PackageCheck className="size-3.5" aria-hidden="true" />}{receiving ? t("orders.actions.receiving") : t("orders.actions.receiveIntoStock")}</Button></div>
                                </form>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border bg-surface-subtle px-5 py-3 text-[10px] text-muted"><span className="flex items-center gap-1"><CalendarClock className="size-3" aria-hidden="true" /> {t("orders.list.orderedDate", { date: formatDate(order.orderedAt, locale, true) })}</span>{order.expectedAt ? <span className="flex items-center gap-1"><Truck className="size-3" aria-hidden="true" /> {t("orders.list.expected", { date: formatDate(order.expectedAt, locale) })}</span> : null}<span>{order.createdBy || t("orders.list.system")}</span><span className="ml-auto font-mono">{order.id.slice(0, 8)}</span></div>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        ) : (
          <EmptyState
            icon={showFilterReset ? <Search className="size-5" aria-hidden="true" /> : <Truck className="size-5" aria-hidden="true" />}
            title={showFilterReset ? t("orders.empty.noMatchesTitle") : resourceId ? t("orders.empty.noItemOrdersTitle") : t("orders.empty.noOrdersTitle")}
            description={showFilterReset ? t("orders.empty.noMatchesDescription") : t(canManage ? "orders.empty.noOrdersDescription" : "orders.empty.noOrdersReadOnly")}
            action={!showFilterReset ? canManage && <Button variant="secondary" onClick={() => setCreateOpen(true)}><Plus className="size-4" aria-hidden="true" /> {t("orders.actions.createFirstOrder")}</Button> : <Button variant="secondary" onClick={() => { list.resetFilters(); }}>{t("orders.actions.clearFilters")}</Button>}
          />
        )}
      </Card>
      </ListViewResults>

      {compact && metrics.openUnits > 0 ? (
        <div className="flex items-start gap-2 rounded-xl border border-brand-border bg-brand-soft px-3.5 py-3 text-[11px] leading-4 text-brand"><AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-brand" aria-hidden="true" /><span>{t("orders.inTransit", { count: metrics.openUnits, value: numberFormat.format(metrics.openUnits) })}</span></div>
      ) : null}
    </div>
  );
}
