import assert from "node:assert/strict";
import { mock, test } from "node:test";
import sharp from "sharp";
import { productImageUrls, validatePublicImageUrl } from "../lib/external-image.ts";

const sourcePageUrl = "https://example.org/products/tablet";
test("product page metadata supports relative images, HTML entities and safe fallbacks", () => {
  assert.deepEqual(productImageUrls(`
    <meta property="og:image" content="http://localhost/bad">
    <meta content="../tablet.jpg?x=1&amp;y=2" name="twitter:image">
  `, sourcePageUrl), ["https://example.org/tablet.jpg?x=1&y=2"]);
  assert.deepEqual(productImageUrls('<meta property="og:image" content="https://127.0.0.1/x">', sourcePageUrl), []);
  assert.deepEqual(productImageUrls(`
    <meta property="og:image" content="/assets/company-logo.png">
    <img src="/product-images/7320/front.jpg" width="515" height="402">
    <img src="data:image/svg+xml,..." data-src="//cdn.example.org/media-gallery/view.jpg">
    <img src="/product-images/thumb.jpg" width="92">
  `, sourcePageUrl), ["https://example.org/product-images/7320/front.jpg", "https://cdn.example.org/media-gallery/view.jpg"]);
  for (const url of ["", "invalid", "http://example.org", "https://user@example.org", "https://localhost", "https://[::1]"]) {
    assert.throws(() => validatePublicImageUrl(url));
  }
});

const candidate = {
  sourcePageUrl, imageUrl: "https://example.org/front.jpg", title: "Tablet",
  license: "CC BY 4.0", attribution: "Example", altText: "Front",
  confidence: 0.9, suggestedModel: null,
};
const corrected = {
  ...candidate, imageUrl: null, suggestedModel: "Dell Latitude 7320 Detachable", altText: "Back",
};
const jpeg = (background) => sharp({create: { width: 20, height: 20, channels: 3, background }}).jpeg().toBuffer();
const front = await jpeg("blue");
const back = await jpeg("red");
const mainImage = "https://example.org/main.jpg";
const downloaded = (bytes, finalUrl) => ({ bytes, finalUrl, mimeType: "image/jpeg" });
let changed = false;
mock.module("../lib/external-image.ts", { namedExports: {
  validatePublicImageUrl,
  downloadExternalImage: async (url) => {
    validatePublicImageUrl(url);
    return downloaded(url === mainImage && !changed ? back : front, url);
  },
  findProductImages: async () => [mainImage, candidate.imageUrl],
} });
process.env.AUTH_SECRET = "web-image-test-signing-secret-for-this-process";
const { resolveWebImages, readWebImageSelection } = await import("../lib/web-image-selection.ts");

test("unusable links are isolated, duplicates removed and corrections require preview", async () => {
  const matches = await resolveWebImages([
    { ...candidate, imageUrl: "/bad" }, candidate, candidate, corrected,
  ], false, true);
  assert.deepEqual(matches.map((item) => item.candidate.imageUrl), [candidate.imageUrl, mainImage]);
  await assert.rejects(resolveWebImages([corrected], false, false), { code: "AI_REUSABLE_IMAGE_NOT_FOUND" });
  const unlicensed = { ...candidate, license: "" };
  await assert.rejects(resolveWebImages([unlicensed], false, true), { code: "AI_REUSABLE_IMAGE_NOT_FOUND" });
  assert.equal((await resolveWebImages([unlicensed], true, true)).length, 1);
});

test("gallery views supplement sparse results only if the license filter is off", async () => {
  const page = { ...corrected, license: "Unknown" };
  await assert.rejects(resolveWebImages([page], false, true), { code: "AI_REUSABLE_IMAGE_NOT_FOUND" });
  assert.equal((await resolveWebImages([corrected], false, true)).length, 1);
  const matches = await resolveWebImages([corrected], true, true);
  assert.deepEqual(matches.map(({ candidate }) => candidate.imageUrl), [mainImage, candidate.imageUrl]);
  assert.equal(matches[1].candidate.license, "");
});

const resource = { id: "item", name: "Dell Latitude T320 Detachable", media: [] };
const scope = { actor: "user", organizationId: "org", resourceId: resource.id };
const saved = [];
let searches = 0, limits = 0, events = 0;
const stub = (name, namedExports) => mock.module(`../lib/${name}.ts`, { namedExports });
stub("api-auth", { requireResourcePermission: async (_req, permission) => {
  assert.equal(permission, "ai.research");
  return { identity: { organizationId: scope.organizationId, subject: scope.actor, permissions: [] } };
} });
stub("ai-prompt-store", { resolveAiPrompt: mock.fn() });
stub("resources", { getResource: async () => resource });
stub("ai", {
  searchInventoryWebImage: async ({ preview }) => {
    searches++;
    return { candidates: preview ? [candidate, corrected] : [candidate], model: "test" };
  },
  generateInventoryImage: mock.fn(),
});
stub("ai-rate-limit", {
  consumePaidAiRateLimit: async () => { limits++; return { allowed: true }; },
  paidAiRateLimitHeaders: () => ({}),
});
stub("ai-billing", { aiUsageEstimate: mock.fn() });
stub("ai-usage", {
  trackAiUsage: ({ run }) => run(), AiMonthlyBudgetExceededError: class extends Error {}, aiBudgetErrorBody: mock.fn(),
});
stub("storage", {
  storeMedia: async ({ bytes }) => { saved.push(bytes); return { kind: "image" }; },
  deleteStoredMedia: mock.fn(),
});
stub("webhooks", { enqueueWebhookEvent: async () => { events++; } });
stub("db", { db: {
  transaction: (run) => {
    const tx = {
      select: () => tx, from: () => tx, where: () => tx, orderBy: async () => [],
      insert: () => tx, values: () => tx, update: () => tx, set: () => tx,
      returning: async () => [resource],
      then: (resolve) => resolve([{ position: 0 }]),
    };
    return run(tx);
  },
} });
stub("ai-idempotency", {
  claimAiOperation: async () => ({kind: "claimed", operationId: "operation"}),
  aiOperationResponseValues: mock.fn(), finishAiOperation: mock.fn(), releaseAiOperation: mock.fn(),
  respondToAiOperationClaim: mock.fn(),
  respondToFinishedAiOperation: ({ body, status }) => Response.json(body, { status }),
});
const { POST } = await import("../app/api/v1/resources/[id]/image/route.ts");
const post = (body) => POST(new Request("http://localhost/image", {
  method: "POST", body: JSON.stringify(body),
}), {params: Promise.resolve({id: resource.id})});

test("previews never save, only the chosen verified result attaches, with no second AI charge", async () => {
  const response = await post({ mode: "preview", query: resource.name });
  assert.equal(response.status, 200);
  const { previews } = await response.json();
  assert.equal(previews.length, 2);
  assert.match(previews[0].thumbnail, /^data:image\/jpeg;base64,/);
  const { token, suggestedModel } = previews[1];
  assert.equal(suggestedModel, corrected.suggestedModel);
  assert.equal(readWebImageSelection(scope, token).candidate.imageUrl, mainImage);
  for (const field of Object.keys(scope)) {
    assert.equal(readWebImageSelection({ ...scope, [field]: "other" }, token), null);
  }
  const future = Date.now() + 31 * 60_000;
  const clock = mock.method(Date, "now", () => future);
  assert.equal(readWebImageSelection(scope, token), null);
  clock.mock.restore();
  assert.equal((await post({ mode: "attach", token: token + "x" })).status, 422);
  assert.equal((await post({ mode: "attach", token, imageUrl: candidate.imageUrl })).status, 422);
  changed = true;
  assert.equal((await (await post({ mode: "attach", token })).json()).code, "AI_IMAGE_SELECTION_UNAVAILABLE");
  changed = false;
  assert.equal(saved.length, 0);
  assert.equal(events, 0);
  const result = await post({ mode: "attach", token });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).acquisition.suggestedModel, suggestedModel);
  assert.deepEqual(saved, [back]);
  assert.equal(events, 1);
  assert.equal(searches, 1);
  assert.equal(limits, 1);
});

test("legacy search clients still receive the updated resource", async () => {
  const response = await post({ mode: "search" });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).resource.id, resource.id);
  assert.deepEqual(saved.at(-1), front);
});
