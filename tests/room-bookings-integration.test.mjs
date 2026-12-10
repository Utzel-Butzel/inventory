import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";

// Use an explicitly supplied test database and an isolated schema; never load .env.
test(
  "room bookings serialize conflicts, replay requests and isolate tenants",
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const admin = postgres(process.env.TEST_DATABASE_URL, { max: 1 });
    const schema = `booking_test_${randomUUID().replaceAll("-", "")}`;
    await admin.unsafe(`CREATE SCHEMA ${schema}`);
    const sql = postgres(process.env.TEST_DATABASE_URL, {
      max: 8,
      connection: { search_path: schema },
    });
    globalThis.inventorySql = sql;
    t.after(async () => {
      await sql.end();
      await admin.unsafe(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
      delete globalThis.inventorySql;
    });
    {
      await sql`CREATE TABLE organizations(id uuid PRIMARY KEY, is_read_only boolean NOT NULL DEFAULT false)`;
      await sql`CREATE TABLE resources(id uuid PRIMARY KEY, organization_id uuid NOT NULL, name text NOT NULL, location text,status text NOT NULL DEFAULT 'available', UNIQUE(organization_id,id))`;
      await sql.unsafe(
        await readFile(
          new URL("../db/migrations/0084_room_bookings.sql", import.meta.url),
          "utf8",
        ),
      );
      await sql.unsafe(
        await readFile(
          new URL(
            "../db/migrations/0085_booking_platform.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      );
      await sql.unsafe(await readFile(new URL("../db/migrations/0086_booking_workflows.sql",import.meta.url),"utf8"));
      await sql.unsafe(await readFile(new URL("../db/migrations/0087_booking_management.sql",import.meta.url),"utf8"));
      await sql.unsafe(await readFile(new URL("../db/migrations/0088_booking_workplace.sql",import.meta.url),"utf8"));
      const {
        setBookableResource,
        createRoomBooking,
        updateRoomBooking,
        listBookingSchedule,
      } = await import("../lib/room-bookings.ts");
      const org = randomUUID(),
        otherOrg = randomUUID(),
        room = randomUUID(),
        second = randomUUID();
      await sql`INSERT INTO organizations(id) VALUES(${org}),(${otherOrg})`;
      await sql`INSERT INTO resources(id,organization_id,name) VALUES(${room},${org},'Studio'),(${second},${otherOrg},'Other studio')`;
      await setBookableResource(org, room, true);
      await setBookableResource(otherOrg, second, true);
      const date = (minutes) =>
        new Date(Date.now() + minutes * 60000).toISOString();
      const base = {
        id: randomUUID(),
        resourceId: room,
        title: "Design review",
        startsAt: date(30),
        endsAt: date(60),
      };
      await t.test(
        "concurrent same-ID retries create exactly one record",
        async () => {
          const responses = await Promise.all(
            Array.from({ length: 8 }, () =>
              createRoomBooking(org, base, "user:a", "Alex"),
            ),
          );
          assert.equal(responses.filter((r) => !r.replayed).length, 1);
          assert.equal((await sql`SELECT * FROM room_bookings`).length, 1);
          await assert.rejects(
            createRoomBooking(
              org,
              { ...base, title: "Changed" },
              "user:a",
              "Alex",
            ),
            /idempotency-conflict/,
          );
          await assert.rejects(
            createRoomBooking(org, base, "user:b", "Blair"),
            /idempotency-conflict/,
          );
        },
      );
      await t.test(
        "concurrent overlapping attempts all fail; exact adjacency works",
        async () => {
          const freeSlot = { ...base, startsAt: date(120), endsAt: date(150) };
          const race = await Promise.allSettled(
            Array.from({ length: 6 }, () =>
              createRoomBooking(
                org,
                { ...freeSlot, id: randomUUID() },
                "user:a",
                "Alex",
              ),
            ),
          );
          assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
          assert.ok(
            race
              .filter((r) => r.status === "rejected")
              .every((r) => r.reason.code === "booking-conflict"),
          );
          const attempts = await Promise.allSettled(
            Array.from({ length: 6 }, () =>
              createRoomBooking(
                org,
                { ...base, id: randomUUID() },
                "user:a",
                "Alex",
              ),
            ),
          );
          assert.ok(
            attempts.every(
              (r) =>
                r.status === "rejected" && r.reason.code === "booking-conflict",
            ),
          );
          const adjacent = {
            ...base,
            id: randomUUID(),
            startsAt: base.endsAt,
            endsAt: date(90),
          };
          await createRoomBooking(org, adjacent, "user:a", "Alex");
          await assert.rejects(
            updateRoomBooking(org, room, base.id, {
              action: "extend",
              endsAt: date(75),
            }),
            /booking-conflict/,
          );
          await assert.rejects(
            setBookableResource(org, room, false),
            /room-has-bookings/,
          );
          await updateRoomBooking(org, room, adjacent.id, { action: "cancel" });
          await updateRoomBooking(org, room, adjacent.id, { action: "cancel" });
          await updateRoomBooking(org, room, base.id, {
            action: "extend",
            endsAt: date(75),
          });
          await assert.rejects(
            updateRoomBooking(org, room, base.id, { action: "check-in" }),
            /booking-not-started/,
          );
        },
      );
      await t.test(
        "tenant boundaries protect configuration, reads and mutations",
        async () => {
          await assert.rejects(setBookableResource(otherOrg, room, true));
          await assert.rejects(
            createRoomBooking(
              otherOrg,
              { ...base, id: randomUUID() },
              "user:b",
              "Blair",
            ),
            /room-not-found/,
          );
          await assert.rejects(
            updateRoomBooking(otherOrg, second, base.id, { action: "cancel" }),
            /booking-not-found/,
          );
          const other = await listBookingSchedule(
            otherOrg,
            new Date(),
            new Date(date(1440)),
          );
          assert.equal(other.bookings.length, 0);
          assert.deepEqual(
            other.rooms.map((r) => r.resourceId),
            [second],
          );
        },
      );
      await t.test(
        "policies, atomic series and automatic no-show release",
        async () => {
          const seriesRoom = randomUUID();
          await sql`INSERT INTO resources(id,organization_id,name) VALUES(${seriesRoom},${org},'Series room')`;
          const policy = {
            maxAdvanceDays: 30,
            maxDurationMinutes: 45,
            checkInGraceMinutes: 2,
            timeZone: "Europe/Berlin",
            allowGuests: true,
          };
          await setBookableResource(org, seriesRoom, true, {
            policy,
            capacity: 4,
          });
          const make = (minutes, duration = 30) => ({
            id: randomUUID(),
            resourceId: seriesRoom,
            title: "Series",
            startsAt: date(minutes),
            endsAt: date(minutes + duration),
          });
          await assert.rejects(
            createRoomBooking(org, make(20, 60), "user:a", "Alex"),
            /booking-policy/,
          );
          await assert.rejects(
            createRoomBooking(
              org,
              { ...make(20), attendeeCount: 5 },
              "user:a",
              "Alex",
            ),
            /room-capacity/,
          );
          const series = {
            ...make(1440),
            recurrence: {
              frequency: "weekly",
              count: 3,
              timeZone: "Europe/Berlin",
            },
          };
          const result = await createRoomBooking(org, series, "user:a", "Alex");
          assert.equal(result.bookings.length, 3);
          assert.ok(result.bookings.every((b) => b.seriesId === series.id));
          await assert.rejects(
            createRoomBooking(
              org,
              {
                ...series,
                id: randomUUID(),
                startsAt: date(1440 - 7 * 1440 + 1),
                endsAt: date(1440 - 7 * 1440 + 31),
              },
              "user:a",
              "Alex",
            ),
          );
          const collision = {
            ...make(1440 * 2),
            recurrence: {
              frequency: "daily",
              count: 8,
              timeZone: "Europe/Berlin",
            },
          };
          await assert.rejects(
            createRoomBooking(org, collision, "user:a", "Alex"),
            /booking-conflict/,
          );
          assert.equal(
            (
              await sql`SELECT id FROM room_bookings WHERE series_id=${collision.id}`
            ).length,
            0,
          );
          await updateRoomBooking(org, seriesRoom, series.id, {
            action: "cancel-series",
          });
          assert.equal(
            (
              await sql`SELECT id FROM room_bookings WHERE series_id=${series.id} AND status='confirmed'`
            ).length,
            0,
          );
          const instant = make(-0.1, 15);
          await createRoomBooking(org, instant, "user:a", "Alex");
          const { releaseNoShowBookings } =
            await import("../lib/room-bookings.ts");
          assert.equal(
            await releaseNoShowBookings(org, new Date(Date.now() + 3 * 60000)),
            1,
          );
          assert.equal(
            (
              await sql`SELECT status FROM room_bookings WHERE id=${instant.id}`
            )[0].status,
            "cancelled",
          );
          const checked = make(-0.1, 15);
          await createRoomBooking(org, checked, "user:a", "Alex");
          await updateRoomBooking(org, seriesRoom, checked.id, {
            action: "check-in",
          });
          assert.equal(
            await releaseNoShowBookings(org, new Date(Date.now() + 3 * 60000)),
            0,
          );
        },
      );
      await t.test(
        "external calendar delivery is durable, replay-safe and never frees a failed cancellation",
        async () => {
          const {
            encryptCalendarCredentials,
            syncBookingCalendar,
            deliverBookingChanges,
          } = await import("../lib/booking-calendar-sync.ts");
          const previousFetch = globalThis.fetch,
            previousKey = process.env.BOOKING_ENCRYPTION_KEY;
          process.env.BOOKING_ENCRYPTION_KEY = "a".repeat(64);
          const externalRoom = randomUUID(),
            connectionId = randomUUID(),
            calendarId = randomUUID();
          await sql`INSERT INTO resources(id,organization_id,name) VALUES(${externalRoom},${org},'Calendar room')`;
          await setBookableResource(org, externalRoom, true);
          await sql`INSERT INTO booking_connections(id,organization_id,name,provider,encrypted_credentials) VALUES(${connectionId},${org},'Google','google',${encryptCalendarCredentials({ accessToken: "test", expiresAt: Date.now() + 3600000 })})`;
          await sql`INSERT INTO booking_calendars(id,organization_id,connection_id,resource_id,remote_id,mode) VALUES(${calendarId},${org},${connectionId},${externalRoom},'test@example.com','direct')`;
          const events = new Map();
          let posts = 0,
            failCreate = true,
            failDelete = false;
          globalThis.fetch = async (url, init) => {
            const parsed = new URL(url),
              id = decodeURIComponent(parsed.pathname.split("/").at(-1));
            if (init.method === "POST") {
              posts++;
              const event = JSON.parse(init.body);
              events.set(event.id, { ...event, iCalUID: "native-uid" });
              if (failCreate) {
                failCreate = false;
                return new Response("", { status: 500 });
              }
              return Response.json(events.get(event.id));
            }
            if (init.method === "DELETE") {
              if (failDelete) return new Response("", { status: 503 });
              events.delete(id);
              return new Response(null, { status: 204 });
            }
            if (id === "events")
              return Response.json({ items: [...events.values()] });
            return events.has(id)
              ? Response.json(events.get(id))
              : new Response("", { status: 404 });
          };
          try {
            const from = new Date(),
              to = new Date(Date.now() + 86400000);
            await syncBookingCalendar(org, calendarId, from, to, true);
            const input = {
              id: randomUUID(),
              resourceId: externalRoom,
              title: "Remote",
              startsAt: date(180),
              endsAt: date(210),
            };
            await createRoomBooking(org, input, "user:a", "Alex");
            await deliverBookingChanges(org, externalRoom);
            assert.equal(
              (
                await sql`SELECT sync_state FROM room_bookings WHERE id=${input.id}`
              )[0].sync_state,
              "error",
            );
            await assert.rejects(
              createRoomBooking(
                org,
                { ...input, id: randomUUID() },
                "user:a",
                "Alex",
              ),
              /booking-conflict/,
            );
            await sql`UPDATE room_bookings SET sync_after=now()-interval '1 second' WHERE id=${input.id}`;
            await deliverBookingChanges(org, externalRoom);
            assert.equal(posts, 1);
            const delivered = (
              await sql`SELECT sync_state,sync_error FROM room_bookings WHERE id=${input.id}`
            )[0];
            assert.equal(
              delivered.sync_state,
              "synced",
              JSON.stringify(delivered),
            );
            failDelete = true;
            await updateRoomBooking(org, externalRoom, input.id, {
              action: "cancel",
            });
            await deliverBookingChanges(org, externalRoom);
            assert.equal(
              (
                await sql`SELECT status FROM room_bookings WHERE id=${input.id}`
              )[0].status,
              "confirmed",
            );
            failDelete = false;
            await sql`UPDATE room_bookings SET sync_after=now()-interval '1 second' WHERE id=${input.id}`;
            await deliverBookingChanges(org, externalRoom);
            assert.equal(
              (
                await sql`SELECT status FROM room_bookings WHERE id=${input.id}`
              )[0].status,
              "cancelled",
            );
            events.set("external", {
              id: "external",
              summary: "External",
              start: { dateTime: date(300) },
              end: { dateTime: date(330) },
            });
            await syncBookingCalendar(org, calendarId, from, to, true);
            await assert.rejects(
              createRoomBooking(
                org,
                {
                  ...input,
                  id: randomUUID(),
                  startsAt: date(310),
                  endsAt: date(340),
                },
                "user:a",
                "Alex",
              ),
              /booking-conflict/,
            );
            events.delete("external");
            await syncBookingCalendar(org, calendarId, from, to, true);
            assert.equal(
              (
                await sql`SELECT status FROM room_bookings WHERE calendar_id=${calendarId} AND remote_id='external'`
              )[0].status,
              "cancelled",
            );
          } finally {
            globalThis.fetch = previousFetch;
            if (previousKey === undefined)
              delete process.env.BOOKING_ENCRYPTION_KEY;
            else process.env.BOOKING_ENCRYPTION_KEY = previousKey;
          }
        },
      );
      await t.test(
        "guest capabilities enforce membership, room opt-in, ownership, rate limits and revocation",
        async () => {
          const {
            saveBookingDisplay,
            listBookingDisplays,
            resolveBookingDisplay,
            displaySchedule,
            guestIdentity,
            revokeBookingDisplay,
          } = await import("../lib/booking-displays.ts");
          const guestRoom = randomUUID();
          await sql`INSERT INTO resources(id,organization_id,name) VALUES(${guestRoom},${org},'Guest room')`;
          await setBookableResource(org, guestRoom, true, {
            policy: {
              maxAdvanceDays: 30,
              maxDurationMinutes: 60,
              checkInGraceMinutes: 0,
              timeZone: "Europe/Berlin",
              allowGuests: true,
            },
          });
          await sql`INSERT INTO booking_preferences(organization_id,public_booking_enabled) VALUES(${org},true)`;
          const design = { enabled: true, html: "<h1>{{display}}</h1>", css: "h1 { color: navy }" };
          const { id } = await saveBookingDisplay(org, {
            name: "Guest group",
            resourceIds: [guestRoom],
            options: {
              design,
              layout: "single",
              publicBooking: true,
              showTitles: false,
              showOrganizer: false,
            },
          });
          const display = (await listBookingDisplays(org)).find(
              (d) => d.id === id,
            ),
            token = new URL(display.guestUrl).pathname.split("/").at(-1),
            actor = guestIdentity("a".repeat(64));
          const kioskToken = new URL(display.displayUrl).pathname.split("/").at(-1);
          assert.deepEqual(display.options.design, design);
          assert.deepEqual((await displaySchedule(kioskToken, "display")).options.design, design);
          assert.equal((await displaySchedule(token, "guest")).options.design, undefined);
          assert.equal(
            (await resolveBookingDisplay(token, "guest")).organizationId,
            org,
          );
          await assert.rejects(
            saveBookingDisplay(otherOrg, {
              id,
              name: "Stolen",
              resourceIds: [second],
              options: { layout: "single" },
            }),
            /display-not-found/,
          );
          await assert.rejects(
            saveBookingDisplay(org, {
              name: "Foreign",
              resourceIds: [second],
              options: {},
            }),
            /room-not-found/,
          );
          const input = {
            id: randomUUID(),
            resourceId: guestRoom,
            title: "Public booking",
            startsAt: date(10),
            endsAt: date(40),
          };
          await createRoomBooking(org, input, actor, "Guest", token);
          await assert.rejects(
            updateRoomBooking(
              org,
              guestRoom,
              input.id,
              { action: "cancel" },
              { token, actor: guestIdentity("b".repeat(64)) },
            ),
            /booking-forbidden/,
          );
          await assert.rejects(
            createRoomBooking(
              org,
              { ...input, id: randomUUID(), resourceId: room },
              actor,
              "Guest",
              token,
            ),
            /room-not-found/,
          );
          await assert.rejects(
            createRoomBooking(
              org,
              {
                ...input,
                id: randomUUID(),
                recurrence: { frequency: "daily", count: 2, timeZone: "UTC" },
              },
              actor,
              "Guest",
              token,
            ),
            /guest-series-disabled/,
          );
          await sql`UPDATE booking_rate_limits SET count=120`;
          await assert.rejects(
            createRoomBooking(
              org,
              {
                ...input,
                id: randomUUID(),
                startsAt: date(50),
                endsAt: date(80),
              },
              actor,
              "Guest",
              token,
            ),
            /rate-limited/,
          );
          await revokeBookingDisplay(org, id);
          await assert.rejects(
            resolveBookingDisplay(token, "guest"),
            /link-expired/,
          );
          await assert.rejects(
            resolveBookingDisplay(
              new URL(display.displayUrl).pathname.split("/").at(-1),
              "display",
            ),
            /link-expired/,
          );
        },
      );
      await t.test(
        "check-in, early end and cancellation release availability; read-only tenants reject writes",
        async () => {
          const instant = {
            ...base,
            id: randomUUID(),
            startsAt: date(-0.1),
            endsAt: date(10),
          };
          await createRoomBooking(org, instant, "user:a", "Alex");
          const checked = await updateRoomBooking(org, room, instant.id, {
            action: "check-in",
          });
          assert.ok(checked.checkedInAt);
          assert.equal(
            (
              await updateRoomBooking(org, room, instant.id, {
                action: "check-in",
              })
            ).checkedInAt,
            checked.checkedInAt,
          );
          assert.equal(
            (await updateRoomBooking(org, room, instant.id, { action: "end" }))
              .status,
            "ended",
          );
          await createRoomBooking(
            org,
            { ...instant, id: randomUUID() },
            "user:a",
            "Alex",
          );
          const active =
            await sql`SELECT id FROM room_bookings WHERE organization_id=${org} AND resource_id=${room} AND status='confirmed'`;
          for (const row of active)
            await updateRoomBooking(org, room, row.id, { action: "cancel" });
          await setBookableResource(org, room, false);
          assert.equal(
            (
              await listBookingSchedule(org, new Date(), new Date(date(1440)))
            ).rooms.some((r) => r.resourceId === room),
            false,
          );
          await assert.rejects(
            createRoomBooking(
              org,
              { ...base, id: randomUUID() },
              "user:a",
              "Alex",
            ),
            /room-disabled/,
          );
          await setBookableResource(org, room, true);
          await sql`UPDATE organizations SET is_read_only=true WHERE id=${org}`;
          await assert.rejects(
            updateRoomBooking(org, room, base.id, { action: "cancel" }),
            /read-only/,
          );
          await assert.rejects(
            setBookableResource(org, room, false),
            /read-only/,
          );
          await assert.rejects(
            createRoomBooking(
              org,
              { ...base, id: randomUUID() },
              "user:a",
              "Alex",
            ),
            /read-only/,
          );
        },
      );
    }
  },
);
