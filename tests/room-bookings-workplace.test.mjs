import test from "node:test";
import assert from "node:assert/strict";
import {
  bookingSearchSchema,
  bookingAvailability,
  summarizeBookingUsage,
  bookingCsvCell,
} from "../lib/booking-workplace-contract.ts";
import { resolveBookingPolicy } from "../lib/booking-policies.ts";
test("booking policies merge defaults, organization, building and explicit resource overrides", () => {
  const scopes = [
    { building: "", policy: { maxDurationMinutes: 45, allowGuests: true } },
    { building: "A", policy: { maxDurationMinutes: 30 } },
  ];
  assert.equal(
    resolveBookingPolicy(
      {
        building: "A",
        inheritPolicy: true,
        policy: { maxDurationMinutes: 300 },
      },
      scopes,
    ).maxDurationMinutes,
    30,
  );
  const own = resolveBookingPolicy(
    { building: "A", inheritPolicy: false, policy: { maxDurationMinutes: 60 } },
    scopes,
  );
  assert.equal(own.maxDurationMinutes, 60);
  assert.equal(own.allowGuests, true);
  assert.equal(
    resolveBookingPolicy(
      { building: "B", inheritPolicy: true, policy: {} },
      scopes,
    ).maxDurationMinutes,
    45,
  );
});
test("search uses half-open reservations and rejects reversed or oversized windows", () => {
  const input = bookingSearchSchema.parse({
      from: "2027-01-01T10:00:00Z",
      to: "2027-01-01T11:00:00Z",
    }),
    room = {
      resourceId: "a",
      name: "A",
      location: null,
      enabled: true,
      resourceStatus: "available",
    };
  const booking = {
    resourceId: "a",
    status: "confirmed",
    startsAt: "2027-01-01T09:00:00Z",
    endsAt: input.from,
  };
  assert.equal(
    bookingAvailability(
      room,
      [booking],
      input,
      new Date("2027-01-01T08:00:00Z"),
    ),
    "available",
  );
  assert.equal(
    bookingAvailability(
      room,
      [{ ...booking, endsAt: input.to }],
      input,
      new Date("2027-01-01T08:00:00Z"),
    ),
    "occupied",
  );
  assert.equal(
    bookingSearchSchema.safeParse({ ...input, to: input.from }).success,
    false,
  );
});
test("usage metrics clip and merge intervals and separate no-shows, cancellations and pending work", () => {
  const from = new Date("2027-01-01T10:00:00Z"),
    to = new Date("2027-01-01T12:00:00Z");
  const row = {
    resourceId: "a",
    startsAt: new Date("2027-01-01T09:00:00Z"),
    endsAt: new Date("2027-01-01T11:00:00Z"),
    createdAt: new Date("2026-12-01T10:00:00Z"),
    status: "confirmed",
    pendingAction: null,
    releasedAt: null,
    checkedInAt: new Date("2027-01-01T10:30:00Z"),
  };
  const report = summarizeBookingUsage(
    [
      row,
      {
        ...row,
        startsAt: new Date("2027-01-01T10:45:00Z"),
        endsAt: to,
        checkedInAt: null,
      },
      { ...row, status: "cancelled", releasedAt: new Date() },
      { ...row, status: "cancelled" },
      { ...row, pendingAction: "move" },
    ],
    from,
    to,
  );
  assert.equal(report.reservedMinutes, 120);
  assert.equal(report.confirmedMinutes, 30);
  assert.equal(report.occupancyPercent, 100);
  assert.equal(report.noShows, 1);
  assert.equal(report.cancelled, 1);
  assert.equal(report.pending, 1);
  assert.equal(report.checkedIn, 1);
  const immediate = { ...row, createdAt: row.startsAt };
  assert.equal(summarizeBookingUsage([immediate], from, to).spontaneous, 1);
  assert.equal(
    summarizeBookingUsage([{ ...immediate, source: "provider" }], from, to)
      .spontaneous,
    0,
  );
  assert.equal(bookingCsvCell('=HYPERLINK("bad")'), '"\'=HYPERLINK(""bad"")"');
  assert.equal(bookingCsvCell("A,B"), '"A,B"');
});
