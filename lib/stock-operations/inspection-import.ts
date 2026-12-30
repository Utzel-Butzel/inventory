import { parseMigrationCsv } from "@/lib/inventory-migration";

type Target = {
  id: string;
  sku: string | null;
  serial: string | null;
  barcode: string | null;
  mode: string | null;
};
type Unit = { id: string; resourceId: string; code: string };
export function inspectionRows(
  source: string,
  items: Target[],
  units: Unit[],
  assignee: string,
) {
  const [header, ...lines] = parseMigrationCsv(source);
  if (!header || !lines.length || lines.length > 500) throw Error("csv");
  const keys = header.cells.map((s) =>
    s
      .trim()
      .toLowerCase()
      .replace(/[\s._-]/g, ""),
  );
  const find = (names: string[]) => keys.findIndex((k) => names.includes(k));
  const identifier = find([
    "id",
    "inventarnummer",
    "kennung",
    "prüflingid",
    "betriebsmittelnummer",
    "gerät",
    "barcode",
    "sku",
    "code",
    "seriennummer",
  ]);
  const date = find(["date", "datum", "prüfdatum", "prüfzeitpunkt"]);
  const outcome = find([
    "result",
    "ergebnis",
    "prüfung",
    "prüfergebnis",
    "gesamtergebnis",
    "status",
  ]);
  const note = find(["note", "notiz", "bemerkung", "kommentar"]);
  const counter = find(["meter", "zählerstand"]);
  const targets = new Map<
    string,
    Map<string, { resourceId: string; unitId: string | null }>
  >();
  function register(
    code: string | null,
    resourceId: string,
    unitId: string | null,
  ) {
    if (!code) return;
    if (!targets.has(code)) targets.set(code, new Map());
    targets.get(code)!.set(unitId ?? resourceId, { resourceId, unitId });
  }
  for (const i of items)
    if (i.mode !== "serialized")
      for (const key of [i.id, i.sku, i.serial, i.barcode])
        register(key, i.id, null);
  for (const u of units) register(u.code, u.resourceId, u.id);
  return lines
    .filter((r) => r.cells.some((c) => c.trim()))
    .map(({ cells, line }) => {
      const matches = targets.get(cells[identifier]?.trim());
      const performedOn = cells[date]
        ?.trim()
        .replace(/^(\d\d)\.(\d\d)\.(\d{4})$/, "$3-$2-$1");
      const result = cells[outcome]?.toLowerCase().trim();
      const passed = ["ok", "bestanden", "pass", "i.o.", "in ordnung"].includes(
        result,
      );
      if (
        !matches ||
        matches.size !== 1 ||
        !performedOn ||
        (!passed &&
          !["nicht bestanden", "fail", "mangel", "n.i.o.", "defekt"].includes(
            result,
          ))
      )
        throw Error(String(line));
      return {
        ...[...matches.values()][0],
        performedOn,
        passed,
        meter: Number(cells[counter] || 0),
        assignee,
        note: cells[note] || "",
      };
    });
}
