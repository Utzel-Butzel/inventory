"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "next-i18next/client";
import { ScreenArtworkEditor } from "@/components/screen-artwork-editor";
import { ScreenArtwork } from "@/components/screen-artwork";
import { initialScreenArtwork, bookingArtworkResource, screenFormats } from "@/lib/screen-artwork";
import { makeQrMatrix } from "@/components/label-codes";
import type { BookingDisplayOptions } from "@/lib/booking-platform-contract";
import type { BookableRoom } from "@/lib/room-booking-contract";
import {
  screenDocument,
  starterDesign,
  type ScreenData,
} from "@/integrations/paperlesspaper/assets/screen-document.js";

const previewQr = makeQrMatrix("https://inventory.example/booking/preview");
const codeField =
  "mt-1 w-full rounded-lg border border-border bg-surface p-3 font-mono text-sm";

export function BookingScreenEditor({
  options,
  rooms,
  publicEnabled,
}: {
  options?: BookingDisplayOptions;
  rooms: BookableRoom[];
  publicEnabled: boolean;
}) {
  const { t, i18n } = useT("bookings");
  const tr = (key: string) => t(`screenEditor.${key}`);
  const [enabled, setEnabled] = useState(options?.design?.enabled ?? false);
  const [mode, setMode] = useState<"html" | "visual">(options?.design?.mode ?? (options?.design ? "html" : "visual"));
  const [visual, setVisual] = useState(() => options?.design?.visual ?? initialScreenArtwork("room"));
  const [editingArtwork, setEditingArtwork] = useState(false);
  const [html, setHtml] = useState(options?.design?.html ?? starterDesign.html);
  const [css, setCss] = useState(options?.design?.css ?? starterDesign.css);
  const [size, setSize] = useState(0);
  const [scenario, setScenario] = useState("busy");
  const box = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLFieldSetElement>(null);
  const htmlInput = useRef<HTMLTextAreaElement>(null);
  const [width, setWidth] = useState(0);
  const [form, setForm] = useState<FormData | null>(null);
  const [logo, setLogo] = useState(options?.logo ?? "");
  useEffect(() => {
    const parent = panel.current?.form;
    if (!enabled || !parent) return;
    let active = true;
    function sync(event?: Event) {
      if (
        !parent ||
        (event?.target instanceof Node && panel.current?.contains(event.target))
      )
        return;
      const values = new FormData(parent);
      setForm(values);
    }
    sync();
    let reader: FileReader | null = null;
    function readLogo() {
      if (!parent) return;
      reader?.abort();
      const values = new FormData(parent);
      const file = values.get("logo");
      if (file instanceof File && file.size && file.size <= 200000) {
        reader = new FileReader();
        reader.onload = () => {
          if (active) setLogo(String(reader?.result ?? ""));
        };
        reader.readAsDataURL(file);
      } else setLogo(values.has("removeLogo") ? "" : options?.logo ?? "");
    }
    function onInput(event: Event) {
      sync(event);
      if (
        event.target instanceof HTMLInputElement &&
        ["logo", "removeLogo"].includes(event.target.name)
      )
        readLogo();
    }
    readLogo();
    parent.addEventListener("input", onInput);
    return () => {
      active = false;
      reader?.abort();
      parent.removeEventListener("input", onInput);
    };
  }, [enabled, options?.logo]);
  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(entry.contentRect.width)
    );
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [enabled]);

  const preview = useMemo(() => {
    if (!enabled || !form) return { doc: "", error: "" };
    const date = new Date();
    const at = (minutes: number) =>
      new Date(date.getTime() + minutes * 60000).toISOString();
    const layout = String(form.get("layout") ?? "single");
    const selected = rooms.filter((room) =>
      form.getAll("rooms").includes(room.resourceId)
    );
    const examples = selected.length
      ? selected
      : [{ name: "Studio" }, { name: "Atelier" }];
    const event = {
      title: "Design Review",
      organizer: "Alex",
      attendeeCount: 3,
      startsAt: at(-10),
      endsAt: at(20),
    };
    const data: ScreenData = {
      name: String(form.get("name") || t("screenEditor.example")),
      language: i18n.language,
      generatedAt: at(0),
      qrMatrix:
        publicEnabled && form.has("qr") && form.has("public")
          ? previewQr
          : null,
      options: {
        layout,
        logo,
        theme: String(form.get("theme")),
        timeZone: String(form.get("timezone") || "UTC"),
        timeFormat: String(form.get("timeFormat")),
        showTitles: form.has("titles"),
        showOrganizer: form.has("organizer"),
        showCalendar: form.has("calendar"),
        showQr: form.has("qr"),
      },
      rooms: examples.slice(0, layout === "single" ? 1 : 20).map((room) => ({
        room: {
          ...room,
          resourceStatus:
            scenario === "unavailable" ? "unavailable" : "available",
        },
        current: scenario === "busy" ? event : null,
        upcoming: [
          { ...event, title: "Team Sync", startsAt: at(45), endsAt: at(75) },
        ],
      })),
    };
    try {
      const bookingUrl = data.qrMatrix ? "https://inventory.example/booking/preview" : "";
      if (mode === "visual") return { doc: "", resource: bookingArtworkResource(data, bookingUrl), error: "" };
      return { doc: screenDocument({ html, css }, data), error: "" };
    } catch (error) {
      return {
        doc: "",
        error: error instanceof Error ? error.message : t("screenEditor.code"),
      };
    }
  }, [
    enabled,
    mode,
    html,
    css,
    form,
    rooms,
    scenario,
    logo,
    publicEnabled,
    i18n.language,
    t,
  ]);
  useEffect(() => {
    htmlInput.current?.setCustomValidity(preview.error);
  }, [preview.error, enabled]);

  const { width: screenWidth, height: screenHeight } = screenFormats[size];
  return (
    <fieldset
      ref={panel}
      className="space-y-4 rounded-xl border border-border p-4"
    >
      <legend className="px-1 font-semibold">{tr("design")}</legend>
      <label className="flex items-center gap-2 text-sm">
        <input
          name="customDesign"
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        {tr("custom")}
      </label>
      <input type="hidden" name="designMode" value={mode} />
      <input type="hidden" name="designVisual" value={JSON.stringify(visual)} />
      {enabled ? (
        <>
          <label className="grid max-w-md gap-1 text-sm">{tr("method")}
            <select className={codeField} value={mode} onChange={e => setMode(e.target.value as "html" | "visual")}>
              <option value="visual">{tr("visual")}</option><option value="html">{tr("code")}</option>
            </select>
          </label>
          {mode === "visual" && <>
            <button type="button" className="rounded-lg border border-border px-4 py-2" onClick={() => setEditingArtwork(true)}>{tr("openVisual")}</button>
            {editingArtwork && preview.resource && <ScreenArtworkEditor initial={visual} sample={preview.resource}
              onClose={() => setEditingArtwork(false)} onApply={next => { setVisual(next); setEditingArtwork(false); }} />}
          </>}
          <div hidden={mode !== "html"}>
          <div className="grid gap-4 lg:grid-cols-2">
            <label>
              {tr("html")}
              <textarea
                ref={htmlInput}
                className={codeField}
                spellCheck={false}
                rows={12}
                name="designHtml"
                required={mode === "html"}
                maxLength={16000}
                value={html}
                onChange={(e) => setHtml(e.target.value)}
              />
            </label>
            <label>
              {tr("css")}
              <textarea
                className={codeField}
                spellCheck={false}
                rows={12}
                name="designCss"
                maxLength={16000}
                value={css}
                onChange={(e) => setCss(e.target.value)}
              />
            </label>
          </div>
          <details className="text-sm">
            <summary className="cursor-pointer">{tr("fields")}</summary>
            <p className="mt-2">{tr("syntax")}</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>
                <code>{"{{display}} · {{updated}}"}</code>
              </li>
              <li>
                <code>
                  {
                    'data-repeat="rooms" → {{room}}, {{location}}, {{capacity}}, {{status}}, {{until}}, {{meeting}}, {{organizer}}'
                  }
                </code>
              </li>
              <li>
                <code>
                  {'data-repeat="agenda" → {{start}}, {{end}}, {{title}}'}
                </code>
              </li>
              <li>
                <code>
                  {'data-slot="qr" · data-slot="logo" · [data-status="busy"]'}
                </code>
              </li>
            </ul>
          </details>
          </div>
          <div className="flex flex-wrap items-end gap-4">
            <label className="grid gap-1 text-sm">
              {tr("preview")}
              <select
                value={size}
                onChange={(e) => setSize(Number(e.target.value))}
              >
                {screenFormats.map(({ device, width, height }, index) => (
                  <option key={index} value={index}>
                    {device} · {width} × {height}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-sm">
              {tr("exampleState")}
              <select
                value={scenario}
                onChange={(e) => setScenario(e.target.value)}
              >
                {["busy", "free", "unavailable"].map((key) => (
                  <option key={key} value={key}>
                    {tr(key)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {preview.error && (
            <p role="alert" className="text-sm text-red-600">
              {tr("invalid")} {preview.error}
            </p>
          )}
          <div
            ref={box}
            className="relative mx-auto w-full max-w-3xl overflow-hidden rounded-lg border border-border bg-white"
            style={{ aspectRatio: `${screenWidth} / ${screenHeight}` }}
          >
            {preview.resource && <div className="absolute inset-0"><ScreenArtwork template={visual} resource={preview.resource} /></div>}
            {width > 0 && preview.doc && (
              <iframe
                sandbox=""
                title={tr("preview")}
                srcDoc={preview.doc}
                className="absolute left-0 top-0 origin-top-left border-0"
                style={{
                  width: screenWidth,
                  height: screenHeight,
                  transform: `scale(${width / screenWidth})`,
                }}
              />
            )}
          </div>
        </>
      ) : (
        <>
          <input type="hidden" name="designHtml" value={html} />
          <input type="hidden" name="designCss" value={css} />
        </>
      )}
    </fieldset>
  );
}
