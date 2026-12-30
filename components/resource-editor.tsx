"use client";

import { newOperationKey } from "@/lib/client-operation-key";

import {
  OrganizationLink as Link,
  useOrganizationHref,
} from "@/components/organization-routing";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Box,
  Braces,
  Check,
  ChevronRight,
  CircleDollarSign,
  Copy,
  Crop,
  FileText,
  GitBranch,
  Globe2,
  ImageIcon,
  LoaderCircle,
  MapPin,
  Package,
  Paperclip,
  Plus,
  Printer,
  Save,
  Search,
  Sparkles,
  Trash2,
  UploadCloud,
  Warehouse,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useT } from "next-i18next/client";

import { AiPromptPicker, useAiPromptTemplates } from "@/components/ai-prompt-picker";
import type { WebImagePreview } from "@/lib/inventory-web-image-search-contract";
import type { AiPromptKind, AiPromptSelection } from "@/lib/ai-prompt-templates";
import {
  ApiRequestError,
  fetchJson,
  type ClientMedia,
  type ClientResource,
} from "@/lib/client-types";
import { prepareUpload, readImageGps } from "@/lib/client-media";
import { ImageUploadEditor } from "@/components/image-upload-editor";
import { InventoryMediaCapture } from "@/components/inventory-media-capture";
import { AssemblyManager } from "@/components/assembly-manager";
import { CustomFieldInputs } from "@/components/custom-field-inputs";
import { ResourceTranslations } from "@/components/resource-translations";
import { ResourceStockSettings } from "@/components/resource-stock-settings";
import {
  ImageModelSelector,
  useImageModelPreference,
} from "@/components/image-model-selector";
import { MarkdownEditor } from "@/components/markdown-editor";
import { videoPreviewSources } from "@/lib/video-preview";
import { ResponsiveMediaImage } from "@/components/responsive-media-image";
import {
  combinedAiCost,
  EstimatedAiCost,
  multipliedAiCost,
  type DisplayAiCost,
} from "@/components/ai-cost-estimate";
import {
  isCustomFieldDefinitionApplicable,
  type CustomFieldDefinition,
  type CustomFieldValues,
} from "@/lib/custom-field-contract";
import { coverSourceImages, selectCoverSource, type CoverTransparencyMethod } from "@/lib/cover-generation-contract";
import { getObjectCaptureUploadState } from "@/lib/object-capture-presentation";
import { canonicalUsdzMimeType, isUsdzMedia } from "@/lib/usdz";
import {
  primaryResourceReference,
  resourceSlugsSchema,
} from "@/lib/resource-slug-contract";

type FormState = {
  subtitle: string;
  name: string;
  slugs: string[];
  description: string;
  type: string;
  status: string;
  sku: string;
  quantity: string;
  location: string;
  serialNumber: string;
  barcode: string;
  value: string;
  currency: string;
  priority: string;
  tags: string;
  categories: string;
  gpsLatitude: string;
  gpsLongitude: string;
  gpsAltitude: string;
  notes: string;
};

type TextFormField = Exclude<keyof FormState, "slugs">;

const emptyForm: FormState = {
  subtitle: "",
  name: "",
  slugs: [],
  description: "",
  type: "object",
  status: "available",
  sku: "",
  quantity: "1",
  location: "",
  serialNumber: "",
  barcode: "",
  value: "",
  currency: "EUR",
  priority: "3",
  tags: "",
  categories: "",
  gpsLatitude: "",
  gpsLongitude: "",
  gpsAltitude: "",
  notes: "",
};

const fallbackTypes = [
  "tool",
  "object",
  "furniture",
  "vehicle",
  "place",
  "clothing",
  "person",
  "project",
  "other",
];

type InventoryTypeOption = {
  key: string;
  label: string;
  archivedAt: string | null;
};

const inputBaseClass =
  "h-11 w-full rounded-xl border border-border bg-surface px-3.5 text-sm text-foreground outline-none transition placeholder:text-muted focus:border-success focus:ring-4 focus:ring-success-border disabled:bg-surface-subtle disabled:text-muted";
const inputClass = `mt-1.5 ${inputBaseClass}`;
const labelClass = "block text-xs font-semibold text-muted-strong";

const toForm = (resource: ClientResource): FormState => ({
  subtitle: resource.subtitle ?? "",
  name: resource.name,
  slugs: resource.slugs ?? [],
  description: resource.description,
  type: resource.type,
  status: resource.status,
  sku: resource.sku ?? "",
  quantity: String(resource.quantity),
  location: resource.location ?? "",
  serialNumber: resource.serialNumber ?? "",
  barcode: resource.barcode ?? "",
  value:
    resource.valueCents === null ? "" : (resource.valueCents / 100).toFixed(2),
  currency: resource.currency,
  priority: String(resource.priority),
  tags: resource.tags.join(", "),
  categories: resource.categories.map((category) => category.name).join(", "),
  gpsLatitude: resource.gpsLatitude === null ? "" : String(resource.gpsLatitude),
  gpsLongitude: resource.gpsLongitude === null ? "" : String(resource.gpsLongitude),
  gpsAltitude: resource.gpsAltitude === null ? "" : String(resource.gpsAltitude),
  notes: resource.notes,
});

const mediaIcon = (item: { kind: string; mimeType?: string; name?: string }) => {
  if (isUsdzMedia(item)) return Box;
  if (item.kind === "image") return ImageIcon;
  if (item.kind === "document") return FileText;
  return Paperclip;
};

const customFieldDefinitionsFromResponse = (payload: unknown) => {
  if (Array.isArray(payload)) return payload as CustomFieldDefinition[];
  if (!payload || typeof payload !== "object") return [];
  const candidate = (payload as { definitions?: unknown }).definitions;
  return Array.isArray(candidate) ? (candidate as CustomFieldDefinition[]) : [];
};

function CoverReferencePicker({
  name,
  options,
  selectedId,
  disabled,
  onSelect,
}: {
  name: string;
  options: Array<{ id: string; url: string; label: string; isAi?: boolean }>;
  selectedId: string | null;
  disabled: boolean;
  onSelect: (id: string) => void;
}) {
  const { t } = useT("resource");
  if (!options.length) return null;

  return (
    <fieldset className="mt-3" disabled={disabled}>
      <legend className="text-[12px] font-semibold text-muted-strong">
        {t("ai.referenceImage")}
      </legend>
      <p className="mt-0.5 text-[11px] leading-4 text-muted">
        {t("ai.referenceImageDescription")}
      </p>
      <div className="mt-2 grid grid-cols-3 gap-2">
        {options.map((option) => {
          const selected = option.id === selectedId;
          return (
            <label
              key={option.id}
              className={`relative min-w-0 cursor-pointer overflow-hidden rounded-lg border-2 bg-surface transition ${
                selected
                  ? "border-brand-solid ring-2 ring-brand-border"
                  : "border-border hover:border-border-strong"
              }`}
              title={option.label}
            >
              <input
                type="radio"
                name={name}
                value={option.id}
                checked={selected}
                onChange={() => onSelect(option.id)}
                className="sr-only"
              />
              <span className="block aspect-square overflow-hidden bg-surface-muted">
                <ResponsiveMediaImage
                  media={option}
                  alt=""
                  widths={[96, 192, 384]}
                  sizes="120px"
                  className="size-full object-cover"
                />
              </span>
              <span className="flex min-w-0 items-center gap-1 px-1.5 py-1">
                {selected ? (
                  <Check className="size-3 shrink-0 text-brand" aria-hidden="true" />
                ) : null}
                <span className="truncate text-[10px] font-medium text-muted-strong">
                  {option.label}
                </span>
              </span>
              {option.isAi ? (
                <span className="absolute right-1 top-1 rounded bg-brand-solid px-1 py-0.5 text-[9px] font-bold text-on-brand">
                  {t("media.ai")}
                </span>
              ) : null}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function CoverTransparencyOptions({
  transparentBackground,
  transparencyMethod,
  disabled,
  onTransparentBackgroundChange,
  onTransparencyMethodChange,
}: {
  transparentBackground: boolean;
  transparencyMethod: CoverTransparencyMethod;
  disabled: boolean;
  onTransparentBackgroundChange: (value: boolean) => void;
  onTransparencyMethodChange: (value: CoverTransparencyMethod) => void;
}) {
  const { t } = useT("resource");

  return (
    <div className="mt-3 rounded-lg border border-border bg-surface-subtle p-2.5">
      <label className="flex items-start gap-2.5">
        <input
          type="checkbox"
          checked={transparentBackground}
          disabled={disabled}
          onChange={(event) =>
            onTransparentBackgroundChange(event.target.checked)
          }
          className="mt-0.5 h-4 w-4 accent-brand-solid"
        />
        <span>
          <span className="block text-[12px] font-semibold text-muted-strong">
            {t("ai.transparentBackground")}
          </span>
          <span className="mt-0.5 block text-[11px] leading-4 text-muted">
            {t("ai.transparentBackgroundDescription")}
          </span>
        </span>
      </label>
      {transparentBackground ? (
        <fieldset className="mt-3 border-t border-border pt-2.5" disabled={disabled}>
          <legend className="px-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
            {t("ai.transparencyMethod")}
          </legend>
          <div className="mt-1.5 grid gap-2">
            {(
              ["difference-matting", "greenscreen"] as const
            ).map((method) => (
              <label
                key={method}
                className="flex cursor-pointer items-start gap-2 rounded-md border border-border bg-surface px-2.5 py-2"
              >
                <input
                  type="radio"
                  name="cover-transparency-method"
                  value={method}
                  checked={transparencyMethod === method}
                  onChange={() => onTransparencyMethodChange(method)}
                  className="mt-0.5 h-3.5 w-3.5 accent-brand-solid"
                />
                <span>
                  <span className="block text-[11px] font-semibold text-muted-strong">
                    {t(
                      method === "difference-matting"
                        ? "ai.differenceMatting"
                        : "ai.greenscreen",
                    )}
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-4 text-muted">
                    {t(
                      method === "difference-matting"
                        ? "ai.differenceMattingDescription"
                        : "ai.greenscreenDescription",
                    )}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
    </div>
  );
}

function AiActionModal({
  title,
  description,
  actionLabel,
  actionIcon,
  busy,
  actionDisabled = false,
  estimatedCost,
  onAction,
  onClose,
  children,
}: {
  title: string;
  description: string;
  actionLabel: string;
  actionIcon: ReactNode;
  busy: boolean;
  actionDisabled?: boolean;
  estimatedCost?: DisplayAiCost;
  onAction: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useT("resource");
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 backdrop-blur-sm sm:items-center sm:p-6"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target && !busy) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-t-3xl border border-border bg-surface shadow-2xl sm:rounded-3xl"
      >
        <header className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-border bg-surface/95 px-5 py-4 backdrop-blur sm:px-6">
          <div>
            <h2 id={titleId} className="text-base font-semibold text-foreground">
              {title}
            </h2>
            <p id={descriptionId} className="mt-1 text-xs leading-5 text-muted">
              {description}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label={t("ai.closeModal")}
            className="grid size-9 shrink-0 place-items-center rounded-full border border-border text-muted transition hover:bg-surface-muted hover:text-foreground disabled:opacity-50"
          >
            <X size={16} />
          </button>
        </header>
        <div className="space-y-4 px-5 py-5 sm:px-6">{children}</div>
        <footer className="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 border-t border-border bg-surface/95 px-5 py-4 backdrop-blur sm:px-6">
          <EstimatedAiCost estimate={estimatedCost} className="mr-auto" />
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-xl border border-border bg-surface px-4 py-2.5 text-xs font-semibold text-muted-strong transition hover:bg-surface-muted disabled:opacity-50"
          >
            {t("ai.cancel")}
          </button>
          <button
            type="button"
            onClick={onAction}
            disabled={busy || actionDisabled}
            className="inline-flex min-w-36 items-center justify-center gap-2 rounded-xl bg-brand-solid px-4 py-2.5 text-xs font-semibold text-on-brand shadow-sm transition hover:bg-brand-hover disabled:bg-muted disabled:text-background disabled:opacity-100"
          >
            {busy ? <LoaderCircle size={15} className="animate-spin" /> : actionIcon}
            {actionLabel}
          </button>
        </footer>
      </section>
    </div>
  );
}

function ImageSelectionModal({
  previews, busy, error, onAttach, onBack, onClose,
}: {
  previews: WebImagePreview[];
  busy: boolean;
  error: string | null;
  onAttach: (token: string) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const { t } = useT("resource");
  const [selected, setSelected] = useState<WebImagePreview | null>(null);
  return (
    <AiActionModal
      title={t("ai.selectImage")}
      description={t("ai.selectImageHelp")}
      actionLabel={t("ai.attachImage")}
      actionDisabled={!selected}
      actionIcon={<Paperclip size={15} />}
      busy={busy}
      onClose={onClose}
      onAction={() => selected && onAttach(selected.token)}
    >
      <button
        type="button"
        onClick={onBack}
        disabled={busy}
        className="inline-flex items-center gap-2 text-sm font-semibold text-brand hover:underline"
      >
        <ArrowLeft size={15} />{t("ai.editImageSearch")}
      </button>
      {error && <p role="alert" className="text-sm text-warning">{error}</p>}
      <fieldset disabled={busy} className="grid min-w-0 grid-cols-2 gap-3">
        <legend className="sr-only">{t("ai.selectImage")}</legend>
        {previews.map((item) => (
          <div
            key={item.token}
            className={`min-w-0 overflow-hidden rounded-2xl border-2 focus-within:ring-2 focus-within:ring-brand-solid ${selected === item
              ? "border-brand-solid bg-brand-soft"
              : "border-border bg-surface-subtle hover:border-brand-border"}`}
          >
            <label className="block cursor-pointer">
              <span className="relative block bg-white p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={item.thumbnail} alt={item.altText} className="h-28 w-full object-contain sm:h-40" />
                <input
                  type="radio"
                  name="web-image"
                  checked={selected === item}
                  onChange={() => setSelected(item)}
                  className="absolute right-2 top-2 size-5 accent-brand-solid"
                />
              </span>
              <span className="block break-words px-3 pt-2 text-xs font-semibold text-foreground">
                {item.title}
              </span>
              {item.suggestedModel && (
                <span className="mt-1 block break-words px-3 text-xs font-medium text-warning">
                  {t("ai.suggestedModel", { model: item.suggestedModel })}
                </span>
              )}
            </label>
            <div className="space-y-1 break-words px-3 pb-3 pt-1 text-xs text-muted">
              <a href={item.sourcePageUrl} target="_blank" rel="noopener noreferrer" className="text-brand underline">
                {new URL(item.sourcePageUrl).hostname}
              </a>
              <p>{item.license || t("ai.unknownImageLicense")}</p>
              {item.attribution && <p>{item.attribution}</p>}
            </div>
          </div>
        ))}
      </fieldset>
    </AiActionModal>
  );
}

export function ResourceEditor({
  resourceId,
  canDelete = false,
  canPrintLabels = false,
  fieldAccess,
  canViewStock = false,
  canUseAi = false,
  canAnalyzeAi = canUseAi,
  canResearchAi = canUseAi,
  canGenerateImagesAi = canUseAi,
  canManageSpatial = false,
  canManageStock = false,
  variantContext = null,
}: {
  resourceId?: string;
  canDelete?: boolean;
  canPrintLabels?: boolean;
  fieldAccess: { price: boolean; location: boolean };
  canViewStock?: boolean;
  canUseAi?: boolean;
  canAnalyzeAi?: boolean;
  canResearchAi?: boolean;
  canGenerateImagesAi?: boolean;
  canManageSpatial?: boolean;
  canManageStock?: boolean;
  variantContext?: {
    primaryResourceId: string;
    primaryName: string;
    overriddenFields: string[];
  } | null;
}) {
  const router = useRouter();
  const organizationHref = useOrganizationHref();
  const { t, i18n } = useT("resource");
  const locale = i18n.resolvedLanguage ?? i18n.language ?? "en";
  const isNew = !resourceId;
  const imageModelPreference = useImageModelPreference();
  const aiCostEstimates = imageModelPreference.costEstimates?.operations;
  const [resource, setResource] = useState<ClientResource | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [editingTitle, setEditingTitle] = useState(false);
  const titleBeforeEdit = useRef("");
  const [inventoryTypes, setInventoryTypes] = useState<InventoryTypeOption[]>(
    () => fallbackTypes.map((key) => ({
      key,
      label: key[0]!.toUpperCase() + key.slice(1),
      archivedAt: null,
    })),
  );
  const [customFields, setCustomFields] = useState<CustomFieldValues>({});
  const [customFieldDefinitions, setCustomFieldDefinitions] = useState<
    CustomFieldDefinition[] | null
  >(null);
  const [customFieldsLoading, setCustomFieldsLoading] = useState(true);
  const [customFieldsError, setCustomFieldsError] = useState<string | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const nameInput = useRef<HTMLInputElement>(null);
  const [nameChecked, setNameChecked] = useState(false);
  const missingName = isNew && !form.name.trim() && !files.some((file) => file.type.startsWith("image/"));
  const [previews, setPreviews] = useState<string[]>([]);
  const [editingFileIndex, setEditingFileIndex] = useState<number | null>(null);
  const [loading, setLoading] = useState(Boolean(resourceId));
  const [saving, setSaving] = useState(false);
  type Attempt = { createKey: string; mediaKey: string; body: string; resource?: ClientResource };
  const attempt = useRef<Attempt | null>(null);
  const [retry, setRetry] = useState<"media" | "unknown" | null>(null);
  const leaving = useRef(false);
  const discardDialog = useRef<HTMLDialogElement>(null);
  const pendingExit = useRef<(() => void) | null>(null);
  const changed = !loading && (files.length > 0 ||
    JSON.stringify(form) !== JSON.stringify(resource ? toForm(resource) : emptyForm) ||
    JSON.stringify(customFields) !== JSON.stringify(resource?.customFields ?? {}));

  useEffect(() => {
    if (!changed) return;
    const mayLeave = () => leaving.current || window.confirm(t(retry === "media" ? "retry.leave" : "retry.discard"));
    const onExit = (event: BeforeUnloadEvent) => {
      if (leaving.current) return;
      event.preventDefault();
      event.returnValue = true;
    };
    const onLink = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      if (!link || link.target || link.hasAttribute("download") || !link.href ||
          link.href.split("#")[0] === location.href.split("#")[0]) return;
      if (leaving.current || link.hasAttribute("data-open-saved-resource")) return;
      if (discardDialog.current && link instanceof HTMLAnchorElement) {
        event.preventDefault();
        event.stopPropagation();
        pendingExit.current = () => link.click();
        discardDialog.current.showModal();
      } else if (!mayLeave()) {
        event.preventDefault();
        event.stopPropagation();
      } else leaving.current = true;
    };
    // A same-document traversal can unmount the editor before popstate.
    // Cancel it before the URL changes and replay it only after confirmation.
    const navigation = (window as Window & {
      navigation?: EventTarget & { currentEntry: { index: number } | null };
    }).navigation;
    const current = location.href;
    const startIndex = navigation?.currentEntry?.index;
    const onNavigate = (event: Event) => {
      const { navigationType, destination, hashChange } = event as Event & {
        navigationType: string;
        destination: { sameDocument: boolean; index: number };
        hashChange: boolean;
      };
      if (navigationType !== "traverse" || hashChange || leaving.current ||
          !event.cancelable || event.defaultPrevented || !destination.sameDocument ||
          startIndex === undefined || !discardDialog.current) return;
      const delta = destination.index - startIndex;
      if (!delta) return;
      event.preventDefault();
      pendingExit.current = () => history.go(delta);
      discardDialog.current.showModal();
    };
    const onHistory = (event: PopStateEvent) => {
      if (location.href === current || leaving.current) return;
      const index = navigation?.currentEntry?.index;
      const delta = index !== undefined && startIndex !== undefined ? index - startIndex : -1;
      if (!delta || mayLeave()) return;
      event.stopImmediatePropagation();
      history.go(-delta);
    };
    navigation?.addEventListener("navigate", onNavigate);
    window.addEventListener("beforeunload", onExit);
    document.addEventListener("click", onLink, true);
    window.addEventListener("popstate", onHistory, true);
    return () => {
      navigation?.removeEventListener("navigate", onNavigate);
      window.removeEventListener("beforeunload", onExit);
      document.removeEventListener("click", onLink, true);
      window.removeEventListener("popstate", onHistory, true);
    };
  }, [changed, retry, t]);
  const [aiAction, setAiAction] = useState<
    "analyze" | "research" | "cover" | "image" | null
  >(null);
  const [aiDialog, setAiDialog] = useState<
    "analyze" | "research" | "cover" | "image" | null
  >(null);
  const [analysisOverwrite, setAnalysisOverwrite] = useState(!isNew);
  const [imageAcquisitionMode, setImageAcquisitionMode] = useState<
    "search" | "generate"
  >("search");
  const [imageSearchQuery, setImageSearchQuery] = useState("");
  const [imageResults, setImageResults] = useState<WebImagePreview[]>([]);
  const [imageError, setImageError] = useState<string | null>(null);
  const [imageIgnoreLicense, setImageIgnoreLicense] = useState(false);
  const promptLibrary = useAiPromptTemplates();
  const [promptSelections, setPromptSelections] = useState<Partial<Record<AiPromptKind, AiPromptSelection>>>({});
  const promptPicker = (kind: AiPromptKind) => <AiPromptPicker kind={kind} library={promptLibrary} value={promptSelections[kind]} disabled={Boolean(aiAction)} onChange={(value) => setPromptSelections((current) => ({ ...current, [kind]: value }))} />;
  const [autoAnalyze, setAutoAnalyze] = useState(canAnalyzeAi);
  const [autoResearch, setAutoResearch] = useState(false);
  const [autoCover, setAutoCover] = useState(false);
  const [chosenCoverSourceId, setChosenCoverSourceId] = useState<string | null>(null);
  const coverSources = resource ? coverSourceImages(resource.media, resource.cover) : [];
  const coverSource = selectCoverSource(coverSources, chosenCoverSourceId ?? undefined)
    ?? selectCoverSource(coverSources);
  const [coverSourceFileIndex, setCoverSourceFileIndex] = useState<number | null>(
    null,
  );
  const [transparentCover, setTransparentCover] = useState(false);
  const [coverTransparencyMethod, setCoverTransparencyMethod] =
    useState<CoverTransparencyMethod>("difference-matting");
  const coverImagePasses =
    transparentCover && coverTransparencyMethod === "difference-matting" ? 2 : 1;
  const coverCostEstimate = multipliedAiCost(
    imageModelPreference.effectiveModel?.estimatedCost,
    coverImagePasses,
  );
  const generatedImageCostEstimate = multipliedAiCost(
    imageModelPreference.effectiveModel?.estimatedCost,
    1,
  );
  const hasPhoto = files.some((file) => file.type.startsWith("image/"));
  const createResourceCostEstimate = combinedAiCost([
    canAnalyzeAi && hasPhoto && autoAnalyze ? promptLibrary.costEstimates?.inventoryAnalysis : undefined,
    canResearchAi && autoResearch ? promptLibrary.costEstimates?.inventoryResearch : undefined,
    canGenerateImagesAi && hasPhoto && autoCover ? coverCostEstimate : undefined,
  ]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const objectCaptureDefaultsApplied = useRef(false);
  const aiPreferencesTouched = useRef({
    analyze: false,
    research: false,
    overwrite: false,
    cover: false,
    transparency: false,
  });

  useEffect(() => {
    const settings = promptLibrary.inventorySettings;
    if (!settings) return;
    if (!aiPreferencesTouched.current.analyze) setAutoAnalyze(canAnalyzeAi && settings.autoAnalyze);
    if (!aiPreferencesTouched.current.research) setAutoResearch(canResearchAi && settings.autoResearch);
    if (!isNew && !aiPreferencesTouched.current.overwrite) setAnalysisOverwrite(settings.overwrite);
  }, [promptLibrary.inventorySettings, canAnalyzeAi, canResearchAi, isNew]);

  useEffect(() => {
    if (resourceId && new URLSearchParams(window.location.search).has("aiWarning")) {
      setError(t("errors.automaticAi"));
    }
  }, [resourceId, t]);

  const objectCaptureUploadState = useMemo(
    () => getObjectCaptureUploadState(files),
    [files],
  );

  const loadResource = useCallback(async () => {
    if (!resourceId) return;
    setLoading(true);
    try {
      const response = await fetchJson<{ resource: ClientResource }>(
        `/api/v1/resources/${resourceId}`,
      );
      setResource(response.resource);
      setForm(toForm(response.resource));
      setCustomFields(response.resource.customFields ?? {});
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : t("errors.load"));
    } finally {
      setLoading(false);
    }
  }, [resourceId, t]);

  const loadCustomFieldDefinitions = useCallback(async () => {
    setCustomFieldsLoading(true);
    setCustomFieldsError(null);
    try {
      const response = await fetchJson<unknown>(
        "/api/v1/custom-fields?entityType=inventory",
        { cache: "no-store" },
      );
      setCustomFieldDefinitions(
        customFieldDefinitionsFromResponse(response).filter(
          (definition) =>
            definition.entityType === "inventory" && definition.archivedAt === null,
        ),
      );
    } catch (loadError) {
      setCustomFieldDefinitions(null);
      setCustomFieldsError(
        loadError instanceof Error
          ? loadError.message
          : t("errors.loadCustomFields"),
      );
    } finally {
      setCustomFieldsLoading(false);
    }
  }, [t]);

  const loadInventoryTypes = useCallback(async () => {
    try {
      const response = await fetchJson<{ types: InventoryTypeOption[] }>(
        "/api/v1/inventory-types",
        { cache: "no-store" },
      );
      if (response.types.length) setInventoryTypes(response.types);
    } catch {
      // Keep the built-in fallback so item editing remains available while
      // settings are temporarily unavailable or before the migration runs.
    }
  }, []);

  useEffect(() => {
    void loadResource();
  }, [loadResource]);

  useEffect(() => {
    void loadCustomFieldDefinitions();
  }, [loadCustomFieldDefinitions]);

  useEffect(() => {
    void loadInventoryTypes();
  }, [loadInventoryTypes]);

  useEffect(() => {
    const urls = files.map((file) => URL.createObjectURL(file));
    setPreviews(urls);
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, [files]);

  useEffect(() => {
    setCoverSourceFileIndex((current) => {
      if (current !== null && files[current]?.type.startsWith("image/")) {
        return current;
      }
      const firstImageIndex = files.findIndex((file) =>
        file.type.startsWith("image/"),
      );
      return firstImageIndex >= 0 ? firstImageIndex : null;
    });
  }, [files]);

  const setField = (field: TextFormField, value: string) =>
    setForm((current) => ({ ...current, [field]: value }));

  const setSlug = (index: number, value: string) =>
    setForm((current) => ({
      ...current,
      slugs: current.slugs.map((slug, slugIndex) =>
        slugIndex === index ? value : slug,
      ),
    }));

  const addSlug = () =>
    setForm((current) =>
      current.slugs.length >= 20
        ? current
        : { ...current, slugs: [...current.slugs, ""] },
    );

  const removeSlug = (index: number) =>
    setForm((current) => ({
      ...current,
      slugs: current.slugs.filter((_, slugIndex) => slugIndex !== index),
    }));

  const moveSlug = (index: number, direction: -1 | 1) =>
    setForm((current) => {
      const targetIndex = index + direction;
      if (targetIndex < 0 || targetIndex >= current.slugs.length) {
        return current;
      }
      const slugs = [...current.slugs];
      [slugs[index], slugs[targetIndex]] = [
        slugs[targetIndex]!,
        slugs[index]!,
      ];
      return { ...current, slugs };
    });

  const changeTransparentCover = (transparent: boolean) => {
    aiPreferencesTouched.current.transparency = true;
    setTransparentCover(transparent);
  };

  useEffect(() => {
    if (
      !isNew ||
      (!canAnalyzeAi && !canGenerateImagesAi) ||
      objectCaptureUploadState !== "bundle" ||
      objectCaptureDefaultsApplied.current
    ) {
      return;
    }

    objectCaptureDefaultsApplied.current = true;

    if (canGenerateImagesAi && !aiPreferencesTouched.current.cover) setAutoCover(true);
    if (!aiPreferencesTouched.current.transparency) {
      setTransparentCover(true);
    }
  }, [
    canAnalyzeAi,
    canGenerateImagesAi,
    form.name,
    isNew,
    objectCaptureUploadState,
  ]);

  const categoryNames = useMemo(
    () =>
      form.categories
        .split(",")
        .map((category) => category.trim())
        .filter(Boolean),
    [form.categories],
  );

  const applicableCustomFieldDefinitions = useMemo(
    () =>
      (customFieldDefinitions ?? []).filter((definition) =>
        isCustomFieldDefinitionApplicable(definition, {
          type: form.type,
          categories: categoryNames,
        }),
      ),
    [categoryNames, customFieldDefinitions, form.type],
  );

  const payloadCustomFields = useMemo(() => {
    if (customFieldDefinitions === null) return undefined;
    const applicableKeys = new Set(
      applicableCustomFieldDefinitions.map((definition) => definition.key),
    );
    return Object.fromEntries(
      Object.entries(customFields).filter(([key]) => applicableKeys.has(key)),
    ) as CustomFieldValues;
  }, [applicableCustomFieldDefinitions, customFieldDefinitions, customFields]);

  const acceptFiles = async (incoming: File[]) => {
    setError(null);
    const supported = incoming.filter(
      (file) =>
        file.type.startsWith("image/") ||
        file.type.startsWith("video/") ||
        file.type === "application/pdf" ||
        isUsdzMedia(file),
    );
    if (supported.length !== incoming.length) {
      setError(t("errors.unsupportedFiles"));
    }
    const normalized = supported.slice(0, 12).map((file) =>
      isUsdzMedia(file) && file.type !== canonicalUsdzMimeType
        ? new File([file], file.name, {
            type: canonicalUsdzMimeType,
            lastModified: file.lastModified,
          })
        : file,
    );
    const prepared = await Promise.all(normalized.map(prepareUpload));
    setFiles((current) => [...current, ...prepared].slice(0, 12));

    const firstImage = prepared.find((file) => file.type.startsWith("image/"));
    if (
      fieldAccess.location && canManageSpatial &&
      firstImage &&
      !form.gpsLatitude &&
      !form.gpsLongitude
    ) {
      const gps = await readImageGps(firstImage);
      if (gps) {
        setForm((current) => ({
          ...current,
          gpsLatitude: String(gps.latitude),
          gpsLongitude: String(gps.longitude),
          gpsAltitude: gps.altitude === undefined ? current.gpsAltitude : String(gps.altitude),
        }));
        setNotice(t("notices.locationRead"));
      }
    }
  };

  const onFileInput = (event: ChangeEvent<HTMLInputElement>) => {
    void acceptFiles(Array.from(event.target.files ?? []));
    event.target.value = "";
  };

  const onDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setDragging(false);
    void acceptFiles(Array.from(event.dataTransfer.files));
  };

  const payload = () => ({
    subtitle: form.subtitle.trim(),
    name: form.name.trim() || t("fallback.untitled"),
    slugs: form.slugs
      .map((slug) => slug.trim().toLowerCase())
      .filter(Boolean),
    description: form.description.trim(),
    type: form.type,
    status: form.status,
    sku: form.sku.trim() || null,
    // Existing stock is changed through dated bookings so the audit trail stays intact.
    quantity: isNew ? Number(form.quantity || 1) : undefined,
    ...(fieldAccess.location && { location: form.location.trim() || null }),
    serialNumber: form.serialNumber.trim() || null,
    barcode: form.barcode.trim() || null,
    ...(fieldAccess.price && {
      valueCents: form.value ? Math.round(Number(form.value) * 100) : null,
      currency: form.currency.toUpperCase(),
    }),
    priority: Number(form.priority),
    tags: form.tags
      .split(",")
      .map((tag) => tag.trim().toLowerCase())
      .filter(Boolean),
    categories: form.categories
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean)
      .map((name) => ({ name })),
    customFields: payloadCustomFields,
    ...(fieldAccess.location && canManageSpatial && {
      gpsLatitude: form.gpsLatitude ? Number(form.gpsLatitude) : null,
      gpsLongitude: form.gpsLongitude ? Number(form.gpsLongitude) : null,
      gpsAltitude: form.gpsAltitude ? Number(form.gpsAltitude) : null,
    }),
    notes: form.notes.trim(),
  });

  const uploadMedia = async (id: string, operationId?: string) => {
    if (!files.length) return null;
    const body = new FormData();
    files.forEach((file) => body.append("files", file, file.name));
    return fetchJson<{ media: ClientMedia[]; uploaded: ClientMedia[] }>(
      `/api/v1/resources/${id}/media`,
      { method: "POST", body, headers: operationId ? { "Idempotency-Key": operationId } : undefined },
    );
  };

  const runAnalysis = async (id = resourceId, overwrite = true) => {
    if (!id) return null;
    setAiAction("analyze");
    setError(null);
    try {
      const response = await fetchJson<{ resource: ClientResource }>(
        `/api/v1/resources/${id}/analyze`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ overwrite, ...promptSelections.analysis }),
        },
      );
      setResource(response.resource);
      setForm(toForm(response.resource));
      setCustomFields(response.resource.customFields ?? {});
      setNotice(t("notices.analysisComplete"));
      return response.resource;
    } catch (analysisError) {
      setError(
        analysisError instanceof Error
          ? analysisError.message
          : t("errors.analysis"),
      );
      return null;
    } finally {
      setAiAction(null);
    }
  };

  const runResearch = async (id = resourceId) => {
    if (!id) return null;
    setAiAction("research");
    setError(null);
    try {
      const response = await fetchJson<{
        resource: ClientResource;
        updatedFields: string[];
      }>(`/api/v1/resources/${id}/research`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...promptSelections.research }),
      });
      setResource(response.resource);
      setForm(toForm(response.resource));
      setCustomFields(response.resource.customFields ?? {});
      setNotice(
        response.updatedFields.length
          ? t("notices.researchComplete")
          : t("notices.researchNoChanges"),
      );
      return response.resource;
    } catch (researchError) {
      setError(
        researchError instanceof Error
          ? researchError.message
          : t("errors.research"),
      );
      return null;
    } finally {
      setAiAction(null);
    }
  };

  const imageGenerationErrorMessage = (error: unknown, fallback: string) => {
    if (error instanceof ApiRequestError) {
      if (error.details.code === "AI_IMAGE_SELECTION_EXPIRED") return t("errors.imageSelectionExpired");
      if (error.details.code === "AI_IMAGE_SELECTION_UNAVAILABLE") return t("errors.imageSelectionUnavailable");
      if (error.details.code === "AI_IMAGE_NOT_FOUND") return t("errors.imageNotFound");
      if (error.details.code === "AI_REUSABLE_IMAGE_NOT_FOUND") return t("errors.reusableImageNotFound");
      if (error.details.code === "AI_IMAGE_GENERATION_DISABLED") {
        return t("errors.imageGenerationDisabled");
      }
      if (
        error.details.code === "AI_IMAGE_RATE_LIMIT_REACHED" &&
        typeof error.details.limit === "number" &&
        typeof error.details.retryAfterSeconds === "number"
      ) {
        return t("errors.imageRateLimit", {
          limit: error.details.limit,
          minutes: Math.max(1, Math.ceil(error.details.retryAfterSeconds / 60)),
        });
      }
    }
    return error instanceof Error ? error.message : fallback;
  };

  const runCover = async (
    id = resourceId,
    sourceMediaId = coverSource?.id,
  ) => {
    if (!id) return null;
    setAiAction("cover");
    setError(null);
    try {
      const response = await fetchJson<{ resource: ClientResource }>(
        `/api/v1/resources/${id}/cover`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...promptSelections[transparentCover ? "transparentCover" : "cover"],
            sourceMediaId,
            transparentBackground: transparentCover,
            ...(transparentCover
              ? { transparencyMethod: coverTransparencyMethod }
              : {}),
            ...(imageModelPreference.selectedModelId
              ? { modelId: imageModelPreference.selectedModelId }
              : {}),
          }),
        },
      );
      setResource(response.resource);
      setNotice(t("notices.coverComplete"));
      return response.resource;
    } catch (coverError) {
      setError(
        imageGenerationErrorMessage(coverError, t("errors.cover")),
      );
      return null;
    } finally {
      setAiAction(null);
    }
  };

  const clearImageResults = () => {
    setImageResults([]);
    setImageError(null);
  };

  const closeImageDialog = () => {
    clearImageResults();
    setAiDialog(null);
  };

  const runImageAcquisition = async (token?: string) => {
    if (!resourceId || aiAction) return;
    setAiAction("image");
    setImageError(null);
    const input = token
      ? { mode: "attach", token }
      : imageAcquisitionMode === "search"
        ? { mode: "preview", query: imageSearchQuery.trim() || undefined, ignoreLicense: imageIgnoreLicense }
        : {
            mode: "generate",
            ...promptSelections.image,
            ...(imageModelPreference.selectedModelId
              ? { modelId: imageModelPreference.selectedModelId }
              : {}),
          };
    try {
      const response = await fetchJson<{ previews: WebImagePreview[] } | { resource: ClientResource }>(
        `/api/v1/resources/${resourceId}/image`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        },
      );
      if ("previews" in response) {
        setImageResults(response.previews);
        return;
      }
      if (!("resource" in response)) throw new Error(t("errors.image"));
      setResource(response.resource);
      setNotice(token ? t("notices.imageSearchComplete") : t("notices.imageGenerationComplete"));
      closeImageDialog();
    } catch (error) {
      setImageError(imageGenerationErrorMessage(error, t("errors.image")));
    } finally {
      setAiAction(null);
    }
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setNameChecked(true);
    if (missingName) {
      setError(null);
      nameInput.current?.focus();
      nameInput.current?.scrollIntoView({ block: "center" });
      return;
    }
    const parsedSlugs = resourceSlugsSchema.safeParse(
      form.slugs.map((slug) => slug.trim()).filter(Boolean),
    );
    if (!parsedSlugs.success) {
      setError(t("errors.invalidSlugs"));
      return;
    }
    const missingCustomField = applicableCustomFieldDefinitions.find((definition) => {
      if (!definition.required) return false;
      const value = customFields[definition.key];
      return (
        value === undefined ||
        value === "" ||
        (Array.isArray(value) && value.length === 0)
      );
    });
    if (missingCustomField) {
      setError(
        t("errors.requiredCustomField", { label: missingCustomField.label }),
      );
      return;
    }
    if (isNew && objectCaptureUploadState === "model-only") {
      setError(t("errors.objectCaptureImageRequired"));
      setNotice(null);
      return;
    }
    if (isNew && canUseAi && !promptLibrary.inventorySettings) {
      setError(t("errors.aiSettings"));
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      if (isNew) {
        // A dropped response can leave either stage committed. Replay that stage
        // using the same body and operation key instead of creating a second item.
        const operation: Attempt = attempt.current ??= {
          createKey: newOperationKey(), mediaKey: newOperationKey(),
          body: JSON.stringify(payload()),
        };
        if (!operation.resource) {
          try {
            const response = await fetchJson<{ resource: ClientResource }>("/api/v1/resources", {
              method: "POST",
              headers: { "Content-Type": "application/json", "Idempotency-Key": operation.createKey },
              body: operation.body,
            });
            operation.resource = response.resource;
          } catch (failure) {
            if (failure instanceof ApiRequestError && failure.status < 500) {
              attempt.current = null;
              setRetry(null);
              throw failure;
            }
            setRetry("unknown");
            return;
          }
        }
        const created = { resource: operation.resource };
        const uploadResult = await uploadMedia(created.resource.id, operation.mediaKey).catch(() => {
          setResource(created.resource);
          setRetry("media");
          return undefined;
        });
        if (uploadResult === undefined) return;
        const selectedUpload =
          coverSourceFileIndex === null
            ? null
            : uploadResult?.uploaded[coverSourceFileIndex] ?? null;
        const uploadedCoverSourceId =
          selectedUpload?.kind === "image" ? selectedUpload.id : undefined;
        let latest = created.resource;
        let aiFailed = false;
        if (
          canAnalyzeAi &&
          autoAnalyze &&
          files.some((file) => file.type.startsWith("image/"))
        ) {
          const analyzed = await runAnalysis(created.resource.id, analysisOverwrite);
          aiFailed = !analyzed;
          latest = analyzed ?? latest;
        }
        if (!aiFailed && canResearchAi && autoResearch) {
          const researched = await runResearch(created.resource.id);
          aiFailed = !researched;
          latest = researched ?? latest;
        }
        if (
          !aiFailed && canGenerateImagesAi &&
          autoCover &&
          files.some((file) => file.type.startsWith("image/"))
        ) {
          latest =
            (await runCover(created.resource.id, uploadedCoverSourceId)) ??
            latest;
        }
        leaving.current = true;
        router.replace(
          organizationHref(
            `/inventory/${primaryResourceReference(latest)}${aiFailed ? "/edit?aiWarning=1" : ""}`,
          ),
        );
        router.refresh();
      } else {
        const saved = await fetchJson<{
          resource: ClientResource;
          translation?: { status: string; error?: string };
        }>(`/api/v1/resources/${resourceId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload()),
        });
        await uploadMedia(resourceId!);
        setFiles([]);
        await loadResource();
        router.replace(
          organizationHref(
            `/inventory/${primaryResourceReference(saved.resource)}/edit`,
          ),
        );
        setNotice(
          saved.translation?.status === "queued"
            ? t("notices.savedTranslations")
            : t("notices.saved"),
        );
      }
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : t("errors.save"));
    } finally {
      setSaving(false);
    }
  };

  const updateVideoPreview = async (item: ClientMedia, field: "previewMediaId" | "posterMediaId", value: string) => {
    if (!resourceId) return;
    setSaving(true);
    try {
      await fetchJson(`/api/v1/resources/${resourceId}/media/${item.id}`, {
        method: "PATCH",
        body: JSON.stringify({ previewMediaId: item.previewMediaId, posterMediaId: item.posterMediaId, [field]: value || null }),
      });
      await loadResource();
    } catch (error) {
      setError(error instanceof Error ? error.message : t("errors.save"));
    } finally { setSaving(false); }
  };

  const removeMedia = async (mediaId: string) => {
    if (!resourceId || !window.confirm(t("confirm.removeFile"))) return;
    try {
      await fetchJson(`/api/v1/resources/${resourceId}/media/${mediaId}`, {
        method: "DELETE",
      });
      await loadResource();
    } catch (removeError) {
      setError(
        removeError instanceof Error ? removeError.message : t("errors.removeFile"),
      );
    }
  };

  const removePendingFile = (index: number) => {
    setEditingFileIndex((current) => current === index ? null : current);
    setFiles((current) =>
      current.filter((_, fileIndex) => fileIndex !== index),
    );
    setCoverSourceFileIndex((current) => {
      if (current === null) return null;
      if (current === index) return null;
      return current > index ? current - 1 : current;
    });
  };

  const closeImageEditor = useCallback(() => setEditingFileIndex(null), []);

  const saveEditedImage = useCallback((index: number, file: File) => {
    setFiles((current) =>
      current.map((currentFile, fileIndex) =>
        fileIndex === index ? file : currentFile,
      ),
    );
    setEditingFileIndex(null);
  }, []);

  const moveMedia = async (mediaId: string, direction: -1 | 1) => {
    if (!resourceId || !resource) return;
    const order = resource.media.map((item) => item.id);
    const index = order.indexOf(mediaId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target]!, order[index]!];
    try {
      const response = await fetchJson<{ resource: ClientResource }>(
        `/api/v1/resources/${resourceId}/media`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ order }),
        },
      );
      setResource(response.resource);
    } catch (moveError) {
      setError(
        moveError instanceof Error ? moveError.message : t("errors.reorderMedia"),
      );
    }
  };

  const deleteItem = async () => {
    if (
      !resourceId ||
      !window.confirm(t("confirm.delete", { name: resource?.name ?? "" }))
    ) {
      return;
    }
    try {
      await fetchJson(`/api/v1/resources/${resourceId}`, { method: "DELETE" });
      router.push(
        organizationHref(
          variantContext
            ? `/inventory/${variantContext.primaryResourceId}`
            : "/inventory",
        ),
      );
      router.refresh();
    } catch (deleteError) {
      setError(
        deleteError instanceof Error ? deleteError.message : t("errors.delete"),
      );
    }
  };

  const itemMedia = resource?.media ?? [];
  const primaryReference = resource
    ? primaryResourceReference(resource)
    : resourceId;
  const descriptionImages = itemMedia
    .filter((item) => item.kind === "image")
    .map((item) => ({
      url: item.url,
      label: item.altText || item.name,
    }));
  const totalMedia = itemMedia.length + files.length;
  const hasImage =
    itemMedia.some((item) => item.kind === "image") ||
    files.some((file) => file.type.startsWith("image/"));
  const inheritedCover = !hasImage ? resource?.cover ?? null : null;
  const mapHref = useMemo(() => {
    if (!form.gpsLatitude || !form.gpsLongitude) return null;
    return `https://www.openstreetmap.org/?mlat=${encodeURIComponent(form.gpsLatitude)}&mlon=${encodeURIComponent(form.gpsLongitude)}#map=18/${encodeURIComponent(form.gpsLatitude)}/${encodeURIComponent(form.gpsLongitude)}`;
  }, [form.gpsLatitude, form.gpsLongitude]);

  if (loading) {
    return (
      <div className="grid min-h-[60vh] place-items-center text-muted">
        <LoaderCircle className="animate-spin" />
      </div>
    );
  }

  const saveButton = (
          <span className="col-span-2 flex flex-col items-stretch gap-1 sm:col-auto sm:items-end">
            <button
              type="submit"
              disabled={
                saving ||
                Boolean(aiAction) ||
                (isNew && canUseAi && !promptLibrary.inventorySettings) ||
                customFieldsLoading ||
                Boolean(customFieldsError)
              }
              className="inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-strong px-4 text-sm font-semibold text-on-strong shadow-sm transition hover:bg-success disabled:cursor-wait disabled:opacity-60 sm:h-10"
            >
              {saving ? <LoaderCircle size={16} className="animate-spin" /> : <Save size={16} />}
              {saving
                ? t("actions.saving")
                : isNew
                  ? t("actions.createItem")
                  : t("actions.saveChanges")}
            </button>
            {isNew ? (
              <EstimatedAiCost estimate={createResourceCostEstimate} />
            ) : null}
          </span>
  );

  if (retry) {
    return (
      <form onSubmit={onSubmit} className="mx-auto my-10 max-w-xl space-y-4 rounded-xl border border-border bg-surface p-6">
        <h1 className="text-xl font-semibold">{resource?.name ?? form.name}</h1>
        <p role="alert">{t(retry === "media" ? "retry.media" : "retry.unknown")}</p>
        <div className="flex flex-wrap items-center gap-4">
          <button type="submit" disabled={saving} className="rounded-xl bg-brand-solid px-4 py-3 text-white disabled:opacity-60">
            {t(saving ? "actions.saving" : resource ? "retry.files" : "retry.check")}
          </button>
          {resource && <Link data-open-saved-resource href={`/inventory/${primaryResourceReference(resource)}`} className="text-brand underline">{t("retry.open")}</Link>}
        </div>
      </form>
    );
  }

  return (
    <>
    <form onSubmit={onSubmit} className="app-page mx-auto w-full max-w-[1450px] px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
      <header className="mb-6 flex flex-col gap-4 border-b border-border pb-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          {isNew ? (
            <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted">
              <Link
                href="/inventory"
                className="inline-flex items-center gap-1 hover:text-muted-strong"
              >
                <ArrowLeft size={13} /> {t("header.inventory")}
              </Link>
              <ChevronRight size={13} />
              <span className="truncate text-muted">
                {t("header.newItem")}
              </span>
            </div>
          ) : null}
          <h1 className="truncate text-2xl font-semibold tracking-[-0.03em] text-foreground sm:text-3xl">
            {isNew ? t("header.addItem") : editingTitle ? (
              <input
                autoFocus
                aria-label={t("details.name")}
                value={form.name}
                onChange={(event) => setField("name", event.target.value)}
                onFocus={(event) => event.target.select()}
                onBlur={() => setEditingTitle(false)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    setEditingTitle(false);
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    setField("name", titleBeforeEdit.current);
                    setEditingTitle(false);
                  }
                }}
                className="w-full min-w-0 rounded border border-brand-border bg-surface px-1 outline-none focus:ring-2 focus:ring-brand-solid"
              />
            ) : (
              <button
                type="button"
                onClick={() => {
                  titleBeforeEdit.current = form.name;
                  setEditingTitle(true);
                }}
                className="max-w-full cursor-text truncate rounded text-left hover:bg-surface-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-solid"
              >
                {form.name || t("fallback.untitled")}
              </button>
            )}
          </h1>
          {!isNew && resource ? (
            <p className="mt-1 text-xs text-muted">
              {t("header.updated", {
                date: new Intl.DateTimeFormat(locale, {
                  dateStyle: "medium",
                  timeStyle: "short",
                }).format(new Date(resource.updatedAt)),
                id: resource.id.slice(0, 8),
              })}
            </p>
          ) : (
            <p className="mt-1 text-sm text-muted">{t("header.description")}</p>
          )}
        </div>
        <div className="grid w-full grid-cols-[minmax(0,1fr)_2.75rem] items-center gap-2 sm:flex sm:w-auto sm:shrink-0">
          {!isNew && canPrintLabels ? (
            <Link
              href={`/labels?resourceId=${encodeURIComponent(resourceId)}`}
              target="_blank"
              rel="noopener noreferrer"
              title={t("actions.printLabelHint")}
              className="col-span-2 inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-border bg-surface px-3.5 text-sm font-semibold text-foreground transition hover:bg-surface-muted sm:col-auto sm:h-10"
            >
              <Printer size={16} />
              {t("actions.printLabel")}
            </Link>
          ) : null}
          {!isNew && canViewStock ? (
            <Link
              href={`/inventory/${primaryReference}/stock`}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-brand-border bg-brand-soft px-3.5 text-sm font-semibold text-brand transition hover:bg-brand-soft sm:h-10"
            >
              <Warehouse size={16} />
              {t("header.stock")}
            </Link>
          ) : null}
          {!isNew && canDelete ? (
            <button
              type="button"
              onClick={deleteItem}
              className="grid size-11 place-items-center rounded-xl border border-border bg-surface text-muted transition hover:border-danger-border hover:bg-danger-soft hover:text-danger sm:size-10"
              aria-label={t("actions.deleteItem")}
            >
              <Trash2 size={17} />
            </button>
          ) : null}
          {saveButton}
        </div>
      </header>

      {error ? (
        <div className="mb-5 flex items-start justify-between gap-4 rounded-2xl border border-danger-border bg-danger-soft px-4 py-3 text-sm text-danger">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label={t("actions.dismissError")}
          >
            <X size={16} />
          </button>
        </div>
      ) : null}
      {notice ? (
        <div className="mb-5 flex items-start justify-between gap-4 rounded-2xl border border-success-border bg-success-soft px-4 py-3 text-sm text-success">
          <span className="flex items-center gap-2"><Check size={16} /> {notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label={t("actions.dismissMessage")}
          >
            <X size={16} />
          </button>
        </div>
      ) : null}

      {variantContext ? (
        <div className="mb-5 flex items-start gap-3 rounded-2xl border border-brand-border bg-brand-soft/45 px-4 py-3.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface text-brand">
            <GitBranch className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-foreground">
              {t("variantInheritance.title")} {" "}
              <Link
                href={`/inventory/${variantContext.primaryResourceId}`}
                className="text-brand hover:underline"
              >
                {variantContext.primaryName}
              </Link>
            </p>
            <p className="mt-1 text-[12px] leading-5 text-muted">
              {t("variantInheritance.description")}
            </p>
          </div>
          {variantContext.overriddenFields.length ? (
            <span className="shrink-0 rounded-full border border-brand-border bg-surface px-2.5 py-1 text-[11px] font-semibold text-brand">
              {t("variantInheritance.overrides", {
                count: variantContext.overriddenFields.length,
                value: new Intl.NumberFormat(locale).format(
                  variantContext.overriddenFields.length,
                ),
              })}
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_370px]">
        <div className="space-y-6">
          <section className="rounded-2xl border border-border bg-surface p-5 shadow-[var(--shadow-sm)] sm:p-6">
            <div className="mb-5 flex items-center gap-3 border-b border-border pb-4">
              <div className="grid h-9 w-9 place-items-center rounded-xl bg-surface-muted text-muted"><Package size={17} /></div>
              <div>
                <h2 className="text-sm font-semibold text-foreground">
                  {t("details.title")}
                </h2>
                <p className="text-xs text-muted">{t("details.description")}</p>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className={`${labelClass} sm:col-span-2`}>
                {t("details.name")}
                <input
                  ref={nameInput}
                  aria-invalid={nameChecked && missingName}
                  aria-describedby={nameChecked && missingName ? "missing-name" : undefined}
                  value={form.name}
                  onChange={(event) => setField("name", event.target.value)}
                  placeholder={
                    files.length
                      ? t("details.nameAiPlaceholder")
                      : t("details.namePlaceholder")
                  }
                  className={inputClass}
                />
                {nameChecked && missingName ? <span id="missing-name" className="mt-1 block text-sm text-danger" role="alert">{t("errors.nameOrImage")}</span> : null}
              </label>
              <label className={labelClass}>
                {t("details.type")}
                <select value={form.type} onChange={(event) => setField("type", event.target.value)} className={inputClass}>
                  {!inventoryTypes.some((type) => type.key === form.type) ? (
                    <option value={form.type}>{form.type}</option>
                  ) : null}
                  {inventoryTypes.map((type) => (
                    <option key={type.key} value={type.key}>
                      {fallbackTypes.includes(type.key) &&
                      type.label.toLowerCase() === type.key
                        ? t(`types.${type.key}`)
                        : type.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className={labelClass}>
                {t("details.status")}
                <select value={form.status} onChange={(event) => setField("status", event.target.value)} className={inputClass}>
                  <option value="available">{t("statuses.available")}</option>
                  <option value="in-use">{t("statuses.inUse")}</option>
                  <option value="maintenance">{t("statuses.maintenance")}</option>
                  <option value="archived">{t("statuses.archived")}</option>
                </select>
              </label>
              <label className={labelClass}>{t("operations.sku")}<input value={form.sku} onChange={(event) => setField("sku", event.target.value)} placeholder={t("operations.skuPlaceholder")} className={inputClass} /></label>
              {isNew ? (
                <label className={labelClass}>{t("operations.openingQuantity")}<input type="number" min="0" value={form.quantity} onChange={(event) => setField("quantity", event.target.value)} className={inputClass} /></label>
              ) : (
                <div className={labelClass}>
                  {t("operations.currentStock")}
                  <div className="mt-1.5 flex h-11 items-center rounded-xl border border-border bg-surface-subtle px-3.5 text-sm font-semibold text-muted-strong">
                    <span className="inline-flex items-center gap-2"><Warehouse size={15} />{t("operations.units", { count: Number(form.quantity) })}</span>
                  </div>
                </div>
              )}
              {fieldAccess.location && <label className={`${labelClass} sm:col-span-2`}>
                {t("operations.location")}
                <input
                  value={form.location}
                  onChange={(event) => setField("location", event.target.value)}
                  placeholder={t("operations.locationPlaceholder")}
                  className={inputClass}
                />
              </label>}
              <details className="space-y-4 sm:col-span-2">
                <summary className="cursor-pointer text-sm font-semibold">{t("details.more")}</summary>
              <label className={`${labelClass} sm:col-span-2`}>
                {t("details.subtitle")}
                <input value={form.subtitle} maxLength={240}
                  onChange={(event) => setField("subtitle", event.target.value)}
                  placeholder={t("details.subtitlePlaceholder")} className={inputClass} />
              </label>
              <div className="sm:col-span-2">
                <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className={labelClass}>{t("details.slugs")}</p>
                    <p className="mt-1 text-[12px] leading-4 text-muted">
                      {t("details.slugsDescription")}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={addSlug}
                    disabled={form.slugs.length >= 20}
                    className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-[12px] font-semibold text-muted-strong transition hover:bg-surface-muted disabled:opacity-50 sm:h-8"
                  >
                    <Plus size={13} aria-hidden="true" />
                    {t("details.addSlug")}
                  </button>
                </div>
                {form.slugs.length ? (
                  <div className="mt-3 space-y-2">
                    {form.slugs.map((slug, index) => (
                      <div
                        key={index}
                        className="grid gap-2 sm:grid-cols-[5.5rem_minmax(0,1fr)_auto] sm:items-center"
                      >
                        <span
                          className={`w-fit rounded-full px-2 py-1 text-[11px] font-semibold ${
                            index === 0
                              ? "bg-brand-soft text-brand"
                              : "bg-surface-muted text-muted-strong"
                          }`}
                        >
                          {index === 0
                            ? t("details.standardSlug")
                            : t("details.aliasSlug", { number: index })}
                        </span>
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="shrink-0 font-mono text-xs text-muted">/</span>
                          <input
                            value={slug}
                            onChange={(event) =>
                              setSlug(index, event.target.value.toLowerCase())
                            }
                            onBlur={(event) =>
                              setSlug(index, event.target.value.trim().toLowerCase())
                            }
                            maxLength={80}
                            pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
                            title={t("details.slugsDescription")}
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            placeholder={t("details.slugPlaceholder")}
                            aria-label={t("details.slugLabel", {
                              number: index + 1,
                            })}
                            className={`${inputClass} mt-0 min-w-0 font-mono`}
                          />
                        </div>
                        <div className="flex items-center gap-1 sm:justify-end">
                          <button
                            type="button"
                            onClick={() => moveSlug(index, -1)}
                            disabled={index === 0}
                            aria-label={t("details.moveSlugUp", {
                              number: index + 1,
                            })}
                            className="grid size-10 shrink-0 place-items-center rounded-xl border border-border bg-surface text-muted transition hover:bg-surface-muted hover:text-muted-strong disabled:cursor-not-allowed disabled:opacity-35"
                          >
                            <ArrowUp size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveSlug(index, 1)}
                            disabled={index === form.slugs.length - 1}
                            aria-label={t("details.moveSlugDown", {
                              number: index + 1,
                            })}
                            className="grid size-10 shrink-0 place-items-center rounded-xl border border-border bg-surface text-muted transition hover:bg-surface-muted hover:text-muted-strong disabled:cursor-not-allowed disabled:opacity-35"
                          >
                            <ArrowDown size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeSlug(index)}
                            aria-label={t("details.removeSlug", {
                              number: index + 1,
                            })}
                            className="grid size-10 shrink-0 place-items-center rounded-xl border border-border bg-surface text-muted transition hover:border-danger-border hover:bg-danger-soft hover:text-danger"
                          >
                            <X size={14} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 rounded-xl border border-dashed border-border bg-surface-subtle px-3.5 py-3 text-xs text-muted">
                    {t("details.noSlugs")}
                  </p>
                )}
              </div>
              </details>
              <div className="sm:col-span-2">
                <p className={`${labelClass} mb-1.5`}>
                  {t("details.itemDescription")}
                </p>
                <MarkdownEditor
                  value={form.description}
                  onChange={(value) => setField("description", value)}
                  ariaLabel={t("details.itemDescription")}
                  placeholder={t("details.descriptionPlaceholder")}
                  availableImages={descriptionImages}
                  imageButtonLabel={t("details.imageButton")}
                  embedButtonLabel={t("details.embedUploadedImage")}
                  closeImagePickerLabel={t("details.closeImagePicker")}
                  availableImagesLabel={t("details.imagesAvailable", {
                    count: descriptionImages.length,
                  })}
                  emptyImageMessage={t("details.noUploadedImages")}
                />
              </div>
              <label className={`${labelClass} sm:col-span-2`}>
                {t("details.tags")} {" "}
                <span className="font-normal text-muted">
                  · {t("details.commaSeparated")}
                </span>
                <input value={form.tags} onChange={(event) => setField("tags", event.target.value)} placeholder={t("details.tagsPlaceholder")} className={inputClass} />
              </label>
              <label className={`${labelClass} sm:col-span-2`}>
                {t("details.categories")} {" "}
                <span className="font-normal text-muted">
                  · {t("details.commaSeparated")}
                </span>
                <input value={form.categories} onChange={(event) => setField("categories", event.target.value)} placeholder={t("details.categoriesPlaceholder")} className={inputClass} />
              </label>
            </div>
          </section>

          {!isNew && resourceId ? (
            <ResourceTranslations
              resourceId={resourceId}
              resourceUpdatedAt={resource?.updatedAt}
            />
          ) : null}

          {customFieldsLoading ||
          customFieldsError ||
          applicableCustomFieldDefinitions.length ? (
          <section className="rounded-2xl border border-border bg-surface p-5 shadow-[var(--shadow-sm)] sm:p-6">
            <div className="mb-5 flex items-center justify-between gap-4 border-b border-border pb-4">
              <div className="flex items-center gap-3">
                <div className="grid h-9 w-9 place-items-center rounded-xl bg-brand-soft text-brand">
                  <Braces size={17} />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-foreground">
                    {t("customFields.title")}
                  </h2>
                  <p className="text-xs text-muted">
                    {t("customFields.description")}
                  </p>
                </div>
              </div>
              {!customFieldsLoading && !customFieldsError ? (
                <span className="hidden rounded-full bg-brand-soft px-2.5 py-1 text-[11px] font-semibold text-brand sm:inline-flex">
                  {t("customFields.count", {
                    count: applicableCustomFieldDefinitions.length,
                  })}
                </span>
              ) : null}
            </div>

            {customFieldsLoading ? (
              <div
                className="grid gap-4 sm:grid-cols-2"
                aria-label={t("customFields.loading")}
              >
                {Array.from({ length: 2 }, (_, index) => (
                  <div key={index}>
                    <div className="h-3 w-24 animate-pulse rounded bg-surface-hover" />
                    <div className="mt-2 h-11 animate-pulse rounded-xl bg-surface-muted" />
                  </div>
                ))}
              </div>
            ) : customFieldsError ? (
              <div className="flex flex-col gap-3 rounded-xl border border-warning-border bg-warning-soft px-4 py-3 text-xs leading-5 text-warning sm:flex-row sm:items-center sm:justify-between">
                <span>{customFieldsError}</span>
                <button
                  type="button"
                  onClick={() => void loadCustomFieldDefinitions()}
                  className="shrink-0 font-semibold underline underline-offset-2"
                >
                  {t("actions.retry")}
                </button>
              </div>
            ) : applicableCustomFieldDefinitions.length ? (
              <CustomFieldInputs
                definitions={applicableCustomFieldDefinitions}
                values={customFields}
                onChange={setCustomFields}
              />
            ) : null}
          </section>
          ) : null}

          <section className="rounded-2xl border border-border bg-surface p-5 shadow-[var(--shadow-sm)] sm:p-6">
            <div className="mb-5 flex items-center justify-between gap-4 border-b border-border pb-4">
              <div className="flex items-center gap-3">
                <div className="grid h-9 w-9 place-items-center rounded-xl bg-info-soft text-info">
                  <ImageIcon size={17} />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-foreground">
                    {t("media.title")}
                  </h2>
                  <p className="text-xs text-muted">
                    {t("media.description", { count: totalMedia })}
                  </p>
                </div>
              </div>
            </div>

            {isNew && objectCaptureUploadState !== "none" ? (
              <div
                className={`mb-4 flex items-start gap-3 rounded-xl border px-4 py-3 ${
                  objectCaptureUploadState === "bundle"
                    ? "border-brand-border bg-brand-soft text-brand"
                    : "border-warning-border bg-warning-soft text-warning"
                }`}
              >
                <Box className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
                <div>
                  <p className="text-xs font-semibold">
                    {t(
                      objectCaptureUploadState === "bundle"
                        ? "media.objectCaptureReady"
                        : "media.objectCaptureNeedsImage",
                    )}
                  </p>
                  <p className="mt-1 text-[12px] leading-5 text-current/80">
                    {t(
                      objectCaptureUploadState === "bundle"
                        ? canUseAi
                          ? "media.objectCaptureReadyDescriptionAi"
                          : "media.objectCaptureReadyDescription"
                        : "media.objectCaptureNeedsImageDescription",
                    )}
                  </p>
                </div>
              </div>
            ) : null}

            {inheritedCover ? (
              <div className="mb-4 flex items-center gap-4 rounded-xl border border-border bg-surface-subtle p-3">
                <ResponsiveMediaImage
                  media={inheritedCover}
                  alt={inheritedCover.altText || inheritedCover.name}
                  widths={[192, 384]}
                  sizes="96px"
                  className="size-24 shrink-0 rounded-lg object-contain"
                />
                <div>
                  <p className="text-sm font-semibold text-foreground">{t("media.inheritedCover")}</p>
                  <p className="mt-1 text-xs text-muted">{t("media.inheritedCoverDescription")}</p>
                </div>
              </div>
            ) : null}

            {itemMedia.length ? (
              <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {itemMedia.map((item, index) => {
                  const Icon = mediaIcon(item);
                  return (
                    <div key={item.id} className="group relative overflow-hidden rounded-2xl border border-border bg-surface-subtle">
                      <div className="aspect-square overflow-hidden">
                        {item.kind === "image" ? (
                          <ResponsiveMediaImage
                            media={item}
                            alt={item.altText || item.name}
                            widths={[192, 384, 640]}
                            sizes="(max-width: 639px) 50vw, (max-width: 1023px) 33vw, 25vw"
                            className="h-full w-full object-cover"
                          />
                        ) : item.kind === "video" ? (
                          <video src={videoPreviewSources(item, itemMedia).src} poster={videoPreviewSources(item, itemMedia).poster} className="h-full w-full object-cover" muted playsInline preload="none" />
                        ) : (
                          <div className="grid h-full place-items-center text-muted"><Icon size={34} strokeWidth={1.5} /></div>
                        )}
                      </div>
                      <div className="absolute inset-x-2 top-2 flex items-center justify-between">
                        <span className={`rounded-full px-2 py-1 text-[11px] font-bold ${index === 0 ? "bg-success text-on-strong" : "bg-surface/90 text-muted"}`}>
                          {index === 0 ? t("media.cover") : index + 1}
                        </span>
                        {item.source === "ai" ? <span className="rounded-full bg-brand-solid px-2 py-1 text-[11px] font-bold text-on-brand">{t("media.ai")}</span> : null}
                      </div>
                      <div className="absolute inset-x-2 top-12 flex justify-end gap-1 opacity-100 transition sm:opacity-0 sm:group-hover:opacity-100">
                        <button type="button" disabled={index === 0} onClick={() => void moveMedia(item.id, -1)} className="grid h-7 w-7 place-items-center rounded-lg bg-surface/95 text-muted shadow disabled:opacity-30" aria-label={t("media.moveEarlier")}><ArrowUp size={13} /></button>
                        <button type="button" disabled={index === itemMedia.length - 1} onClick={() => void moveMedia(item.id, 1)} className="grid h-7 w-7 place-items-center rounded-lg bg-surface/95 text-muted shadow disabled:opacity-30" aria-label={t("media.moveLater")}><ArrowDown size={13} /></button>
                        <button type="button" onClick={() => void removeMedia(item.id)} className="grid h-7 w-7 place-items-center rounded-lg bg-surface/95 text-danger shadow" aria-label={t("media.remove")}><Trash2 size={13} /></button>
                      </div>
                      {item.kind === "video" && !itemMedia.some((candidate) => candidate.previewMediaId === item.id) ? (
                        <div className="space-y-2 p-3">
                          {(["previewMediaId", "posterMediaId"] as const).map((field) => (
                            <label key={field} className="block text-xs text-muted">
                              {t(field === "previewMediaId" ? "media.videoPreview" : "media.videoPoster")}
                              <select className="mt-1 block w-full rounded border border-border bg-surface p-1 text-foreground" disabled={saving}
                                value={item[field] ?? ""} onChange={(event) => void updateVideoPreview(item, field, event.target.value)}>
                                <option value="">{t(field === "previewMediaId" ? "media.noVideoPreview" : "media.noVideoPoster")}</option>
                                {itemMedia.filter((candidate) => candidate.id !== item.id &&
                                  (field === "previewMediaId" ? candidate.kind === "video" && !candidate.previewMediaId && !candidate.posterMediaId : candidate.kind === "image")
                                ).map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
                              </select>
                            </label>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {previews.length ? (
              <div className="mb-4 grid grid-cols-3 gap-3 sm:grid-cols-5">
                {previews.map((preview, index) => (
                  <div key={preview} className="relative aspect-square overflow-hidden rounded-xl border-2 border-dashed border-success-border bg-success-soft">
                    {files[index]?.type.startsWith("image/") ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={preview} alt={t("media.pendingUpload")} className="h-full w-full object-cover opacity-90" />
                    ) : files[index] && isUsdzMedia(files[index]) ? (
                      <div className="grid h-full place-items-center text-success"><Box size={28} strokeWidth={1.5} /></div>
                    ) : (
                      <div className="grid h-full place-items-center text-success"><Paperclip size={24} /></div>
                    )}
                    <button type="button" onClick={() => removePendingFile(index)} className="absolute right-1.5 top-1.5 grid h-6 w-6 place-items-center rounded-full bg-slate-950/75 text-white" aria-label={t("media.removePending")}><X size={12} /></button>
                    {files[index]?.type.startsWith("image/") ? (
                      <button
                        type="button"
                        onClick={() => setEditingFileIndex(index)}
                        className="absolute bottom-1.5 right-1.5 grid h-8 w-8 place-items-center rounded-lg bg-slate-950/80 text-white shadow-lg backdrop-blur-sm transition hover:bg-slate-950"
                        aria-label={t("media.editor.editButton", { name: files[index]?.name })}
                        aria-haspopup="dialog"
                        title={t("media.editor.editButton", { name: files[index]?.name })}
                      >
                        <Crop size={14} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            <div className="mb-3 flex flex-wrap items-center gap-3">
              <InventoryMediaCapture
                disabled={saving}
                remainingSlots={Math.max(0, 12 - files.length)}
                onCapture={(capturedFiles) => void acceptFiles(capturedFiles)}
              />
              <span className="text-[12px] leading-5 text-muted">
                {t("media.capture.summary")}
              </span>
            </div>

            <label
              onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              className={`flex min-h-32 cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-5 py-7 text-center transition ${dragging ? "border-success-border bg-success-soft" : "border-border bg-surface-subtle hover:border-border-strong hover:bg-surface-muted/70"}`}
            >
              <input type="file" multiple accept="image/*,video/*,application/pdf,.usdz,model/vnd.usdz+zip" onChange={onFileInput} className="sr-only" />
              <UploadCloud size={24} className="mb-2 text-muted" />
              <span className="text-sm font-semibold text-muted-strong">
                {t("media.drop")}
              </span>
              <span className="mt-1 text-xs text-muted">
                {t("media.formats")}
              </span>
            </label>
          </section>

          {editingFileIndex !== null && files[editingFileIndex] && previews[editingFileIndex] ? (
            <ImageUploadEditor
              key={`${editingFileIndex}:${files[editingFileIndex].name}:${files[editingFileIndex].lastModified}`}
              file={files[editingFileIndex]}
              previewUrl={previews[editingFileIndex]}
              onClose={closeImageEditor}
              onSave={(file) => saveEditedImage(editingFileIndex, file)}
            />
          ) : null}

          <section className="rounded-2xl border border-border bg-surface p-5 sm:p-6">
            <div className="mb-5 flex items-center gap-3 border-b border-border pb-4">
              <div className="grid h-9 w-9 place-items-center rounded-xl bg-warning-soft text-warning"><CircleDollarSign size={17} /></div>
              <div>
                <h2 className="text-sm font-semibold text-foreground">{t("operations.title")}</h2>
                <p className="text-xs text-muted">{t("operations.description")}</p>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <label className={labelClass}>{t("operations.serialNumber")}<input value={form.serialNumber} onChange={(event) => setField("serialNumber", event.target.value)} className={inputClass} /></label>
              <label className={labelClass}>{t("operations.barcode")}<input value={form.barcode} onChange={(event) => setField("barcode", event.target.value)} placeholder={t("operations.barcodePlaceholder")} className={inputClass} /></label>
              <label className={labelClass}>{t("operations.priority")}<select value={form.priority} onChange={(event) => setField("priority", event.target.value)} className={inputClass}><option value="1">1 · {t("operations.priorityLow")}</option><option value="2">2</option><option value="3">3 · {t("operations.priorityNormal")}</option><option value="4">4</option><option value="5">5 · {t("operations.priorityHigh")}</option></select></label>
              {fieldAccess.price && <label className={labelClass}>{t("operations.value")}<div className="mt-1.5 flex items-center"><input type="number" min="0" step="0.01" value={form.value} onChange={(event) => setField("value", event.target.value)} className={`${inputBaseClass} min-w-0 rounded-r-none`} /><input value={form.currency} onChange={(event) => setField("currency", event.target.value.slice(0, 3))} className="h-11 w-20 shrink-0 rounded-r-xl border border-l-0 border-border bg-surface-subtle px-3 text-center text-xs font-bold uppercase text-muted outline-none" aria-label={t("operations.currency")} /></div></label>}
              <label className={`${labelClass} sm:col-span-2 lg:col-span-3`}>{t("operations.notes")}<textarea value={form.notes} onChange={(event) => setField("notes", event.target.value)} rows={4} className={`${inputClass} h-auto py-3`} /></label>
            </div>
          </section>
        </div>

        <aside className="space-y-5 xl:sticky xl:top-5">
          {canUseAi ? (
          <details className="rounded-2xl border border-border bg-surface p-5" open={!isNew || hasPhoto}>
            <summary className="cursor-pointer text-sm font-semibold">{t("ai.title")}</summary>
            <p className="mb-4 mt-2 text-xs text-muted">{t("ai.description")}</p>
            {isNew ? (
              <div className="space-y-3">
                {!promptLibrary.inventorySettings ? <p role="status" className="text-sm">{t("errors.aiSettings")} <button type="button" className="underline" onClick={promptLibrary.retry}>{t("ai.reloadSettings")}</button></p> : null}
                {canAnalyzeAi ? <label className="flex items-start gap-3 rounded-xl border border-border bg-surface-subtle p-3"><input type="checkbox" checked={autoAnalyze} onChange={(event) => { aiPreferencesTouched.current.analyze = true; setAutoAnalyze(event.target.checked); }} className="mt-0.5 h-4 w-4 accent-brand-solid" /><span><span className="block text-xs font-semibold text-muted-strong">{t("ai.analyzeImages")}</span><span className="mt-0.5 block text-[12px] leading-4 text-muted">{t("ai.analyzeDescription")}</span><EstimatedAiCost estimate={promptLibrary.costEstimates?.inventoryAnalysis} className="mt-1" /></span></label> : null}
                {canGenerateImagesAi ? <label className="flex items-start gap-3 rounded-xl border border-border bg-surface-subtle p-3"><input type="checkbox" checked={autoCover} onChange={(event) => { aiPreferencesTouched.current.cover = true; setAutoCover(event.target.checked); }} className="mt-0.5 h-4 w-4 accent-brand-solid" /><span><span className="block text-xs font-semibold text-muted-strong">{t("ai.generateCover")}</span><span className="mt-0.5 block text-[12px] leading-4 text-muted">{t("ai.coverDescription")}</span><EstimatedAiCost estimate={coverCostEstimate} className="mt-1" /></span></label> : null}
                {canAnalyzeAi && autoAnalyze ? <><label className="flex items-center gap-3 text-sm"><input type="checkbox" checked={analysisOverwrite} onChange={(event) => { aiPreferencesTouched.current.overwrite = true; setAnalysisOverwrite(event.target.checked); }} />{t("ai.overwriteDefaults")}</label>{promptPicker("analysis")}</> : null}
                {canResearchAi ? <label className="flex items-center gap-3 rounded-xl border border-border p-3 text-sm"><input type="checkbox" checked={autoResearch} onChange={(event) => { aiPreferencesTouched.current.research = true; setAutoResearch(event.target.checked); }} /><span>{t("ai.autoResearch")}<EstimatedAiCost estimate={promptLibrary.costEstimates?.inventoryResearch} /></span></label> : null}
                {canResearchAi && autoResearch ? promptPicker("research") : null}
                {canGenerateImagesAi && autoCover ? promptPicker(transparentCover ? "transparentCover" : "cover") : null}
                {canGenerateImagesAi && autoCover ? (
                  <div className="rounded-xl border border-border bg-surface-subtle p-3">
                    <CoverReferencePicker
                      name="new-cover-reference"
                      options={previews.flatMap((url, index) =>
                        files[index]?.type.startsWith("image/")
                          ? [
                              {
                                id: String(index),
                                url,
                                label: files[index]!.name,
                              },
                            ]
                          : [],
                      )}
                      selectedId={
                        coverSourceFileIndex === null
                          ? null
                          : String(coverSourceFileIndex)
                      }
                      disabled={Boolean(aiAction)}
                      onSelect={(id) => setCoverSourceFileIndex(Number(id))}
                    />
                    <details className="group mt-3 rounded-lg border border-border bg-surface px-3 py-2.5">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[12px] font-semibold text-muted-strong marker:content-none">
                        {t("ai.advancedImageOptions")}
                        <ChevronRight size={14} className="text-muted transition group-open:rotate-90" aria-hidden="true" />
                      </summary>
                      <div className="mt-3 border-t border-border pt-3">
                        <CoverTransparencyOptions
                          transparentBackground={transparentCover}
                          transparencyMethod={coverTransparencyMethod}
                          disabled={Boolean(aiAction)}
                          onTransparentBackgroundChange={changeTransparentCover}
                          onTransparencyMethodChange={setCoverTransparencyMethod}
                        />
                        <ImageModelSelector
                          preference={imageModelPreference}
                          disabled={Boolean(aiAction)}
                          className="mt-3"
                        />
                      </div>
                    </details>
                  </div>
                ) : null}
                <p className="text-[12px] leading-4 text-muted">{t("ai.safety")}</p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  {canAnalyzeAi ? <button
                    type="button"
                    disabled={!hasImage || Boolean(aiAction)}
                    onClick={() => setAiDialog("analyze")}
                    className="flex min-h-16 min-w-0 flex-col items-start justify-center gap-1.5 rounded-xl bg-brand-solid px-3 py-2.5 text-left text-xs font-semibold leading-4 text-on-brand shadow-sm transition hover:bg-brand-hover disabled:bg-muted disabled:text-background disabled:opacity-100"
                  >
                    <ImageIcon size={16} className="shrink-0" />
                    <span>{t("ai.rewrite")}</span>
                  </button> : null}
                  {canResearchAi ? <button
                    type="button"
                    disabled={Boolean(aiAction)}
                    onClick={() => setAiDialog("research")}
                    className="flex min-h-16 min-w-0 flex-col items-start justify-center gap-1.5 rounded-xl bg-strong px-3 py-2.5 text-left text-xs font-semibold leading-4 text-on-strong shadow-sm transition hover:bg-success disabled:bg-muted disabled:text-background disabled:opacity-100"
                  >
                    <Sparkles size={16} className="shrink-0" />
                    <span>{t("ai.research")}</span>
                  </button> : null}
                  {canGenerateImagesAi ? <button
                    type="button"
                    disabled={!coverSource || Boolean(aiAction)}
                    onClick={() => setAiDialog("cover")}
                    className="flex min-h-16 min-w-0 flex-col items-start justify-center gap-1.5 rounded-xl border border-border bg-surface-subtle px-3 py-2.5 text-left text-xs font-semibold leading-4 text-muted-strong transition hover:border-border-strong hover:bg-surface-muted disabled:text-muted disabled:opacity-50"
                  >
                    <ImageIcon size={16} className="shrink-0" />
                    <span>{t("ai.generateNewCover")}</span>
                  </button> : null}
                  {canResearchAi || canGenerateImagesAi ? <button
                    type="button"
                    disabled={Boolean(aiAction)}
                    onClick={() => {
                      setImageAcquisitionMode(canResearchAi ? "search" : "generate");
                      setImageSearchQuery(form.name.trim() || resource?.name || "");
                      setAiDialog("image");
                    }}
                    className="flex min-h-16 min-w-0 flex-col items-start justify-center gap-1.5 rounded-xl border border-border bg-surface-subtle px-3 py-2.5 text-left text-xs font-semibold leading-4 text-muted-strong transition hover:border-brand-border hover:bg-brand-soft hover:text-brand disabled:text-muted disabled:opacity-50"
                  >
                    <Globe2 size={16} className="shrink-0" />
                    <span>{t("ai.findOrCreateImage")}</span>
                  </button> : null}
                </div>
                {!coverSource ? (
                  <p className="text-[12px] text-warning">{t("ai.imageRequired")}</p>
                ) : inheritedCover && canAnalyzeAi ? (
                  <p className="text-[12px] text-muted">{t("ai.ownImageForAnalysis")}</p>
                ) : null}
                <p className="text-[12px] leading-4 text-muted">{t("ai.modalHint")}</p>
              </div>
            )}
          </details>
          ) : null}

          {fieldAccess.location && canManageSpatial ? (
          <details className="group rounded-2xl border border-border bg-surface p-5">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold text-foreground marker:content-none">
              <span className="flex items-center gap-2"><MapPin size={16} className="text-success" />{t("position.mapDetails")}</span>
              <ChevronRight size={15} className="text-muted transition group-open:rotate-90" aria-hidden="true" />
            </summary>
            <div className="mt-4 border-t border-border pt-4">
            {!isNew && resourceId ? (
              <Link href={`/map?resource=${resourceId}`} className="mb-4 flex items-center justify-between rounded-xl border border-brand-border bg-brand-soft px-3 py-2.5 text-xs font-semibold text-brand transition hover:bg-brand-soft">
                <span className="inline-flex items-center gap-2"><MapPin size={14} />{t("position.editMap")}</span>
                <ChevronRight size={14} />
              </Link>
            ) : (
              <p className="mb-3 text-[12px] leading-4 text-muted">{t("position.saveFirst")}</p>
            )}
            {resource?.mapFeatures.length ? <p className="mb-3 text-[12px] leading-4 text-brand">{t("position.geometryNotice")}</p> : null}
            <label className={labelClass}>{t("position.latitude")}<input type="number" step="any" value={form.gpsLatitude} onChange={(event) => setField("gpsLatitude", event.target.value)} placeholder="51.0504" disabled={Boolean(resource?.mapFeatures.length)} className={inputClass} /></label>
            <label className={`${labelClass} mt-3`}>{t("position.longitude")}<input type="number" step="any" value={form.gpsLongitude} onChange={(event) => setField("gpsLongitude", event.target.value)} placeholder="13.7373" disabled={Boolean(resource?.mapFeatures.length)} className={inputClass} /></label>
            <label className={`${labelClass} mt-3`}>{t("position.altitude")} <span className="font-normal text-muted">· {t("position.metres")}</span><input type="number" step="any" value={form.gpsAltitude} onChange={(event) => setField("gpsAltitude", event.target.value)} className={inputClass} /></label>
            {mapHref ? <a href={mapHref} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1.5 text-xs font-semibold text-success hover:text-success">{t("position.openMap")} <ChevronRight size={13} /></a> : <p className="mt-3 text-[12px] leading-4 text-muted">{t("position.gpsHelp")}</p>}
            </div>
          </details>
          ) : null}

          {!isNew && resource ? (
            <section className="rounded-2xl border border-border bg-surface p-5">
              <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-muted">{t("record.title")}</h2>
              <button type="button" onClick={() => void navigator.clipboard.writeText(resource.id).then(() => setNotice(t("notices.idCopied")))} className="flex w-full items-center justify-between rounded-xl bg-surface-subtle px-3 py-2.5 text-left"><span className="min-w-0"><span className="block text-[11px] text-muted">{t("record.id")}</span><span className="block truncate font-mono text-xs text-muted">{resource.id}</span></span><Copy size={14} className="ml-3 shrink-0 text-muted" /></button>
            </section>
          ) : null}
        </aside>
      </div>
      <footer className="mt-5 border-t border-border pt-5">{saveButton}</footer>
    </form>
    <dialog ref={discardDialog} className="m-auto max-w-[min(90vw,28rem)] rounded-2xl bg-surface p-6 text-foreground shadow-lg backdrop:bg-black/50" aria-labelledby="discard-title">
      <h2 id="discard-title" className="text-lg font-semibold">{t(retry === "media" ? "retry.leave" : "retry.discardTitle")}</h2>
      <div className="mt-5 flex flex-wrap gap-3">
        <button type="button" className="rounded-xl bg-strong px-4 py-3 text-on-strong" onClick={() => discardDialog.current?.close()}>{t("retry.continue")}</button>
        <button type="button" className="rounded-xl px-4 py-3 text-danger" onClick={() => {
          discardDialog.current?.close();
          leaving.current = true;
          pendingExit.current?.();
        }}>{t("retry.drop")}</button>
      </div>
    </dialog>
    {aiDialog === "analyze" ? (
      <AiActionModal
        title={t("ai.analyzeModalTitle")}
        description={t("ai.analyzeModalDescription")}
        actionLabel={t("ai.rewrite")}
        actionIcon={<ImageIcon size={15} />}
        busy={aiAction === "analyze"}
        actionDisabled={!hasImage}
        estimatedCost={promptLibrary.costEstimates?.inventoryAnalysis}
        onClose={() => setAiDialog(null)}
        onAction={() => {
          void runAnalysis(resourceId, analysisOverwrite).then((result) => {
            if (result) setAiDialog(null);
          });
        }}
      >
        {promptPicker("analysis")}
        <div className="rounded-2xl border border-border bg-surface-subtle p-4">
          <div className="flex items-start gap-3">
            <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand">
              <ImageIcon size={16} />
            </div>
            <div>
              <p className="text-xs font-semibold text-muted-strong">
                {t("ai.savedPhotos")}
              </p>
              <p className="mt-1 text-[12px] leading-5 text-muted">
                {t("ai.savedPhotosDescription")}
              </p>
            </div>
          </div>
        </div>
        <label className="flex items-start gap-3 rounded-2xl border border-border p-4">
          <input
            type="checkbox"
            checked={analysisOverwrite}
            disabled={aiAction === "analyze"}
            onChange={(event) => { aiPreferencesTouched.current.overwrite = true; setAnalysisOverwrite(event.target.checked); }}
            className="mt-0.5 size-4 accent-brand-solid"
          />
          <span>
            <span className="block text-xs font-semibold text-muted-strong">
              {t("ai.overwriteFields")}
            </span>
            <span className="mt-1 block text-[12px] leading-5 text-muted">
              {t("ai.overwriteFieldsDescription")}
            </span>
          </span>
        </label>
      </AiActionModal>
    ) : null}
    {aiDialog === "research" ? (
      <AiActionModal
        title={t("ai.researchModalTitle")}
        description={t("ai.researchModalDescription")}
        actionLabel={t("ai.research")}
        actionIcon={<Sparkles size={15} />}
        busy={aiAction === "research"}
        estimatedCost={promptLibrary.costEstimates?.inventoryResearch}
        onClose={() => setAiDialog(null)}
        onAction={() => {
          void runResearch(resourceId).then((result) => {
            if (result) setAiDialog(null);
          });
        }}
      >
        {promptPicker("research")}
        <div className="grid gap-3 sm:grid-cols-3">
          {([
            ["ai.researchSavedDetails", "ai.researchSavedDetailsDescription"],
            ["ai.researchPhotos", "ai.researchPhotosDescription"],
            ["ai.researchWeb", "ai.researchWebDescription"],
          ] as const).map(([titleKey, descriptionKey]) => (
            <div key={titleKey} className="rounded-2xl border border-border bg-surface-subtle p-4">
              <p className="text-xs font-semibold text-muted-strong">{t(titleKey)}</p>
              <p className="mt-1 text-[12px] leading-5 text-muted">{t(descriptionKey)}</p>
            </div>
          ))}
        </div>
        <p className="rounded-xl border border-success-border bg-success-soft px-3 py-2.5 text-[12px] leading-5 text-success">
          {t("ai.researchPreservesExisting")}
        </p>
      </AiActionModal>
    ) : null}
    {aiDialog === "cover" ? (
      <AiActionModal
        title={t("ai.coverModalTitle")}
        description={t("ai.coverModalDescription")}
        actionLabel={t("ai.generateNewCover")}
        actionIcon={<ImageIcon size={15} />}
        busy={aiAction === "cover"}
        actionDisabled={!coverSource}
        estimatedCost={coverCostEstimate}
        onClose={() => setAiDialog(null)}
        onAction={() => {
          void runCover(resourceId).then((result) => {
            if (result) setAiDialog(null);
          });
        }}
      >
        <CoverReferencePicker
          name="existing-cover-reference-modal"
          options={coverSources.map((item) => ({
            id: item.id,
            url: item.url,
            label: item.resourceId === resourceId ? item.name : t("media.inheritedCover"),
            isAi: item.source === "ai",
          }))}
          selectedId={coverSource?.id ?? null}
          disabled={aiAction === "cover"}
          onSelect={setChosenCoverSourceId}
        />
        {promptPicker(transparentCover ? "transparentCover" : "cover")}
        <details className="group rounded-xl border border-border bg-surface px-3 py-2.5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[12px] font-semibold text-muted-strong marker:content-none">
            {t("ai.advancedImageOptions")}
            <ChevronRight size={14} className="text-muted transition group-open:rotate-90" aria-hidden="true" />
          </summary>
          <div className="mt-3 border-t border-border pt-3">
            <CoverTransparencyOptions
              transparentBackground={transparentCover}
              transparencyMethod={coverTransparencyMethod}
              disabled={aiAction === "cover"}
              onTransparentBackgroundChange={changeTransparentCover}
              onTransparencyMethodChange={setCoverTransparencyMethod}
            />
            <ImageModelSelector
              preference={imageModelPreference}
              disabled={aiAction === "cover"}
              className="mt-3"
            />
            {resource?.aiMetadata ? (
              <p className="mt-3 flex items-center justify-between gap-3 text-[11px] text-muted">
                <span>{t("ai.lastModel")}</span>
                <span className="max-w-64 truncate font-mono">
                  {resource.aiMetadata.model ?? t("ai.automaticProcessing")}
                </span>
              </p>
            ) : null}
          </div>
        </details>
      </AiActionModal>
    ) : null}
    {aiDialog === "image" && imageResults.length > 0 ? (
      <ImageSelectionModal
        previews={imageResults}
        busy={aiAction === "image"}
        error={imageError}
        onAttach={runImageAcquisition}
        onBack={clearImageResults}
        onClose={closeImageDialog}
      />
    ) : aiDialog === "image" ? (
      <AiActionModal
        title={t("ai.imageModalTitle")}
        description={t("ai.imageModalDescription")}
        actionLabel={
          imageAcquisitionMode === "search"
            ? t("ai.searchForImage")
            : t("ai.generateImage")
        }
        actionIcon={
          imageAcquisitionMode === "search" ? (
            <Search size={15} />
          ) : (
            <Sparkles size={15} />
          )
        }
        busy={aiAction === "image"}
        estimatedCost={
          imageAcquisitionMode === "search"
            ? aiCostEstimates?.imageSearch
            : generatedImageCostEstimate
        }
        onClose={closeImageDialog}
        onAction={() => void runImageAcquisition()}
      >
        {imageError && <p role="alert" className="text-sm text-warning">{imageError}</p>}
        <fieldset disabled={aiAction === "image"}>
          <legend className="text-xs font-semibold text-muted-strong">
            {t("ai.imageSource")}
          </legend>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            {(["search", "generate"] as const)
              .filter((mode) =>
                mode === "search" ? canResearchAi : canGenerateImagesAi,
              )
              .map((mode) => {
              const selected = imageAcquisitionMode === mode;
              return (
                <label
                  key={mode}
                  className={`cursor-pointer rounded-2xl border-2 p-4 transition ${
                    selected
                      ? "border-brand-solid bg-brand-soft"
                      : "border-border bg-surface-subtle hover:border-border-strong"
                  }`}
                >
                  <input
                    type="radio"
                    name="image-acquisition-mode"
                    value={mode}
                    checked={selected}
                    onChange={() => { setImageError(null); setImageAcquisitionMode(mode); }}
                    className="sr-only"
                  />
                  <span className="flex items-center gap-2 text-xs font-semibold text-muted-strong">
                    {mode === "search" ? <Globe2 size={15} /> : <Sparkles size={15} />}
                    {t(mode === "search" ? "ai.searchInternet" : "ai.generateWithAi")}
                  </span>
                  <span className="mt-1.5 block text-[12px] leading-5 text-muted">
                    {t(
                      mode === "search"
                        ? "ai.searchInternetDescription"
                        : "ai.generateWithAiDescription",
                    )}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
        {imageAcquisitionMode === "search" ? (
          <>
            <label className="block text-xs font-semibold text-muted-strong">
              {t("ai.imageSearchQuery")}
              <input
                value={imageSearchQuery}
                onChange={(event) => setImageSearchQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void runImageAcquisition();
                  }
                }}
                disabled={aiAction === "image"}
                placeholder={resource?.name ?? t("ai.imageSearchPlaceholder")}
                maxLength={500}
                className={inputClass}
              />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={imageIgnoreLicense}
                onChange={(event) => setImageIgnoreLicense(event.target.checked)}
                disabled={aiAction === "image"}
              />
              {t("ai.imageIgnoreLicense")}
            </label>
            <p className="rounded-xl border border-warning-border bg-warning-soft px-3 py-2.5 text-[12px] leading-5 text-warning">
              {t(imageIgnoreLicense ? "ai.imageIgnoreLicenseHelp" : "ai.imageSearchRights")}
            </p>
          </>
        ) : (
          <>
            {promptPicker("image")}
            <ImageModelSelector
              preference={imageModelPreference}
              disabled={aiAction === "image"}
            />
            <p className="rounded-xl border border-warning-border bg-warning-soft px-3 py-2.5 text-[12px] leading-5 text-warning">
              {t("ai.imageGenerationAccuracy")}
            </p>
          </>
        )}
      </AiActionModal>
    ) : null}
    {!isNew && resourceId && canManageStock ? (
      <ResourceStockSettings resourceId={resourceId} />
    ) : null}
    {resourceId ? (
      <section className="app-page mx-auto w-full max-w-[1450px] px-4 pb-8 sm:px-6 lg:px-8">
        <AssemblyManager resourceId={resourceId} mode="bom" />
      </section>
    ) : null}
    </>
  );
}
