import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import {
  parseGoogleEvent,
  parseMicrosoftEvent,
} from "../lib/booking-calendar-provider.ts";
import { expandBookingOccurrences } from "../lib/booking-platform-contract.ts";

test("provider permissions and participant responses respect privacy", () => {
  const base = {
    id: "event",
    summary: "Review",
    organizer: { self: true },
    start: { dateTime: "2027-01-01T10:00:00Z" },
    end: { dateTime: "2027-01-01T11:00:00Z" },
    attendees: [
      { email: "alex@example.com", responseStatus: "accepted" },
      { email: "sam@example.com", responseStatus: "tentative" },
      { email: "room@example.com", resource: true, responseStatus: "accepted" },
    ],
  };
  const google = parseGoogleEvent(base, "UTC");
  assert.equal(google.editable, true);
  assert.deepEqual(google.attendeeResponses, {
    "alex@example.com": "accepted",
    "sam@example.com": "tentative",
  });
  assert.deepEqual(google.attendeeEmails, [
    "alex@example.com",
    "sam@example.com",
  ]);
  assert.equal(
    parseGoogleEvent({ ...base, organizer: { self: false } }, "UTC").editable,
    false,
  );
  const hidden = parseGoogleEvent({ ...base, visibility: "private" }, "UTC");
  assert.deepEqual(hidden.attendeeEmails, []);
  assert.deepEqual(hidden.attendeeResponses, {});
  assert.equal(hidden.editable, false);
  const microsoft = parseMicrosoftEvent({
    id: "event",
    isOrganizer: true,
    start: { dateTime: "2027-01-01T10:00:00", timeZone: "UTC" },
    end: { dateTime: "2027-01-01T11:00:00", timeZone: "UTC" },
    attendees: [
      {
        emailAddress: { address: "alex@example.com" },
        status: { response: "tentativelyAccepted" },
      },
    ],
  });
  assert.equal(microsoft.editable, true);
  assert.deepEqual(microsoft.attendeeResponses, {
    "alex@example.com": "tentative",
  });
});
test("inclusive end dates are evaluated in local time and never truncate silently", () => {
  const base = {
    startsAt: "2027-03-27T09:00:00+01:00",
    endsAt: "2027-03-27T10:00:00+01:00",
  };
  const dates = expandBookingOccurrences({
    ...base,
    recurrence: {
      frequency: "daily",
      timeZone: "Europe/Berlin",
      until: "2027-03-29",
    },
  });
  assert.equal(dates.length, 3);
  assert.equal(dates[2].startsAt.toISOString(), "2027-03-29T07:00:00.000Z");
  assert.throws(
    () =>
      expandBookingOccurrences({
        ...base,
        recurrence: {
          frequency: "daily",
          timeZone: "Europe/Berlin",
          until: "2027-12-31",
        },
      }),
    /series-too-long/,
  );
});

test(
  "booking management persists atomic changes and reliable retries",
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const admin = postgres(process.env.TEST_DATABASE_URL, {
        max: 1,
        onnotice: () => {},
      }),
      schema = `management_test_${randomUUID().replaceAll("-", "")}`;
    await admin.unsafe(`CREATE SCHEMA ${schema}`);
    const sql = postgres(process.env.TEST_DATABASE_URL, {
      max: 10,
      connection: { search_path: schema },
      onnotice: () => {},
    });
    globalThis.inventorySql = sql;
    const saved = { ...process.env };
    Object.assign(process.env, {
      BOOKING_BASE_URL: "https://inventory.example.com",
      BOOKING_ENCRYPTION_KEY: "c".repeat(64),
      SMTP_HOST: "test.invalid",
      NOTIFICATION_EMAIL_FROM: "bookings@example.com",
    });
    t.after(async () => {
      await sql.end();
      await admin.unsafe(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
      delete globalThis.inventorySql;
      for (const name of Object.keys(process.env))
        if (!(name in saved)) delete process.env[name];
      Object.assign(process.env, saved);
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
    const {
      setBookableResource,
      createRoomBooking,
      updateRoomBooking,
      listBookingSchedule,
      bookingDto,
    } = await import("../lib/room-bookings.ts");
    const { db } = await import("../lib/db.ts");
    const { roomBookings } = await import("../db/schema.ts");
    const { bookingCalendars } = await import("../db/booking-schema.ts");
    const { eq } = await import("drizzle-orm");
    const {
      syncBookingCalendar,
      deliverBookingChanges,
      encryptCalendarCredentials,
    } = await import("../lib/booking-calendar-sync.ts");
    const { retryBookingJob, listBookingJobs } =
      await import("../lib/booking-jobs.ts");
    const org = randomUUID(),
      other = randomUUID();
    await sql`INSERT INTO organizations(id) VALUES(${org}),(${other})`;
    const date = (min) => new Date(Date.now() + min * 60000).toISOString();
    const room = async (name = "Room", tenant = org) => {
      const id = randomUUID();
      await sql`INSERT INTO resources(id,organization_id,name) VALUES(${id},${tenant},${name})`;
      await setBookableResource(tenant, id, true);
      return id;
    };
    const create = async (resourceId, extra = {}) =>
      await createRoomBooking(
        org,
        {
          id: randomUUID(),
          resourceId,
          title: "Meeting",
          startsAt: date(120),
          endsAt: date(150),
          ...extra,
        },
        "user:a",
        "Alex",
      );
    const current = async (id) =>
      bookingDto(
        (
          await db.select().from(roomBookings).where(eq(roomBookings.id, id))
        )[0],
      );
    const edit = (row, extra = {}) => ({
      action: "edit",
      scope: "single",
      commandId: randomUUID(),
      expectedUpdatedAt: row.updatedAt,
      title: row.title,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      attendeeCount: 1,
      attendeeEmails: row.attendeeEmails,
      reminderMinutes: null,
      ...extra,
    });
    const series = async (resourceId) =>
      create(resourceId, {
        recurrence: {
          frequency: "weekly",
          count: 4,
          timeZone: "Europe/Berlin",
        },
      });
    await t.test(
      "following cancellation preserves earlier future meetings; all-future scope is explicit",
      async () => {
        const r = await room(),
          first = await series(r);
        await updateRoomBooking(org, r, first.bookings[2].id, {
          action: "cancel-series",
          scope: "following",
        });
        assert.deepEqual(
          (
            await sql`SELECT status FROM room_bookings WHERE series_id=${first.booking.seriesId} ORDER BY starts_at`
          ).map((r) => r.status),
          ["confirmed", "confirmed", "cancelled", "cancelled"],
        );
        await updateRoomBooking(org, r, first.bookings[1].id, {
          action: "cancel-series",
          scope: "future",
        });
        assert.equal(
          (
            await sql`SELECT count(*)::int n FROM room_bookings WHERE series_id=${first.booking.seriesId} AND status='confirmed'`
          )[0].n,
          0,
        );
      },
    );
    await t.test(
      "room moves check destination conflicts, capacity and permissions, preserve ID and replay",
      async () => {
        const a = await room("A"),
          b = await room("B"),
          foreign = await room("Foreign", other);
        const original = (await create(a)).booking,
          blocked = (await create(b)).booking;
        await assert.rejects(
          updateRoomBooking(
            org,
            a,
            original.id,
            edit(original, { targetResourceId: b }),
          ),
          /booking-conflict/,
        );
        assert.equal((await current(original.id)).resourceId, a);
        await updateRoomBooking(org, b, blocked.id, { action: "cancel" });
        await assert.rejects(
          updateRoomBooking(
            org,
            a,
            original.id,
            edit(original, { targetResourceId: b }),
            undefined,
            new Set([a]),
          ),
          /booking-forbidden/,
        );
        await assert.rejects(
          updateRoomBooking(
            org,
            a,
            original.id,
            edit(original, { targetResourceId: foreign }),
          ),
          /room-disabled/,
        );
        await sql`UPDATE bookable_resources SET capacity=1 WHERE resource_id=${b}`;
        await assert.rejects(
          updateRoomBooking(
            org,
            a,
            original.id,
            edit(original, { targetResourceId: b, attendeeCount: 2 }),
          ),
          /capacity/,
        );
        const command = edit(original, { targetResourceId: b });
        const moved = await updateRoomBooking(
          org,
          a,
          original.id,
          command,
          undefined,
          new Set([a, b]),
        );
        assert.equal(moved.resourceId, b);
        assert.equal(moved.id, original.id);
        assert.deepEqual(
          await updateRoomBooking(org, b, moved.id, command),
          moved,
        );
        await create(a);
        await assert.rejects(create(b), /booking-conflict/);
      },
    );
    await t.test(
      "series rule changes grow and shrink atomically, preserve preceding dates and reject conflicts",
      async () => {
        const r = await room(),
          result = await series(r),
          anchor = result.bookings[1];
        await updateRoomBooking(
          org,
          r,
          anchor.id,
          edit(anchor, {
            scope: "series",
            recurrence: {
              frequency: "daily",
              count: 5,
              timeZone: "Europe/Berlin",
            },
          }),
        );
        const active =
          await sql`SELECT * FROM room_bookings WHERE series_id=${result.booking.seriesId} AND status='confirmed' ORDER BY starts_at`;
        assert.equal(active.length, 6);
        assert.equal(
          new Date(active[0].starts_at).toISOString(),
          result.booking.startsAt,
        );
        const latest = await current(anchor.id);
        const blocker = (
          await create(r, {
            startsAt: date(1440 * 8 + 180),
            endsAt: date(1440 * 8 + 210),
          })
        ).booking;
        await assert.rejects(
          updateRoomBooking(
            org,
            r,
            anchor.id,
            edit(latest, {
              scope: "series",
              startsAt: date(1440 * 7 + 180),
              endsAt: date(1440 * 7 + 210),
              recurrence: {
                frequency: "daily",
                count: 3,
                timeZone: "Europe/Berlin",
              },
            }),
          ),
          /booking-conflict/,
        );
        assert.equal(
          (
            await sql`SELECT count(*)::int n FROM room_bookings WHERE series_id=${result.booking.seriesId} AND status='confirmed'`
          )[0].n,
          6,
        );
        await updateRoomBooking(org, r, blocker.id, { action: "cancel" });
        await updateRoomBooking(
          org,
          r,
          anchor.id,
          edit(await current(anchor.id), { scope: "series", recurrence: null }),
        );
        assert.equal((await current(anchor.id)).seriesId, null);
        assert.equal(
          (
            await sql`SELECT count(*)::int n FROM room_bookings WHERE series_id=${result.booking.seriesId} AND status='confirmed'`
          )[0].n,
          1,
        );
      },
    );
    await t.test(
      "local RSVP is per participant, expires on a time change and cannot bypass tenant read-only state",
      async () => {
        const { bookingRsvpToken, readBookingRsvp, replyBookingRsvp } =
          await import("../lib/booking-rsvp.ts");
        const { deliverBookingMail } = await import("../lib/booking-mail.ts");
        const r = await room(),
          b = (
            await create(r, {
              attendeeEmails: ["alex@example.com", "sam@example.com"],
            })
          ).booking;
        const [raw] = await db
          .select()
          .from(roomBookings)
          .where(eq(roomBookings.id, b.id));
        const token = bookingRsvpToken(raw, "alex@example.com");
        assert.equal((await readBookingRsvp(token)).response, "pending");
        await replyBookingRsvp(token, "accepted");
        assert.deepEqual((await current(b.id)).attendeeResponses, {
          "alex@example.com": "accepted",
        });
        const sent = [];
        await deliverBookingMail(org, async (message) => sent.push(message));
        assert.ok(
          sent.some(
            (m) =>
              m.to === "alex@example.com" &&
              m.text.includes(`/booking-response/${token}`),
          ),
        );
        assert.ok(
          sent
            .filter((m) => m.to === "sam@example.com")
            .every((m) => !m.text.includes(token)),
        );
        await assert.rejects(
          replyBookingRsvp(token.slice(0, -1) + "!", "declined"),
          /link-expired/,
        );
        await sql`UPDATE organizations SET is_read_only=true WHERE id=${org}`;
        await assert.rejects(replyBookingRsvp(token, "declined"), /read-only/);
        await sql`UPDATE organizations SET is_read_only=false WHERE id=${org}`;
        await updateRoomBooking(
          org,
          r,
          b.id,
          edit(await current(b.id), { startsAt: date(180), endsAt: date(210) }),
        );
        await assert.rejects(readBookingRsvp(token), /link-expired/);
        assert.deepEqual((await current(b.id)).attendeeResponses, {});
      },
    );
    const attach = async (r, remoteId) => {
      const c = randomUUID(),
        id = randomUUID();
      await sql`INSERT INTO booking_connections(id,organization_id,name,provider,encrypted_credentials) VALUES(${c},${org},'Google','google',${encryptCalendarCredentials({ accessToken: "test", expiresAt: Date.now() + 3600000 })})`;
      await sql`INSERT INTO booking_calendars(id,organization_id,resource_id,connection_id,remote_id,mode) VALUES(${id},${org},${r},${c},${remoteId},'direct')`;
      return id;
    };
    await t.test(
      "imported editable events retain pending edits through polling and reconcile participant replies",
      async () => {
        const r = await room(),
          cal = await attach(r, "editable@example.com");
        let event = {
          id: "imported",
          summary: "External",
          organizer: { self: true, displayName: "Alex" },
          start: { dateTime: date(120) },
          end: { dateTime: date(150) },
          attendees: [
            { email: "alex@example.com", responseStatus: "accepted" },
          ],
        };
        const previous = globalThis.fetch;
        globalThis.fetch = async (url, init) => {
          if (init?.method === "PATCH") {
            event = { ...event, ...JSON.parse(init.body) };
            return Response.json(event);
          }
          return Response.json(
            new URL(url).pathname.endsWith("/events")
              ? { items: [event] }
              : event,
          );
        };
        try {
          await syncBookingCalendar(
            org,
            cal,
            new Date(),
            new Date(date(1440)),
            true,
          );
          const [raw] = await db
            .select()
            .from(roomBookings)
            .where(eq(roomBookings.calendarId, cal));
          const b = bookingDto(raw);
          assert.equal(b.source, "provider");
          assert.equal(b.providerWritable, true);
          assert.equal(b.attendeeResponses["alex@example.com"], "accepted");
          await updateRoomBooking(
            org,
            r,
            b.id,
            edit(b, { title: "Edited import" }),
          );
          await syncBookingCalendar(
            org,
            cal,
            new Date(),
            new Date(date(1440)),
            true,
          );
          assert.equal((await current(b.id)).pendingAction, "edit");
          await deliverBookingChanges(org, r);
          assert.equal(event.summary, "Edited import");
          assert.equal((await current(b.id)).pendingAction, null);
          event = {
            ...event,
            organizer: { self: false },
            attendees: [
              { email: "alex@example.com", responseStatus: "declined" },
            ],
          };
          await syncBookingCalendar(
            org,
            cal,
            new Date(),
            new Date(date(1440)),
            true,
          );
          const readonly = await current(b.id);
          assert.equal(readonly.providerWritable, false);
          assert.equal(
            readonly.attendeeResponses["alex@example.com"],
            "declined",
          );
          await assert.rejects(
            updateRoomBooking(org, r, b.id, edit(readonly)),
            /calendar-read-only/,
          );
        } finally {
          globalThis.fetch = previous;
        }
      },
    );
    await t.test(
      "cross-calendar transfer holds both rooms until cancellation succeeds and never creates twice",
      async () => {
        const a = await room("Old"),
          b = await room("New"),
          ca = await attach(a, "old@example.com"),
          cb = await attach(b, "new@example.com");
        const maps = new Map([
          ["old@example.com", new Map()],
          ["new@example.com", new Map()],
        ]);
        let failDelete = true,
          posts = 0;
        const previous = globalThis.fetch;
        globalThis.fetch = async (url, init) => {
          const parts = new URL(url).pathname.split("/"),
            calendar = decodeURIComponent(parts[4]),
            events = maps.get(calendar);
          if (!events) throw new Error("Unexpected calendar");
          const id = parts[6];
          if (init?.method === "POST") {
            const body = JSON.parse(init.body);
            events.set(body.id, {
              ...body,
              organizer: { self: true, displayName: "Alex" },
            });
            if (calendar === "new@example.com") posts++;
            return Response.json(events.get(body.id));
          }
          if (init?.method === "DELETE") {
            if (failDelete) return new Response("", { status: 503 });
            events.delete(id);
            return new Response(null, { status: 204 });
          }
          return id
            ? events.has(id)
              ? Response.json(events.get(id))
              : new Response("", { status: 404 })
            : Response.json({ items: [...events.values()] });
        };
        try {
          await syncBookingCalendar(
            org,
            ca,
            new Date(),
            new Date(date(1440)),
            true,
          );
          await syncBookingCalendar(
            org,
            cb,
            new Date(),
            new Date(date(1440)),
            true,
          );
          const created = (await create(a)).booking;
          await deliverBookingChanges(org, a);
          await syncBookingCalendar(
            org,
            ca,
            new Date(),
            new Date(date(1440)),
            true,
          );
          const pending = await updateRoomBooking(
            org,
            a,
            created.id,
            edit(await current(created.id), { targetResourceId: b }),
          );
          assert.equal(pending.pendingAction, "move");
          assert.ok(
            (
              await listBookingSchedule(
                org,
                new Date(),
                new Date(date(1440)),
                a,
              )
            ).bookings.some((v) => v.transferHold),
          );
          await assert.rejects(create(a), /booking-conflict/);
          await assert.rejects(create(b), /booking-conflict/);
          await deliverBookingChanges(org, b);
          assert.equal(posts, 1);
          assert.equal((await current(created.id)).syncState, "error");
          assert.equal(
            (await sql`SELECT count(*)::int n FROM booking_room_transfers`)[0]
              .n,
            1,
          );
          await assert.rejects(
            setBookableResource(org, a, false),
            /room-has-bookings/,
          );
          await syncBookingCalendar(
            org,
            cb,
            new Date(),
            new Date(date(1440)),
            true,
          );
          assert.equal(
            (
              await sql`SELECT count(*)::int n FROM room_bookings WHERE calendar_id=${cb}`
            )[0].n,
            1,
          );
          const jobs = await listBookingJobs(org);
          assert.ok(jobs.some((j) => j.id === created.id));
          await assert.rejects(
            retryBookingJob(other, "calendar", created.id),
            /job-not-found/,
          );
          failDelete = false;
          await retryBookingJob(org, "calendar", created.id);
          await deliverBookingChanges(org, b);
          assert.equal(posts, 1);
          assert.equal((await current(created.id)).pendingAction, null);
          assert.equal(
            (await sql`SELECT count(*)::int n FROM booking_room_transfers`)[0]
              .n,
            0,
          );
          assert.equal(maps.get("old@example.com").size, 0);
          assert.equal(maps.get("new@example.com").size, 1);
        } finally {
          globalThis.fetch = previous;
        }
      },
    );
    await t.test(
      "moving from a local room to a provider cancels the original email invitation",
      async () => {
        const { deliverBookingMail } = await import("../lib/booking-mail.ts");
        const a = await room("Local email room"),
          b = await room("Provider room"),
          cal = await attach(b, "local-transfer@example.com");
        const original = (
          await create(a, { attendeeEmails: ["transfer@example.com"] })
        ).booking;
        const sent = [];
        await deliverBookingMail(org, async (message) => sent.push(message));
        const previous = globalThis.fetch;
        const events = new Map();
        globalThis.fetch = async (url, init) => {
          if (init?.method === "POST") {
            const body = JSON.parse(init.body);
            events.set(body.id, body);
            return Response.json(body);
          }
          const id = new URL(url).pathname.split("/")[6];
          return id
            ? events.has(id)
              ? Response.json(events.get(id))
              : new Response("", { status: 404 })
            : Response.json({ items: [...events.values()] });
        };
        try {
          await syncBookingCalendar(
            org,
            cal,
            new Date(),
            new Date(date(1440)),
            true,
          );
          await updateRoomBooking(
            org,
            a,
            original.id,
            edit(await current(original.id), {
              targetResourceId: b,
              attendeeEmails: ["new@example.com"],
            }),
          );
          await deliverBookingChanges(org, b);
          await deliverBookingMail(org, async (message) => sent.push(message));
          const cancel = sent.find(
            (m) =>
              m.to === "transfer@example.com" &&
              m.icalEvent?.method === "CANCEL",
          );
          assert.ok(cancel);
          assert.match(
            cancel.icalEvent.content,
            new RegExp(`UID:${original.id}@open-inventory`),
          );
          assert.match(cancel.icalEvent.content, /LOCATION:Local email room/);
          assert.ok(
            [...events.values()][0].attendees.some(
              (a) => a.email === "new@example.com",
            ),
          );
        } finally {
          globalThis.fetch = previous;
        }
      },
    );
    await t.test(
      "individual failed email retries remain scoped and do not revive completed jobs",
      async () => {
        const { deliverBookingMail } = await import("../lib/booking-mail.ts");
        const r = await room(),
          b = (await create(r, { attendeeEmails: ["failed@example.com"] }))
            .booking;
        await deliverBookingMail(org, async () => {
          throw new Error("SMTP outage");
        });
        const job = (await listBookingJobs(org)).find(
          (j) =>
            j.kind === "mail" &&
            j.title === b.title &&
            j.recipient === "failed@example.com",
        );
        assert.ok(job);
        await assert.rejects(
          retryBookingJob(other, "mail", job.id),
          /job-not-found/,
        );
        await retryBookingJob(org, "mail", job.id);
        await deliverBookingMail(org, async () => {});
        await assert.rejects(
          retryBookingJob(org, "mail", job.id),
          /job-not-found/,
        );
      },
    );
    await t.test(
      "workplace rules inherit by building and explicit room overrides remain authoritative",
      async () => {
        const { effectiveBookingPolicy } =
          await import("../lib/booking-policies.ts");
        const r = await room("Policy lab");
        await sql`INSERT INTO booking_policy_scopes(organization_id,building,policy) VALUES(${org},'',${JSON.stringify({ maxDurationMinutes: 45 })}),(${org},'Lab',${JSON.stringify({ maxDurationMinutes: 20, allowGuests: true })})`;
        await setBookableResource(org, r, true, {
          building: "Lab",
          kind: "equipment",
          inheritPolicy: true,
        });
        const [roomRaw] =
          await sql`SELECT policy,building,inherit_policy AS "inheritPolicy" FROM bookable_resources WHERE resource_id=${r}`;
        assert.equal(
          (await effectiveBookingPolicy(db, org, roomRaw)).maxDurationMinutes,
          20,
        );
        await assert.rejects(create(r), /booking-policy/);
        await setBookableResource(org, r, true, {
          policy: {
            maxDurationMinutes: 60,
            maxAdvanceDays: 366,
            checkInGraceMinutes: 0,
            timeZone: "Europe/Berlin",
            allowGuests: false,
            externalCheckIn: false,
          },
          inheritPolicy: false,
        });
        assert.equal((await create(r)).booking.resourceId, r);
        await sql`DELETE FROM booking_policy_scopes WHERE organization_id=${org}`;
      },
    );
    await t.test(
      "resource search filters metadata and never reports failed calendars or maintenance as free",
      async () => {
        const { searchBookableResources } =
          await import("../lib/booking-search.ts");
        const { bookingSearchSchema } =
          await import("../lib/booking-workplace-contract.ts");
        const available = await room("Finder available"),
          occupied = await room("Finder occupied"),
          unknown = await room("Finder unknown"),
          maintenance = await room("Finder maintenance");
        for (const id of [available, occupied, unknown, maintenance])
          await setBookableResource(org, id, true, {
            building: "Finder",
            floor: "2",
            kind: "room",
            features: "Display, Video",
            capacity: 8,
          });
        await create(occupied);
        await sql`UPDATE resources SET status='maintenance' WHERE id=${maintenance}`;
        await assert.rejects(create(maintenance), /resource-unavailable/);
        await attach(unknown, "finder-error@example.com");
        const previous = globalThis.fetch;
        globalThis.fetch = async () => new Response("", { status: 503 });
        try {
          const input = bookingSearchSchema.parse({
            from: date(120),
            to: date(150),
            building: "Finder",
            floor: "2",
            people: 8,
            features: "display,video",
          });
          // Building and floor filters must not reveal hidden location metadata.
          assert.equal((await searchBookableResources(org, input, false)).rooms.length, 0);
          const result = await searchBookableResources(org, input, true);
          const states = Object.fromEntries(
            result.rooms.map((r) => [r.resourceId, r.availability]),
          );
          assert.equal(states[available], "available");
          assert.equal(states[occupied], "occupied");
          assert.equal(states[unknown], "unknown");
          assert.equal(states[maintenance], "unavailable");
          assert.equal(
            (await searchBookableResources(org, { ...input, people: 9 }, true)).rooms
              .length,
            0,
          );
          assert.equal(
            (await searchBookableResources(other, input, true)).rooms.length,
            0,
          );
        } finally {
          globalThis.fetch = previous;
        }
      },
    );
    await t.test(
      "external no-show release requires opt-in, write permission and fresh calendar coverage",
      async () => {
        const { releaseNoShowBookings } =
          await import("../lib/room-bookings.ts");
        const r = await room("External check-in"),
          cal = await attach(r, "checkin@example.com");
        await setBookableResource(org, r, true, {
          policy: {
            maxDurationMinutes: 1440,
            maxAdvanceDays: 366,
            checkInGraceMinutes: 1,
            timeZone: "Europe/Berlin",
            allowGuests: false,
            externalCheckIn: true,
          },
        });
        let events = [
          {
            id: "writable-no-show",
            summary: "External no-show",
            organizer: { self: true },
            start: { dateTime: date(120) },
            end: { dateTime: date(150) },
          },
          {
            id: "read-only",
            summary: "Read only",
            organizer: { self: false },
            start: { dateTime: date(180) },
            end: { dateTime: date(210) },
          },
        ];
        const previous = globalThis.fetch;
        globalThis.fetch = async (url, init) => {
          if (init?.method === "DELETE") {
            events = events.filter((e) => !String(url).includes("/" + e.id));
            return new Response(null, { status: 204 });
          }
          return Response.json({ items: events });
        };
        try {
          await syncBookingCalendar(
            org,
            cal,
            new Date(),
            new Date(date(1440)),
            true,
          );
          const records =
            await sql`SELECT * FROM room_bookings WHERE calendar_id=${cal}`;
          const writable = records.find(
            (r) => r.remote_id === "writable-no-show",
          );
          assert.ok(writable.check_in_deadline);
          assert.equal(
            records.find((r) => r.remote_id === "read-only").check_in_deadline,
            null,
          );
          const future = new Date(date(122));
          assert.equal(await releaseNoShowBookings(org, future), 0);
          await sql`UPDATE booking_calendars SET last_synced_at=${future.toISOString()} WHERE id=${cal}`;
          assert.equal(await releaseNoShowBookings(org, future), 1);
          assert.equal((await current(writable.id)).pendingAction, "cancel");
          await sql`UPDATE room_bookings SET sync_after=now() WHERE id=${writable.id}`;
          await deliverBookingChanges(org, r);
          assert.equal((await current(writable.id)).status, "cancelled");
          assert.equal(events.length, 1);
          const { bookingUsageReport } =
            await import("../lib/booking-reports.ts");
          const report = await bookingUsageReport(
            org,
            new Date(date(100)),
            new Date(date(240)),
          );
          assert.equal(report.rooms.find((x) => x.resourceId === r).noShows, 1);
        } finally {
          globalThis.fetch = previous;
        }
      },
    );
    for (const disposition of ["rollback", "cancel"])
      await t.test(
        `room transfer ${disposition} recovers lost responses without leaked reservations`,
        async () => {
          const a = await room("Recovery old"),
            b = await room("Recovery new"),
            ca = await attach(a, "recovery-old@example.com"),
            cb = await attach(b, "recovery-new@example.com");
          const maps = new Map([
            ["recovery-old@example.com", new Map()],
            ["recovery-new@example.com", new Map()],
          ]);
          let failDelete = true;
          const previous = globalThis.fetch;
          globalThis.fetch = async (url, init) => {
            const parts = new URL(url).pathname.split("/"),
              name = decodeURIComponent(parts[4]),
              events = maps.get(name),
              id = parts[6];
            if (!events) throw new Error("Unexpected provider URL");
            if (init?.method === "POST") {
              const event = {
                ...JSON.parse(init.body),
                organizer: { self: true },
              };
              events.set(event.id, event);
              return Response.json(event);
            }
            if (init?.method === "DELETE") {
              events.delete(id);
              if (failDelete && name === "recovery-old@example.com")
                throw new Error("Lost cancellation acknowledgement");
              return new Response(null, { status: 204 });
            }
            return id
              ? events.has(id)
                ? Response.json(events.get(id))
                : new Response("", { status: 404 })
              : Response.json({ items: [...events.values()] });
          };
          try {
            await syncBookingCalendar(
              org,
              ca,
              new Date(),
              new Date(date(1440)),
              true,
            );
            await syncBookingCalendar(
              org,
              cb,
              new Date(),
              new Date(date(1440)),
              true,
            );
            const original = (await create(a)).booking;
            await deliverBookingChanges(org, a);
            await syncBookingCalendar(org,ca,new Date(),new Date(date(1440)),true);
            await updateRoomBooking(
              org,
              a,
              original.id,
              edit(await current(original.id), { targetResourceId: b }),
            );
            await deliverBookingChanges(org, b);
            assert.equal((await current(original.id)).syncState, "error");
            await syncBookingCalendar(
              org,
              ca,
              new Date(),
              new Date(date(1440)),
              true,
            );
            await syncBookingCalendar(
              org,
              cb,
              new Date(),
              new Date(date(1440)),
              true,
            );
            assert.equal(
              (
                await sql`SELECT count(*)::int n FROM room_bookings WHERE calendar_id=${cb}`
              )[0].n,
              1,
            );
            const action = {
              action: disposition === "rollback" ? "abort-move" : "cancel",
            };
            await assert.rejects(
              updateRoomBooking(
                org,
                b,
                original.id,
                action,
                undefined,
                new Set([b]),
              ),
              /booking-forbidden/,
            );
            await updateRoomBooking(
              org,
              b,
              original.id,
              action,
              undefined,
              new Set([a, b]),
            );
            failDelete = false;
            await deliverBookingChanges(org, b);
            const result = await current(original.id);
            assert.equal(result.resourceId, a);
            assert.equal(
              result.status,
              disposition === "rollback" ? "confirmed" : "cancelled",
            );
            assert.equal(result.pendingAction, null);
            assert.equal(
              (
                await sql`SELECT count(*)::int n FROM booking_room_transfers WHERE booking_id=${original.id}`
              )[0].n,
              0,
            );
            assert.equal(maps.get("recovery-new@example.com").size, 0);
            assert.equal(
              maps.get("recovery-old@example.com").size,
              disposition === "rollback" ? 1 : 0,
            );
          } finally {
            globalThis.fetch = previous;
          }
        },
      );
    await t.test(
      "cancellation during a transfer to a local room still drains the source calendar",
      async () => {
        const a = await room(),
          b = await room(),
          cal = await attach(a, "local-destination@example.com");
        const events = new Map(),
          previous = globalThis.fetch;
        globalThis.fetch = async (url, init) => {
          const id = new URL(url).pathname.split("/")[6];
          if (init?.method === "POST") {
            const body = JSON.parse(init.body);
            events.set(body.id, body);
            return Response.json(body);
          }
          if (init?.method === "DELETE") {
            events.delete(id);
            return new Response(null, { status: 204 });
          }
          return id
            ? events.has(id)
              ? Response.json(events.get(id))
              : new Response("", { status: 404 })
            : Response.json({ items: [...events.values()] });
        };
        try {
          await syncBookingCalendar(
            org,
            cal,
            new Date(),
            new Date(date(1440)),
            true,
          );
          const created = (await create(a)).booking;
          await deliverBookingChanges(org, a);
          await syncBookingCalendar(org,cal,new Date(),new Date(date(1440)),true);
          await updateRoomBooking(
            org,
            a,
            created.id,
            edit(await current(created.id), { targetResourceId: b }),
          );
          await updateRoomBooking(org, b, created.id, { action: "cancel" });
          await deliverBookingChanges(org, b);
          assert.equal((await current(created.id)).status, "cancelled");
          assert.equal(events.size, 0);
          assert.equal(
            (
              await sql`SELECT count(*)::int n FROM booking_room_transfers WHERE booking_id=${created.id}`
            )[0].n,
            0,
          );
        } finally {
          globalThis.fetch = previous;
        }
      },
    );
    await t.test(
      "Microsoft application subscriptions are bound to one organization and target its room mailbox",
      async () => {
        const { renewBookingCalendarWatch } =
          await import("../lib/booking-calendar-push.ts");
        const { microsoftRoomPushConfigured } =
          await import("../lib/booking-microsoft-push.ts");
        const tenant = randomUUID();
        Object.assign(process.env, {
          BOOKING_MICROSOFT_PUSH_ORGANIZATION_ID: org,
          BOOKING_MICROSOFT_PUSH_TENANT_ID: tenant,
          BOOKING_MICROSOFT_PUSH_CLIENT_ID: "app",
          BOOKING_MICROSOFT_PUSH_CLIENT_SECRET: "secret",
        });
        assert.equal(microsoftRoomPushConfigured(other), false);
        const r = await room(),
          cal = await attach(r, "room@example.com");
        await sql`UPDATE booking_connections SET provider='microsoft' WHERE id=(SELECT connection_id FROM booking_calendars WHERE id=${cal})`;
        await sql`UPDATE booking_calendars SET mode='room' WHERE id=${cal}`;
        const [mapping] = await db
          .select()
          .from(bookingCalendars)
          .where(eq(bookingCalendars.id, cal));
        let subscription;
        const methods = [];
        const previous = globalThis.fetch;
        globalThis.fetch = async (url, init) => {
          if (
            String(url).startsWith(
              `https://login.microsoftonline.com/${tenant}/`,
            )
          ) {
            assert.match(String(init.body), /grant_type=client_credentials/);
            return Response.json({
              access_token: "application-token",
              expires_in: 3600,
            });
          }
          assert.equal(init.headers.Authorization, "Bearer application-token");
          methods.push(init.method);
          subscription = JSON.parse(init.body);
          return Response.json({
            id: "subscription",
            expirationDateTime: subscription.expirationDateTime,
          });
        };
        try {
          await renewBookingCalendarWatch(org, mapping);
          assert.equal(
            subscription.resource,
            "users/room%40example.com/events",
          );
          assert.ok(subscription.clientState);
          const [watchBefore] =
            await sql`SELECT id,secret FROM booking_calendar_watches WHERE calendar_id=${cal}`;
          await sql`UPDATE booking_calendar_watches SET expires_at=now() WHERE calendar_id=${cal}`;
          await renewBookingCalendarWatch(org, mapping);
          assert.deepEqual(methods, ["POST", "PATCH"]);
          assert.deepEqual(
            (
              await sql`SELECT id,secret FROM booking_calendar_watches WHERE calendar_id=${cal}`
            )[0],
            watchBefore,
          );
          assert.ok(
            (
              await sql`SELECT remote_id FROM booking_calendar_watches WHERE calendar_id=${cal}`
            )[0].remote_id,
          );
        } finally {
          globalThis.fetch = previous;
        }
      },
    );
  },
);
