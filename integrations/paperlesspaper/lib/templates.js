import { bool, getJson, text } from "./http.js";
import { inventoryApiUrl } from "./connection.js";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const example = {
  name: "Studio",
  widthMm: 100,
  heightMm: 60,
  elements: [
    {
      type: "name",
      visible: true,
      x: 4,
      y: 4,
      width: 92,
      height: 17,
      fontSizeMm: 6,
    },
    {
      type: "subtitle",
      visible: true,
      x: 4,
      y: 24,
      width: 92,
      height: 14,
      fontSizeMm: 4,
    },
    {
      type: "text",
      id: "3c38020b-aa88-41a7-a342-e259ff581fd5",
      visible: true,
      x: 4,
      y: 43,
      width: 69,
      height: 53,
      fontSizeMm: 3,
      content: [{ text: "[StockList]" }],
    },
    {
      type: "qr",
      visible: true,
      x: 75,
      y: 54,
      width: 22,
      height: 40,
      quietZoneModules: 4,
    },
  ],
};
function options(q) {
  const key = text(q.apiKey);
  if (!key || key.length > 4096 || /[\r\n]/.test(key))
    throw new Error("Invalid API key.");
  return {
    headers: { Authorization: `Bearer ${key}` },
    maxBytes: 4 * 1024 * 1024,
  };
}
export async function listTemplates(q, fetchJson = getJson) {
  if (bool(q.sampleData)) return [{ id: "example", name: "Studio" }];
  const data = await fetchJson(
    `${inventoryApiUrl(q.baseUrl)}/label-setups?summary=true`,
    options(q)
  );
  return data.labelSetups.map(({ id, name }) => {
    if (!uuid.test(id) || typeof name !== "string")
      throw new Error("Invalid template.");
    return { id, name };
  });
}
export async function loadTemplate(q, fetchJson = getJson) {
  if (bool(q.sampleData) && q.templateId === "example") {
    if (q.view !== "room-booking") return example;
    return {
      ...example,
      elements: example.elements.map((e) =>
        e.type === "text" ? { ...e, content: [{ text: "[Agenda]" }] } : e
      ),
    };
  }
  if (bool(q.sampleData) || !uuid.test(q.templateId))
    throw new Error("Select a template.");
  const { labelSetup } = await fetchJson(
    `${inventoryApiUrl(q.baseUrl)}/label-setups/${q.templateId}`,
    options(q)
  );
  if (labelSetup?.id !== q.templateId) throw new Error("Template not found.");
  return labelSetup;
}
