import { getJson } from "../lib/http.js";
import { inventoryApiUrl } from "../lib/connection.js";
export default async function handler({ query, request }) {
  if (
    request?.method !== "POST" ||
    !/^[a-f0-9]{64}$/.test(query.pairCode) ||
    typeof query.grant !== "string" ||
    query.grant.length > 8192
  )
    throw new Error("Invalid pairing request.");
  const base = inventoryApiUrl(process.env.BOOKING_PUSH_CALLBACK_BASE_URL);
  return getJson(
    `${base.replace(/\/api\/v1$/, "")}/api/bookings/paperless/connect`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pairCode: query.pairCode, grant: query.grant }),
      maxBytes: 4096,
    },
  );
}
