import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  inventoryCounts,
  inventoryCyclePolicies,
  organizationMemberships,
  users,
} from "@/db/schema";
import { sessions, lines, lotEntries } from "@/db/stock-operations-schema";
import { db, type DatabaseTransaction } from "@/lib/db";
import { bookStockMovement } from "@/lib/stock";
import {
  check,
  lockItems,
  positions,
  positionKey,
  type Actor,
} from "@/lib/stock-operations/common";
import {
  needsReview,
  type CountCommand,
} from "@/lib/stock-operations/contract";

type Session = typeof sessions.$inferSelect;
type Line = typeof lines.$inferSelect;
const review = (s: Session, l: Line) =>
  l.counted !== null &&
  needsReview(l.expected, l.counted, s.toleranceUnits, s.tolerancePercent);
const visible = (s: Session, actor: string) =>
  s.lead === actor ||
  !s.participants.length ||
  s.participants.includes(actor.toLowerCase());

export async function readCounts(
  { organizationId: org, subject }: Actor,
  id?: string,
) {
  const all = await db
    .select()
    .from(sessions)
    .where(eq(sessions.organizationId, org))
    .orderBy(desc(sessions.createdAt));
  const allowed = all.filter((s) => visible(s, subject));
  const session = allowed.find((s) => s.id === id);
  const data = session
    ? await db
        .select()
        .from(lines)
        .where(
          and(eq(lines.organizationId, org), eq(lines.sessionId, session.id)),
        )
        .orderBy(lines.label, lines.locationName, lines.lotNumber)
    : [];
  const track =
    session &&
    session.lead === subject &&
    ["open", "paused"].includes(session.state);
  const current = track
    ? await positions(db, org, [...new Set(data.map((l) => l.resourceId))])
    : [];
  const snapshot = new Map(current.map((p) => [positionKey(p), p.expected]));
  return {
    sessions: allowed,
    lines: data.map((l) => ({
      ...l,
      stale: !!track && (snapshot.get(positionKey(l)) ?? 0) !== l.expected,
      expected:
        session!.blind &&
        session!.state !== "closed" &&
        (session!.lead !== subject || l.counted === null)
          ? null
          : l.expected,
      review:
        (!session!.blind ||
          session!.lead === subject ||
          session!.state === "closed") &&
        review(session!, l),
    })),
  };
}

async function start(
  tx: DatabaseTransaction,
  { organizationId, subject: lead }: Actor,
  c: Extract<CountCommand, { action: "create" }>,
) {
  check(c.kind !== "spot" || c.resourceIds.length > 0, "empty", 422);
  if (c.participants.length) {
    const members = await tx
      .select({ email: users.email })
      .from(organizationMemberships)
      .innerJoin(users, eq(users.id, organizationMemberships.userId))
      .where(
        and(
          eq(organizationMemberships.organizationId, organizationId),
          eq(organizationMemberships.isActive, true),
          eq(users.isActive, true),
          inArray(sql`lower(${users.email})`, c.participants),
        ),
      );
    check(
      new Set(c.participants).size === members.length,
      "unknownMember",
      422,
    );
  }
  const rows = await positions(
    tx,
    organizationId,
    c.kind === "spot" ? c.resourceIds : undefined,
    c.kind === "cycle",
    c.locationResourceId,
  );
  check(rows.length, "empty", 422);
  const [session] = await tx
    .insert(sessions)
    .values({
      organizationId,
      lead,
      title: c.title,
      kind: c.kind,
      blind: c.blind,
      toleranceUnits: c.toleranceUnits,
      tolerancePercent: c.tolerancePercent,
      participants: c.participants,
    })
    .returning();
  for (let i = 0; i < rows.length; i += 1000)
    await tx
      .insert(lines)
      .values(
        rows
          .slice(i, i + 1000)
          .map((p) => ({ ...p, organizationId, sessionId: session.id })),
      );
  return session.id;
}

async function close(tx: DatabaseTransaction, s: Session) {
  const { organizationId, lead: actor } = s;
  const rows = await tx
    .select()
    .from(lines)
    .where(
      and(eq(lines.sessionId, s.id), eq(lines.organizationId, organizationId)),
    )
    .orderBy(lines.resourceId, lines.id);
  check(
    rows.length &&
      rows.every((l) => l.counted !== null && (!review(s, l) || l.approvedBy)),
    "incomplete",
  );
  const ids = [...new Set(rows.map((l) => l.resourceId))];
  await lockItems(tx, organizationId, ids);
  const actual = await positions(tx, organizationId, ids);
  const live = new Map(actual.map((p) => [positionKey(p), p]));
  const recorded = new Set(rows.map(positionKey));
  const partial = new Set(
    actual
      .filter((p) => !recorded.has(positionKey(p)))
      .map((p) => p.resourceId),
  );
  for (const row of rows) {
    const current = live.get(positionKey(row));
    check(
      (current?.expected ?? 0) === row.expected &&
        (!current || current.serialized === row.serialized),
      "stale",
    );
    check(!row.serialized || row.counted === row.expected, "serializedCount");
  }
  for (const row of rows) {
    const variance = row.counted! - row.expected;
    const { resourceId, locationResourceId } = row;
    const note = [s.title, row.lotNumber, row.note].filter(Boolean).join(" · ");
    let movementId: string | null = null;
    if (variance) {
      await bookStockMovement(
        organizationId,
        resourceId,
        {
          type: "inventory-count",
          delta: variance,
          reason: s.title,
          note,
          fromLocationResourceId: variance < 0 ? locationResourceId : null,
          toLocationResourceId: variance > 0 ? locationResourceId : null,
        },
        actor,
        undefined,
        async (_, m) => {
          movementId = m.id;
        },
        tx,
      );
      if (row.lotId)
        await tx.insert(lotEntries).values({
          organizationId,
          lotId: row.lotId,
          locationResourceId,
          kind: "count",
          delta: variance,
          note,
          actor,
          movementId,
        });
    }
    if (row.expected >= 0)
      await tx.insert(inventoryCounts).values({
        organizationId,
        resourceId,
        locationResourceId,
        movementId,
        expectedQuantity: row.expected,
        countedQuantity: row.counted!,
        variance,
        note,
        countedAt: row.countedAt!,
        createdBy: row.countedBy,
      });
  }
  const completed = ids.filter((id) => !partial.has(id));
  if (completed.length)
    await tx
      .update(inventoryCyclePolicies)
      .set({
        lastCompletedAt: new Date(),
        nextDueAt: sql`now()+interval_days * interval '1 day'`,
      })
      .where(
        and(
          eq(inventoryCyclePolicies.organizationId, organizationId),
          inArray(inventoryCyclePolicies.resourceId, completed),
        ),
      );
}
export async function writeCount(
  tx: DatabaseTransaction,
  a: Actor,
  c: CountCommand,
) {
  if (c.action === "create") return start(tx, a, c);
  const { organizationId: org, subject } = a;
  // Always acquire session before line, including on close. A stale browser cannot
  // overwrite a teammate's count or an approval made against a newer quantity.
  const sessionId =
    "version" in c
      ? tx
          .select({ id: lines.sessionId })
          .from(lines)
          .where(and(eq(lines.id, c.id), eq(lines.organizationId, org)))
      : c.id;
  const [s] = await tx
    .select()
    .from(sessions)
    .where(and(eq(sessions.organizationId, org), eq(sessions.id, sessionId)))
    .for("update");
  check(s && visible(s, subject), "missing", 404);
  check(subject === s.lead || c.action === "count", "lead");
  check(
    s.state === "open" ||
      (s.state === "paused" &&
        (c.action === "resume" || c.action === "cancel")),
    "state",
  );
  if ("version" in c) {
    const [line] = await tx
      .select()
      .from(lines)
      .where(
        and(
          eq(lines.organizationId, org),
          eq(lines.id, c.id),
          eq(lines.sessionId, s.id),
        ),
      );
    check(line && line.version === c.version, "conflict");
    let change: Partial<Line>;
    if (c.action === "count") {
      check(line.counted === null, "conflict");
      change = {
        counted: c.counted,
        countedAt: new Date(),
        countedBy: subject,
        note: c.note,
      };
    } else if (c.action === "approve") {
      check(review(s, line) && !line.approvedBy, "conflict");
      change = { approvedBy: subject, approvedAt: new Date() };
    } else {
      const fresh = (await positions(tx, org, [line.resourceId])).find(
        (p) => positionKey(p) === positionKey(line),
      );
      change = {
        counted: null,
        countedAt: null,
        countedBy: null,
        approvedBy: null,
        approvedAt: null,
        expected: fresh?.expected ?? 0,
        note: "",
      };
    }
    await tx
      .update(lines)
      .set({ ...change, version: line.version + 1 })
      .where(and(eq(lines.organizationId, org), eq(lines.id, c.id)));
  } else {
    if (c.action === "close") await close(tx, s);
    if (c.action === "resume") check(s.state === "paused", "state");
    const state = {
      pause: "paused",
      resume: "open",
      cancel: "cancelled",
      close: "closed",
    }[c.action];
    await tx
      .update(sessions)
      .set({
        state,
        closedAt: ["closed", "cancelled"].includes(state) ? new Date() : null,
      })
      .where(and(eq(sessions.id, s.id), eq(sessions.organizationId, org)));
  }
  return s.id;
}
