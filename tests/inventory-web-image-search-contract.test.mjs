import assert from "node:assert/strict";
import test from "node:test";
import { zodTextFormat } from "openai/helpers/zod";
import { inventoryWebImageSearchResultSchema } from "../lib/inventory-web-image-search-contract.ts";

const format = zodTextFormat(
  inventoryWebImageSearchResultSchema,
  "inventory_web_image_search",
);
const candidate = {
  imageUrl: "https://example.org/image.svg",
  sourcePageUrl: "https://example.org/source",
  title: "Product image",
  altText: "Product",
  attribution: "Manufacturer",
  license: "CC BY 4.0",
  confidence: 0.9,
  suggestedModel: null,
};

test("image search emits API-compatible URL strings without uri format", () => {
  const schema = format.schema.properties.candidates.items;
  for (const field of ["imageUrl", "sourcePageUrl"]) {
    const url = schema.properties[field].anyOf?.[0] ?? schema.properties[field];
    assert.equal(url.type, "string");
    assert.equal(url.format, undefined);
    assert.equal(url.maxLength, 4096);
    assert.ok(schema.required.includes(field));
  }
  assert.equal(format.strict, true);
});

test("SDK accepts direct images, page-only matches, corrections and empty results", () => {
  for (const candidates of [[], [candidate, {
    ...candidate, imageUrl: null, suggestedModel: "Dell Latitude 7320 Detachable",
  }]]) {
    assert.deepEqual(format.$parseRaw(JSON.stringify({ candidates })), { candidates });
  }
});

test("SDK rejects oversized batches and missing or oversized URL fields", () => {
  const parse = (candidates) => format.$parseRaw(JSON.stringify({ candidates }));
  assert.throws(() => parse(Array(5).fill(candidate)));
  for (const field of ["imageUrl", "sourcePageUrl"]) {
    for (const value of [undefined, `https://example.org/${"x".repeat(4096)}`]) {
      assert.throws(() => parse([{ ...candidate, [field]: value }]));
    }
  }
});

test("license filtering is opt-out and no-match errors reflect the selected mode", async () => {
  const { webImageLicenseInstructions, InventoryWebImageNotFoundError } = await import("../lib/inventory-web-image-search-contract.ts");
  assert.match(webImageLicenseInstructions(), /Exclude images whose reuse rights/);
  assert.equal(webImageLicenseInstructions(false), webImageLicenseInstructions());
  assert.match(webImageLicenseInstructions(true), /Do not filter images by license/);
  assert.match(webImageLicenseInstructions(true), /never invent permission/);
  assert.equal(new InventoryWebImageNotFoundError().code, "AI_REUSABLE_IMAGE_NOT_FOUND");
  assert.equal(new InventoryWebImageNotFoundError(true).code, "AI_IMAGE_NOT_FOUND");
});
