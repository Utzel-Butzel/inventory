import assert from "node:assert/strict";

// Shared by the signed-in web smoke test and the public native demo check.
export async function verifyStockOperations(request) {
  async function read(area, id) {
    const path = "/api/v1/stock/" + area + (id ? "?id=" + id : "");
    const response = await request(path);
    assert.equal(response.status, 200, path);
    const data = await response.json();
    assert.equal(data.permissions.manage, false, path);
    return data;
  }

  const { lots, balances } = await read("lots");
  assert.equal(lots.length, 5);
  const totals = new Map();
  for (const lot of lots) {
    const { entries } = await read("lots", lot.id);
    const quantity = balances.find(b => b.lotId === lot.id).quantity;
    assert.equal(entries.reduce((sum, e) => sum + e.delta, 0), quantity);
    assert.ok(entries.every(e => e.lotId === lot.id));
    totals.set(lot.number, quantity);
  }
  assert.deepEqual(totals, new Map([
    ["KB-200-031", 8], ["KB-200-044", 18], ["KB-200-058", 8],
    ["M4-A2-071", 24], ["M4-A2-084", 102],
  ]));

  const { sessions } = await read("stocktakes");
  assert.equal(sessions.length, 3);
  const linesFor = async state => (await read("stocktakes", sessions.find(s => s.state === state).id)).lines;
  const open = await linesFor("open");
  assert.equal(open.length, 5);
  assert.ok(open.every(line => line.expected === totals.get(line.lotNumber)));
  assert.equal(open.filter(line => line.counted === null).length, 1);
  assert.equal(open.find(line => line.review && !line.approvedBy).counted, 16);
  const paused = await linesFor("paused");
  assert.equal(paused.length, 2);
  assert.ok(paused.every(line => line.expected === null && !line.review));
  const closed = await linesFor("closed");
  assert.equal(closed.length, 2);
  assert.ok(closed.every(line => line.counted === totals.get(line.lotNumber)));
  assert.ok(closed.some(line => line.approvedBy && line.counted === line.expected - 2));

  const { plans, templates } = await read("maintenance");
  assert.equal(templates.length, 3);
  assert.equal(plans.length, 4);
  assert.ok(plans.some(p => p.nextMeter !== null && p.meter >= p.nextMeter));
  let records = 0;
  for (const plan of plans) {
    const { reports } = await read("maintenance", plan.id);
    const checklist = templates.find(t => t.id === plan.templateId).checklist;
    assert.equal(plan.costCents, reports.reduce((sum, r) => sum + r.costCents, 0));
    for (const r of reports) {
      assert.equal(r.planId, plan.id);
      if (["fail", "pass"].includes(r.kind)) {
        assert.deepEqual(r.results.map(c => c.point), checklist);
        assert.equal(r.results.every(c => c.ok), r.kind === "pass");
      }
    }
    records += reports.length;
  }
  assert.equal(records, 10);
  assert.equal(plans.filter(p => p.state === "repair").length, 1);
  console.log("Verified 5 lots, 3 stocktakes, 4 inspection plans and 10 log entries with read-only permissions");
}
