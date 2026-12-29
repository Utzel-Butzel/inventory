import { getJson } from "../lib/http.js";
import { inventoryApiUrl } from "../lib/connection.js";
export default async function handler({ query, request }) {
  if (request?.method !== "POST") throw new Error("POST required.");
  const authorization =
    request.headers?.get?.("authorization") ?? request.headers?.authorization;
  if (typeof authorization !== "string" || authorization.length > 8192)
    throw new Error("Callback authorization required.");
  const base = inventoryApiUrl(process.env.BOOKING_PUSH_CALLBACK_BASE_URL);
  return getJson(
    `${base.replace(/\/api\/v1$/, "")}/api/bookings/paperless/status`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: authorization,
      },
      body: JSON.stringify(query),
      maxBytes: 4096,
    },
  );
}
