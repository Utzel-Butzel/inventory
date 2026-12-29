import type { ScreenData } from "@/integrations/paperlesspaper/assets/screen-document.js";
import type { LabelResource } from "@/lib/label-target";
import type { LabelSetupCreate } from "@/lib/label-setup-contract";

// Preview viewports and the aspect ratios available in the shared canvas editor.
export const screenFormats = [
  { device: "TV", width: 1920, height: 1080 },
  { device: "Tablet", width: 768, height: 1024 },
  { device: "E-Paper", width: 800, height: 480 },
  { device: "E-Paper", width: 480, height: 800 },
  { device: "E-Paper", width: 1600, height: 1200 },
  { device: "E-Paper", width: 1200, height: 1600 },
] as const;

export function applyScreenFormat<T extends LabelSetupCreate>(template: T, { width, height }: typeof screenFormats[number]): T {
  // Preserve the physical scale of fonts and frames when changing canvas shape.
  const scale = Math.max(1 / Math.min(width, height), Math.max(template.widthMm, template.heightMm) / Math.max(width, height));
  return {
    ...template,
    widthMm: Math.max(1, Math.round(width * scale * 100) / 100),
    heightMm: Math.max(1, Math.round(height * scale * 100) / 100),
    elements: template.elements.map(element =>
      "autoWidth" in element && element.autoWidth ? { ...element, autoWidth: false } : element),
    layout: template.layout ? { ...template.layout, widthSizing: "fixed", heightSizing: "fixed" } : template.layout,
  };
}

export const initialScreenArtwork = (
  kind: "room" | "stock"
): LabelSetupCreate => ({
  name: kind === "room" ? "Studio" : "Inventory",
  widthMm: 100,
  heightMm: 60,
  elements: [
    {
      type: "name",
      x: 5,
      y: 5,
      width: 90,
      height: 16,
      visible: true,
      fontSizeMm: 6,
    },
    {
      type: "subtitle",
      x: 5,
      y: 25,
      width: 65,
      height: 17,
      visible: true,
      fontSizeMm: 5,
    },
    {
      type: "text",
      id: "3c38020b-aa88-41a7-a342-e259ff581fd5",
      x: 5,
      y: 46,
      width: 69,
      height: 48,
      visible: true,
      content: [{ text: kind === "room" ? "[Agenda]" : "[StockList]" }],
      fontSizeMm: 3,
      verticalAlign: "top",
    },
    {
      type: "qr",
      x: 76,
      y: 53,
      width: 20,
      height: 35,
      visible: true,
      quietZoneModules: 4,
    },
  ],
});

export function bookingArtworkResource(
  data: ScreenData,
  bookingUrl: string
): LabelResource {
  const german = data.language.startsWith("de");
  const clock = new Intl.DateTimeFormat(data.language, {
    timeZone: data.options.timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: data.options.timeFormat === "12",
  });
  const time = (value?: string) => (value ? clock.format(new Date(value)) : "");
  const rows = data.rooms.map(({ room, current, upcoming }) => {
    const status =
      room.resourceStatus && room.resourceStatus !== "available"
        ? german
          ? "Nicht verfügbar"
          : "Unavailable"
        : current
        ? german
          ? "Belegt"
          : "Occupied"
        : german
        ? "Frei"
        : "Available";
    return {
      name: room.name,
      status,
      capacity: room.capacity,
      attendance: current?.attendeeCount,
      meeting: data.options.showTitles ? current?.title ?? "" : "",
      until: time(
        current?.endsAt ??
          (data.options.showCalendar ? upcoming[0]?.startsAt : undefined)
      ),
      organizer: data.options.showOrganizer ? current?.organizer ?? "" : "",
      location: room.location,
      agenda: data.options.showCalendar
        ? upcoming
            .map((event) =>
              [time(event.startsAt), data.options.showTitles && event.title]
                .filter(Boolean)
                .join(" · ")
            )
            .join("\n")
        : "",
    };
  });
  const first = rows[0],
    single = rows.length === 1;
  const rooms = rows
    .map((row) =>
      [row.name, row.status, row.until, row.meeting].filter(Boolean).join(" · ")
    )
    .join("\n");
  const fields = {
    Display: data.name,
    Room: single ? first.name : data.name,
    Status: single ? first.status : rooms,
    Meeting: single ? first.meeting : "",
    Until: single ? first.until : "",
    Organizer: single ? first.organizer : "",
    Capacity: single ? String(first.capacity ?? "") : "",
    Attendees: single ? String(first.attendance ?? "") : "",
    Agenda: single
      ? first.agenda
      : rows
          .map((row) => [row.name, row.agenda].filter(Boolean).join("\n"))
          .join("\n"),
    Rooms: rooms,
    Updated: time(data.generatedAt),
  };
  const identifier = single
    ? data.rooms[0].room.resourceId || first.name
    : data.name;
  return {
    id: identifier,
    name: single ? first.name : data.name,
    subtitle: single ? first.status : rooms,
    quantity: rows.length,
    location: single ? first.location ?? null : null,
    type: "display",
    barcode: /^[ -~]{1,120}$/.test(identifier) ? identifier : null,
    sku: null,
    cover: data.options.logo
      ? { url: data.options.logo, altText: data.name }
      : null,
    previewOnly: true,
    screen: { url: data.options.showQr ? bookingUrl : "", fields },
  };
}

type StockRow = {
  title: string;
  detail: string;
  badge: string;
  sku?: string;
  quantity?: number | null;
  minimumStock?: number | null;
  onOrder?: number | null;
  unitName?: string;
  resourceId?: string;
};
type StockData = {
  subtitle: string;
  rows: StockRow[];
  total: number;
  updatedAt: string;
  metrics: { label: string; value: string | number | null; unit?: string }[];
};
export function stockArtworkResource(
  data: StockData,
  title: string,
  language: string,
  timeZone: string,
  url: string
): LabelResource {
  const item = data.rows[0];
  const single = data.total === 1 ? item : undefined;
  const list = data.rows.map((r) => [r.title, r.badge].join(" · ")).join("\n");
  const metrics = data.metrics
    .map((m) =>
      [m.label, m.value ?? "—", m.unit]
        .filter((v) => v !== undefined && v !== "")
        .join(" ")
    )
    .join(" · ");
  const fields = {
    StockList: list,
    Metrics: metrics,
    Total: String(data.total),
    Quantity: single ? String(single.quantity ?? "—") : String(data.total),
    Minimum: single ? String(single.minimumStock ?? "—") : "",
    OnOrder: single ? String(single.onOrder ?? "—") : "",
    Unit: single?.unitName ?? "",
    Updated: new Intl.DateTimeFormat(language, {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(data.updatedAt)),
  };
  return {
    id: single?.resourceId ?? "",
    name: title || single?.title || data.subtitle,
    subtitle: metrics,
    quantity: single?.quantity ?? data.total,
    location: null,
    type: "stock",
    sku: single?.sku ?? null,
    barcode: single?.sku || null,
    cover: null,
    previewOnly: true,
    screen: { url, fields },
  };
}

export function screenSample(kind: "room" | "stock"): LabelResource {
  if (kind === "stock")
    return stockArtworkResource(
      {
        subtitle: "Inventory",
        updatedAt: new Date().toISOString(),
        total: 1,
        rows: [
          {
            title: "Oak",
            detail: "",
            badge: "8",
            sku: "OAK-01",
            quantity: 8,
            minimumStock: 12,
            onOrder: 24,
            unitName: "Stk.",
          },
        ],
        metrics: [{ label: "Min.", value: 12 }],
      },
      "",
      "de",
      "Europe/Berlin",
      "https://inventory.example/inventory"
    );
  return bookingArtworkResource(
    {
      name: "Studio",
      language: "de",
      generatedAt: new Date().toISOString(),
      options: {
        layout: "single",
        theme: "light",
        timeZone: "Europe/Berlin",
        timeFormat: "24",
        showQr: true,
        showOrganizer: true,
        showTitles: true,
        showCalendar: true,
        logo: "",
      },
      rooms: [
        {
          room: { name: "Studio", location: "Berlin" },
          current: null,
          upcoming: [
            {
              title: "Design Review",
              startsAt: new Date().toISOString(),
              endsAt: new Date().toISOString(),
            },
          ],
        },
      ],
      qrMatrix: null,
    },
    "https://inventory.example/booking/preview"
  );
}
