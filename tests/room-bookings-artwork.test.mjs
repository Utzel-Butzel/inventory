import test from "node:test";
import assert from "node:assert/strict";
import {
  applyScreenFormat,
  screenFormats,
  bookingArtworkResource,
  initialScreenArtwork,
  stockArtworkResource,
} from "../lib/screen-artwork.ts";
import { displayOptionsSchema } from "../lib/booking-platform-contract.ts";
import {
  labelPlaceholderValues,
  resolveLabelText,
} from "../lib/label-rich-text.ts";
import { labelQrUrl } from "../lib/label-target.ts";

test("visual bookings use publishable fields and the scoped booking QR", () => {
  const event = {
    title: "Private title",
    organizer: "Private name",
    attendeeCount: 0,
    startsAt: "2026-11-30T10:00:00Z",
    endsAt: "2026-11-30T11:00:00Z",
  };
  const data = {
    name: "Hall",
    language: "en",
    generatedAt: event.startsAt,
    rooms: [
      {
        room: { name: "Studio", resourceId: "room-1", capacity: 12 },
        current: event,
        upcoming: [event],
      },
    ],
    options: displayOptionsSchema.parse({
      showQr: false,
      showTitles: false,
      showCalendar: false,
      showOrganizer: false,
    }),
  };
  const resource = bookingArtworkResource(
    data,
    "https://inventory.example/booking/token"
  );
  assert.equal(labelQrUrl("", resource), "");
  assert.equal(resource.barcode, "room-1");
  assert.ok(!JSON.stringify(resource).includes("Private"));
  assert.equal(
    resolveLabelText(
      [{ text: "[Room] · [Status]" }],
      labelPlaceholderValues(resource, "")
    )[0].text,
    "Studio · Occupied"
  );
  const visible = bookingArtworkResource(
    {
      ...data,
      options: {
        ...data.options,
        showTitles: true,
        showCalendar: true,
        showQr: true,
      },
    },
    "https://inventory.example/booking/token"
  );
  assert.equal(visible.screen.fields.Meeting, event.title);
  assert.equal(visible.screen.fields.Attendees, "0");
  assert.equal(visible.screen.fields.Capacity, "12");
  assert.equal(
    labelQrUrl("", visible),
    "https://inventory.example/booking/token"
  );
  assert.match(visible.screen.fields.Agenda, /Private title/);
});

test("stock placeholders distinguish zero, unknown values and a multi-item screen", () => {
  const data = {
    rows: [
      {
        title: "Box",
        sku: "B01",
        quantity: 0,
        badge: "0 pcs",
        minimumStock: 4,
        onOrder: null,
      },
    ],
    total: 1,
    metrics: [],
    subtitle: "Stock",
    updatedAt: "2026-11-30T10:00:00Z",
  };
  const one = stockArtworkResource(
    data,
    "",
    "en",
    "UTC",
    "https://inventory.example/inventory"
  );
  assert.equal(one.screen.fields.Quantity, "0");
  assert.equal(one.screen.fields.OnOrder, "—");
  assert.equal(one.barcode, "B01");
  const many = stockArtworkResource(
    { ...data, total: 2 },
    "Hall",
    "en",
    "UTC",
    ""
  );
  assert.equal(many.name, "Hall");
  assert.equal(many.barcode, null);
  assert.equal(many.screen.fields.Total, "2");
  const source = { enabled: true, html: "<main>Hello</main>", css: "main{}" };
  assert.deepEqual(
    displayOptionsSchema.parse({ design: source }).design,
    source
  );
  assert.equal(
    displayOptionsSchema.safeParse({ design: { ...source, mode: "visual" } })
      .success,
    false
  );
  assert.equal(
    displayOptionsSchema.safeParse({
      design: {
        ...source,
        mode: "visual",
        visual: initialScreenArtwork("stock"),
      },
    }).success,
    true
  );
});

test("screen presets retain the artwork when switching between portrait and landscape", () => {
  const original = initialScreenArtwork("room");
  for (const format of screenFormats) {
    const next = applyScreenFormat(original, format);
    assert.ok(Math.abs(next.widthMm / next.heightMm - format.width / format.height) < 0.001);
    assert.deepEqual(next.elements, original.elements);
    assert.equal(Math.max(next.widthMm, next.heightMm), 100);
  }
  assert.equal(original.heightMm, 60);
});
