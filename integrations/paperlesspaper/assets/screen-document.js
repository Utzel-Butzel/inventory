import { roomQr } from "./room-qr.js";

// Used in the editor, the public kiosk and the independently deployed ePaper renderer.
export const starterDesign = {
  html: `<header>
  <span data-slot="logo"></span>
  <h1>{{display}}</h1>
</header>
<main>
  <article data-repeat="rooms">
    <h2>{{room}}</h2>
    <strong>{{status}}</strong>
    <p>{{until}}</p>
    <p>{{meeting}}</p>
    <ul><li data-repeat="agenda">{{start}} · {{title}}</li></ul>
  </article>
</main>
<footer><span data-slot="qr"></span><time>{{updated}}</time></footer>`,
  css: `body { margin: 0; padding: 4vmin; font: clamp(16px, 3vmin, 36px)/1.35 system-ui, sans-serif; }
header, footer { display: flex; align-items: center; justify-content: space-between; gap: 1em; }
h1, h2, p { margin: 0 0 .35em; }
main { display: grid; gap: 2vmin; margin: 3vmin 0; }
body[data-layout="grid"] main { grid-template-columns: repeat(auto-fit, minmax(min(100%, 15em), 1fr)); }
article { border: 2px solid; padding: 2vmin; break-inside: avoid; }
strong { font-size: 1.5em; }
ul { padding: 0; list-style: none; }
ul:empty, p:empty { display: none; }
[data-slot="qr"] svg { display: block; width: clamp(100px, 20vmin, 240px); }
[data-slot="logo"] img { max-height: 8vh; max-width: 24vw; }`,
};

export const stockStarterDesign = {
  html: `<h1>{{display}}</h1><p>{{metrics}}</p><main><article data-repeat="items"><strong>{{title}}</strong><p>{{badge}}</p></article></main><footer>{{updated}}</footer>`,
  css: starterDesign.css,
};

const tags = new Set(
  "main section article header footer aside div span h1 h2 h3 h4 h5 h6 p strong b i em small ul ol li time br hr figure figcaption table thead tbody tfoot tr th td dl dt dd blockquote pre code".split(
    " "
  )
);
const attributes = new Set([
  "class",
  "id",
  "style",
  "title",
  "lang",
  "dir",
  "aria-label",
]);
const escape = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (ch) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      }[ch])
  );

export function screenDocument(design, data) {
  const source = document.createElement("template");
  source.innerHTML = design.html;
  const lang = data.language.startsWith("de") ? "de" : "en";
  const words =
    lang === "de"
      ? {
          free: "Frei",
          busy: "Belegt",
          unavailable: "Nicht verfügbar",
          until: "Bis",
          freeUntil: "Frei bis",
        }
      : {
          free: "Available",
          busy: "Occupied",
          unavailable: "Unavailable",
          until: "Until",
          freeUntil: "Free until",
        };
  const clock = new Intl.DateTimeFormat(lang, {
    timeZone: data.options.timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: data.options.timeFormat === "12",
  });
  const time = (date) => (date ? clock.format(new Date(date)) : "");
  const root = { display: data.name, updated: time(data.generatedAt), ...data.stockFields };
  const fields = (entry, event) => {
    if (!entry) return root;
    if (entry.stockItem) return { ...root, ...entry.stockItem };
    const { room, current, upcoming } = entry;
    const available =
      !room.resourceStatus || room.resourceStatus === "available";
    const end =
      current?.endsAt || (data.options.showCalendar && upcoming[0]?.startsAt);
    return {
      ...root,
      room: room.name,
      location: room.location,
      capacity: room.capacity,
      status: available
        ? current
          ? words.busy
          : words.free
        : words.unavailable,
      until:
        available && end
          ? (current ? words.until : words.freeUntil) + " " + time(end)
          : "",
      meeting: data.options.showTitles ? current?.title : "",
      organizer: data.options.showOrganizer ? current?.organizer : "",
      ...(event && {
        title: data.options.showTitles ? event.title : "",
        start: time(event.startsAt),
        end: time(event.endsAt),
      }),
    };
  };

  let count = 0;
  let slotBytes = 0;
  let qr;

  function render(node, entry, event, depth = 0, repeated = false) {
    if (++count > 30000 || depth > 50) throw new Error("layout-limit");
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.textContent.includes("{{")) return escape(node.textContent);
      const values = fields(entry, event);
      return escape(
        node.textContent.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, key) =>
          Object.hasOwn(values, key) ? String(values[key] ?? "") : ""
        )
      );
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const tag = node.localName;
    if (!tags.has(tag)) throw new Error("unsupported-tag: " + tag);
    const repeat = node.getAttribute("data-repeat");
    if (repeat && !repeated) {
      if (repeat === "items" && data.items && !entry)
        return data.items.map(item => render(node, { stockItem: item }, null, depth, true)).join("");
      if (repeat === "rooms" && !entry)
        return data.rooms
          .map((room) => render(node, room, null, depth, true))
          .join("");
      if (repeat === "agenda" && entry?.room && !event)
        return (data.options.showCalendar ? entry.upcoming : [])
          .map((item) => render(node, entry, item, depth, true))
          .join("");
      throw new Error("data-repeat: " + repeat);
    }
    const attrs = [];
    for (const attr of node.attributes) {
      if (attr.name === "data-repeat" || attr.name === "data-slot") continue;
      if (!attributes.has(attr.name))
        throw new Error("unsupported-attribute: " + attr.name);
      attrs.push(` ${attr.name}="${escape(attr.value)}"`);
    }
    const slot = node.getAttribute("data-slot");
    let content;
    if (slot === "qr") {
      content =
        data.options.showQr && data.qrMatrix ? (qr ??= roomQr(data.qrMatrix)) : "";
    } else if (slot === "logo") {
      const logo = data.options.logo;
      content = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(
        logo
      )
        ? `<img alt="" src="${escape(logo)}">`
        : "";
    } else if (slot) {
      throw new Error("data-slot: " + slot);
    } else {
      content = Array.from(node.childNodes, (child) =>
        render(child, entry, event, depth + 1)
      ).join("");
    }
    if (slot) {
      slotBytes += content.length;
      if (slotBytes > 2_000_000) throw new Error("layout-limit");
      attrs.push(` data-slot="${slot}"`);
    }
    if (repeat === "rooms") {
      const state =
        entry.room.resourceStatus && entry.room.resourceStatus !== "available"
          ? "unavailable"
          : entry.current
          ? "busy"
          : "free";
      attrs.push(` data-status="${state}"`);
    }
    return `<${tag}${attrs.join("")}>${content}</${tag}>`;
  }
  const body = Array.from(source.content.childNodes, (node) =>
    render(node, null, null)
  ).join("");
  // Only inline styling and self-contained images are required in this opaque, scriptless frame.
  const policy =
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'";
  const dark = data.options.theme === "dark";
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{color:${
    dark ? "white" : "black"
  };background:${
    dark ? "#111" : "white"
  };overflow-wrap:anywhere}[data-slot]:empty{display:none}\n${design.css.replace(/<\/style/gi, "\\3c /style")}</style></head><body data-layout="${escape(
    data.options.layout
  )}">${body}</body></html>`;
}
