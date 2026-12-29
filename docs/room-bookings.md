# Room booking

Open Inventory provides room and desk booking at `/<organization>/bookings`, with
configuration at `/<organization>/bookings/settings`. Existing inventory resources
can become rooms; calendar imports can also create inventory places with name,
location, capacity and equipment. Inventory stock quantities are unaffected.

Apply `npm run db:migrate` before starting the updated app. Migrations 0084–0088 add the booking tables, policies, displays, calendar connections,
editing commands, mail queue, push connections, participant responses and room-transfer reservations. Existing
loan reservations remain separate.

## Rooms and booking rules

Each room has a maximum advance window (1–366 days), maximum duration (15–1,440
minutes), optional capacity, guest opt-in and check-in grace period (0 disables
automatic release). Defaults preserve the original authenticated booking behavior.

The dashboard supports instant 15/30/60-minute meetings, planned meetings, daily
weekly and monthly series (2–52 occurrences within the booking horizon), participant
emails, reminders, editing, check-in, extension, early
end, cancellation and cancellation of the remaining series. Recurrence preserves
the browser's local wall-clock time across daylight-saving changes. All occurrences
are validated and reserved in one database transaction; a conflict rolls back the
entire local series. External delivery is per occurrence and may remain pending.

Half-open intervals allow adjacent meetings. A room row lock serializes conflicting
writes. A booking UUID plus payload hash makes identical retries safe. Native
bookings without check-in are released after their configured deadline. Imported
calendar events are only auto-released when the effective policy explicitly enables
external check-in, the event is writable and a fresh provider sync confirms it. Cancellation or early end of a connected
booking releases the interval only after the calendar provider acknowledges it.
Failed operations remain visible, block conflicting bookings, and retry with backoff.

## Permissions

- `assignments.read`: room schedules and display read endpoints; `read` API scope.
- `assignments.manage` for the resource: create and manage team bookings; `write`
  API scope. Room changes require this permission for every affected room. Imported
  events can be edited when their source grants write permission.
- `inventory.update`: room policy, display groups and public-booking configuration.
  Room-specific configuration also supports existing resource permission rules.
- `webhooks.manage`: calendar credentials, discovery, sync and disconnection.
- `inventory.create`: import calendars as new inventory places. Attaching to an
  existing room requires global `inventory.update` and no future local bookings.
- Read-only organizations cannot configure, book, synchronize or release rooms.

## Public booking and displays

Create a display with 1–20 rooms and choose single-room, list or grid layout. Options
include a PNG/JPEG/WebP logo (200 KB), light/dark theme, time zone, 12/24-hour time,
QR visibility, agenda visibility, meeting-title visibility and organizer visibility.
Public booking requires all three switches: organization, display and room.
It is disabled by default.

The kiosk link opens `/booking/<display-token>?mode=display` without login and receives live events, with
a 30-second polling fallback. Its read capability cannot create bookings. The QR uses a separate
signed guest capability restricted to that display's rooms. Optional daily rotation
expires the guest URL at midnight in the display time zone; refresh the device often
enough to show the current QR. **Rotate links** revokes both existing links. Removing
a display revokes access immediately.

Guests can book one meeting at a time and manage their own meetings using a random
browser-local key. Clearing browser storage loses management access; staff can still
manage the booking. Guests cannot create series. Successful guest mutations are
limited transactionally to 120 per display/hour and 30 per browser key/hour. There
is no anonymous access to unrelated inventory. Privacy switches are enforced on the
server. Public errors replace availability instead of presenting stale free rooms.

Permanent QR links can be printed as signs. Daily rotating links deliberately do
not offer a print action. The browser kiosk and paperlesspaper display show a shared
QR for a collection. QR generation runs locally; no QR service receives calendar data.

### Custom screen designs

Open **Booking settings → Displays → Edit**, enable **Use a custom design**, and
choose **Visual layout editor** or **HTML / CSS**. The print workspace links to
these displays. In visual mode, **Edit elements** opens the print layout editor
with the current display's sample data. Drag or resize elements, add formatted
text, QR codes, barcodes, images or nested layout groups. The template library
can copy an existing print template into the display. Choose a screen format on the canvas;
add a live text layer via **Add element → Add data field**, then drag or resize it.
Apply the layout, then save
the display to publish it. Switching modes retains the other mode's draft.
Disable the custom design to restore the standard layout.

Text placeholders include `[Room]`, `[Rooms]`, `[Status]`, `[Meeting]`, `[Until]`,
`[Organizer]`, `[Capacity]`, `[Attendees]`, `[Agenda]` and `[Updated]`. The QR uses the authorized booking
URL and an image element with no uploaded artwork uses the configured logo.
The TV, tablet and ePaper previews use the target aspect ratio with sample
meetings. The kiosk and the configured paperlesspaper display render the saved
design on their next refresh. The HTML / CSS mode provides a live source preview.

Use HTML layout elements with classes, IDs or inline styles. Text fields include
`{{display}}` and `{{updated}}`. An element with `data-repeat="rooms"` repeats
for each assigned room and exposes `{{room}}`, `{{status}}`, `{{until}}`,
`{{meeting}}`, `{{organizer}}`, `{{location}}` and `{{capacity}}`. Inside it,
`data-repeat="agenda"` repeats for upcoming events with `{{title}}`, `{{start}}` and
`{{end}}`. Use `data-slot="qr"` or `data-slot="logo"` on a span or div for the
configured booking QR or uploaded logo. Room elements expose a `data-status`
attribute (free, busy or unavailable). CSS media queries use the target viewport.
The iframe allows inline styles and embedded images. The host supplies the data
and enforces the display's privacy and QR settings.

## Google and Microsoft setup

Set these server environment variables (never put them in OpenIntegration settings):

```dotenv
BOOKING_BASE_URL=https://inventory.example.com
BOOKING_ENCRYPTION_KEY=<32 random bytes as hex or base64url>
BOOKING_GOOGLE_CLIENT_ID=...
BOOKING_GOOGLE_CLIENT_SECRET=...
BOOKING_MICROSOFT_CLIENT_ID=...
BOOKING_MICROSOFT_CLIENT_SECRET=...
```

`BOOKING_BASE_URL` is the canonical public origin, without a path. Production requires
HTTPS. Keep the encryption key stable and backed up: changing it requires reconnecting
calendars. Tokens and private iCal URLs are AES-256-GCM encrypted in the database.
Display signing secrets are separate per-display capabilities and rotate independently.

Register web-app OAuth callbacks exactly as follows:

- Google: `https://inventory.example.com/api/v1/bookings/oauth/google/callback`
- Microsoft: `https://inventory.example.com/api/v1/bookings/oauth/microsoft/callback`

Google uses `calendar.events` and `calendar.calendarlist.readonly`, offline access,
PKCE and one-time state bound to the signed-in administrator and organization.
Enable the Calendar API. Selecting the company room directory additionally uses
`admin.directory.resource.calendar.readonly`; enable the Admin SDK API and authorize
an account permitted to read the directory. A room already in the account's writable
calendar list is written directly. Other directory rooms are invited from the user's
primary calendar and remain pending until the resource accepts.

Microsoft uses delegated `Calendars.ReadWrite` and `offline_access`. Company room
discovery adds `Calendars.ReadWrite.Shared` and `Place.Read.All`, which may need administrator consent. Enable this option when accessing shared room calendars. Enable a web
redirect URI in the Entra application. Personal/shared writable calendars are edited
directly. Exchange Online room mailboxes are invited as resource attendees and must
accept the invitation. The connected account also needs permission to read each
selected room calendar. This implementation targets Microsoft Graph / Exchange
Online, not on-premises Exchange EWS.

Connect in **Booking settings → Calendar connections**, select calendars, then import
new rooms or attach a single calendar to an unused existing room. Only explicitly
selected calendars are imported. Disconnection is refused while future bookings
created here remain active; cancel and synchronize them first.

Google and Graph expanded events include recurring instances. Private meetings are
redacted. Free/transparent events do not reserve rooms. Provider-originated changes
and deletions are reconciled. Writes use deterministic Google event IDs or Graph
transaction IDs plus a persistent event property to recover lost responses. Room
invitations can be declined or remain pending; those states are shown in the UI.
There is no distributed transaction across Open Inventory and a remote calendar:
provider conflicts after a request remain visible and must be cancelled or retried.

## iCalendar

Add a public HTTPS `.ics` feed URL, then select/import it. Secret URLs are encrypted
and omitted from API responses. Redirects and private-network destinations are
rejected; DNS addresses are validated and pinned for the request. Feeds are bounded
to 2 MB, 5,000 events and 5,000 recurrence periods. Recurrence exceptions, overrides,
all-day events and time zones are handled by `node-ical`. iCal rooms are read-only;
there is no attempt to write back to a feed.

## Background operation

The Node runtime starts a worker every 30 seconds; remote calendars refresh at least
every five minutes and on demand when schedule coverage is missing. Mutations also
check remote availability before delivery. API requests use bounded timeouts and
pagination. A failed/incomplete sync does not report free availability. Worker jobs
are durable database rows; multiple app instances coordinate with PostgreSQL locks.

For serverless hosting, set `BOOKING_WORKER_ENABLED=false`, configure a random
`BOOKING_CRON_SECRET` of at least 32 characters, and call
`POST /api/internal/bookings/tick` with `Authorization: Bearer <secret>` every minute.
The endpoint accepts only the cron secret, not ordinary user or inventory tokens.
No-show precision depends on this cadence and external-provider availability.

## API

- `GET /api/v1/bookings?from=<ISO>&to=<ISO>&resourceId=<UUID>`: schedule, policies,
  room metadata, source and sync state. Default: next 24 hours; max range: 31 days.
  `settings=true` lets authorized administrators inspect configuration when a provider
  is unavailable, without requesting a live sync.
- `POST /api/v1/bookings`: `{id,resourceId,title,startsAt,endsAt,attendeeCount?,attendeeEmails?,reminderMinutes?,
  recurrence?:{frequency:"daily"|"weekly"|"monthly",monthlyMode?:"date"|"weekday",count?,until?:"YYYY-MM-DD",timeZone}}`.
- `PATCH /api/v1/bookings/:id`: `{action:"check-in"|"end"|"cancel"|"cancel-series"}`
  or `{action:"extend",endsAt:<ISO>}`. Series cancellation accepts
  `scope:"following"` (selected and later occurrences, the default) or `"future"`
  (all ongoing/future occurrences, including ones before the selection). Editing uses `{action:"edit",scope:"single"|"series",
  commandId:<UUID>,expectedUpdatedAt:<ISO>,title,startsAt,endsAt,attendeeCount,attendeeEmails,reminderMinutes,targetResourceId?,recurrence?}`.
  Recurrence has the same shape as creation; `null` ends the series after the selected
  occurrence. Omitting it preserves the existing rule. At least `count` or `until`
  is required; when both are present the earlier limit applies.
- `PUT /api/v1/bookings/rooms`: `{resourceId,enabled,capacity?,features?,policy?}`.
- `GET/POST/DELETE /api/v1/bookings/displays`: list, save, rotate/delete displays.
- `GET /api/v1/bookings/displays/:id/schedule`: privacy-filtered display data.
- `GET/PUT /api/v1/bookings/preferences`: organization-wide guest-booking switch.
- `GET/POST /api/v1/bookings/calendars`: connection status, discovery, imports,
  feed connections, sync and disconnection.
- `/api/booking/:token`: capability-scoped public schedule and guest mutations.
- `GET/POST /api/v1/bookings/jobs`: failed jobs and individual retries (`{kind,id}`).
- `GET/POST /api/bookings/rsvp/:token`: recipient-specific meeting details and response
  (`{response:"accepted"|"declined"|"tentative"}`).

## paperlesspaper OpenIntegration

See [the provider setup](../integrations/paperlesspaper/README.md). Choose the new
**Room group / configured display** view and select a display from Open Inventory.
This uses the server's branding, privacy, QR and grouping settings. The original
single-room view remains available with its authenticated dashboard QR.

The integration is a standalone provider package, not a route served by Next.js.
Deploy `integrations/paperlesspaper` to the paperlesspaper integration provider and
configure an inventory API token with `read` + `assignments.read`. Physical screen
refresh frequency is controlled by paperlesspaper; the content-push connection can request a new render, but cannot wake a sleeping device.

## Validation

```sh
npm run test:bookings
TEST_DATABASE_URL=postgresql://localhost/test_inventory npm run test:bookings
npm run test:paperlesspaper
npm run qa:paperlesspaper
npm run typecheck
```

Database tests create and remove isolated schemas in the explicitly supplied test
DB. They apply the actual migrations and exercise races, tenant boundaries, policies,
series rollback, guest ownership/revocation, no-shows and lost external responses.
Provider contracts use mocked HTTP responses; live OAuth and real room-mailbox
acceptance require configured accounts and are not covered by local verification.

Provider references: [Google Calendar events](https://developers.google.com/workspace/calendar/api/v3/reference/events),
[Microsoft shared calendar events](https://learn.microsoft.com/en-us/graph/outlook-create-event-in-shared-delegated-calendar).


## Editing, invitations and reminders

Bookings can be renamed, rescheduled and moved to another room, including participant emails and reminder
lead time. The editor checks the loaded revision to avoid silently overwriting a
concurrent change. Repeating bookings support daily, weekly and monthly rules.
Monthly rules keep the original date (clamped at month end) or weekday ordinal.
“Following meetings” edits the selected occurrence and later confirmed occurrences;
earlier occurrences remain unchanged. Changes are checked atomically for policy,
capacity and conflicts. Pending calendar moves reserve the union of old and new
intervals until the remote change is acknowledged. A room change reserves both rooms
until the destination accepts and the original calendar confirms cancellation.
A move from a local room to a connected calendar also cancels the original local
email invitation once the destination accepts. Retries reuse the destination event,
including after an interrupted request or a
failed source cancellation. Rooms and connections with pending transfers cannot be
removed. Local-only changes complete atomically.

The editor can replace a daily/weekly/monthly rule, change the occurrence count or
inclusive end date, or end the series after the selected occurrence. The limit is
52 generated occurrences; a longer date range is rejected rather than truncated.
Series cancellation explicitly distinguishes the selected and following meetings
from all ongoing/future meetings in that series.

Imported Google and Microsoft meetings expose editing when the provider indicates
organizer/edit permission and the mapped calendar is directly writable. Private
meetings and read-only calendars stay protected. Provider rejection remains visible
as a failed job. Participant responses from Google/Microsoft are reconciled on sync.

Local invitations and cancellations are queued transactionally and sent as iCalendar
messages with a stable UID and increasing sequence. Connected calendars send their
own invitations to the entered participants. Email reminders use the application
mail worker for both kinds. Configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, optional
`SMTP_USER`/`SMTP_PASSWORD`, and `NOTIFICATION_EMAIL_FROM`. No participant email
addresses are exposed on public or display schedules. Guests cannot send invitations.
Each local invitation contains a signed, recipient-specific web response link.
Participants can accept, decline or choose tentative without an account. The link
reveals only that meeting and the recipient's current response; it expires when the
meeting ends, is cancelled, or changes room/time. Responses appear in the booking
list. Local replies are collected through this link; incoming email/iCalendar REPLY
messages are not ingested. Google/Microsoft invitations use the provider's reply flow.

Failed jobs retry with backoff. Booking settings list failed email, calendar write,
synchronization, subscription and paperlesspaper push jobs with their reason and
next retry. An authorized operator can retry one job without resending completed
jobs. Viewing requires `inventory.update`; retrying also requires `webhooks.manage`
for synchronization/subscriptions, or `assignments.manage` for delivery jobs.
SMTP is at-least-once delivery: a crash after SMTP acceptance can produce a duplicate.
Guest owners can check in, extend an active booking by 15 minutes, end or cancel it.

## Live updates

`/api/v1/bookings/events` and `/api/booking/:token/events` stream scoped change
notifications using PostgreSQL LISTEN/NOTIFY. Authorization is rechecked, streams
reconnect periodically, and the browser retains polling as fallback. The worker
also listens for changes and drains queued mail, calendar writes and content pushes.
Deploy PostgreSQL connections that support session LISTEN (not a transaction-only
pooler), and disable reverse-proxy buffering for these SSE routes. Serverless
installations still require the documented external cron to drain scheduled jobs.

With a public HTTPS `BOOKING_BASE_URL`, the worker automatically registers and
renews Google event watches and Microsoft own-mailbox subscriptions. Callbacks under
`/api/bookings/calendar-hooks/:id` authenticate a per-watch secret and invalidate
stored synchronization freshness. Google watches read the actual room calendar.
Microsoft delegated access cannot subscribe to someone else's room mailbox.
Optionally configure application credentials for room-mailbox push in one explicitly
bound Open Inventory organization:

```dotenv
BOOKING_MICROSOFT_PUSH_ORGANIZATION_ID=<Open Inventory organization UUID>
BOOKING_MICROSOFT_PUSH_TENANT_ID=<Entra tenant UUID>
BOOKING_MICROSOFT_PUSH_CLIENT_ID=<application client ID>
BOOKING_MICROSOFT_PUSH_CLIENT_SECRET=<application secret>
```

Grant the application Microsoft Graph application `Calendars.Read` permission with
administrator consent and configure Exchange application mailbox access for the
intended rooms. The application token registers subscriptions against
`users/<room-mailbox>/events`; existing subscriptions renew using [Graph PATCH](https://learn.microsoft.com/en-us/graph/api/subscription-update?view=graph-rest-1.0). Ordinary calendar reads and writes continue to use
the connected user's delegated token. These credentials are server-only and are
never returned to the browser. Without them, room calendars poll. iCalendar feeds
always poll. A subscription failure does not disable polling and appears in settings.

See [Graph Outlook notification permissions](https://learn.microsoft.com/en-us/graph/outlook-change-notifications-overview)
and [application token acquisition](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-client-creds-grant-flow).

## paperlesspaper content push

Apply migration 0086 and deploy OpenIntegration version 0.4 or newer. Its manifest
requests `paper:content:write` and `paper:delivery:read`, and declares the same-origin
HTTPS callback `./api/paper-status`. On the integration provider, set
`BOOKING_PUSH_CALLBACK_BASE_URL` to this Open Inventory instance's base URL. The
backend exchanges grants only with the fixed official paperlesspaper API.

1. Configure the **Room group / configured display** view, save the paper in
   paperlesspaper and reopen its settings.
2. In Open Inventory booking settings, generate a display pairing code (10-minute,
   single-use). Paste it into **Push connection** in the integration settings.
3. Connect and save the paper settings. The selected display is updated to the
   display named by the pairing code. Credentials stay encrypted on the server.

Bookings, configuration changes and time transitions submit an idempotent refresh
request. The render page fetches current booking data. Delivery callbacks are
validated and deduplicated, and settings show individual frame events. A content
submission confirms acceptance, not screen refresh; a synced event concerns its
named frame only. Hardware must be online and awake to retrieve the prepared image.

Protocol references: [paperlesspaper content push](https://docs.paperlesspaper.de/open-integration/webhooks),
[delivery callbacks](https://docs.paperlesspaper.de/open-integration/webhook-reference),
[Microsoft subscription limitations](https://learn.microsoft.com/en-us/graph/outlook-change-notifications-overview).


## Workplace booking (migration 0088)

`/bookings/find` searches enabled resources by interval, people, equipment (comma-separated),
building, floor and kind: room, desk, parking or equipment. Results distinguish available,
occupied, unavailable, policy-restricted, read-only and unknown calendar state. The server
refreshes matching connected calendars before reporting availability. Inventory resources
whose status is not `available` cannot receive new bookings. Resource status updates notify
booking clients and displays; paperlesspaper OpenIntegration renders these as unavailable.

Book from a search result or from the resource panel on `/map?resource=<UUID>`.
Room footprints linked to an inventory resource also open this booking panel. Existing
floor plans and placements remain the source of map geometry.

Booking settings include organization defaults and building overrides. Blank fields inherit;
resource-specific rules apply when “inherit policy” is disabled. Previously configured room
policies remain explicit overrides after migration. `GET/PUT /api/v1/bookings/policies`
requires `inventory.update`. An empty policy object resets a scope to inherited defaults.
Rules are enforced on the server, including public guest bookings.

External no-show release is opt-in (`externalCheckIn`, plus a nonzero `checkInGraceMinutes`).
It applies to writable direct calendar events, not iCal/read-only feeds. Enabling the rule
does not retroactively release meetings that already started. Provider cancellation must
succeed before the interval becomes free. Worker cadence and provider connectivity still
limit timing precision.

`/bookings/reports` and `GET /api/v1/bookings/reports` provide per-resource bookings,
reserved minutes, check-ins, no-shows, cancellations, pending operations and spontaneous
local bookings (created within 15 minutes of starting). CSV uses `format=csv`. Reports
require both `inventory.update` and `assignments.read`; range limit is 366 days, 500
resources and 10,000 booking records. Overlapping reservations are merged for occupancy;
its denominator is all clock hours in the selected interval, not configured working hours.
Check-in-confirmed time is not sensor-measured attendance. Pending operations are separate
from confirmed usage, and imported event creation time is not treated as booking lead time.

Pending room changes can be cancelled, or rolled back with
`PATCH /api/v1/bookings/<id>` and `{ "action": "abort-move" }`. Both room permissions are
required. The source hold remains until restoration/destination cleanup succeeds. Legacy
transfers lacking an original snapshot can be cancelled but cannot be rolled back.
Retries recover provider writes whose acknowledgement was lost.

External recurring bookings continue to synchronize as individual occurrences; this release
does not implement native provider series. Live OAuth/provider and physical display checks
require configured credentials and authorized test targets.
