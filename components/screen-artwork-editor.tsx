"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT } from "next-i18next/client";
import {
  LabelDesigner,
  type LabelSetupDraft,
} from "@/components/label-designer";
import {
  labelSetupCreateSchema,
  type LabelSetupCreate,
} from "@/lib/label-setup-contract";
import type { LabelResource } from "@/lib/label-target";

export function ScreenArtworkEditor({
  initial,
  sample,
  onApply,
  onClose,
}: {
  initial: LabelSetupCreate;
  sample: LabelResource;
  onApply: (setup: LabelSetupCreate) => void;
  onClose: () => void;
}) {
  const { t } = useT("bookings");
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<LabelSetupDraft>(initial);
  const [error, setError] = useState("");
  const [templates, setTemplates] = useState<
    { id: string; name: string }[] | null
  >(null);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(false);
  async function loadLibrary() {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(
        selected
          ? "/api/v1/label-setups/" + encodeURIComponent(selected)
          : "/api/v1/label-setups?summary=true",
        { cache: "no-store" }
      );
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (selected) {
        const { name, widthMm, heightMm, elements, layout, inverted } =
          result.labelSetup;
        setDraft(
          labelSetupCreateSchema.parse({
            name,
            widthMm,
            heightMm,
            elements,
            layout,
            inverted,
          })
        );
      } else setTemplates(result.labelSetups);
    } catch {
      setError(t("screenEditor.libraryError"));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return createPortal(
    <dialog
      ref={dialog}
      aria-label={t("screenEditor.visual")}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="fixed inset-0 m-auto h-[96dvh] max-h-[96dvh] w-[min(96vw,1600px)] max-w-none overflow-auto rounded-2xl bg-surface p-2 text-foreground backdrop:bg-black/50"
    >
      <div className="flex flex-wrap items-center gap-3 p-3">
        {templates && (
          <select
            value={selected}
            aria-label={t("screenEditor.library")}
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">{t("screenEditor.library")}</option>
            {templates.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        )}
        <button
          type="button"
          disabled={loading || (!!templates && !selected)}
          onClick={loadLibrary}
          className="rounded-lg border px-3 py-2 text-sm"
        >
          {t(selected ? "screenEditor.copyTemplate" : "screenEditor.library")}
        </button>
      </div>
      <LabelDesigner
        value={draft}
        sampleResource={sample}
        saving={false}
        saveLabel={t("screenEditor.apply")}
        error={error}
        onChange={setDraft}
        onClose={onClose}
        onSave={() => {
          const result = labelSetupCreateSchema.safeParse(draft);
          if (!result.success) return setError(result.error.issues[0].message);
          if (JSON.stringify(result.data).length > 1_500_000)
            return setError(t("screenEditor.tooLarge"));
          onApply(result.data);
        }}
      />
    </dialog>,
    document.body
  );
}
