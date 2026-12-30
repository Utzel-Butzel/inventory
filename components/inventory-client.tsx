"use client";

import { resourceTitleText } from "@/lib/resource-title";
import { ResourceTitle } from "@/components/resource-title";
import { OrganizationLink as Link } from "@/components/organization-routing";
import { SquareCoverImage } from "@/components/responsive-media-image";
import { Alert } from "@/components/ui";
import { ListViewToolbar, ListViewResults, useListView } from "@/components/list-view";
import { useT } from "next-i18next/client";
import {
  ArrowRight,
  Box,
  Car,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleUserRound,
  CodeXml,
  Columns3,
  Layers3,
  ListChecks,
  LoaderCircle,
  MapPin,
  PackageOpen,
  Search,
  Shirt,
  Star,
  Wrench,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { fetchJson, type ClientResource } from "@/lib/client-types";
import {
  INVENTORY_PAGE_SIZE_OPTIONS,
  normalizeInventoryPageSize,
  type InventoryPageSize,
} from "@/lib/inventory-pagination";
import { InventoryTagFilterControl } from "@/components/inventory-tag-filter";
import { readInventoryTagFilter, isInventoryTagFilterActive, inventoryTagConditions } from "@/lib/inventory-tag-filter";
import { inventoryTagSummary } from "@/lib/inventory-presentation";
import { markdownToPlainText } from "@/lib/simple-markdown";
import { primaryResourceReference } from "@/lib/resource-slug-contract";

type Pagination = { page: number; pageSize: number; total: number; pages: number };
type BatchForm = {
  status: string;
  type: string;
  priority: string;
  location: string;
  addTags: string;
};

type InventoryTypeOption = { key: string; label: string };

const MAX_BATCH_SELECTION = 100;

const emptyBatchForm: BatchForm = {
  status: "",
  type: "",
  priority: "",
  location: "",
  addTags: "",
};

const fallbackTypeKeys = [
  "tool",
  "object",
  "furniture",
  "vehicle",
  "place",
  "clothing",
  "person",
  "project",
  "other",
] as const;

const builtInTypeKeys = new Set<string>(fallbackTypeKeys);

const statusStyles: Record<string, string> = {
  available: "bg-success-soft text-success ring-success-border",
  "in-use": "bg-info-soft text-info ring-info-border",
  maintenance: "bg-warning-soft text-warning ring-warning-border",
  archived: "bg-surface-muted text-muted ring-border-strong/40",
};

const typeIcons = {
  tool: Wrench,
  object: Box,
  furniture: Columns3,
  vehicle: Car,
  place: MapPin,
  clothing: Shirt,
  person: CircleUserRound,
  project: Layers3,
  other: PackageOpen,
} as const;

const formatValue = (cents: number | null, currency: string, locale: string) =>
  cents === null
    ? "—"
    : new Intl.NumberFormat(locale, {
        style: "currency",
        currency,
        maximumFractionDigits: 0,
      }).format(cents / 100);

function ResourceVisual({
  resource,
  compact = false,
  eager = false,
}: {
  resource: ClientResource;
  compact?: boolean;
  eager?: boolean;
}) {
  const Icon = typeIcons[resource.type as keyof typeof typeIcons] ?? Box;
  if (resource.cover?.url) {
    return (
      <SquareCoverImage
        media={resource.cover}
        alt={resource.cover.altText || resource.name}
        widths={compact ? [96, 192] : [384, 640, 960]}
        sizes={
          compact
            ? "96px"
            : "(max-width: 639px) calc(100vw - 32px), (max-width: 1279px) calc(50vw - 32px), (max-width: 1535px) 33vw, 25vw"
        }
        eager={eager}
        className="h-full w-full object-cover"
      />
    );
  }
  return (
    <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-success-soft to-surface-muted text-muted">
      <Icon size={42} strokeWidth={1.35} />
    </div>
  );
}

function ResourceTags({ tags }: { tags: string[] }) {
  const { t } = useT("inventory");
  const { visible, hidden } = inventoryTagSummary(tags);
  if (!visible.length) return null;
  return (
    <div className="mt-2 flex min-w-0 items-center gap-1">
      {visible.map((tag) => (
        <span key={tag} title={tag} className="max-w-28 truncate rounded-md bg-surface-muted px-2 py-0.5 text-[11px] text-muted-strong">{tag}</span>
      ))}
      {hidden.length ? <span title={hidden.join(", ")} aria-label={t("workspace.moreTags", { count: hidden.length })} className="shrink-0 text-[11px] text-muted">+{hidden.length}</span> : null}
    </div>
  );
}

function StockQuickActions({ resource, canManage, onOpen }: { resource: ClientResource; canManage: boolean; onOpen: () => void }) {
  const { t } = useT("inventory");
  if (resource.type === "place") return null;
  const href = `/inventory/${primaryResourceReference(resource)}/stock`;
  return <div className="flex flex-wrap items-center gap-1.5" aria-label={t("workspace.stockFor", { name: resource.name })}>
    {(canManage ? ["issue", "receipt"] : ["stock"]).map((task) => (
      <Link key={task} onClick={onOpen} href={task === "stock" ? href : `${href}?task=${task}`}
        aria-label={t(`workspace.${task}For`, { name: resource.name })}
        className="inline-flex min-h-9 items-center rounded-lg border border-border bg-surface px-2.5 text-xs font-semibold text-muted-strong transition hover:border-brand-border hover:bg-brand-soft hover:text-brand">
        {t(`workspace.${task}`)}
      </Link>
    ))}
  </div>;
}

export function InventoryClient({
  initialQuery = "",
  initialPageSize,
  developerMode = false,
  favoritesOnly = false,
  fieldAccess,
  canViewStock = false,
  canManageStock = false,
  canEdit = false,
}: {
  initialQuery?: string;
  initialPageSize?: number;
  developerMode?: boolean;
  favoritesOnly?: boolean;
  fieldAccess: { price: boolean; location: boolean };
  canViewStock?: boolean;
  canManageStock?: boolean;
  canEdit?: boolean;
}) {
  const { t, i18n } = useT("inventory");
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";
  const integer = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  const normalizedInitialQuery = initialQuery.trim();
  const normalizedInitialPageSize = normalizeInventoryPageSize(initialPageSize);
  const [resources, setResources] = useState<ClientResource[]>([]);
  const [pagination, setPagination] = useState<Pagination>({
    page: 1,
    pageSize: normalizedInitialPageSize,
    total: 0,
    pages: 1,
  });
  const fieldVisible = (key: string) =>
    (key !== "location" || fieldAccess.location) && (key !== "valueCents" || fieldAccess.price);
  const availableColumns = ["name", "quantity", "location", "status", "sku", "valueCents"].filter(fieldVisible);
  const defaultColumns = ["name", "quantity", "location", "status"].filter(fieldVisible);
  const list = useListView(favoritesOnly ? "inventory.favorites" : "inventory", {
    query: normalizedInitialQuery, sort: "updatedAt", direction: "desc",
    layout: "grid", density: "compact", pageSize: normalizedInitialPageSize,
    filters: { type: "all", status: "all", priority: "all", tag: "all", category: "all", excludeCategory: "all" },
    columns: defaultColumns,
  }, availableColumns);
  const visibleColumns = list.config.columns.filter(fieldVisible);
  const { patch } = list;
  const query = list.config.query;
  const type = list.config.filters.type ?? "all";
  const status = list.config.filters.status ?? "all";
  const priority = list.config.filters.priority ?? "all";
  const tag = list.config.filters.tag ?? "all";
  const category = list.config.filters.category ?? "all";
  const excludeCategory = list.config.filters.excludeCategory ?? "all";
  const pageSize = normalizeInventoryPageSize(list.config.pageSize);
  const view = list.config.layout;
  const sort = fieldVisible(list.config.sort) ? list.config.sort : "updatedAt";
  const { direction } = list.config;
  const setPageSize = (pageSize: InventoryPageSize) => patch({ pageSize });
  const [debouncedQuery, setDebouncedQuery] = useState(normalizedInitialQuery);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [inventoryTypes, setInventoryTypes] = useState<InventoryTypeOption[]>([]);
  const [filterOptions, setFilterOptions] = useState<{ tags: string[]; categories: string[] }>({ tags: [], categories: [] });
  const [selectionMode, setSelectionMode] = useState(false);
  const [selection, setSelection] = useState<Record<string, string>>({});
  const selectedIds = useMemo(() => Object.keys(selection), [selection]);
  const [batchForm, setBatchForm] = useState<BatchForm>(emptyBatchForm);
  const [applyLocation, setApplyLocation] = useState(false);
  const [batchSaving, setBatchSaving] = useState(false);
  const [favoriteSavingIds, setFavoriteSavingIds] = useState<string[]>([]);

  const returnTarget = useRef<string | null>(null);
  const { restore, scopeKey } = list;
  const rememberResult = (id: string) => {
    const inventoryReturn = {
      key: scopeKey, path: location.pathname + location.search, config: list.config,
      active: list.active?.key ?? null, page, id,
    };
    history.replaceState({ ...history.state, inventoryReturn }, "");
  };
  useEffect(() => {
    const saved = history.state?.inventoryReturn;
    if (saved?.path !== location.pathname + location.search ||
        !Number.isSafeInteger(saved.page) || saved.page < 1 ||
        typeof saved.id !== "string" || !restore(saved.key, saved.config, saved.active)) return;
    returnTarget.current = saved.id;
    setPage(saved.page);
    setDebouncedQuery(saved.config.query);
  }, [restore]);
  useEffect(() => {
    if (loading || !returnTarget.current || list.loading) return;
    const link = document.querySelector<HTMLElement>(`[data-result-id="${CSS.escape(returnTarget.current)}"]`);
    if (!link) {
      // A removed item must not suppress the next filter's pagination reset.
      returnTarget.current = null;
      return;
    }
    const frame = requestAnimationFrame(() => {
      link.focus({ preventScroll: true });
      const rect = link.getBoundingClientRect();
      if (rect.top < 105 || rect.bottom > innerHeight - 80) link.scrollIntoView({ block: "center", behavior: "instant" });
      returnTarget.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [loading, list.loading, resources]);

  const previousInitialQuery = useRef(normalizedInitialQuery);
  useEffect(() => {
    if (previousInitialQuery.current === normalizedInitialQuery) return;
    previousInitialQuery.current = normalizedInitialQuery;
    patch({ query: normalizedInitialQuery });
    setDebouncedQuery(normalizedInitialQuery);
    setPage(1);
  }, [normalizedInitialQuery, patch]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchJson<{ types: InventoryTypeOption[] }>("/api/v1/inventory-types", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((result) => setInventoryTypes(result.types))
      .catch(() => {
        // Keep built-in fallbacks available if type metadata cannot be loaded.
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchJson<{ tags: string[]; categories: string[] }>("/api/v1/resources/filter-options", {
      cache: "no-store", signal: controller.signal,
    }).then(setFilterOptions).catch(() => {
      if (!controller.signal.aborted) setError(t("errors.filterOptions"));
    });
    return () => controller.abort();
  }, [t]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (query !== debouncedQuery) {
        setDebouncedQuery(query);
        setPage(1);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query, debouncedQuery]);

  const filterKey = JSON.stringify([type, status, priority, tag, category, excludeCategory, sort, direction, pageSize]);
  const lastFilterKey = useRef(filterKey);
  useEffect(() => {
    if (lastFilterKey.current !== filterKey && !returnTarget.current) setPage(1);
    lastFilterKey.current = filterKey;
  }, [filterKey]);
  const loadGeneration = useRef(0);
  const loadResources = useCallback(async () => {
    const generation = ++loadGeneration.current;
    setLoading(true);
    setError(null);
    const search = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
      type,
      status,
      priority,
      sort,
      direction,
      media: "cover",
    });
    // Keep exact tag names and the operator together for API requests and saved views.
    const tagFilter = readInventoryTagFilter(tag);
    if (isInventoryTagFilterActive(tagFilter)) search.set("tagFilter", JSON.stringify(tagFilter));
    // Prefix category values so a literal category named "all" remains selectable.
    if (category !== "all") search.set("category", category.slice(1));
    if (excludeCategory !== "all") search.set("excludeCategory", excludeCategory.slice(1));
    if (debouncedQuery) search.set("q", debouncedQuery);
    if (favoritesOnly) search.set("favorites", "true");
    try {
      const result = await fetchJson<{
        resources: ClientResource[];
        pagination: Pagination;
      }>(`/api/v1/resources?${search}`);
      if (generation !== loadGeneration.current) return;
      setResources(result.resources);
      setPagination(result.pagination);
    } catch {
      if (generation === loadGeneration.current) setError(t("errors.load"));
    } finally {
      if (generation === loadGeneration.current) setLoading(false);
    }
  }, [debouncedQuery, favoritesOnly, tag, category, excludeCategory, page, pageSize, priority, sort, direction, status, t, type, setLoading, setError]);

  useEffect(() => {
    void loadResources();
  }, [loadResources]);

  const activeFilters = Number(type !== "all") + Number(status !== "all") + Number(priority !== "all") + Number(Boolean(query)) + Number(isInventoryTagFilterActive(readInventoryTagFilter(tag))) + Number(category !== "all") + Number(excludeCategory !== "all");
  const typeOptions = useMemo<InventoryTypeOption[]>(
    () =>
      inventoryTypes.length
        ? inventoryTypes.map((option) => ({
            ...option,
            label: builtInTypeKeys.has(option.key)
              ? t(`types.${option.key}`, { defaultValue: option.label })
              : option.label,
          }))
        : fallbackTypeKeys.map((key) => ({ key, label: t(`types.${key}`) })),
    [inventoryTypes, t],
  );
  const typeLabel = (key: string) => {
    if (builtInTypeKeys.has(key)) {
      return t(`typeSingular.${key}`, { defaultValue: key });
    }
    return inventoryTypes.find((option) => option.key === key)?.label ?? key;
  };
  const statusLabel = (value: string) =>
    t(`statuses.${value}`, { defaultValue: value.replaceAll("-", " ") });
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const favoriteSavingSet = useMemo(
    () => new Set(favoriteSavingIds),
    [favoriteSavingIds],
  );
  const pageIds = useMemo(() => resources.map((resource) => resource.id), [resources]);
  const hiddenIds = selectedIds.filter((id) => !pageIds.includes(id));
  const selectIds = (ids: string[]) => {
    if (!ids.length) return clearSelection();
    const names = new Map(resources.map((row) => [row.id, [row.name, row.sku].filter(Boolean).join(" · ")]));
    setSelection(Object.fromEntries(ids.map((id) => [id, names.get(id) ?? selection[id] ?? id])));
  };
  const eagerCoverId = resources.find((resource) => resource.cover?.url)?.id;
  const pageIsSelected =
    pageIds.length > 0 && pageIds.every((resourceId) => selectedSet.has(resourceId));


  const clearSelection = () => {
    setError(null);
    setSelection({});
    setBatchForm(emptyBatchForm);
    setApplyLocation(false);
  };

  const toggleSelectionMode = () => {
    if (selectionMode) clearSelection();
    setSelectionMode(!selectionMode);
    setError(null);
    setNotice(null);
  };

  const toggleResourceSelection = (resourceId: string) => {
    if (selectedSet.has(resourceId)) {
      setError(null);
      selectIds(selectedIds.filter((id) => id !== resourceId));
      return;
    }
    if (selectedIds.length >= MAX_BATCH_SELECTION) {
      setError(
        t("batchSelection.errors.limit", {
          max: integer.format(MAX_BATCH_SELECTION),
        }),
      );
      return;
    }
    setError(null);
    selectIds([...selectedIds, resourceId]);
  };

  const toggleFavorite = async (resource: ClientResource) => {
    if (favoriteSavingSet.has(resource.id)) return;
    const favorite = !resource.isFavorite;
    setFavoriteSavingIds((current) => [...current, resource.id]);
    setError(null);
    setResources((current) =>
      current.map((item) =>
        item.id === resource.id ? { ...item, isFavorite: favorite } : item,
      ),
    );
    try {
      await fetchJson<{ favorite: boolean }>(
        `/api/v1/resources/${resource.id}/favorite`,
        { method: favorite ? "PUT" : "DELETE" },
      );
      if (favoritesOnly && !favorite) await loadResources();
    } catch {
      setResources((current) =>
        current.map((item) =>
          item.id === resource.id
            ? { ...item, isFavorite: resource.isFavorite }
            : item,
        ),
      );
      setError(t("favorites.errors.update"));
    } finally {
      setFavoriteSavingIds((current) =>
        current.filter((id) => id !== resource.id),
      );
    }
  };

  const togglePageSelection = () => {
    if (pageIsSelected) {
      const currentPageIds = new Set(pageIds);
      setError(null);
      selectIds(selectedIds.filter((id) => !currentPageIds.has(id)));
      return;
    }
    const additions = pageIds.filter((id) => !selectedSet.has(id));
    const remainingCapacity = MAX_BATCH_SELECTION - selectedIds.length;
    if (remainingCapacity <= 0) {
      setError(
        t("batchSelection.errors.limit", {
          max: integer.format(MAX_BATCH_SELECTION),
        }),
      );
      return;
    }
    const selectedAdditions = additions.slice(0, remainingCapacity);
    selectIds([...selectedIds, ...selectedAdditions]);
    setError(
      selectedAdditions.length < additions.length
        ? t("batchSelection.errors.limit", {
            max: integer.format(MAX_BATCH_SELECTION),
          })
        : null,
    );
  };

  const hasChanges = Boolean(batchForm.status || batchForm.type || batchForm.priority ||
    (fieldAccess.location && applyLocation) || batchForm.addTags.split(",").some((tag) => tag.trim()));
  const archiving = batchForm.status === "archived";
  const batchReview = useRef<HTMLDialogElement>(null);
  const applyBatch = async (confirmed = false) => {
    if (!selectedIds.length) return;
    const changes: Record<string, unknown> = {};
    if (batchForm.status) changes.status = batchForm.status;
    if (batchForm.type) changes.type = batchForm.type;
    if (batchForm.priority) changes.priority = Number(batchForm.priority);
    if (fieldAccess.location && applyLocation) changes.location = batchForm.location.trim() || null;
    const addTags = batchForm.addTags
      .split(",")
      .map((tag) => tag.trim().toLowerCase())
      .filter(Boolean);
    if (!Object.keys(changes).length && !addTags.length) {
      setError(t("batchSelection.errors.noChanges"));
      return;
    }

    if ((hiddenIds.length || archiving) && !confirmed) {
      batchReview.current?.showModal();
      return;
    }
    const selectedCount = selectedIds.length;
    setBatchSaving(true);
    setError(null);
    setNotice(null);
    try {
      await fetchJson<{ updated: number; ids: string[] }>("/api/v1/resources/batch", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: selectedIds, changes, addTags }),
      });
      clearSelection();
      setSelectionMode(false);
      await loadResources();
      setNotice(
        t("batchSelection.notices.updated", {
          count: selectedCount,
          value: integer.format(selectedCount),
        }),
      );
    } catch {
      setError(t("batchSelection.errors.update"));
    } finally {
      setBatchSaving(false);
    }
  };

  return (
    <div className="app-page mx-auto w-full max-w-[1540px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <div className="mb-4 sm:mb-7">
        <h1 className="text-2xl font-semibold tracking-[-0.025em] text-foreground sm:text-4xl">
          {favoritesOnly ? t("favorites.title") : t("list.title")}
        </h1>
      </div>

      <ListViewToolbar
        list={list}
        searchPlaceholder={t(fieldAccess.location ? "search.placeholder" : "search.noLocation")}
        total={pagination.total}
        layouts
        pageSizes={INVENTORY_PAGE_SIZE_OPTIONS}
        columns={availableColumns.map((value) => ({ value, label: t("common:listView.fields." + value) }))}
        sorts={["updatedAt", "name", "type", "status", "sku", "location", "quantity", "valueCents", "priority", "createdAt"].filter(fieldVisible).map((value) => ({ value, label: t("common:listView.fields." + value) }))}
        filters={[
          { key: "type", label: t("filters.typeLabel"), options: typeOptions.map((option) => ({ value: option.key, label: option.label })) },
          { key: "status", label: t("filters.statusLabel"), options: ["available", "in-use", "maintenance", "archived"].map((value) => ({ value, label: statusLabel(value) })) },
          { key: "category", label: t("filters.categoryLabel"), options: filterOptions.categories.map((name) => ({ value: "=" + name, label: name })) },
          {
            key: "tag", label: t("filters.tagLabel"), options: [],
            render: (value, onChange) => (
              <details>
                <summary className="cursor-pointer text-xs font-semibold">{t("filters.tagAdvanced")}</summary>
                <InventoryTagFilterControl value={value} tags={filterOptions.tags} onChange={onChange} />
              </details>
            ),
            isActive: (value) => isInventoryTagFilterActive(readInventoryTagFilter(value)),
            formatValue: (value) => {
              return inventoryTagConditions(readInventoryTagFilter(value))
                .filter(isInventoryTagFilterActive)
                .map((condition) => {
                  const operator = t(`filters.tagOperators.${condition.operator}`);
                  return condition.operator === "hasNot" ? operator : `${operator}: ${condition.tags.join(", ")}`;
                }).join(` ${t("filters.tagAnd")} `);
            },
          },
          { key: "excludeCategory", label: t("filters.excludeCategoryLabel"), options: filterOptions.categories.map((name) => ({ value: "=" + name, label: name })) },
          { key: "priority", label: t("batchSelection.fields.priority"), options: [1, 2, 3, 4, 5].map((value) => ({ value: String(value), label: t("batchSelection.priority", { value }) })) },
        ]}
        actions={
          <>
            <button type="button"
              onClick={() => patch({ layout: "table", density: "compact", columns: defaultColumns })}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold text-muted-strong">
              <Columns3 size={15} />{t("workspace.workView")}
            </button>
            {canViewStock ? (
              <Link href="/stock" className="inline-flex h-9 items-center rounded-lg px-3 text-xs font-semibold text-muted-strong hover:bg-surface-hover">
                {t("workspace.checkStock")}
              </Link>
            ) : null}
            {canEdit && <button type="button" onClick={toggleSelectionMode} aria-pressed={selectionMode}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-xs font-semibold text-muted-strong">
              <ListChecks size={15} />{selectionMode ? t("batchSelection.finish") : t("batchSelection.start")}
            </button>}
          </>
        }
      />

      {error ? (
        <Alert tone="danger" className="mb-5">{error}</Alert>
      ) : null}

      {notice ? (
        <Alert tone="success" className="mb-5">{notice}</Alert>
      ) : null}

      {selectionMode ? (
        <section className="mb-5 rounded-xl border border-success-border bg-success-soft/60 p-3 sm:p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={togglePageSelection}
                disabled={
                  !pageIds.length ||
                  loading ||
                  (!pageIsSelected && selectedIds.length >= MAX_BATCH_SELECTION)
                }
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-success-border bg-surface px-3 text-xs font-semibold text-success disabled:opacity-40"
              >
                <span
                  className={`grid size-4 place-items-center rounded border ${
                    pageIsSelected
                      ? "border-success bg-success text-on-brand"
                      : "border-border-strong bg-surface"
                  }`}
                  aria-hidden="true"
                >
                  {pageIsSelected ? <Check size={11} /> : null}
                </span>
                {pageIsSelected
                  ? t("batchSelection.deselectPage")
                  : selectedIds.length >= MAX_BATCH_SELECTION
                    ? t("batchSelection.limitReached", {
                        max: integer.format(MAX_BATCH_SELECTION),
                      })
                    : t("batchSelection.selectPage")}
              </button>
              <span className="text-xs font-semibold text-muted-strong" aria-live="polite">
                {t("batchSelection.selected", {
                  count: selectedIds.length,
                  value: integer.format(selectedIds.length),
                })}
              </span>
            </div>
            {selectedIds.length ? (
              <button
                type="button"
                onClick={clearSelection}
                className="text-xs font-semibold text-muted hover:text-foreground"
              >
                {t("batchSelection.clear")}
              </button>
            ) : null}
          </div>

          <dialog ref={batchReview} aria-labelledby="review-selection" className="m-auto w-[min(90vw,30rem)] rounded-2xl bg-surface p-6 text-foreground shadow-lg backdrop:bg-black/50">
            <h2 className="text-lg font-semibold" id="review-selection">
              {archiving ? t("batchSelection.confirmArchive") : t("batchSelection.confirmHidden", { total: selectedIds.length, hidden: hiddenIds.length })}
            </h2>
            <ul className="my-4 max-h-52 list-disc overflow-auto pl-5 text-sm">
              {(archiving ? selectedIds : hiddenIds).map((id) => <li key={id}>{selection[id]}</li>)}
            </ul>
            <div className="flex flex-wrap gap-3">
              <button type="button" className="rounded-xl border border-border px-4 py-2" onClick={() => batchReview.current?.close()}>{t("batchSelection.cancel")}</button>
              <button type="button" className="rounded-xl bg-strong px-4 py-2 text-on-strong" disabled={!hasChanges || batchSaving || loading || query !== debouncedQuery} onClick={() => {
                batchReview.current?.close();
                void applyBatch(true);
              }}>{t("batchSelection.apply")}</button>
            </div>
          </dialog>
          {hiddenIds.length > 0 && (
            <details className="mt-3 rounded-lg bg-warning-soft p-3 text-sm text-foreground" open>
              <summary className="cursor-pointer font-semibold">
                {t("batchSelection.hidden", { hidden: hiddenIds.length, total: selectedIds.length })}
              </summary>
              <ul className="my-2 max-h-40 list-disc overflow-auto pl-5">
                {(archiving ? selectedIds : hiddenIds).map((id) => <li key={id}>{selection[id]}</li>)}
              </ul>
              <button type="button" className="font-medium underline" onClick={() => selectIds(selectedIds.filter((id) => pageIds.includes(id)))}>
                {t("batchSelection.onlyVisible")}
              </button>
            </details>
          )}
          {selectedIds.length ? (
            <form
              className="mt-4 border-t border-success-border pt-4"
              onSubmit={(event) => {
                event.preventDefault();
                void applyBatch();
              }}
            >
              <div className="mb-3">
                <h2 className="text-sm font-semibold text-foreground">
                  {t("batchSelection.title")}
                </h2>
                <p className="mt-0.5 text-xs text-muted">
                  {t("batchSelection.description")}
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <label className="text-xs font-semibold text-muted-strong">
                  {t("batchSelection.fields.status")}
                  <select
                    value={batchForm.status}
                    onChange={(event) =>
                      setBatchForm((current) => ({
                        ...current,
                        status: event.target.value,
                      }))
                    }
                    className="mt-1.5 h-10 w-full rounded-lg border border-border bg-surface px-3 text-xs text-foreground outline-none focus:border-success focus:ring-4 focus:ring-success-border"
                  >
                    <option value="">{t("batchSelection.keepStatus")}</option>
                    <option value="available">{t("statuses.available")}</option>
                    <option value="in-use">{t("statuses.in-use")}</option>
                    <option value="maintenance">{t("statuses.maintenance")}</option>
                    <option value="archived">{t("statuses.archived")}</option>
                  </select>
                </label>
                <label className="text-xs font-semibold text-muted-strong">
                  {t("batchSelection.fields.type")}
                  <select
                    value={batchForm.type}
                    onChange={(event) =>
                      setBatchForm((current) => ({
                        ...current,
                        type: event.target.value,
                      }))
                    }
                    className="mt-1.5 h-10 w-full rounded-lg border border-border bg-surface px-3 text-xs text-foreground outline-none focus:border-success focus:ring-4 focus:ring-success-border"
                  >
                    <option value="">{t("batchSelection.keepType")}</option>
                    {typeOptions.map((option) => (
                      <option key={option.key} value={option.key}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs font-semibold text-muted-strong">
                  {t("batchSelection.fields.priority")}
                  <select
                    value={batchForm.priority}
                    onChange={(event) =>
                      setBatchForm((current) => ({
                        ...current,
                        priority: event.target.value,
                      }))
                    }
                    className="mt-1.5 h-10 w-full rounded-lg border border-border bg-surface px-3 text-xs text-foreground outline-none focus:border-success focus:ring-4 focus:ring-success-border"
                  >
                    <option value="">{t("batchSelection.keepPriority")}</option>
                    {[1, 2, 3, 4, 5].map((priority) => (
                      <option key={priority} value={priority}>
                        {t("batchSelection.priority", {
                          value: integer.format(priority),
                        })}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-xs font-semibold text-muted-strong sm:col-span-2">
                  {t("batchSelection.fields.tags")}
                  <input
                    value={batchForm.addTags}
                    onChange={(event) =>
                      setBatchForm((current) => ({
                        ...current,
                        addTags: event.target.value,
                      }))
                    }
                    placeholder={t("batchSelection.addTagsPlaceholder")}
                    className="mt-1.5 h-10 w-full rounded-lg border border-border bg-surface px-3 text-xs text-foreground outline-none placeholder:text-muted focus:border-success focus:ring-4 focus:ring-success-border"
                  />
                </label>
                {fieldAccess.location && <div className="text-xs font-semibold text-muted-strong">
                  <span>{t("batchSelection.fields.location")}</span>
                  <label className="mt-1.5 flex h-10 items-center gap-2 rounded-lg border border-border bg-surface px-3">
                    <input
                      type="checkbox"
                      checked={applyLocation}
                      onChange={(event) => setApplyLocation(event.target.checked)}
                      className="size-4 accent-brand-solid"
                    />
                    {t("batchSelection.changeLocation")}
                  </label>
                </div>}
                {fieldAccess.location && applyLocation ? (
                  <label className="text-xs font-semibold text-muted-strong sm:col-span-2 lg:col-span-3">
                    {t("batchSelection.locationValue")}
                    <input
                      value={batchForm.location}
                      onChange={(event) =>
                        setBatchForm((current) => ({
                          ...current,
                          location: event.target.value,
                        }))
                      }
                      placeholder={t("batchSelection.locationPlaceholder")}
                      className="mt-1.5 h-10 w-full rounded-lg border border-border bg-surface px-3 text-xs text-foreground outline-none placeholder:text-muted focus:border-success focus:ring-4 focus:ring-success-border"
                    />
                  </label>
                ) : null}
              </div>
              <div className="mt-4 flex justify-end">
                <button
                  type="submit"
                  disabled={!hasChanges || batchSaving || loading || query !== debouncedQuery}
                  className="inline-flex h-10 items-center gap-2 rounded-xl bg-strong px-4 text-xs font-semibold text-on-strong disabled:opacity-50"
                >
                  {batchSaving ? (
                    <LoaderCircle size={15} className="animate-spin" />
                  ) : (
                    <ListChecks size={15} />
                  )}
                  {batchSaving
                    ? t("batchSelection.applying")
                    : t("batchSelection.apply")}
                </button>
              </div>
            </form>
          ) : null}
        </section>
      ) : null}

      <ListViewResults list={list}>
      {loading ? (
        <div
          className={`grid gap-4 ${view === "grid" ? "sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4" : "grid-cols-1"}`}
          aria-label={t("loading")}
        >
          {Array.from({ length: 8 }, (_, index) => (
            <div
              key={index}
              className="h-72 animate-pulse rounded-xl border border-border bg-surface"
            />
          ))}
        </div>
      ) : resources.length === 0 ? (
        <div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border-strong bg-surface px-6 py-8 text-center">
          <div className="mb-3 grid size-10 place-items-center rounded-lg bg-surface-subtle text-muted">
            {activeFilters ? <Search size={20} /> : <PackageOpen size={20} />}
          </div>
          <h2 className="text-base font-semibold text-foreground">
            {activeFilters
              ? t("empty.filteredTitle")
              : favoritesOnly
                ? t("favorites.emptyTitle")
                : t("empty.title")}
          </h2>
          <p className="mt-1.5 max-w-sm text-[14px] leading-5 text-muted">
            {activeFilters
              ? t("empty.filteredDescription")
              : favoritesOnly
                ? t("favorites.emptyDescription")
                : t("empty.description")}
          </p>
          {activeFilters === 1 && query ? (
            <div className="mt-4">
              <button
                type="button"
                onClick={() => patch({ query: "" })}
                className="rounded-xl border border-border bg-surface px-4 py-2 text-sm font-semibold text-muted-strong"
              >
                {t("common:listView.clearSearch")}
              </button>
            </div>
          ) : null}
        </div>
      ) : view === "grid" ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {resources.map((resource) => {
            const selected = selectedSet.has(resource.id);
            const content = (
              <>
                <div data-list-image className="relative aspect-square overflow-hidden bg-surface-muted max-sm:m-2 max-sm:size-20 max-sm:shrink-0 max-sm:rounded-lg">
                  <ResourceVisual
                    resource={resource}
                    eager={resource.id === eagerCoverId}
                  />
                  <span
                    className={`absolute left-3 top-3 max-sm:hidden rounded-full px-2.5 py-1 text-[12px] font-semibold capitalize ring-1 ring-inset ${statusStyles[resource.status] ?? statusStyles.archived}`}
                  >
                    {statusLabel(resource.status)}
                  </span>
                  {selectionMode ? (
                    <span
                      className={`absolute right-3 top-3 grid size-7 place-items-center rounded-lg border shadow-sm ${
                        selected
                          ? "border-success bg-success text-on-brand"
                          : "border-border-strong bg-surface/95 text-transparent"
                      }`}
                      aria-hidden="true"
                    >
                      <Check size={16} />
                    </span>
                  ) : null}
                </div>
                <div className="min-w-0 flex-1 p-4 text-left max-sm:py-3 max-sm:pl-0 max-sm:pr-12">
                  <div className="mb-1 flex items-start justify-between gap-3">
                    <h2 title={resourceTitleText(resource)} className="line-clamp-2 font-semibold tracking-[-0.01em] text-foreground">
                      <ResourceTitle resource={resource} />
                    </h2>
                    {!selectionMode ? (
                      <ArrowRight
                        size={16}
                        className="mt-0.5 shrink-0 text-muted transition group-hover:translate-x-0.5 group-hover:text-muted-strong"
                      />
                    ) : null}
                  </div>
                  <p className="mb-1 break-words text-xs font-medium text-muted-strong">
                    {[resource.sku, t("item.units", { count: resource.quantity, value: integer.format(resource.quantity) })].filter(Boolean).join(" · ")}
                  </p>
                  <span className="text-xs text-muted sm:hidden">{statusLabel(resource.status)}</span>
                  <p className="line-clamp-1 text-xs leading-5 text-muted max-sm:hidden">
                    {markdownToPlainText(resource.description) ||
                      t("item.noDescription")}
                  </p>
                  <ResourceTags tags={resource.tags} />
                  {developerMode ? (
                    <div className="mt-3 flex min-w-0 items-center gap-2 rounded-lg border border-brand-border bg-brand-soft/60 px-2.5 py-2 text-[11px] text-brand">
                      <CodeXml className="size-3.5 shrink-0" aria-hidden="true" />
                      <span className="shrink-0 font-semibold">GET</span>
                      <code className="truncate font-mono">
                        /api/v1/resources/{resource.id}
                      </code>
                    </div>
                  ) : null}
                  <div className="mt-4 flex items-center justify-between border-t border-border pt-3 text-xs">
                    {fieldAccess.location && <div className="flex min-w-0 items-center gap-1.5 text-muted">
                      <MapPin size={13} className="shrink-0" />
                      <span className="truncate">
                        {resource.location || t("item.noLocation")}
                      </span>
                    </div>}

                  </div>
                </div>
              </>
            );
            const cardClass = `group block w-full overflow-hidden rounded-xl border bg-surface transition-colors ${
              selected
                ? "border-success ring-2 ring-success-border"
                : "border-border hover:border-border-strong"
            }`;
            return selectionMode ? (
              <button
                key={resource.id}
                type="button"
                onClick={() => toggleResourceSelection(resource.id)}
                className={cardClass}
                aria-label={
                  selected
                    ? t("batchSelection.itemDeselect", { name: resource.name })
                    : t("batchSelection.itemSelect", { name: resource.name })
                }
                aria-pressed={selected}
              >
                {content}
              </button>
            ) : (
              <div key={resource.id} className={"relative " + cardClass}>
                <Link
                  data-result-id={resource.id}
                  onClick={() => rememberResult(resource.id)}
                  href={`/inventory/${primaryResourceReference(resource)}`}
                  className="group block max-sm:flex max-sm:items-start"
                >
                  {content}
                </Link>
                {canViewStock && resource.type !== "place" ? <div className="border-t border-border px-4 py-2"><StockQuickActions resource={resource} canManage={canManageStock} onOpen={() => rememberResult(resource.id)} /></div> : null}
                <button
                  type="button"
                  onClick={() => void toggleFavorite(resource)}
                  disabled={favoriteSavingSet.has(resource.id)}
                  className={`absolute right-3 top-3 grid size-8 place-items-center rounded-lg border bg-surface/95 shadow-sm backdrop-blur-sm transition disabled:cursor-wait disabled:opacity-60 ${
                    resource.isFavorite
                      ? "border-warning-border text-warning"
                      : "border-border-strong text-muted hover:text-warning"
                  }`}
                  aria-label={t(
                    resource.isFavorite ? "favorites.remove" : "favorites.add",
                    { name: resource.name },
                  )}
                  aria-pressed={Boolean(resource.isFavorite)}
                  title={t(
                    resource.isFavorite ? "favorites.remove" : "favorites.add",
                    { name: resource.name },
                  )}
                >
                  <Star
                    size={16}
                    fill={resource.isFavorite ? "currentColor" : "none"}
                    aria-hidden="true"
                  />
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-surface" style={{ "--list-min-width": `${(canViewStock ? 504 : 324) + (visibleColumns.length - 1) * 116}px` } as React.CSSProperties}>
          <div className="hidden gap-4 border-b border-border bg-surface-subtle/80 px-4 py-3 text-[12px] font-semibold uppercase tracking-wider text-muted lg:grid lg:min-w-[var(--list-min-width)]" style={{ gridTemplateColumns: visibleColumns.map((key) => key === "name" ? "minmax(240px,2fr)" : "minmax(100px,1fr)").join(" ") + (canViewStock && !selectionMode ? " 216px" : " 36px") }}>
            {visibleColumns.map((key) => <span key={key}>{t("common:listView.fields." + key)}</span>)}
            <span />
          </div>
          <div className="divide-y divide-border lg:min-w-[var(--list-min-width)]">
            {resources.map((resource) => {
              const selected = selectedSet.has(resource.id);
              const cells: Record<string, React.ReactNode> = {
                name: (<div className="flex min-w-0 items-center gap-3">
                    {selectionMode ? (
                      <span
                        className={`grid size-5 shrink-0 place-items-center rounded-md border ${
                          selected
                            ? "border-success bg-success text-on-brand"
                            : "border-border-strong bg-surface text-transparent"
                        }`}
                        aria-hidden="true"
                      >
                        <Check size={12} />
                      </span>
                    ) : null}
                    <div className="size-24 shrink-0 overflow-hidden rounded-lg bg-surface-muted">
                      <ResourceVisual
                        resource={resource}
                        compact
                        eager={resource.id === eagerCoverId}
                      />
                    </div>
                    <div className="min-w-0">
                      <div title={resourceTitleText(resource)} className="truncate text-sm font-semibold text-foreground"><ResourceTitle resource={resource} /></div>
                      <div className="mt-0.5 truncate text-xs text-muted">
                        {resource.sku && !visibleColumns.includes("sku") ? `${resource.sku} · ` : ""}{typeLabel(resource.type)}{!visibleColumns.includes("quantity") ? ` · ${t("item.units", { count: resource.quantity, value: integer.format(resource.quantity) })}` : ""}
                      </div>
                      <ResourceTags tags={resource.tags} />
                      {developerMode ? (
                        <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-brand">
                          <CodeXml className="size-3 shrink-0" aria-hidden="true" />
                          <span className="shrink-0 font-semibold">GET</span>
                          <code className="truncate font-mono">
                            /api/v1/resources/{resource.id}
                          </code>
                        </div>
                      ) : null}
                    </div>
                  </div>),
                quantity: <span className={`text-sm font-semibold tabular-nums ${resource.quantity <= 0 ? "text-warning" : "text-foreground"}`}>{t("item.units", { count: resource.quantity, value: integer.format(resource.quantity) })}</span>,
                status: <span className={'w-fit rounded-full px-2.5 py-1 text-[12px] font-semibold ring-1 ring-inset ' + (statusStyles[resource.status] ?? statusStyles.archived)}>{statusLabel(resource.status)}</span>,
                sku: <span className="truncate font-mono text-xs text-muted">{resource.sku || "—"}</span>,
                location: <span className="flex items-center gap-1 truncate text-xs text-muted"><MapPin size={13} className="shrink-0" aria-hidden="true" />{resource.location || t("item.noLocation")}</span>,
                valueCents: <span className="text-xs font-semibold text-muted-strong">{formatValue(resource.valueCents, resource.currency, locale)}</span>,
              };
              const content = <>{visibleColumns.map((key) => <div key={key} className={`min-w-0 ${key === "name" ? "col-span-2 lg:col-span-1" : ""}`}>{cells[key]}</div>)}<span className="hidden lg:block" /></>;
              const rowStyle = { "--list-columns": visibleColumns.map((key) => key === "name" ? "minmax(240px,2fr)" : "minmax(100px,1fr)").join(" ") + (canViewStock && !selectionMode ? " 216px" : " 36px") } as React.CSSProperties;
              const rowClass = `group grid w-full grid-cols-2 gap-3 px-4 py-3 text-left transition lg:grid-cols-[var(--list-columns)] lg:items-center lg:gap-4 ${
                selected ? "bg-success-soft/70" : "hover:bg-surface-subtle"
              }`;
              return selectionMode ? (
                <button
                  key={resource.id}
                  type="button"
                  onClick={() => toggleResourceSelection(resource.id)}
                  data-list-row
                  style={rowStyle}
                  className={rowClass}
                  aria-label={
                    selected
                      ? t("batchSelection.itemDeselect", { name: resource.name })
                      : t("batchSelection.itemSelect", { name: resource.name })
                  }
                  aria-pressed={selected}
                >
                  {content}
                </button>
              ) : (
                <div key={resource.id} className="relative">
                  <Link
                    data-result-id={resource.id}
                  onClick={() => rememberResult(resource.id)}
                  href={`/inventory/${primaryResourceReference(resource)}`}
                    data-list-row
                    style={rowStyle}
                    className={rowClass + " pr-14 lg:pr-4"}
                  >
                    {content}
                  </Link>
                  {canViewStock && resource.type !== "place" ? <div className="px-4 pb-3 lg:absolute lg:right-14 lg:top-1/2 lg:-translate-y-1/2 lg:p-0"><StockQuickActions resource={resource} canManage={canManageStock} onOpen={() => rememberResult(resource.id)} /></div> : null}
                  <button
                    type="button"
                    onClick={() => void toggleFavorite(resource)}
                    disabled={favoriteSavingSet.has(resource.id)}
                    className={`absolute right-4 top-3 grid size-8 place-items-center rounded-lg transition disabled:cursor-wait disabled:opacity-60 lg:top-1/2 lg:-translate-y-1/2 ${
                      resource.isFavorite
                        ? "text-warning"
                        : "text-muted hover:bg-surface-muted hover:text-warning"
                    }`}
                    aria-label={t(
                      resource.isFavorite ? "favorites.remove" : "favorites.add",
                      { name: resource.name },
                    )}
                    aria-pressed={Boolean(resource.isFavorite)}
                    title={t(
                      resource.isFavorite ? "favorites.remove" : "favorites.add",
                      { name: resource.name },
                    )}
                  >
                    <Star
                      size={17}
                      fill={resource.isFavorite ? "currentColor" : "none"}
                      aria-hidden="true"
                    />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      </ListViewResults>

      {!loading && resources.length > 0 ? (
        <div className="mt-6 flex flex-col gap-3 border-t border-border pt-5 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-muted">
            {t("pagination.summary", {
              count: pagination.total,
              page: integer.format(pagination.page),
              pages: integer.format(pagination.pages),
              total: integer.format(pagination.total),
            })}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex h-9 items-center gap-2 rounded-xl border border-border bg-surface px-3 text-xs font-semibold text-muted-strong">
              <span>{t("pagination.pageSize")}</span>
              <select
                value={pageSize}
                onChange={(event) => {
                  setPageSize(
                    normalizeInventoryPageSize(Number(event.target.value)),
                  );
                  setPage(1);
                }}
                className="cursor-pointer bg-transparent font-semibold outline-none"
                aria-label={t("pagination.pageSize")}
              >
                {INVENTORY_PAGE_SIZE_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
            {pagination.pages > 1 ? (
              <>
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((value) => Math.max(1, value - 1))}
                  className="inline-flex h-9 items-center gap-1 rounded-xl border border-border bg-surface px-3 text-xs font-semibold text-muted-strong disabled:opacity-40"
                >
                  <ChevronLeft size={15} /> {t("pagination.previous")}
                </button>
                <button
                  type="button"
                  disabled={page >= pagination.pages}
                  onClick={() =>
                    setPage((value) => Math.min(pagination.pages, value + 1))
                  }
                  className="inline-flex h-9 items-center gap-1 rounded-xl border border-border bg-surface px-3 text-xs font-semibold text-muted-strong disabled:opacity-40"
                >
                  {t("pagination.next")} <ChevronRight size={15} />
                </button>
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
