import "server-only";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { z } from "zod";
import ical from "node-ical";
import {
  isPrivateWebhookAddress,
  validateWebhookTargetUrl,
} from "@/lib/webhook-contract";

export type CalendarProvider = "google" | "microsoft" | "ical";
export type CalendarCredentials = {
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  url?: string;
};
export type RemoteCalendar = {
  id: string;
  name: string;
  location: string;
  capacity: number | null;
  features: string;
  timeZone: string;
  mode: "direct" | "room" | "read-only";
};
export type RemoteEvent = {
  id: string;
  uid: string | null;
  title: string;
  organizer: string;
  attendeeCount: number;
  startsAt: Date;
  endsAt: Date;
  ownId: string | null;
  editable?: boolean;
  attendeeEmails?: string[];
  attendeeResponses?: Record<
    string,
    "accepted" | "declined" | "tentative" | "pending"
  >;
};
export class CalendarProviderError extends Error {
  constructor(
    public code: string,
    public status = 502,
  ) {
    super(code);
  }
}
const MAX_BYTES = 2 * 1024 * 1024;
export async function boundedCalendarText(response: Response) {
  if (Number(response.headers.get("content-length") ?? 0) > MAX_BYTES)
    throw new CalendarProviderError("calendar-too-large");
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_BYTES)
        throw new CalendarProviderError("calendar-too-large");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return Buffer.concat(chunks).toString("utf8");
}
const oauthConfig = (provider: Exclude<CalendarProvider, "ical">) => {
  const prefix = provider === "google" ? "BOOKING_GOOGLE" : "BOOKING_MICROSOFT";
  const id = process.env[`${prefix}_CLIENT_ID`],
    secret = process.env[`${prefix}_CLIENT_SECRET`];
  if (
    !id ||
    !secret ||
    !process.env.BOOKING_ENCRYPTION_KEY ||
    !process.env.BOOKING_BASE_URL
  )
    throw new CalendarProviderError("calendar-not-configured", 503);
  return { id, secret };
};
export function calendarProviderConfigured(
  provider: Exclude<CalendarProvider, "ical">,
) {
  try {
    oauthConfig(provider);
    return true;
  } catch {
    return false;
  }
}
export function calendarOAuthUrl(
  provider: Exclude<CalendarProvider, "ical">,
  redirectUri: string,
  state: string,
  challenge: string,
  workspace: boolean,
) {
  const { id } = oauthConfig(provider);
  const url = new URL(
    provider === "google"
      ? "https://accounts.google.com/o/oauth2/v2/auth"
      : "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
  );
  const scopes =
    provider === "google"
      ? [
          "https://www.googleapis.com/auth/calendar.events",
          "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
          ...(workspace
            ? [
                "https://www.googleapis.com/auth/admin.directory.resource.calendar.readonly",
              ]
            : []),
        ]
      : [
          "offline_access",
          "Calendars.ReadWrite",
          ...(workspace
            ? ["Calendars.ReadWrite.Shared", "Place.Read.All"]
            : []),
        ];
  Object.entries({
    client_id: id,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: scopes.join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(provider === "google"
      ? { access_type: "offline", prompt: "consent" }
      : {}),
  }).forEach(([key, value]) => url.searchParams.set(key, value));
  return url.toString();
}
export async function calendarOAuthToken(
  provider: Exclude<CalendarProvider, "ical">,
  params: Record<string, string>,
): Promise<CalendarCredentials> {
  const { id, secret } = oauthConfig(provider);
  const response = await fetch(
    provider === "google"
      ? "https://oauth2.googleapis.com/token"
      : "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        ...params,
        client_id: id,
        client_secret: secret,
      }),
      signal: AbortSignal.timeout(15000),
      redirect: "error",
      cache: "no-store",
    },
  );
  if (!response.ok)
    throw new CalendarProviderError("calendar-authorization-failed", 401);
  const token = z
    .object({
      access_token: z.string(),
      refresh_token: z.string().optional(),
      expires_in: z.number(),
    })
    .parse(JSON.parse(await boundedCalendarText(response)));
  return {
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt: Date.now() + token.expires_in * 1000,
  };
}
const origins = new Set([
  "https://www.googleapis.com",
  "https://admin.googleapis.com",
  "https://graph.microsoft.com",
]);
async function api(
  credentials: CalendarCredentials,
  url: string,
  method = "GET",
  body?: unknown,
  allow404 = false,
): Promise<unknown> {
  if (!origins.has(new URL(url).origin))
    throw new CalendarProviderError("calendar-invalid-pagination");
  const response = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${credentials.accessToken}`,
      "Content-Type": "application/json",
      Prefer: 'outlook.timezone="UTC"',
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
    redirect: "error",
    cache: "no-store",
  });
  if (allow404 && (response.status === 404 || response.status === 410))
    return null;
  if (!response.ok)
    throw new CalendarProviderError(
      response.status === 429
        ? "calendar-rate-limited"
        : response.status === 401 || response.status === 403
          ? "calendar-permission-denied"
          : response.status === 409
            ? "calendar-duplicate"
            : "calendar-request-failed",
      response.status,
    );
  const text = await boundedCalendarText(response);
  return text ? JSON.parse(text) : null;
}
const listSchema = z
  .object({
    items: z.array(z.unknown()).optional(),
    value: z.array(z.unknown()).optional(),
    nextPageToken: z.string().optional(),
    "@odata.nextLink": z.string().url().optional(),
  })
  .refine(
    (value) => Array.isArray(value.items) || Array.isArray(value.value),
    "Missing calendar collection",
  );
async function pages(
  credentials: CalendarCredentials,
  url: string,
): Promise<unknown[]> {
  let next: string | undefined = url;
  const items: unknown[] = [];
  for (let i = 0; next && i < 25; i++) {
    const page = listSchema.parse(await api(credentials, next));
    items.push(...(page.items ?? page.value ?? []));
    if (items.length > 5000)
      throw new CalendarProviderError("calendar-too-large");
    next = page["@odata.nextLink"];
    if (page.nextPageToken) {
      const u = new URL(url);
      u.searchParams.set("pageToken", page.nextPageToken);
      next = u.toString();
    }
  }
  if (next) throw new CalendarProviderError("calendar-too-large");
  return items;
}
export async function discoverRemoteCalendars(
  provider: CalendarProvider,
  credentials: CalendarCredentials,
  workspace: boolean,
): Promise<RemoteCalendar[]> {
  if (provider === "ical")
    return [
      {
        id: "feed",
        name: "iCalendar",
        location: "",
        capacity: null,
        features: "",
        timeZone: "Europe/Berlin",
        mode: "read-only",
      },
    ];
  if (provider === "google") {
    const personal = (
      await pages(
        credentials,
        "https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=250",
      )
    ).map((raw) => {
      const c = z
        .object({
          id: z.string(),
          summary: z.string().optional(),
          location: z.string().optional(),
          timeZone: z.string().optional(),
          accessRole: z.string(),
        })
        .parse(raw);
      return {
        id: c.id,
        name: c.summary ?? c.id,
        location: c.location ?? "",
        timeZone: c.timeZone ?? "Europe/Berlin",
        capacity: null as number | null,
        features: "",
        mode: (["owner", "writer"].includes(c.accessRole)
          ? "direct"
          : "read-only") as RemoteCalendar["mode"],
      };
    });
    if (!workspace) return personal;
    const directory = await pages(
      credentials,
      "https://admin.googleapis.com/admin/directory/v1/customer/my_customer/resources/calendars?maxResults=500",
    );
    for (const raw of directory) {
      const c = z
        .object({
          resourceEmail: z.string(),
          resourceName: z.string(),
          buildingId: z.string().optional(),
          floorName: z.string().optional(),
          capacity: z.number().optional(),
          userVisibleDescription: z.string().optional(),
        })
        .parse(raw);
      const found = personal.find((p) => p.id === c.resourceEmail);
      if (found) {
        found.capacity = c.capacity ?? null;
        found.location = [c.buildingId, c.floorName]
          .filter(Boolean)
          .join(" / ");
        found.features = c.userVisibleDescription ?? "";
      } else
        personal.push({
          id: c.resourceEmail,
          name: c.resourceName,
          location: [c.buildingId, c.floorName].filter(Boolean).join(" / "),
          capacity: c.capacity ?? null,
          features: c.userVisibleDescription ?? "",
          timeZone: "Europe/Berlin",
          mode: "room",
        });
    }
    return personal;
  }
  const personal = (
    await pages(
      credentials,
      "https://graph.microsoft.com/v1.0/me/calendars?$top=100",
    )
  ).map((raw) => {
    const c = z
      .object({
        id: z.string(),
        name: z.string(),
        canEdit: z.boolean().optional(),
      })
      .parse(raw);
    return {
      id: c.id,
      name: c.name,
      location: "",
      capacity: null as number | null,
      features: "",
      timeZone: "Europe/Berlin",
      mode: (c.canEdit ? "direct" : "read-only") as RemoteCalendar["mode"],
    };
  });
  if (workspace)
    for (const raw of await pages(
      credentials,
      "https://graph.microsoft.com/v1.0/places/microsoft.graph.room?$top=100",
    )) {
      const c = z
        .object({
          emailAddress: z.string(),
          displayName: z.string(),
          building: z.string().nullish(),
          floorLabel: z.string().nullish(),
          capacity: z.number().nullish(),
          tags: z.array(z.string()).optional(),
        })
        .parse(raw);
      personal.push({
        id: c.emailAddress,
        name: c.displayName,
        location: [c.building, c.floorLabel].filter(Boolean).join(" / "),
        capacity: c.capacity ?? null,
        features: c.tags?.join(", ") ?? "",
        timeZone: "Europe/Berlin",
        mode: "room",
      });
    }
  return personal;
}
const googleEvent = z.object({
  id: z.string(),
  iCalUID: z.string().optional(),
  status: z.string().optional(),
  transparency: z.string().optional(),
  summary: z.string().optional(),
  visibility: z.string().optional(),
  guestsCanModify: z.boolean().optional(),
  start: z
    .object({
      dateTime: z.string().optional(),
      date: z.string().optional(),
      timeZone: z.string().optional(),
    })
    .optional(),
  end: z
    .object({
      dateTime: z.string().optional(),
      date: z.string().optional(),
      timeZone: z.string().optional(),
    })
    .optional(),
  organizer: z
    .object({
      self: z.boolean().optional(),
      displayName: z.string().optional(),
      email: z.string().optional(),
    })
    .optional(),
  attendees: z
    .array(
      z.object({
        email: z.string().optional(),
        resource: z.boolean().optional(),
        self: z.boolean().optional(),
        responseStatus: z.string().optional(),
      }),
    )
    .optional(),
  extendedProperties: z
    .object({
      private: z.object({ openInventoryId: z.string().optional() }).optional(),
    })
    .optional(),
});
const msEvent = z.object({
  id: z.string(),
  iCalUId: z.string().optional(),
  subject: z.string().optional(),
  sensitivity: z.string().optional(),
  isCancelled: z.boolean().optional(),
  isOrganizer: z.boolean().optional(),
  showAs: z.string().optional(),
  start: z.object({ dateTime: z.string(), timeZone: z.string() }),
  end: z.object({ dateTime: z.string(), timeZone: z.string() }),
  organizer: z
    .object({
      emailAddress: z.object({
        name: z.string().optional(),
        address: z.string().optional(),
      }),
    })
    .optional(),
  attendees: z
    .array(
      z.object({
        emailAddress: z.object({ address: z.string().optional() }),
        type: z.string().optional(),
        status: z.object({ response: z.string().optional() }).optional(),
      }),
    )
    .optional(),
  singleValueExtendedProperties: z
    .array(z.object({ id: z.string(), value: z.string() }))
    .optional(),
});
import { Temporal } from "@js-temporal/polyfill";
function date(value: string, zone = "UTC") {
  return /[zZ]$|[+-]\d\d:\d\d$/.test(value)
    ? new Date(value)
    : new Date(
        Temporal.PlainDateTime.from(
          value.length === 10 ? `${value}T00:00:00` : value,
        ).toZonedDateTime(zone).epochMilliseconds,
      );
}
export const BOOKING_PROPERTY =
  "String {720ed7c8-b103-4482-91cb-92e339031603} Name OpenInventoryBookingId";
const attendeeResponse = (
  v: string | undefined,
): "accepted" | "declined" | "tentative" | "pending" =>
  v === "accepted" || v === "declined"
    ? v
    : v === "tentative" || v === "tentativelyAccepted"
      ? "tentative"
      : "pending";
export function parseGoogleEvent(
  raw: unknown,
  zone: string,
): RemoteEvent | null {
  const e = googleEvent.parse(raw);
  if (
    e.status === "cancelled" ||
    e.transparency === "transparent" ||
    e.attendees?.some((a) => a.self && a.responseStatus === "declined")
  )
    return null;
  if (!e.start || !e.end)
    throw new CalendarProviderError("calendar-invalid-event");
  return {
    id: e.id,
    uid: e.iCalUID ?? null,
    editable:
      e.visibility !== "private" &&
      Boolean(e.organizer?.self || e.guestsCanModify),
    attendeeEmails:
      e.visibility === "private"
        ? []
        : (e.attendees ?? [])
            .filter((a) => a.email && !a.resource)
            .map((a) => a.email!.toLowerCase()),
    attendeeResponses:
      e.visibility === "private"
        ? {}
        : Object.fromEntries(
            (e.attendees ?? [])
              .filter((a) => a.email && !a.resource)
              .map((a) => [
                a.email!.toLowerCase(),
                attendeeResponse(a.responseStatus),
              ]),
          ),
    title:
      e.visibility === "private"
        ? "Belegt / Occupied"
        : (e.summary ?? "Belegt / Occupied"),
    organizer:
      e.visibility === "private"
        ? ""
        : (e.organizer?.displayName ?? e.organizer?.email ?? ""),
    attendeeCount: e.attendees?.length ?? 0,
    startsAt: date(e.start.dateTime ?? e.start.date!, e.start.timeZone ?? zone),
    endsAt: date(e.end.dateTime ?? e.end.date!, e.end.timeZone ?? zone),
    ownId: e.extendedProperties?.private?.openInventoryId ?? null,
  };
}
export function parseMicrosoftEvent(raw: unknown): RemoteEvent | null {
  const e = msEvent.parse(raw);
  if (e.isCancelled || e.showAs === "free") return null;
  return {
    id: e.id,
    uid: e.iCalUId ?? null,
    editable: e.sensitivity !== "private" && Boolean(e.isOrganizer),
    attendeeEmails:
      e.sensitivity === "private"
        ? []
        : (e.attendees ?? [])
            .filter((a) => a.emailAddress.address && a.type !== "resource")
            .map((a) => a.emailAddress.address!.toLowerCase()),
    attendeeResponses:
      e.sensitivity === "private"
        ? {}
        : Object.fromEntries(
            (e.attendees ?? [])
              .filter((a) => a.emailAddress.address && a.type !== "resource")
              .map((a) => [
                a.emailAddress.address!.toLowerCase(),
                attendeeResponse(a.status?.response),
              ]),
          ),
    title:
      e.sensitivity === "private"
        ? "Belegt / Occupied"
        : (e.subject ?? "Belegt / Occupied"),
    organizer:
      e.sensitivity === "private"
        ? ""
        : (e.organizer?.emailAddress.name ??
          e.organizer?.emailAddress.address ??
          ""),
    attendeeCount: e.attendees?.length ?? 0,
    startsAt: date(e.start.dateTime, e.start.timeZone),
    endsAt: date(e.end.dateTime, e.end.timeZone),
    ownId:
      e.singleValueExtendedProperties?.find((p) => p.id === BOOKING_PROPERTY)
        ?.value ?? null,
  };
}
export async function fetchCalendarFeed(value: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(
      validateWebhookTargetUrl(value, { allowPrivateNetworks: false }),
    );
  } catch {
    throw new CalendarProviderError("calendar-public-url-required", 422);
  }
  if (url.protocol !== "https:")
    throw new CalendarProviderError("calendar-https-required", 422);
  const addresses = await Promise.race([
    lookup(url.hostname, { all: true, verbatim: true }),
    new Promise<never>((_, reject) => {
      const timer = setTimeout(
        () => reject(new CalendarProviderError("calendar-timeout")),
        10000,
      );
      timer.unref();
    }),
  ]);
  if (
    !addresses.length ||
    addresses.some((a) => isPrivateWebhookAddress(a.address))
  )
    throw new CalendarProviderError("calendar-public-url-required", 422);
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      url,
      {
        method: "GET",
        headers: { Accept: "text/calendar" },
        lookup: (_hostname, options, callback) => {
          const filtered = addresses.filter(
            (a) => !options.family || a.family === options.family,
          );
          if (!filtered.length) {
            callback(new Error("DNS family unavailable"), []);
            return;
          }
          if (options.all) callback(null, filtered);
          else callback(null, filtered[0].address, filtered[0].family);
        },
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          reject(new CalendarProviderError("calendar-feed-failed"));
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > MAX_BYTES)
            req.destroy(new CalendarProviderError("calendar-too-large"));
          else chunks.push(chunk);
        });
        response.on("end", () =>
          resolve(Buffer.concat(chunks).toString("utf8")),
        );
        response.on("error", reject);
      },
    );
    const timeout = setTimeout(
      () => req.destroy(new CalendarProviderError("calendar-timeout")),
      15000,
    );
    timeout.unref();
    req.on("close", () => clearTimeout(timeout));
    req.on("error", reject);
    req.end();
  });
}
export async function parseCalendarFeed(
  text: string,
  from: Date,
  to: Date,
): Promise<RemoteEvent[]> {
  if (Buffer.byteLength(text) > MAX_BYTES || !text.includes("BEGIN:VCALENDAR"))
    throw new CalendarProviderError("calendar-invalid-feed");
  const data = await ical.async.parseICS(text);
  const events: RemoteEvent[] = [];
  for (const event of Object.values(data)) {
    if (event?.type === "VFREEBUSY") {
      for (const period of event.freebusy ?? []) {
        if (period.type === "FREE" || period.end <= from || period.start >= to)
          continue;
        if (events.length >= 5000)
          throw new CalendarProviderError("calendar-too-large");
        events.push({
          id: `${event.uid ?? "busy"}:${period.start.toISOString()}`,
          uid: event.uid ?? null,
          title: "Belegt / Occupied",
          organizer: "",
          attendeeCount: 0,
          startsAt: period.start,
          endsAt: period.end,
          ownId: null,
        });
      }
      continue;
    }
    if (
      !event ||
      event.type !== "VEVENT" ||
      event.status === "CANCELLED" ||
      event.transparency === "TRANSPARENT"
    )
      continue;
    const instances = ical.expandRecurringEvent(event, {
      from,
      to,
      includeOverrides: true,
      excludeExdates: true,
      expandOngoing: true,
      maxIterations: 5000,
    });
    if (instances.length >= 5000)
      throw new CalendarProviderError("calendar-too-large");
    for (const instance of instances) {
      if (
        instance.event.status === "CANCELLED" ||
        instance.event.transparency === "TRANSPARENT"
      )
        continue;
      if (events.length >= 5000)
        throw new CalendarProviderError("calendar-too-large");
      const privateEvent =
        instance.event.class === "PRIVATE" ||
        instance.event.class === "CONFIDENTIAL";
      const organizer = instance.event.organizer;
      events.push({
        id: `${event.uid}:${instance.start.toISOString()}`,
        uid: event.uid,
        title:
          instance.event.class !== "PRIVATE" &&
          instance.event.class !== "CONFIDENTIAL" &&
          typeof instance.summary === "string"
            ? instance.summary
            : "Belegt / Occupied",
        organizer: privateEvent
          ? ""
          : typeof organizer === "string"
            ? organizer.replace(/^mailto:/i, "")
            : (organizer?.params?.CN ??
              organizer?.val?.replace(/^mailto:/i, "") ??
              ""),
        attendeeCount: Array.isArray(instance.event.attendee)
          ? instance.event.attendee.length
          : instance.event.attendee
            ? 1
            : 0,
        startsAt: instance.start,
        endsAt: instance.end,
        ownId: null,
      });
    }
  }
  return events;
}
export async function readRemoteEvents(
  provider: CalendarProvider,
  credentials: CalendarCredentials,
  calendar: { remoteId: string; mode: string; timeZone: string },
  from: Date,
  to: Date,
): Promise<RemoteEvent[]> {
  if (provider === "ical")
    return parseCalendarFeed(
      await fetchCalendarFeed(credentials.url!),
      from,
      to,
    );
  const root =
    provider === "google"
      ? `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(
          calendar.remoteId,
        )}/events`
      : `https://graph.microsoft.com/v1.0/${
          calendar.mode === "room"
            ? `users/${encodeURIComponent(calendar.remoteId)}/calendar`
            : `me/calendars/${encodeURIComponent(calendar.remoteId)}`
        }/calendarView`;
  const url = new URL(root);
  Object.entries(
    provider === "google"
      ? {
          singleEvents: "true",
          showDeleted: "false",
          timeMin: from.toISOString(),
          timeMax: to.toISOString(),
          maxResults: "2500",
        }
      : {
          startDateTime: from.toISOString(),
          endDateTime: to.toISOString(),
          $top: "1000",
          $expand: `singleValueExtendedProperties($filter=id eq '${BOOKING_PROPERTY}')`,
        },
  ).forEach(([k, v]) => url.searchParams.set(k, v));
  const events = (await pages(credentials, url.toString()))
    .map((e) =>
      provider === "google"
        ? parseGoogleEvent(e, calendar.timeZone)
        : parseMicrosoftEvent(e),
    )
    .filter((e): e is RemoteEvent => e !== null);
  if (
    events.some(
      (e) =>
        !Number.isFinite(e.startsAt.getTime()) ||
        !Number.isFinite(e.endsAt.getTime()) ||
        e.endsAt <= e.startsAt,
    )
  )
    throw new CalendarProviderError("calendar-invalid-event");
  return events;
}
export async function writeRemoteBooking(
  provider: Exclude<CalendarProvider, "ical">,
  credentials: CalendarCredentials,
  calendar: { remoteId: string; mode: string },
  booking: {
    id: string;
    title: string;
    startsAt: Date;
    endsAt: Date;
    remoteId: string | null;
    pendingAction: string | null;
    pendingEndsAt: Date | null;
    attendeeEmails?: string[];
    reminderMinutes?: number | null;
    remoteWriteApplied?: boolean;
  },
) {
  const google = provider === "google";
  const root = google
    ? `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(
        calendar.mode === "room" ? "primary" : calendar.remoteId,
      )}/events`
    : `https://graph.microsoft.com/v1.0/${
        calendar.mode === "room"
          ? "me"
          : `me/calendars/${encodeURIComponent(calendar.remoteId)}`
      }/events`;
  let id = booking.remoteId;
  if (!id && google) id = booking.id.replaceAll("-", "");
  if (!id && !google) {
    const url = new URL(root);
    url.searchParams.set(
      "$filter",
      `singleValueExtendedProperties/Any(ep: ep/id eq '${BOOKING_PROPERTY}' and ep/value eq '${booking.id}')`,
    );
    const found = await pages(credentials, url.toString());
    if (found.length) id = z.object({ id: z.string() }).parse(found[0]).id;
  }
  if (booking.pendingAction === "cancel") {
    if (id)
      await api(
        credentials,
        `${root}/${encodeURIComponent(id)}${google ? "?sendUpdates=all" : ""}`,
        "DELETE",
        undefined,
        true,
      );
    return { id: id ?? booking.id, uid: null };
  }
  const end =
    booking.pendingAction === "end" ? booking.pendingEndsAt! : booking.endsAt;
  const body = google
    ? {
        summary: booking.title,
        attendees: [
          ...(booking.attendeeEmails ?? [])
            .filter(
              (email) =>
                email.toLowerCase() !== calendar.remoteId.toLowerCase(),
            )
            .map((email) => ({ email })),
          ...(calendar.mode === "room"
            ? [{ email: calendar.remoteId, resource: true }]
            : []),
        ],
        start: { dateTime: booking.startsAt.toISOString() },
        end: { dateTime: end.toISOString() },
        extendedProperties: { private: { openInventoryId: booking.id } },
      }
    : {
        subject: booking.title,
        attendees: [
          ...(booking.attendeeEmails ?? [])
            .filter(
              (email) =>
                email.toLowerCase() !== calendar.remoteId.toLowerCase(),
            )
            .map((address) => ({
              emailAddress: { address },
              type: "required",
            })),
          ...(calendar.mode === "room"
            ? [
                {
                  emailAddress: { address: calendar.remoteId },
                  type: "resource",
                },
              ]
            : []),
        ],
        start: { dateTime: booking.startsAt.toISOString(), timeZone: "UTC" },
        end: { dateTime: end.toISOString(), timeZone: "UTC" },
      };
  let remote: unknown;
  if (booking.remoteWriteApplied && id) {
    remote = await api(credentials, `${root}/${encodeURIComponent(id)}`);
  } else if (booking.pendingAction === "create") {
    if (id)
      remote = await api(
        credentials,
        `${root}/${encodeURIComponent(id)}`,
        "GET",
        undefined,
        true,
      );
    if (!remote)
      remote = await api(
        credentials,
        `${root}${google ? "?sendUpdates=all" : ""}`,
        "POST",
        google
          ? {
              ...body,
              id: booking.id.replaceAll("-", ""),
            }
          : {
              ...body,
              transactionId: booking.id,
              singleValueExtendedProperties: [
                { id: BOOKING_PROPERTY, value: booking.id },
              ],
            },
      );
  } else {
    if (!id) throw new CalendarProviderError("calendar-event-missing", 409);
    remote = await api(
      credentials,
      `${root}/${encodeURIComponent(id)}${google ? "?sendUpdates=all" : ""}`,
      "PATCH",
      body,
    );
  }
  const result = z
    .object({
      id: z.string(),
      iCalUID: z.string().optional(),
      iCalUId: z.string().optional(),
    })
    .parse(remote);
  const accepted =
    calendar.mode !== "room" ||
    roomResponse(remote, calendar.remoteId, google) === "accepted";
  if (
    calendar.mode === "room" &&
    roomResponse(remote, calendar.remoteId, google) === "declined"
  )
    throw new CalendarProviderError("calendar-room-declined", 409);
  return {
    id: result.id,
    uid: result.iCalUID ?? result.iCalUId ?? null,
    accepted,
  };
}

function roomResponse(raw: unknown, email: string, google: boolean) {
  const data = z
    .object({
      attendees: z
        .array(
          z.object({
            email: z.string().optional(),
            responseStatus: z.string().optional(),
            emailAddress: z
              .object({ address: z.string().optional() })
              .optional(),
            status: z.object({ response: z.string().optional() }).optional(),
          }),
        )
        .optional(),
    })
    .parse(raw);
  const attendee = data.attendees?.find(
    (a) =>
      (google ? a.email : a.emailAddress?.address)?.toLowerCase() ===
      email.toLowerCase(),
  );
  return google ? attendee?.responseStatus : attendee?.status?.response;
}
export async function readNativeRemoteBooking(
  provider: "google" | "microsoft",
  credentials: CalendarCredentials,
  calendar: { remoteId: string; mode: string; timeZone: string },
  id: string,
) {
  const google = provider === "google";
  const root = google
    ? `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(
        calendar.mode === "room" ? "primary" : calendar.remoteId,
      )}/events`
    : `https://graph.microsoft.com/v1.0/${
        calendar.mode === "room"
          ? "me"
          : `me/calendars/${encodeURIComponent(calendar.remoteId)}`
      }/events`;
  const raw = await api(
    credentials,
    `${root}/${encodeURIComponent(id)}`,
    "GET",
    undefined,
    true,
  );
  if (
    !raw ||
    (calendar.mode === "room" &&
      roomResponse(raw, calendar.remoteId, google) === "declined")
  )
    return null;
  return google
    ? parseGoogleEvent(raw, calendar.timeZone)
    : parseMicrosoftEvent(raw);
}

export const calendarProviderRequest = api;
