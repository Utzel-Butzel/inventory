import {
  screenDocument,
  starterDesign,
  stockStarterDesign,
} from "./screen-document.js";

const nextFrame = () =>
  new Promise((resolve) => requestAnimationFrame(resolve));

export async function fetchPaperData(settings, language, signal) {
  const { baseUrl, apiKey, sampleData, view, resourceId, search, maxItems, timeZone, designMode, templateId } = settings;
  const response = await fetch(new URL("../api/data", import.meta.url), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ baseUrl, apiKey, sampleData, view, resourceId, search, maxItems, timeZone, designMode, templateId, language }),
    signal,
  });
  if (!response.ok) throw new Error("Provider request failed");
  return response.json();
}

function paperView(data, settings, language) {
  const stock = !settings.view.startsWith("room-");
  const configured = settings.view === "room-display";
  const options = data.options || {
    layout: "single",
    theme: "light",
    logo: "",
    timeZone: settings.timeZone,
    timeFormat: "24",
    showCalendar: true,
    showQr: !!data.bookingUrl,
    showTitles: true,
    showOrganizer: false,
  };
  const name = configured
    ? data.name
    : settings.title || (stock ? data.subtitle : data.room.name);
  return {
    name,
    language,
    options,
    generatedAt: data.generatedAt || data.updatedAt,
    rooms: stock ? [] : data.kind === "room-collection" ? data.rooms : [data],
    qrMatrix: data.qrMatrix,
  };
}

export function paperSourceDocument(data, settings, language) {
  const stock = !settings.view.startsWith("room-");
  const view = paperView(data, settings, language);
  const design = settings.view === "room-display" ? data.options.design : null;
  if (stock) {
    view.items = data.rows.map((r) => ({
      ...r,
      quantity: r.quantity ?? "—",
      minimum: r.minimumStock ?? "—",
      onOrder: r.onOrder ?? "—",
    }));
    view.stockFields = {
      stockList: data.rows.map((r) => r.title + " · " + r.badge).join("\n"),
      total: data.total,
      metrics: data.metrics
        .map(
          (m) => m.label + " " + (m.value ?? "—") + (m.unit ? " " + m.unit : "")
        )
        .join(" · "),
    };
  }
  const preset = stock ? stockStarterDesign : starterDesign;
  const source = design || {
    html: settings.screenHtml || preset.html,
    css: settings.screenHtml ? settings.screenCss || "" : preset.css,
  };
  return screenDocument(source, view);
}

export async function renderPaperScreen(
  target,
  data,
  settings,
  language,
  signal,
  preview = false
) {
  const configured = settings.view === "room-display";
  const stock = !settings.view.startsWith("room-");
  const design = configured ? data.options?.design : null;
  const mode = configured
    ? design?.enabled && (design.mode || "html")
    : settings.designMode;
  if (mode !== "html" && mode !== "visual") return false;

  const view = paperView(data, settings, language);
  const name = view.name;
  target.className = "custom-screen";
  const host = document.createElement("div");
  host.style.cssText =
    preview ? "position:relative;width:100%;height:100%;overflow:hidden" : "position:relative;width:100vw;height:100vh;overflow:hidden";
  target.replaceChildren(host);
  if (mode === "visual") {
    const artwork = await import("./artwork/screen.js");
    if (signal.aborted) return true;
    const template = configured ? design.visual : data.template;
    await artwork.loadArtworkFonts(
      template,
      new URL("./artwork/", import.meta.url)
    );
    if (signal.aborted) return true;
    const unmount = artwork.mountArtwork(
      host,
      template,
      view,
      stock ? data : null,
      data.screenUrl || data.bookingUrl || ""
    );
    signal.addEventListener("abort", unmount, { once: true });
    await nextFrame();
    await document.fonts.ready;
    await Promise.all(
      Array.from(host.querySelectorAll("img"), (image) => image.decode())
    );
    await nextFrame();
  } else {
    const doc = paperSourceDocument(data, settings, language);
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "");
    frame.referrerPolicy = "no-referrer";
    frame.title = name;
    frame.style.cssText = "display:block;width:100%;height:100%;border:0";
    frame.srcdoc = doc;
    await new Promise((resolve) => {
      signal.addEventListener("abort", resolve, { once: true });
      frame.addEventListener("load", resolve, { once: true });
      host.append(frame);
    });
  }
  if (data.sample && !signal.aborted) {
    const marker = document.createElement("small");
    marker.textContent = language.startsWith("de")
      ? "BEISPIELDATEN"
      : "DEMO DATA";
    marker.style.cssText =
      "position:absolute;bottom:0;right:0;background:white;color:black;padding:2px 6px";
    host.append(marker);
  }
  return true;
}
