import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  createBookingSchema,
  bookingRangeSchema,
  bookingStatus,
} from "../lib/room-booking-contract.ts";
import {
  loadBookingData,
  parseBookingSchedule,
  fetchBookings,
} from "../integrations/paperlesspaper/lib/bookings.js";
import options from "../integrations/paperlesspaper/api/options.js";
import jsQR from "jsqr";

const room = "00000000-0000-4000-8000-000000000001";
const now = new Date();
const date = (minutes) =>
  new Date(now.getTime() + minutes * 60000).toISOString();
const booking = (overrides = {}) => ({
  id: randomUUID(),
  resourceId: room,
  title: "Planning",
  status: "confirmed",
  startsAt: date(-15),
  endsAt: date(30),
  ...overrides,
});
const schedule = (overrides = {}) => ({
  rooms: [{ resourceId: room, name: "Studio", enabled: true }],
  bookings: [booking()],
  generatedAt: now.toISOString(),
  organizationSlug: "workshop",
  range: { from: date(0), to: date(1440) },
  ...overrides,
});

test("booking input requires explicit timezone, positive bounded duration and bounded schedule range", () => {
  const input = {
    id: randomUUID(),
    resourceId: room,
    title: "Meeting",
    startsAt: date(30),
    endsAt: date(60),
  };
  assert.equal(createBookingSchema.safeParse(input).success, true);
  for (const patch of [
    { title: " " },
    { endsAt: input.startsAt },
    { endsAt: date(1471) },
    { startsAt: "2026-11-24T13:00:00" },
    { extra: true },
  ])
    assert.equal(
      createBookingSchema.safeParse({ ...input, ...patch }).success,
      false,
    );
  assert.equal(
    bookingRangeSchema.safeParse({ from: date(0), to: date(32 * 1440) })
      .success,
    false,
  );
});
test("status uses half-open intervals and ignores cancelled, ended and other-room bookings", () => {
  const ending = booking({ endsAt: date(0), startsAt: date(-30) });
  const starting = booking({ startsAt: date(0) });
  const next = booking({ startsAt: date(30), endsAt: date(60) });
  const data = [
    ending,
    next,
    starting,
    booking({ status: "cancelled" }),
    booking({ status: "ended" }),
    booking({ resourceId: randomUUID() }),
  ];
  assert.equal(bookingStatus(data, room, now).current.id, starting.id);
  assert.equal(bookingStatus(data, room, now).next.id, next.id);
});
test("display authenticates only to the API, preserves deployment subpath and encodes a credential-free tenant QR", async () => {
  const result = await loadBookingData(
    {
      baseUrl: "https://example.com/inventory/api/v1",
      apiKey: "inv_secret",
      view: "room-booking",
      resourceId: room,
    },
    async (url, options) => {
      assert.equal(url, "https://example.com/inventory/api/v1/bookings");
      assert.equal(options.headers.Authorization, "Bearer inv_secret");
      assert.equal(options.maxBytes, 2097152);
      return schedule();
    },
  );
  assert.equal(result.current.title, "Planning");
  assert.equal(
    result.bookingUrl,
    `https://example.com/inventory/workshop/bookings?room=${room}`,
  );
  assert.doesNotMatch(JSON.stringify(result), /inv_secret/);
  const scale = 5,
    size = (result.qrMatrix.length + 8) * scale;
  const pixels = new Uint8ClampedArray(size * size * 4).fill(255);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      if (
        result.qrMatrix[Math.floor(y / scale) - 4]?.[Math.floor(x / scale) - 4]
      )
        pixels.fill(0, (y * size + x) * 4, (y * size + x) * 4 + 3);
    }
  assert.equal(jsQR(pixels, size, size)?.data, result.bookingUrl);
});
test("malformed, incomplete, stale and deleted room data never produces a free status", async () => {
  for (const data of [
    {},
    schedule({ rooms: [] }),
    schedule({ bookings: [{}] }),
    schedule({ bookings: [booking({ endsAt: date(-40) })] }),
    schedule({ range: { from: date(10), to: date(1440) } }),
    schedule({ organizationSlug: "../other" }),
  ])
    assert.throws(() => parseBookingSchedule(data));
  await assert.rejects(
    loadBookingData(
      { baseUrl: "https://example.com", apiKey: "key", resourceId: room },
      async () => schedule({ rooms: [], bookings: [] }),
    ),
    /Select/,
  );
  await assert.rejects(
    loadBookingData(
      { baseUrl: "https://example.com", apiKey: "key", resourceId: room },
      async () =>
        schedule({
          generatedAt: date(-10),
          range: { from: date(-20), to: date(100) },
        }),
    ),
    /stale/,
  );
  await assert.rejects(
    fetchBookings(
      { baseUrl: "https://example.com", apiKey: "key" },
      async () => {
        throw Error("inv_secret upstream details");
      },
    ),
    (error) => !error.message.includes("inv_secret"),
  );
});
test("explicit demo mode offers busy and free rooms and options without credentials", async () => {
  for (const id of [room, "00000000-0000-4000-8000-000000000002"]) {
    const data = await loadBookingData(
      { sampleData: true, resourceId: id },
      () => assert.fail("Unexpected network"),
    );
    assert.equal(data.sample, true);
    assert.equal(Boolean(data.current), id === room);
  }
  const data = await options({
    query: { sampleData: true, view: "room-booking" },
    request: { method: "POST" },
  });
  assert.equal(data.items.length, 2);
});
