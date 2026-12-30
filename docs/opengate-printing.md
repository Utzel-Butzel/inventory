# OpenGate and the Brother PT-P710BT

After migration `0091_opengate_printers.sql`, deploy Inventory and use the OpenGate Brother P-touch CUBE build 0.5.0 or later. Each Gate uses one printer-specific credential. The browser only needs an Inventory session. The ESP32-S3 connects out to Inventory over HTTPS on port 443 and synchronizes its clock over NTP. No inbound port forwarding, local desktop agent or browser printing permission is needed.

## Pair once

1. Flash the CUBE Gate, connect it to Wi-Fi and plug the powered PT-P710BT into its USB host port. Verify the model on the device page. The PT-P910BT has a different raster format and cannot use this integration.
2. In **Labels → Shared printer → Pair OpenGate**, an administrator with `tokens.manage` enters a descriptive name and selects the loaded laminated TZe tape width. The Gate cannot measure the tape width. Create a code and copy it before switching networks. Codes are single-use, expire after ten minutes and can be withdrawn before use.
3. Join the Gate’s setup Wi-Fi `OpenGate-CUBE` with `opengate-local` in a trusted location. Open [pairing](http://192.168.4.1/inventory). Check the HTTPS hostname, paste the code and choose **Pair with Inventory**. Press BOOT on the running Gate within 60 seconds. The Gate restarts after saving its credential. Only the one-time code passes through this local HTTP form.
4. Return to your usual network. In **Labels → Shared printer**, choose the named Gate. Wait for **Ready**, choose a matching template and print a single label. Check its physical output before starting a series. A submitted receipt confirms USB transfer only.
5. The destination is remembered per browser, user and organization. All built-in user roles have `labels.read`. Custom roles need this permission. Read-only organizations cannot print.

Disable a device using **Shared printer → Set up shared printer**. This revokes the device credential and cancels queued jobs. For local reuse, disconnect it in Inventory first, then use **Unpair and restart** on the Gate’s setup network and confirm with BOOT. This restores RAW TCP printing and any previously enabled HTTP printing. To change tape width, disable, unpair and pair with the new width.

## Delivery and recovery

The authenticated browser submits validated P-touch rasters to `POST /api/v1/label-print-jobs`. The usual per-printer queue, limits and request IDs apply. The Gate reports its USB state to `POST /api/v1/label-print-agent/opengate`. A ready device can claim one job. Its response is the job UUID, one space and the byte count. The device reserves USB and starts exactly one binary transfer with `POST /api/v1/label-print-agent/opengate/job`. Cancellation before start prevents dispatch. The Gate sends its receipt to `POST /api/v1/label-print-agent/ack`. If a transfer breaks, check the physical label before submitting another job. Only receipts are retried. Revoke a lost device in Inventory.

Run `npm run test:shared-printing` with `TEST_DATABASE_URL` pointing to an isolated PostgreSQL database to exercise device pairing, queue authorization, concurrent downloads, cancellation and revocation.
