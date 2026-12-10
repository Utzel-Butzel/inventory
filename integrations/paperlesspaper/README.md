# Open Inventory for Paperlesspaper

## Room booking displays

Version 0.4 supports content push and includes **Room group / configured display** alongside the single-room
and stock views. Single-room, list and grid layouts support branding, time format,
privacy settings and shared guest QR codes configured in Open Inventory. German
and English, landscape and portrait, 800×480, 480×800, 1600×1200 and 1200×1600
are supported.

1. Apply migrations 0084–0086 (`npm run db:migrate`).
2. Enable bookable resources and create a display under **Room booking → Booking
   settings**. For anonymous QR booking, enable it for the organization, display
   and each participating room.
3. Deploy this directory to your trusted integration provider using the sync
   command below. The manifest remains `/open-inventory/config.json`.
4. Enter the instance URL and a `read` API key with `assignments.read`.
5. Choose **Room group / configured display**, load options, select a display,
   save and assign the paper to a frame. Its layout, logo and privacy options come
   from Open Inventory. Daily QR rotation follows the display time zone.

The original **Room booking** view still selects one resource directly and uses
an authenticated dashboard QR. Choose the configured-display view for anonymous
booking, privacy controls and multiple rooms.

The adapter reads `/api/v1/bookings` or `/api/v1/bookings/displays/:id/schedule`.
Incomplete, malformed, stale and failed responses never become a free status.
The API token stays in server-side provider requests and is never in a QR code.
Signed QR links are deliberately shareable booking capabilities; rotating the
links in Open Inventory revokes them. Keep the instance URL and public booking
origin consistent.

Open Inventory synchronizes configured Google, Microsoft and iCal calendars and
handles booking rules, series and no-show release; see the [booking guide](../../docs/room-bookings.md).
Optional content push requests a fresh render. Sleeping displays still retrieve
images on their own schedule; push cannot wake them. The visible retrieval time is essential because e-paper cannot
update between refreshes. Use a suitable refresh interval, especially around
midnight with rotating QR links. No touch support is assumed.

To regenerate the standalone QR encoder from the app's existing implementation:

```sh
node scripts/sync-paperlesspaper-qr.mjs
```

This directory is the canonical source of the **Open Inventory** Paperlesspaper
Open Integration. It is independent of the Next.js app and can be copied into
`paperlesspaper-integrations/applications/open-inventory/` without changing imports.
It uses the same manifest, settings protocol, server-side data adapter and shared
dashboard renderer as the other Paperlesspaper integrations.

## Setup in Paperlesspaper

1. Install `<integration-provider-url>/open-inventory/config.json`.
2. Open its settings and enter your **Open Inventory instance URL** and **API key**.
   Use an Open Inventory token (`inv_…`) with the `read` scope. User-linked tokens
   additionally need the user's `stock.read` permission. The token's organization
   determines the inventory. Both `https://inventory.example.com` and
   `https://inventory.example.com/api/v1` work, including a deployment subpath.
3. Select **Test connection & load items**, then all stock-tracked items or one item.
4. Choose the overview or low/empty-stock view, optional name/SKU filter, row limit,
   title and time zone. Save the paper and assign it to a frame.

All configuration lives in the Paperlesspaper settings page. The API key is stored
as a normal integration setting, matching the other API-key integrations; the
password input masks it visually, it is not a separate server-side secret vault.
Connection tests and rendering send credentials in JSON POST bodies to this
provider. Only its backend sends the key to Open Inventory, as a Bearer header.
Credentials are never put into URLs or returned in adapter responses. Use a trusted
provider and HTTPS. The adapter is read-only and does not create webhooks or bookings.

## Data and refresh

The adapter reads `GET /api/v1/stock`, using its actual `items` response. It shows
**recorded on-hand stock**, minimum stock and outstanding purchase quantities,
not reservation-adjusted availability. Only stock-tracked items are included.
Unknown values stay unknown. Low stock means a positive quantity at or below a
positive minimum; zero/negative stock is marked empty. Items are ordered empty,
low, unknown, then OK. Overview metrics count items and never add unlike units.
Single-item metrics retain that item's own values; family parent quantities may
already include variants according to Open Inventory's own stock model.

The name/SKU filter applies to the all-items view. The low-stock view additionally
filters displayed rows, while summary metrics describe the selected scope.
The display discloses rows omitted by the configured limit or available screen space.
Requests are bounded to 2 MiB, 5,000 stock items and the shared transport deadline.
Oversized or malformed responses fail visibly instead of showing partial totals.

Fresh data is fetched when Paperlesspaper renders the paper, according to the
host's refresh schedule or a configured booking content push. A sleeping display
cannot be woken by push.
The footer shows retrieval time. Connection errors replace the previous dashboard;
sample data is used only when explicitly enabled and is always labelled.

Private/LAN sources require reachability from the integration provider and its
existing operator allowlist, for example:

```sh
PAPERLESSPAPER_PRIVATE_API_ORIGINS=http://inventory.local:3000
```

Public sources require HTTPS. Authenticated redirects are refused; use the final
instance URL. Custom CA certificates use `NODE_EXTRA_CA_CERTS`; TLS stays verified.

## Develop and deploy

Run the adapter tests from the Open Inventory repository:

```sh
node --test tests/paperlesspaper-integration.test.mjs
node scripts/check-paperlesspaper-integration.mjs ../paperlesspaper-integrations
```

The browser check uses an isolated copy of the production integration server,
renders the stock and room preview variants at four display sizes,
processes the smaller previews for Spectra 6, tests host updates and error states,
decodes the room QR codes and exercises the settings page. It uses Chrome and the existing integrations
toolchain, writes previews to `screenshots/` and a report to
`output/paperlesspaper/check.json`.

Use the Paperlesspaper toolkit installed in the integrations repository to check
or preview this directory directly:

```sh
node ../paperlesspaper-integrations/node_modules/@paperlesspaper/openintegration/dist/cli.js check integrations/paperlesspaper/config.json
node ../paperlesspaper-integrations/node_modules/@paperlesspaper/openintegration/dist/cli.js dev integrations/paperlesspaper/config.json
```

Copy to the integration server checkout (this refuses to overwrite different
existing files unless `--replace` is given):

```sh
node scripts/sync-paperlesspaper-integration.mjs ../paperlesspaper-integrations
```

The provider automatically discovers the `open-inventory` folder. Deploy that
provider through its normal deployment process. The Open Inventory Next.js server
does not serve or execute this standalone integration directory.

The render and settings pages use the provider's standard `/assets/` runtime.
The bundled `assets/paperless.css`, `assets/paperless.iife.js` and Open Sans fonts
also let the toolkit preview this source folder independently. The two runtime
files are unmodified build outputs recorded in `assets/vendor.json`; update them
from the canonical `paperlesspaper-openintegration` build. Do not edit generated
bundles. The fonts retain their bundled license.
`lib/http.js` is a self-contained snapshot of the integrations repository's shared
`applications/_shared/dashboard-api.js` transport. The icon is the existing Open
Inventory SVG, rasterized to a transparent PNG.


### Optional booking content push (v0.4)

On this integration provider set `BOOKING_PUSH_CALLBACK_BASE_URL` to the fixed
Open Inventory base URL. It is intentionally a server setting; the browser cannot
choose a grant or callback forwarding destination. If Inventory is on a private
network, explicitly allow its exact origin with `PAPERLESSPAPER_PRIVATE_API_ORIGINS`.
The provider's manifest, settings, render and callback URLs themselves must be public
HTTPS on port 443 for paperlesspaper. Deploy a server that executes `api/*.js` POST
handlers with the original request headers (including callback Authorization).

Save the configured-display paper first, reopen its settings, generate a pairing
code in Open Inventory's booking settings and enter it in **Push connection**.
After connecting, save the settings again. Connection grants are single-use; no
permanent credentials are stored in the iframe, paper settings or logs. The provider
forwards callbacks to the fixed inventory server for validation and durable storage.
The full setup and device wake-up limitations are described in
[room booking documentation](../../docs/room-bookings.md#paperlesspaper-content-push).


### Custom booking screen layouts

Version 0.5 supports the HTML/CSS design saved in Open Inventory for a configured
booking display. Select **Room group / configured display** and pick that display.
The device uses the saved design on its next refresh. The editor's ePaper preview
uses the same template renderer. Physical colour reproduction and refresh timing
depend on the paired device.

### Visual screens and stock layouts (0.6)

Run `npm run build:paperlesspaper` in the inventory repository before packaging
this directory. The sync and QA scripts also build the portable display renderer
and its font assets. Copy the complete integration, including `assets/artwork`.

* Configured room displays use the visual or HTML design published in Booking
  settings. They need the same calendar/display read permissions as before.
* For stock, low stock or a single room, choose **Visual template** in the Paper
  settings, load the template list and select a saved Open Inventory layout.
  **Preview template with display data** renders the current selection with its stock filters or room schedule.
  In the layout editor choose a screen format and add live fields from the element palette.
  Reading templates also requires `labels.read` on the token. **Open in layout
  editor** opens that template in Inventory. With no selection it creates a new
  template. Save it there, reload the list, then select it and save the Paper.
  Edit or create stock layouts directly in Inventory's print workspace with
  **Edit as ePaper template** or **New ePaper template**. These templates are
  shared. Saving a change updates papers referencing them on the next refresh.
* Stock fields include `[StockList]`, `[Metrics]`, `[Total]`, `[Minimum]`,
  `[OnOrder]`, `[Quantity]`, `[Unit]` and `[Updated]`. The data follows the
  resource, search, low-stock and maximum-row settings of the Paper.
* Choose **HTML / CSS** in Paper settings for source editing and a live preview
  with sample data. Stock rows use `data-repeat="items"`; room rows use
  `data-repeat="rooms"`. Choose **Default** to restore the standard design.
