import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { bookingPolicyScopes } from "@/db/booking-schema";
import { type DatabaseExecutor } from "@/lib/db";
import {
  bookingPolicySchema,
  type BookingPolicy,
} from "@/lib/booking-platform-contract";
export type PolicyRoom = {
  building?: string;
  inheritPolicy?: boolean;
  policy: unknown;
};
export function resolveBookingPolicy(
  room: PolicyRoom,
  scopes: { building: string; policy: Partial<BookingPolicy> }[],
) {
  return bookingPolicySchema.parse({
    ...scopes.find((s) => s.building === "")?.policy,
    ...scopes.find((s) => s.building === room.building && s.building !== "")
      ?.policy,
    ...(room.inheritPolicy === false ? (room.policy as object) : {}),
  });
}
export async function effectiveBookingPolicy(
  executor: DatabaseExecutor,
  org: string,
  room: PolicyRoom,
) {
  const scopes = await executor
    .select()
    .from(bookingPolicyScopes)
    .where(
      and(
        eq(bookingPolicyScopes.organizationId, org),
        inArray(bookingPolicyScopes.building, ["", room.building ?? ""]),
      ),
    );
  return resolveBookingPolicy(room, scopes);
}
