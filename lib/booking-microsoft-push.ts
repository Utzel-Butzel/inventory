import "server-only";
import { z } from "zod";
import {
  boundedCalendarText,
  CalendarProviderError,
  type CalendarCredentials,
} from "@/lib/booking-calendar-provider";
const cached = new Map<string, CalendarCredentials>();
export function microsoftRoomPushConfigured(org: string) {
  return (
    process.env.BOOKING_MICROSOFT_PUSH_ORGANIZATION_ID === org &&
    z.string().uuid().safeParse(process.env.BOOKING_MICROSOFT_PUSH_TENANT_ID)
      .success &&
    Boolean(
      process.env.BOOKING_MICROSOFT_PUSH_CLIENT_ID &&
      process.env.BOOKING_MICROSOFT_PUSH_CLIENT_SECRET,
    )
  );
}
export async function microsoftRoomPushCredentials(org: string) {
  if (!microsoftRoomPushConfigured(org))
    throw new CalendarProviderError("calendar-not-configured", 503);
  const tenant = process.env.BOOKING_MICROSOFT_PUSH_TENANT_ID!,
    clientId = process.env.BOOKING_MICROSOFT_PUSH_CLIENT_ID!,
    key = `${org}:${tenant}:${clientId}`;
  const previous = cached.get(key);
  if (previous?.expiresAt && previous.expiresAt > Date.now() + 60000)
    return previous;
  const response = await fetch(
    `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: process.env.BOOKING_MICROSOFT_PUSH_CLIENT_SECRET!,
        grant_type: "client_credentials",
        scope: "https://graph.microsoft.com/.default",
      }),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      cache: "no-store",
    },
  );
  if (!response.ok)
    throw new CalendarProviderError("calendar-application-permission", 503);
  const token = z
    .object({
      access_token: z.string().min(1),
      expires_in: z.number().positive(),
    })
    .parse(JSON.parse(await boundedCalendarText(response)));
  const credentials = {
    accessToken: token.access_token,
    expiresAt: Date.now() + token.expires_in * 1000,
  };
  cached.set(key, credentials);
  return credentials;
}
