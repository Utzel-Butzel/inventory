import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  bookingPolicySchema,
  displayOptionsSchema,
  displayInputSchema,
  expandBookingOccurrences,
  assertBookingPolicy,
} from "../lib/booking-platform-contract.ts";
import {
  signBookingToken,
  verifyBookingToken,
  bookingTokenId,
} from "../lib/booking-tokens.ts";
import {
  parseCalendarFeed,
  parseGoogleEvent,
  parseMicrosoftEvent,
  readRemoteEvents,
  readNativeRemoteBooking,
  writeRemoteBooking,
  fetchCalendarFeed,
  calendarOAuthUrl,
} from "../lib/booking-calendar-provider.ts";
import { loadBookingDisplay } from "../integrations/paperlesspaper/lib/bookings.js";

test("daily and weekly series preserve wall clock time across DST, with exact elapsed duration", () => {
  const dates = expandBookingOccurrences({
    startsAt: "2027-03-27T09:00:00+01:00",
    endsAt: "2027-03-27T10:00:00+01:00",
    recurrence: { frequency: "daily", count: 3, timeZone: "Europe/Berlin" },
  });
  assert.deepEqual(
    dates.map((d) => d.startsAt.toISOString()),
    [
      "2027-03-27T08:00:00.000Z",
      "2027-03-28T07:00:00.000Z",
      "2027-03-29T07:00:00.000Z",
    ],
  );
  assert.ok(dates.every((d) => d.endsAt - d.startsAt === 3600000));
  const policy = bookingPolicySchema.parse({
    maxAdvanceDays: 2,
    maxDurationMinutes: 30,
  });
  const now = new Date("2027-01-01T00:00:00Z");
  assert.throws(
    () =>
      assertBookingPolicy(
        policy,
        new Date("2027-01-04T00:00:00Z"),
        new Date("2027-01-04T00:30:00Z"),
        now,
      ),
    /booking-policy/,
  );
  assert.throws(
    () =>
      assertBookingPolicy(
        policy,
        new Date("2027-01-01T01:00:00Z"),
        new Date("2027-01-01T02:00:00Z"),
        now,
      ),
    /booking-policy/,
  );
  assert.equal(
    displayInputSchema.safeParse({
      name: "Bad",
      resourceIds: [randomUUID(), randomUUID()],
      options: { layout: "single" },
    }).success,
    false,
  );
});
test("public capabilities are purpose-bound, daily in the configured zone and revocable", () => {
  const display = {
    id: randomUUID(),
    secret: "test-secret",
    options: displayOptionsSchema.parse({
      rotateDaily: true,
      timeZone: "Europe/Berlin",
    }),
  };
  const before = new Date("2026-11-24T22:59:59Z"),
    after = new Date("2026-11-24T23:00:00Z");
  const guest = signBookingToken(display, "guest", before),
    kiosk = signBookingToken(display, "display", before);
  assert.equal(bookingTokenId(guest), display.id);
  assert.equal(verifyBookingToken(guest, display, "guest", before), true);
  assert.equal(verifyBookingToken(guest, display, "guest", after), false);
  assert.equal(verifyBookingToken(kiosk, display, "guest", before), false);
  assert.equal(verifyBookingToken(kiosk, display, "display", after), true);
  assert.equal(
    verifyBookingToken(
      guest,
      { ...display, secret: "revoked" },
      "guest",
      before,
    ),
    false,
  );
  assert.equal(bookingTokenId("bad"), null);
});
test("iCalendar expands recurring overrides and exclusions with DST and ignores free events", async () => {
  const text = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "UID:weekly",
    "DTSTAMP:20260301T120000Z",
    "DTSTART;TZID=Europe/Berlin:20270327T090000",
    "DTEND;TZID=Europe/Berlin:20270327T100000",
    "RRULE:FREQ=DAILY;COUNT=3",
    "EXDATE;TZID=Europe/Berlin:20270329T090000",
    "SUMMARY:Planning",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "UID:free",
    "DTSTAMP:20260301T120000Z",
    "DTSTART:20270327T120000Z",
    "DTEND:20270327T130000Z",
    "TRANSP:TRANSPARENT",
    "SUMMARY:Free",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const events = await parseCalendarFeed(
    text,
    new Date("2027-03-26"),
    new Date("2027-03-31"),
  );
  assert.deepEqual(
    events.map((e) => e.startsAt.toISOString()),
    ["2027-03-27T08:00:00.000Z", "2027-03-28T07:00:00.000Z"],
  );
  await assert.rejects(fetchCalendarFeed("https://127.0.0.1/private"));
});
test("external private meetings hide identifying data and all-day Google events respect local midnight", () => {
  const event = parseGoogleEvent(
    {
      id: "a",
      summary: "Secret",
      visibility: "private",
      start: { date: "2027-03-28" },
      end: { date: "2027-03-29" },
      organizer: { email: "private@example.com" },
    },
    "Europe/Berlin",
  );
  assert.equal(event.title, "Belegt / Occupied");
  assert.equal(event.organizer, "");
  assert.equal(event.endsAt - event.startsAt, 23 * 3600000);
  assert.equal(
    parseGoogleEvent({ id: "deleted", status: "cancelled" }, "UTC"),
    null,
  );
  assert.equal(
    parseMicrosoftEvent({
      id: "a",
      subject: "Secret",
      sensitivity: "private",
      start: { dateTime: "2027-01-01T09:00:00", timeZone: "UTC" },
      end: { dateTime: "2027-01-01T10:00:00", timeZone: "UTC" },
    }).title,
    "Belegt / Occupied",
  );
});
test("provider transport follows bounded pagination and refuses credential redirects", async (t) => {
  const previous = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previous;
  });
  let calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json({
      value: [],
      "@odata.nextLink": "https://evil.example/collect",
    });
  };
  await assert.rejects(
    readRemoteEvents(
      "microsoft",
      { accessToken: "secret" },
      { remoteId: "room", mode: "direct", timeZone: "UTC" },
      new Date(),
      new Date(Date.now() + 3600000),
    ),
    /calendar-invalid-pagination/,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.redirect, "error");
});
test("calendar writes recover a lost create response, use deterministic IDs and update absolute ends", async (t) => {
  const previous = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = previous;
  });
  let calls = [];
  const booking = {
    id: randomUUID(),
    title: "Test",
    startsAt: new Date("2027-01-01T09:00:00Z"),
    endsAt: new Date("2027-01-01T10:00:00Z"),
    remoteId: null,
    pendingAction: "create",
    pendingEndsAt: null,
  };
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), ...init });
    return Response.json({
      id: booking.id.replaceAll("-", ""),
      iCalUID: "uid",
    });
  };
  const result = await writeRemoteBooking(
    "google",
    { accessToken: "test" },
    { remoteId: "room@example.com", mode: "direct" },
    booking,
  );
  assert.equal(result.uid, "uid");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  calls = [];
  await writeRemoteBooking(
    "google",
    { accessToken: "test" },
    { remoteId: "room@example.com", mode: "direct" },
    { ...booking, remoteId: result.id, pendingAction: "extend" },
  );
  assert.equal(calls[0].method, "PATCH");
  assert.equal(
    JSON.parse(calls[0].body).end.dateTime,
    booking.endsAt.toISOString(),
  );
});
test("OAuth asks for offline access and PKCE without putting the client secret in the browser", () => {
  const before = { ...process.env };
  Object.assign(process.env, {
    BOOKING_GOOGLE_CLIENT_ID: "id",
    BOOKING_GOOGLE_CLIENT_SECRET: "never-in-browser",
    BOOKING_ENCRYPTION_KEY: "a".repeat(64),
    BOOKING_BASE_URL: "https://inventory.example",
  });
  try {
    const url = new URL(
      calendarOAuthUrl(
        "google",
        "https://inventory.example/callback",
        "state",
        "challenge",
        true,
      ),
    );
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(url.searchParams.get("access_type"), "offline");
    assert.ok(
      url.searchParams
        .get("scope")
        .includes("admin.directory.resource.calendar.readonly"),
    );
    assert.ok(!url.toString().includes("never-in-browser"));
  } finally {
    for (const key of [
      "BOOKING_GOOGLE_CLIENT_ID",
      "BOOKING_GOOGLE_CLIENT_SECRET",
      "BOOKING_ENCRYPTION_KEY",
      "BOOKING_BASE_URL",
    ]) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  }
});
test("paperlesspaper group adapter keeps mixed occupancy, shared QR and server display options", async () => {
  const sample = await loadBookingDisplay({
    sampleData: true,
    resourceId: "demo-display-grid",
  });
  assert.equal(sample.kind, "room-collection");
  assert.equal(sample.rooms.length, 2);
  assert.ok(sample.rooms[0].current);
  assert.equal(sample.rooms[1].current, null);
  assert.ok(sample.qrMatrix.length >= 21);
  const now = new Date(),
    id = randomUUID();
  let url;
  const payload = {
    name: "Rooms",
    options: displayOptionsSchema.parse({ layout: "single", showQr: false }),
    rooms: [{ resourceId: id, name: "Room", enabled: true }],
    bookings: [],
    generatedAt: now.toISOString(),
    range: {
      from: now.toISOString(),
      to: new Date(+now + 86400000).toISOString(),
    },
    publicBooking: true,
    guestUrl: "https://inventory.example/booking/private",
  };
  const data = await loadBookingDisplay(
    {
      baseUrl: "https://inventory.example",
      apiKey: "read-key",
      resourceId: randomUUID(),
    },
    async (input) => {
      url = input;
      return payload;
    },
  );
  assert.equal(data.kind, "room-booking");
  assert.equal(data.qrMatrix, null);
  assert.equal(data.bookingUrl, null);
  assert.ok(url.includes("/bookings/displays/"));
});

test("deleted Google events (410) reconcile as absent without releasing on transport failure",async t=>{
  const previous=globalThis.fetch;t.after(()=>{globalThis.fetch=previous;});
  globalThis.fetch=async()=>new Response(null,{status:410});
  assert.equal(await readNativeRemoteBooking("google",{accessToken:"test"},{remoteId:"room",mode:"direct",timeZone:"UTC"},"deleted"),null);
  globalThis.fetch=async()=>new Response(null,{status:503});
  await assert.rejects(readNativeRemoteBooking("google",{accessToken:"test"},{remoteId:"room",mode:"direct",timeZone:"UTC"},"temporarily-offline"));
});
