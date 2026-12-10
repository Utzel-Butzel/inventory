import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import {
  expandBookingOccurrences,
  moveSeriesOccurrence,
} from "../lib/booking-platform-contract.ts";
import {
  readRemoteEvents,
  writeRemoteBooking,
} from "../lib/booking-calendar-provider.ts";

test("monthly dates clamp without drifting, weekday ordinals and series moves preserve local time", () => {
  const dates = expandBookingOccurrences({
    startsAt: "2027-01-31T09:00:00+01:00",
    endsAt: "2027-01-31T10:00:00+01:00",
    recurrence: { frequency: "monthly", count: 3, timeZone: "Europe/Berlin" },
  });
  assert.deepEqual(
    dates.map((v) => v.startsAt.toISOString()),
    [
      "2027-01-31T08:00:00.000Z",
      "2027-02-28T08:00:00.000Z",
      "2027-03-31T07:00:00.000Z",
    ],
  );
  const weekdays = expandBookingOccurrences({
    startsAt: "2027-01-25T09:00:00+01:00",
    endsAt: "2027-01-25T10:00:00+01:00",
    recurrence: {
      frequency: "monthly",
      monthlyMode: "weekday",
      count: 3,
      timeZone: "Europe/Berlin",
    },
  });
  assert.deepEqual(
    weekdays.map((v) => v.startsAt.toISOString()),
    [
      "2027-01-25T08:00:00.000Z",
      "2027-02-22T08:00:00.000Z",
      "2027-03-22T08:00:00.000Z",
    ],
  );
  assert.equal(
    moveSeriesOccurrence(
      "2027-03-29T07:00:00Z",
      "2027-03-22T08:00:00Z",
      "2027-03-23T09:00:00Z",
      "Europe/Berlin",
    ),
    "2027-03-30T08:00:00Z",
  );
});

test("Google room availability reads the resource calendar; edit invitations include participants and resource once", async () => {
  const previous = globalThis.fetch;
  const urls = [];
  let body;
  globalThis.fetch = async (url, init) => {
    urls.push(String(url));
    if (init?.method === "PATCH") {
      body = JSON.parse(init.body);
      return Response.json({
        id: "event",
        attendees: [{ email: "room@example.com", responseStatus: "accepted" }],
      });
    }
    return Response.json({ items: [] });
  };
  try {
    const credentials = { accessToken: "test" };
    const calendar = {
      mode: "room",
      remoteId: "room@example.com",
      timeZone: "Europe/Berlin",
    };
    await readRemoteEvents(
      "google",
      credentials,
      calendar,
      new Date(),
      new Date(Date.now() + 86400000),
    );
    assert.match(urls[0], /calendars\/room%40example.com\/events/);
    assert.doesNotMatch(urls[0], /primary/);
    await writeRemoteBooking("google", credentials, calendar, {
      id: randomUUID(),
      remoteId: "event",
      pendingAction: "edit",
      title: "Review",
      startsAt: new Date(),
      endsAt: new Date(Date.now() + 3600000),
      attendeeEmails: ["alex@example.com", "room@example.com"],
    });
    assert.match(urls[1], /calendars\/primary\/events\/event/);
    assert.deepEqual(body.attendees, [
      { email: "alex@example.com" },
      { email: "room@example.com", resource: true },
    ]);
  } finally {
    globalThis.fetch = previous;
  }
});

test(
  "booking workflows apply migrations, edit atomically, deliver mail, validate push and isolate capabilities",
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const admin = postgres(process.env.TEST_DATABASE_URL, {
        max: 1,
        onnotice: () => {},
      }),
      schema = `workflow_test_${randomUUID().replaceAll("-", "")}`;
    await admin.unsafe(`CREATE SCHEMA ${schema}`);
    const sql = postgres(process.env.TEST_DATABASE_URL, {
      max: 10,
      connection: { search_path: schema },
      onnotice: () => {},
    });
    globalThis.inventorySql = sql;
    const previousEnv = {
      SMTP_HOST: process.env.SMTP_HOST,
      NOTIFICATION_EMAIL_FROM: process.env.NOTIFICATION_EMAIL_FROM,
      BOOKING_ENCRYPTION_KEY: process.env.BOOKING_ENCRYPTION_KEY,
      BOOKING_BASE_URL: process.env.BOOKING_BASE_URL,
    };
    Object.assign(process.env, {
      SMTP_HOST: "test.invalid",
      NOTIFICATION_EMAIL_FROM: "Inventory <booking@example.com>",
      BOOKING_ENCRYPTION_KEY: "b".repeat(64),
      BOOKING_BASE_URL: "https://inventory.example.com",
    });
    t.after(async () => {
      await sql.end();
      await admin.unsafe(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
      delete globalThis.inventorySql;
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    await sql`CREATE TABLE organizations(id uuid PRIMARY KEY,slug text DEFAULT 'inventory',is_read_only boolean NOT NULL DEFAULT false)`;
    await sql`CREATE TABLE resources(id uuid PRIMARY KEY,organization_id uuid NOT NULL,name text NOT NULL,location text,status text NOT NULL DEFAULT 'available',UNIQUE(organization_id,id))`;
    for (const migration of [
      "0084_room_bookings",
      "0085_booking_platform",
      "0086_booking_workflows",
      "0087_booking_management",
        "0088_booking_workplace",
    ])
      await sql.unsafe(
        await readFile(
          new URL(`../db/migrations/${migration}.sql`, import.meta.url),
          "utf8",
        ),
      );
    const { setBookableResource, createRoomBooking, updateRoomBooking } =
      await import("../lib/room-bookings.ts");
    const { deliverBookingMail, bookingInvitation } = await import(
      "../lib/booking-mail.ts"
    );
    const org = randomUUID(),
      other = randomUUID(),
      room = randomUUID();
    await sql`INSERT INTO organizations(id) VALUES(${org}),(${other})`;
    await sql`INSERT INTO resources(id,organization_id,name) VALUES(${room},${org},'Studio')`;
    await setBookableResource(org, room, true);
    const date = (minutes) =>
      new Date(Date.now() + minutes * 60000).toISOString();
    const create = async (extra = {}) =>
      (
        await createRoomBooking(
          org,
          {
            id: randomUUID(),
            resourceId: room,
            title: "Planning",
            startsAt: date(120),
            endsAt: date(150),
            ...extra,
          },
          "user:a",
          "Alex",
        )
      ).booking;
    const edit = (booking, extra = {}) => ({
      action: "edit",
      scope: "single",
      commandId: randomUUID(),
      expectedUpdatedAt: booking.updatedAt,
      title: booking.title,
      startsAt: booking.startsAt,
      endsAt: booking.endsAt,
      attendeeCount: 1,
      attendeeEmails: [],
      reminderMinutes: null,
      ...extra,
    });
    await t.test(
      "edit conflict rollback, optimistic locking, replay and remaining series scope",
      async () => {
        const result = await createRoomBooking(
          org,
          {
            id: randomUUID(),
            resourceId: room,
            title: "Series",
            startsAt: date(1440),
            endsAt: date(1470),
            recurrence: {
              frequency: "daily",
              count: 3,
              timeZone: "Europe/Berlin",
            },
          },
          "user:a",
          "Alex",
        );
        const [first, second, third] = result.bookings;
        const action = edit(second, {
          scope: "series",
          title: "Updated",
          startsAt: new Date(
            Date.parse(second.startsAt) + 3600000,
          ).toISOString(),
          endsAt: new Date(Date.parse(second.endsAt) + 3600000).toISOString(),
        });
        const updated = await updateRoomBooking(org, room, second.id, action);
        assert.equal(updated.title, "Updated");
        assert.deepEqual(
          await updateRoomBooking(org, room, second.id, action),
          updated,
        );
        const rows =
          await sql`SELECT * FROM room_bookings WHERE series_id=${first.seriesId} ORDER BY starts_at`;
        assert.equal(rows[0].title, "Series");
        assert.equal(rows[1].title, "Updated");
        assert.equal(
          new Date(rows[2].starts_at).getTime(),
          Date.parse(third.startsAt) + 3600000,
        );
        await assert.rejects(
          updateRoomBooking(org, room, second.id, {
            ...action,
            commandId: randomUUID(),
          }),
          /booking-changed/,
        );
        await assert.rejects(
          updateRoomBooking(other, room, second.id, action),
          /idempotency-conflict/,
        );
        const blocker = await create({
          startsAt: new Date(
            Date.parse(third.startsAt) + 7200000,
          ).toISOString(),
          endsAt: new Date(Date.parse(third.endsAt) + 7200000).toISOString(),
        });
        await assert.rejects(
          updateRoomBooking(
            org,
            room,
            second.id,
            edit(updated, {
              scope: "series",
              title: "Must rollback",
              startsAt: new Date(
                Date.parse(second.startsAt) + 7200000,
              ).toISOString(),
              endsAt: new Date(
                Date.parse(second.endsAt) + 7200000,
              ).toISOString(),
            }),
          ),
          /booking-conflict/,
        );
        assert.equal(
          (await sql`SELECT title FROM room_bookings WHERE id=${second.id}`)[0]
            .title,
          "Updated",
        );
        assert.ok(blocker);
      },
    );
    await t.test(
      "transactional invitations, changed attendees, reminders, cancellation and retries",
      async () => {
        const booking = await create({
          attendeeEmails: ["alex@example.com"],
          reminderMinutes: 15,
        });
        assert.equal(
          (
            await sql`SELECT * FROM booking_mail_jobs WHERE booking_id=${booking.id}`
          ).length,
          2,
        );
        const sent = [];
        await deliverBookingMail(org, async (message) => sent.push(message));
        assert.equal(sent.length, 1);
        assert.equal(sent[0].to, "alex@example.com");
        assert.match(sent[0].icalEvent.content, /METHOD:REQUEST/);
        const changed = await updateRoomBooking(
          org,
          room,
          booking.id,
          edit(booking, {
            title: "Changed",
            attendeeEmails: ["sam@example.com"],
            reminderMinutes: 15,
          }),
        );
        await deliverBookingMail(org, async (message) => {
          sent.push(message);
        });
        assert.equal(sent.length, 3);
        assert.ok(
          sent.some(
            (m) =>
              m.to === "alex@example.com" && m.icalEvent.method === "CANCEL",
          ),
        );
        assert.ok(
          sent.some(
            (m) =>
              m.to === "sam@example.com" && m.icalEvent.method === "REQUEST",
          ),
        );
        await sql`UPDATE booking_mail_jobs SET due_at=now() WHERE booking_id=${booking.id} AND kind='reminder'`;
        await deliverBookingMail(org, async (message) => {
          sent.push(message);
        });
        assert.equal(sent.length, 4);
        assert.equal(sent[3].to, "sam@example.com");
        assert.equal(sent[3].icalEvent, undefined);
        await updateRoomBooking(org, room, booking.id, { action: "cancel" });
        await deliverBookingMail(org, async () => {
          throw new Error("simulated outage");
        });
        const [retry] =
          await sql`SELECT * FROM booking_mail_jobs WHERE booking_id=${booking.id} AND completed_at IS NULL`;
        assert.equal(retry.attempts, 1);
        await sql`UPDATE booking_mail_jobs SET due_at=now() WHERE id=${retry.id}`;
        await deliverBookingMail(org, async (message) => sent.push(message));
        assert.equal(sent.at(-1).icalEvent.method, "CANCEL");
        const ics = bookingInvitation(
          {
            id: booking.id,
            title: "ä".repeat(100) + "\nATTENDEE:bad",
            startsAt: booking.startsAt,
            endsAt: booking.endsAt,
            room: "A; B",
            organizer: "Alex",
            revision: 3,
          },
          "sam@example.com",
          "booking@example.com",
        );
        assert.ok(
          ics.split("\r\n").every((line) => Buffer.byteLength(line) <= 74),
        );
        assert.ok(!ics.includes("\r\nATTENDEE:bad"));
        assert.match(ics, /SEQUENCE:3/);
        assert.equal(changed.title, "Changed");
      },
    );
    await t.test(
      "single-use paper pairing, encrypted credentials, content delivery, scoped callbacks and redaction",
      async () => {
        const { saveBookingDisplay, listBookingDisplays, displaySchedule } =
          await import("../lib/booking-displays.ts");
        const {
          createPaperPairing,
          connectPaper,
          pushBookingPapers,
          receivePaperStatus,
        } = await import("../lib/booking-paperless-push.ts");
        const { id } = await saveBookingDisplay(org, {
          name: "Hall",
          resourceIds: [room],
          options: { layout: "single" },
        });
        await assert.rejects(
          createPaperPairing(other, id),
          /display-not-found/,
        );
        const pairing = await createPaperPairing(org, id);
        const previous = globalThis.fetch;
        let pushes = 0;
        globalThis.fetch = async (url, init) => {
          if (String(url).endsWith("/exchange"))
            return Response.json({
              connectionId: "connection",
              paperId: "paper",
              name: "Display",
              token: "private-access",
              callbackToken: "private-callback",
            });
          if (String(url).endsWith("/content")) {
            pushes++;
            assert.equal(init.headers.Authorization, "Bearer private-access");
            return Response.json({ requestId: "request", state: "available" });
          }
          throw new Error(`Unexpected URL ${url}`);
        };
        try {
          const connected = await connectPaper(pairing.pairCode, "grant");
          assert.deepEqual(connected, {
            connectionId: "connection",
            name: "Display",
            displayId: id,
          });
          await assert.rejects(
            connectPaper(pairing.pairCode, "grant"),
            /pairing-expired/,
          );
          const [stored] = await sql`SELECT * FROM booking_paper_connections`;
          assert.ok(!stored.encrypted_credentials.includes("private-access"));
          await pushBookingPapers(org);
          await pushBookingPapers(org);
          assert.equal(pushes, 1);
          const event = {
            eventId: "one",
            connectionId: "connection",
            paperId: "paper",
            requestId: "request",
            messageId: stored.last_message_id ?? "test",
            state: "synced",
            deviceId: "frame-1",
            occurredAt: new Date().toISOString(),
          };
          await assert.rejects(receivePaperStatus(event, "wrong"), /forbidden/);
          await receivePaperStatus(event, "private-callback");
          await receivePaperStatus(event, "private-callback");
          await receivePaperStatus(
            { ...event, eventId: "two", state: "prepared" },
            "private-callback",
          );
          assert.equal(
            (await sql`SELECT last_state FROM booking_paper_connections`)[0]
              .last_state,
            "synced",
          );
          assert.equal(
            (await sql`SELECT * FROM booking_paper_events`).length,
            2,
          );
          const [display] = await listBookingDisplays(org);
          const data = await displaySchedule(
            new URL(display.displayUrl).pathname.split("/").at(-1),
            "display",
          );
          assert.ok(data.bookings.every((b) => b.attendeeEmails === undefined));
        } finally {
          globalThis.fetch = previous;
        }
      },
    );
    await t.test(
      "Google watch authenticates callbacks and invalidates sync; live events publish committed changes only",
      async () => {
        const { encryptCalendarCredentials } = await import(
          "../lib/booking-calendar-sync.ts"
        );
        const { renewBookingCalendarWatch, receiveCalendarHook } = await import(
          "../lib/booking-calendar-push.ts"
        );
        const { db } = await import("../lib/db.ts");
        const { bookingCalendars } = await import("../db/booking-schema.ts");
        const connection = randomUUID(),
          calendar = randomUUID(),
          externalRoom = randomUUID();
        await sql`INSERT INTO resources(id,organization_id,name) VALUES(${externalRoom},${org},'Remote')`;
        await setBookableResource(org, externalRoom, true);
        await sql`INSERT INTO booking_connections(id,organization_id,name,provider,encrypted_credentials) VALUES(${connection},${org},'Test','google',${encryptCalendarCredentials(
          { accessToken: "test", expiresAt: Date.now() + 3600000 },
        )})`;
        await sql`INSERT INTO booking_calendars(id,organization_id,connection_id,resource_id,remote_id,mode,last_synced_at) VALUES(${calendar},${org},${connection},${externalRoom},'room@example.com','room',now())`;
        const [mapping] = await db.select().from(bookingCalendars);
        const previous = globalThis.fetch;
        globalThis.fetch = async (url, init) => {
          assert.match(String(url), /room%40example.com\/events\/watch/);
          const body = JSON.parse(init.body);
          return Response.json({
            id: body.id,
            resourceId: "resource",
            expiration: body.expiration,
          });
        };
        try {
          await renewBookingCalendarWatch(org, mapping);
        } finally {
          globalThis.fetch = previous;
        }
        const [watch] = await sql`SELECT * FROM booking_calendar_watches`;
        assert.equal(
          await receiveCalendarHook(
            watch.id,
            new Request("https://inventory.example.com", { method: "POST" }),
          ),
          false,
        );
        assert.equal(
          await receiveCalendarHook(
            watch.id,
            new Request("https://inventory.example.com", {
              method: "POST",
              headers: {
                "x-goog-channel-id": watch.id,
                "x-goog-channel-token": watch.secret,
                "x-goog-resource-id": "resource",
              },
            }),
          ),
          true,
        );
        assert.equal(
          (await sql`SELECT last_synced_at FROM booking_calendars`)[0]
            .last_synced_at,
          null,
        );
        const { subscribeBookingEvents, bookingEventStream } = await import(
          "../lib/booking-events.ts"
        );
        let resolve;
        const notified = new Promise((r) => {
          resolve = r;
        });
        const stop = await subscribeBookingEvents((changed) => {
          if (changed === org) resolve();
        });
        await sql`UPDATE bookable_resources SET features='Changed' WHERE resource_id=${room}`;
        await Promise.race([
          notified,
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error("No live notification")), 2000),
          ),
        ]);
        stop();
        const abort = new AbortController();
        const stream = await bookingEventStream(
          new Request("https://inventory.example.com", {
            signal: abort.signal,
          }),
          org,
          async () => true,
        );
        const reader = stream.body.getReader();
        assert.match(
          new TextDecoder().decode((await reader.read()).value),
          /event: changed/,
        );
        abort.abort();
        await reader.cancel();
      },
    );
    await t.test(
      "external edits reserve old and new times through an outage and commit after provider acknowledgement",
      async () => {
        const {
          encryptCalendarCredentials,
          deliverBookingChanges,
          syncBookingCalendar,
        } = await import("../lib/booking-calendar-sync.ts");
        const externalRoom = randomUUID(),
          connection = randomUUID(),
          calendar = randomUUID();
        await sql`INSERT INTO resources(id,organization_id,name) VALUES(${externalRoom},${org},'Editable calendar')`;
        await setBookableResource(org, externalRoom, true);
        await sql`INSERT INTO booking_connections(id,organization_id,name,provider,encrypted_credentials) VALUES(${connection},${org},'Test','google',${encryptCalendarCredentials(
          { accessToken: "test", expiresAt: Date.now() + 3600000 },
        )})`;
        await sql`INSERT INTO booking_calendars(id,organization_id,connection_id,resource_id,remote_id,mode) VALUES(${calendar},${org},${connection},${externalRoom},'edit@example.com','direct')`;
        const previous = globalThis.fetch;
        const events = new Map();
        let failEdit = false;
        globalThis.fetch = async (url, init) => {
          const u = new URL(url),
            id = u.pathname.split("/").at(-1);
          if (init?.method === "POST") {
            const body = JSON.parse(init.body);
            events.set(body.id, {
              ...body,
              organizer: { displayName: "Alex" },
            });
            return Response.json(events.get(body.id));
          }
          if (init?.method === "PATCH") {
            if (failEdit) throw new Error("Simulated network outage");
            const value = { ...events.get(id), ...JSON.parse(init.body) };
            events.set(id, value);
            return Response.json(value);
          }
          if (id === "events")
            return Response.json({ items: [...events.values()] });
          return events.has(id)
            ? Response.json(events.get(id))
            : new Response("", { status: 404 });
        };
        try {
          await syncBookingCalendar(
            org,
            calendar,
            new Date(),
            new Date(date(1440)),
            true,
          );
          const created = (
            await createRoomBooking(
              org,
              {
                id: randomUUID(),
                resourceId: externalRoom,
                title: "Before",
                startsAt: date(240),
                endsAt: date(270),
              },
              "user:a",
              "Alex",
            )
          ).booking;
          await deliverBookingChanges(org, externalRoom);
          // Reconcile once, then ensure an unchanged poll does not invalidate an open editor.
          await syncBookingCalendar(
            org,
            calendar,
            new Date(),
            new Date(date(1440)),
            true,
          );
          const { bookingDto } = await import("../lib/room-bookings.ts");
          const { db } = await import("../lib/db.ts");
          const { roomBookings } = await import("../db/schema.ts");
          const { eq } = await import("drizzle-orm");
          const [row] = await db
            .select()
            .from(roomBookings)
            .where(eq(roomBookings.id, created.id));
          const booking = bookingDto(row);
          await syncBookingCalendar(
            org,
            calendar,
            new Date(),
            new Date(date(1440)),
            true,
          );
          assert.equal(
            new Date(
              (
                await sql`SELECT updated_at FROM room_bookings WHERE id=${created.id}`
              )[0].updated_at,
            ).toISOString(),
            row.updatedAt.toISOString(),
          );
          const targetStart = date(300),
            targetEnd = date(330);
          const pending = await updateRoomBooking(
            org,
            externalRoom,
            created.id,
            edit(booking, {
              title: "After",
              startsAt: targetStart,
              endsAt: targetEnd,
            }),
          );
          assert.equal(pending.pendingAction, "edit");
          assert.equal(pending.startsAt, booking.startsAt);
          assert.equal(pending.endsAt, targetEnd);
          failEdit = true;
          await deliverBookingChanges(org, externalRoom);
          assert.equal(
            (
              await sql`SELECT pending_action FROM room_bookings WHERE id=${created.id}`
            )[0].pending_action,
            "edit",
          );
          await assert.rejects(
            createRoomBooking(
              org,
              {
                id: randomUUID(),
                resourceId: externalRoom,
                title: "Conflict",
                startsAt: targetStart,
                endsAt: targetEnd,
              },
              "user:a",
              "Alex",
            ),
            /booking-conflict/,
          );
          failEdit = false;
          await sql`UPDATE room_bookings SET sync_after=now() WHERE id=${created.id}`;
          await deliverBookingChanges(org, externalRoom);
          const [saved] =
            await sql`SELECT * FROM room_bookings WHERE id=${created.id}`;
          assert.equal(saved.pending_action, null);
          assert.equal(saved.title, "After");
          assert.equal(new Date(saved.starts_at).toISOString(), targetStart);
        } finally {
          globalThis.fetch = previous;
        }
      },
    );
  },
);

test("monthly series moves recalculate from the edited date without month-end drift", () => {
  const rule = { frequency: "monthly", count: 4, timeZone: "Europe/Berlin" };
  assert.equal(
    moveSeriesOccurrence(
      "2027-02-28T08:00:00Z",
      "2027-01-31T08:00:00Z",
      "2027-01-30T08:00:00Z",
      "Europe/Berlin",
      rule,
    ),
    "2027-02-28T08:00:00.000Z",
  );
  assert.equal(
    moveSeriesOccurrence(
      "2027-03-31T07:00:00Z",
      "2027-01-31T08:00:00Z",
      "2027-01-30T08:00:00Z",
      "Europe/Berlin",
      rule,
    ),
    "2027-03-30T07:00:00.000Z",
  );
});
