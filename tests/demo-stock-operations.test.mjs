import assert from "node:assert/strict";
import test from "node:test";
import { demoStockOperations } from "../scripts/demo-stock-operations.mjs";
import { DEMO_LOCATION_BALANCES, DEMO_STOCK_MOVEMENTS, DEMO_STOCK_UNITS } from "../scripts/demo-seed-manifest.mjs";
import { due, needsReview } from "../lib/stock-operations/contract.ts";

const reference = new Date("2028-02-29T00:15:00Z");
const data = demoStockOperations(reference);
const today = reference.toISOString().slice(0, 10);

test("demo IDs are unique, stable on restart and independent of the calendar", () => {
  const ids = tables => Object.values(tables).flat().map(r => r.id).filter(Boolean);
  assert.deepEqual(demoStockOperations(reference), data);
  assert.equal(new Set(ids(data)).size, ids(data).length);
  assert.deepEqual(ids(demoStockOperations(new Date("2029-01-01T12:00Z"))), ids(data));
});

test("lot histories reconcile to existing bin bookings with no new movement", () => {
  const quantities = new Map();
  const linked = new Set();
  for (const lot of data.stock_lots) {
    const balance = DEMO_LOCATION_BALANCES.find(b => b.resourceId === lot.resource_id);
    const entries = data.stock_lot_entries.filter(e => e.lot_id === lot.id);
    let qty = 0;
    for (const e of entries) {
      assert.equal(e.location_resource_id, balance.locationResourceId);
      assert.ok(e.created_at >= lot.created_at && e.created_at <= reference);
      qty += e.delta;
      assert.ok(qty >= 0);
      if (e.kind === "issue") assert.ok(e.recipient);
      if (e.kind === "allocate") {
        assert.equal(e.movement_id, null);
        continue;
      }
      const m = DEMO_STOCK_MOVEMENTS.find(m => m.id === e.movement_id);
      assert.equal(m.resourceId, lot.resource_id);
      assert.equal(m.delta, e.delta);
      assert.equal(e.created_at.getTime(), reference.getTime() - m.daysAgo * 86_400_000);
      assert.ok(!linked.has(m.id));
      linked.add(m.id);
    }
    const line = data.count_lines.find(l => l.lot_id === lot.id &&
      data.count_sessions.some(s => s.id === l.session_id && s.state === "open"));
    assert.equal(line.expected, qty);
    quantities.set(balance, (quantities.get(balance) ?? 0) + qty);
  }
  assert.equal(quantities.size, 2);
  for (const [balance, qty] of quantities) assert.equal(balance.quantity, qty);
  assert.ok(data.stock_lots.some(l => l.expires_on && l.expires_on < today));
  assert.ok(data.stock_lots.some(l => l.expires_on === "2028-03-12"));
  assert.ok(data.stock_lots.some(l => l.expires_on === null));
});

test("closed stocktake is approved, linked to the original correction and scheduled again", () => {
  const [policy] = data.inventory_cycle_policies;
  const closed = data.count_sessions.find(s => s.state === "closed");
  assert.deepEqual(closed.closed_at, policy.last_completed_at);
  assert.equal(policy.next_due_at - policy.last_completed_at, policy.interval_days * 86_400_000);
  const review = [];
  for (const l of data.count_lines) {
    const session = data.count_sessions.find(s => s.id === l.session_id);
    if (l.counted === null) {
      assert.equal(l.counted_at, null);
      assert.notEqual(session.state, "closed");
      continue;
    }
    assert.ok(l.counted_at >= session.created_at && l.counted_at <= reference);
    if (needsReview(l.expected, l.counted, session.tolerance_units, session.tolerance_percent)) {
      review.push(session.state);
      if (session.state === "closed") {
        assert.equal(l.approved_by, session.lead);
        assert.ok(l.counted_at < l.approved_at && l.approved_at <= closed.closed_at);
      } else assert.equal(l.approved_by, null);
    }
  }
  assert.deepEqual(review.sort(), ["closed", "open"]);
  const correction = data.stock_lot_entries.find(e => e.kind === "count");
  assert.equal(data.inventory_counts.find(c => c.movement_id === correction.movement_id).variance, -2);
});

test("service logs distinguish meter limits, successful retests and current holds", () => {
  const byUnit = code => {
    const unit = DEMO_STOCK_UNITS.find(u => u.code === code);
    return data.inspection_plans.find(p => p.unit_id === unit.id && p.resource_id === unit.resourceId);
  };
  const first = byUnit("ABS-18V-01");
  assert.ok(first.due_on > today && due({ ...first, dueOn: first.due_on, nextMeter: first.next_meter }, today));
  const second = byUnit("ABS-18V-02");
  assert.equal(due({ ...second, dueOn: second.due_on, nextMeter: second.next_meter }, today), false);
  assert.equal(byUnit("DMM-TRMS-01").state, "repair");
  const station = data.inspection_plans.find(p => p.unit_id === null);
  const reports = data.inspection_records.filter(r => r.plan_id === station.id);
  assert.deepEqual(reports.map(r => r.kind), ["fail", "repair", "pass"]);
  assert.equal(reports.reduce((sum, r) => sum + r.cost_cents, 0), 5450);
  assert.equal(station.state, "scheduled");
  assert.equal(station.due_on, "2028-03-24");
});
