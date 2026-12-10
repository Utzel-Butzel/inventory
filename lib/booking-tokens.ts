import { createHmac, timingSafeEqual } from "node:crypto";
import type { BookingDisplayOptions } from "@/lib/booking-platform-contract";

export function bookingDay(timeZone: string, now = new Date()) {
  const p = new Intl.DateTimeFormat("en", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  return ["year", "month", "day"]
    .map((k) => p.find((v) => v.type === k)!.value)
    .join("");
}
export function signBookingToken(
  display: { id: string; secret: string; options: BookingDisplayOptions },
  purpose: "guest" | "display",
  now = new Date(),
) {
  const prefix = `${display.id}.${purpose === "guest" ? "g" : "d"}.${
    purpose === "guest" && display.options.rotateDaily
      ? bookingDay(display.options.timeZone, now)
      : "0"
  }`;
  return `${prefix}.${createHmac("sha256", display.secret)
    .update(prefix)
    .digest("base64url")}`;
}
export function bookingTokenId(token: string) {
  return /^[0-9a-f-]{36}\.[gd]\.(?:0|\d{8})\.[A-Za-z0-9_-]{43}$/.test(token) &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/.test(token)
    ? token.slice(0, 36)
    : null;
}
export function verifyBookingToken(
  token: string,
  display: Parameters<typeof signBookingToken>[0],
  purpose: "guest" | "display",
  now = new Date(),
) {
  const expected = signBookingToken(display, purpose, now);
  return (
    expected.length === token.length &&
    timingSafeEqual(Buffer.from(expected), Buffer.from(token))
  );
}
