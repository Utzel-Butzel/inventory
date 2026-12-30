import {
  DEMO_LOCATION_BALANCES, DEMO_ORGANIZATION, DEMO_RESOURCES,
  DEMO_STOCK_MOVEMENTS, DEMO_STOCK_SETTINGS, DEMO_STOCK_UNITS,
} from "./demo-seed-manifest.mjs";

// Stable IDs let the apps reopen the same detail after the demo is rebuilt.
const id = n => `d3e00000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const item = sku => DEMO_RESOURCES.find(r => r.sku === sku);
const bin = resource => DEMO_LOCATION_BALANCES.find(b => b.resourceId === resource.id).locationResourceId;
const screws = item("VERB-M4X20-A2");
const ties = item("VERB-KB-200-S");
const drill = item("WERK-ABS-18V");
const station = item("ELEK-LOET-80W");
const meter = item("MESS-DMM-TRMS");
const lead = "Mira · Lagerleitung";

function lotHistory(at, date) {
  const lots = [], entries = [];
  function lot(key, resource, number, supplier, price, minimum, expires, daysAgo, allocation) {
    const row = {
      id: id(key), resource_id: resource.id, number, supplier, currency: "EUR",
      unit_price_cents: price, minimum, expires_on: expires === null ? null : date(expires),
      created_at: at(-daysAgo),
    };
    lots.push(row);
    if (allocation) {
      entries.push({
        id: id(key + 100), lot_id: row.id, location_resource_id: bin(resource),
        movement_id: null, kind: "allocate", delta: allocation, recipient: "",
        note: "Restbestand in Fach K3 anhand des Packungsetiketts zugeordnet.",
        actor: lead, created_at: row.created_at,
      });
    }
    return row;
  }

  // Existing quantities are split into lots. Referencing the original movements
  // keeps forecasts, balances and the scan preview unchanged.
  function booking(batch, daysAgo, recipient = "") {
    const movement = DEMO_STOCK_MOVEMENTS.find(m =>
      m.resourceId === batch.resource_id && m.daysAgo === daysAgo);
    if (!movement) throw new Error(`Missing movement for ${batch.number} at -${daysAgo} days`);
    // A return first credits untracked stock, which is then allocated to the original lot.
    const kind = { adjustment: "count", return: "allocate" }[movement.type] ?? movement.type;
    const entry = {
      id: movement.id.replace(/^d3e00000-/, "d3e10000-"),
      lot_id: batch.id, location_resource_id: movement.fromLocationResourceId ?? movement.toLocationResourceId,
      movement_id: kind === "allocate" ? null : movement.id,
      kind, delta: movement.delta, recipient, note: movement.note,
      actor: kind === "count" ? lead : "Sam · Materialausgabe", created_at: at(-daysAgo),
    };
    entries.push(entry);
    return entry;
  }

  const m4a = lot(4101, screws, "M4-A2-071", "Hafenwerk Normteile", 11, 30, null, 27, 126);
  const m4b = lot(4102, screws, "M4-A2-084", "Hafenwerk Normteile", 12, 50, null, 26);
  booking(m4b, 26);
  booking(m4a, 24, "Wagenbau · Gerätehalter");
  booking(m4a, 20, "Wagenbau · Rollenaufnahmen");
  booking(m4a, 16, "Prototypenbau");
  booking(m4b, 12, "Messplatz E1");
  booking(m4a, 9);
  booking(m4b, 7, "Endmontage · Werkbankwagen");
  const correction = booking(m4a, 4);

  lot(4103, ties, "KB-200-031", "Nordkabel", 8, 0, -3, 19, 8);
  const kbB = lot(4104, ties, "KB-200-044", "Nordkabel", 9, 15, 12, 19, 44);
  const kbC = lot(4105, ties, "KB-200-058", "Elbe Kabeltechnik", 9, 20, 270, 18);
  booking(kbC, 18);
  booking(kbB, 16, "Lastenrad · Kabelbäume");
  booking(kbB, 13);
  booking(kbC, 12, "Lastenrad · zweite Serie");
  booking(kbC, 8, "Lastenrad · Beleuchtung");
  booking(kbB, 5);
  booking(kbC, 3, "Lastenrad · Abschlussmontage");

  const balances = new Map(lots.map(l => [l.id, 0]));
  for (const e of entries) {
    const next = balances.get(e.lot_id) + e.delta;
    if (next < 0) throw new Error("Negative demo lot balance");
    balances.set(e.lot_id, next);
  }
  for (const resource of [screws, ties]) {
    const total = lots.filter(l => l.resource_id === resource.id)
      .reduce((sum, l) => sum + balances.get(l.id), 0);
    if (total !== resource.quantity) throw new Error(`Unbalanced demo lots: ${resource.sku}`);
  }
  return { lots, entries, balances, correction };
}

function stocktakes(at, { lots, balances, correction }) {
  const sessions = [], lines = [];
  function session(key, title, kind, state, daysAgo, blind = false) {
    const row = {
      id: id(key), title, kind, state, lead, blind, tolerance_units: 1, tolerance_percent: 5,
      created_at: at(-daysAgo, -120), closed_at: state === "closed" ? at(-daysAgo) : null,
    };
    sessions.push(row);
    return row;
  }
  function line(key, run, resource, lot, expected, counted, note, approve = false) {
    const locationId = bin(resource);
    const countedAt = counted === null ? null : new Date(run.created_at.getTime() + 30 * 60_000);
    const row = {
      id: id(key), session_id: run.id, resource_id: resource.id, location_resource_id: locationId,
      label: resource.name, code: [resource.sku, resource.barcode].join(" "),
      location_name: DEMO_RESOURCES.find(r => r.id === locationId).name,
      lot_id: lot?.id ?? null, lot_number: lot?.number ?? null,
      serialized: DEMO_STOCK_SETTINGS.find(s => s.resourceId === resource.id).trackingMode === "serialized",
      expected, counted, note, version: approve ? 2 : countedAt ? 1 : 0,
      counted_at: countedAt, counted_by: countedAt ? "Kim · Zählteam" : null,
      approved_by: approve ? lead : null,
      approved_at: approve ? new Date(run.closed_at.getTime() - 15 * 60_000) : null,
    };
    lines.push(row);
    return row;
  }

  const full = session(4301, "Fach K3 · Bestandsaufnahme nach der Lastenrad-Serie", "full", "open", 0);
  const observations = {
    "M4-A2-071": [24, "Angebrochene Schachtel nachgezählt."],
    "M4-A2-084": [102, "Beide Montageboxen zusammengezählt."],
    "KB-200-031": [8, "Acht Stück separat abgelegt. Lagerfrist abgelaufen."],
    "KB-200-044": [16, "Zwei Stück fehlen. Materialkiste am Prüfstand vor Freigabe prüfen."],
    "KB-200-058": [null, ""],
  };
  lots.forEach((batch, index) => {
    const [counted, note] = observations[batch.number];
    line(4401 + index, full, DEMO_RESOURCES.find(r => r.id === batch.resource_id),
      batch, balances.get(batch.id), counted, note);
  });

  const blind = session(4302, "Werkzeugausgabe · Blindzählung zum Schichtwechsel", "spot", "paused", 1, true);
  line(4411, blind, drill, null, drill.quantity, 1, "ABS-18V-01 im Regal. Gerät 02 ist ausgeliehen.");
  line(4412, blind, station, null, station.quantity, null, "");

  const cycle = session(4303, "M4-Schrauben · Zykluszählung in Fach K3", "cycle", "closed", 4);
  const counts = lots.filter(l => l.resource_id === screws.id).map((batch, index) => {
    const counted = balances.get(batch.id);
    const delta = batch.id === correction.lot_id ? correction.delta : 0;
    const note = delta ? "Fehlbestand bei zweiter Zählung bestätigt und korrigiert." : "Menge stimmt mit dem Lieferschein überein.";
    const current = line(4421 + index, cycle, screws, batch, counted - delta, counted, note, delta !== 0);
    return {
      id: id(4501 + index), resource_id: screws.id, location_resource_id: bin(screws),
      expected_quantity: current.expected, counted_quantity: counted, variance: delta,
      counted_at: current.counted_at, created_at: cycle.closed_at, created_by: current.counted_by,
      movement_id: delta ? correction.movement_id : null,
      note: [cycle.title, batch.number, note].join(" · "),
    };
  });
  const policy = {
    resource_id: screws.id, interval_days: 14, last_completed_at: cycle.closed_at,
    next_due_at: at(10), created_at: at(-46), updated_at: cycle.closed_at, created_by: lead,
  };
  return { sessions, lines, counts, policy };
}

function inspections(at, date) {
  const templates = [], plans = [], reports = [];
  function template(key, title, days, checklist, hours = null) {
    const row = {
      id: id(key), title, interval_days: days, checklist,
      meter_interval: hours, meter_unit: hours ? "Betriebsstunden" : "Tage",
    };
    templates.push(row);
    return row;
  }
  const cordless = template(4601, "Akkuschrauber · Wartung nach Betriebsstunden", 90,
    ["Akku und Gehäuse", "Bohrfutter", "Drehmomentkupplung"], 100);
  const soldering = template(4602, "Lötstationen · Funktionskontrolle an E1", 30,
    ["Netzteil", "Lötspitze", "Temperaturregelung"]);
  const calibration = template(4603, "Multimeter · Vergleichsmessung", 35,
    ["Prüfleitungen", "Nullabgleich", "10-V-Referenz"]);

  // Replay the service log in chronological order so the displayed due date,
  // meter threshold, hold and cost breakdown agree with the reports.
  function plan(key, resource, code, template, assignee, history) {
    const unit = DEMO_STOCK_UNITS.find(u => u.resourceId === resource.id && u.code === code);
    if (code && !unit) throw new Error(`Unknown demo unit: ${code}`);
    const task = {
      id: id(key), resource_id: resource.id, unit_id: unit?.id ?? null,
      template_id: template.id, assignee, due_on: date(-history[0].ago),
      meter: 0, next_meter: null, state: "scheduled", version: 0,
    };
    for (const event of history) {
      const { ago, kind, note, values = [], failed, cost = 0, hours = 0 } = event;
      if (kind === "pass") {
        task.state = "scheduled";
        task.due_on = date(template.interval_days - ago);
        task.next_meter = template.meter_interval ? hours + template.meter_interval : null;
      } else if (kind === "fail") {
        task.state = "repair";
      } else if (kind === "repair") {
        task.state = "retest";
      }
      task.meter = hours;
      task.version++;
      reports.push({
        id: id(key * 100 + task.version), plan_id: task.id, kind, note, assignee,
        actor: kind === "repair" ? "Jo · Werkstattservice" : "Lea · Prüfteam",
        meter: hours, cost_cents: cost, currency: "EUR", performed_on: date(-ago), created_at: at(-ago),
        results: values.map((value, i) => ({ point: template.checklist[i], ok: i !== failed, value })),
      });
    }
    plans.push(task);
  }
  plan(4701, drill, "ABS-18V-01", cordless, "Werkzeugausgabe", [
    { ago: 56, kind: "pass", hours: 320, cost: 1800, note: "Wartung abgeschlossen. Nächster Service nach 100 weiteren Betriebsstunden.",
      values: ["Kontakte sauber", "Rundlauf geprüft", "Alle Stufen rasten ein"] },
    { ago: 1, kind: "meter", hours: 423, note: "Stundenzähler am Ladeplatz abgelesen. Service vor der nächsten Ausgabe einplanen." },
  ]);
  plan(4702, drill, "ABS-18V-02", cordless, "Projekt Lastenrad", [
    { ago: 3, kind: "pass", hours: 186, cost: 1200, note: "Vor der Ausleihe mit geladenem Ersatzakku geprüft.",
      values: ["Gehäuse intakt", "Spannbacken gereinigt", "Probelauf bestanden"] },
  ]);
  plan(4703, station, null, soldering, "Elektronikteam", [
    { ago: 12, kind: "fail", failed: 0, note: "Station 2 schaltet sporadisch ab. Aus dem Betrieb genommen.",
      values: ["Spannung bricht ein", "Spitze sauber", "Regler an Ersatznetzteil geprüft"] },
    { ago: 7, kind: "repair", cost: 3950, note: "Netzteil an Station 2 ersetzt. Freigabe nach Nachprüfung." },
    { ago: 6, kind: "pass", cost: 1500, note: "Nachprüfung bestanden. Alle drei Stationen sind wieder im Einsatz.",
      values: ["Stabil unter Last", "Frisch verzinnt", "350 °C am Prüfpunkt"] },
  ]);
  plan(4704, meter, "DMM-TRMS-01", calibration, "Messmittelservice", [
    { ago: 42, kind: "fail", failed: 0, note: "Isolierung der roten Leitung beschädigt. Gerät gesperrt.",
      values: ["Riss am Stecker", "Nullpunkt stabil", "10,00 V mit Ersatzleitung"] },
    { ago: 38, kind: "repair", cost: 1690, note: "Leitungssatz ersetzt und zur Nachprüfung bereitgelegt." },
    { ago: 37, kind: "pass", cost: 2100, note: "Neue Leitungen geprüft und Gerät freigegeben.",
      values: ["Beide Leitungen intakt", "0,00 V", "10,00 V"] },
    { ago: 1, kind: "fail", failed: 2, note: "Abweichung bei der Vergleichsmessung. Kalibrierung beauftragt, Ausgabe gesperrt.",
      values: ["Ohne Befund", "0,00 V", "9,82 V statt 10,00 V"] },
  ]);
  return { templates, plans, reports };
}

export function demoStockOperations(reference) {
  const at = (days, minutes = 0) => new Date(reference.getTime() + days * 86_400_000 + minutes * 60_000);
  const date = days => at(days).toISOString().slice(0, 10);
  const history = lotHistory(at, date);
  const { sessions, lines, counts, policy } = stocktakes(at, history);
  const { templates, plans, reports } = inspections(at, date);
  return {
    stock_lots: history.lots,
    stock_lot_entries: history.entries,
    count_sessions: sessions,
    count_lines: lines,
    inventory_counts: counts,
    inventory_cycle_policies: [policy],
    inspection_templates: templates,
    inspection_plans: plans,
    inspection_records: reports,
  };
}

// Only called inside the verified demo rebuild. Plain INSERTs make any foreign
// ID collision roll back the entire transaction instead of updating other data.
export async function seedDemoStockOperations(tx, reference) {
  for (const [table, records] of Object.entries(demoStockOperations(reference))) {
    const rows = records.map(record => ({
      ...record, organization_id: DEMO_ORGANIZATION.id,
      ...(record.results ? { results: tx.json(record.results) } : {}),
    }));
    await tx`INSERT INTO ${tx(table)} ${tx(rows)}`;
  }
}
