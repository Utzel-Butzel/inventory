import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";

import { getOrCreateImageVariant } from "../lib/image-variants.ts";
import { localStorageRoot } from "../lib/local-storage-path.ts";
import { deleteStoredMedia, readLocalMedia, storeMedia } from "../lib/storage.ts";
import {
  mediaImageSupportsVariants,
  mediaImageVariantUrl,
  normalizeMediaImageVariantWidth,
  parseMediaImageVariant,
} from "../lib/media-image.ts";

test("local uploads and thumbnails use the runtime storage paths", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "inventory-media-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const key of ["STORAGE_LOCAL_PATH", "STORAGE_PROVIDER", "IMAGE_VARIANT_CACHE_PATH"]) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    delete process.env[key];
  }
  assert.equal(localStorageRoot(), path.resolve("data/uploads"));
  process.env.STORAGE_PROVIDER = "local";
  process.env.STORAGE_LOCAL_PATH = path.relative(process.cwd(), root);
  assert.equal(localStorageRoot(), root);
  const bytes = await sharp({ create: { width: 128, height: 128, channels: 3, background: "blue" } }).png().toBuffer();
  const media = await storeMedia({ resourceId: "test", originalName: "photo.png", mimeType: "image/png", bytes });
  const original = await readLocalMedia(media.storageKey);
  assert.equal(original.length, media.size);
  await assert.rejects(readLocalMedia("../photo.png"), /Invalid storage key/);
  const load = async () => original;
  const cached = await getOrCreateImageVariant(media, 96, "cover", load);
  assert.ok((await readdir(path.join(root, ".variants"))).length);
  process.env.IMAGE_VARIANT_CACHE_PATH = path.join(root, "other-cache");
  assert.deepEqual(await getOrCreateImageVariant(media, 96, "cover", load), cached);
  assert.ok((await readdir(process.env.IMAGE_VARIANT_CACHE_PATH)).length);
  await deleteStoredMedia(media);
  await assert.rejects(readLocalMedia(media.storageKey), { code: "ENOENT" });
});

test("image variants accept only bounded cache-friendly widths", () => {
  assert.equal(normalizeMediaImageVariantWidth("96"), 96);
  assert.equal(normalizeMediaImageVariantWidth(640), 640);
  assert.equal(normalizeMediaImageVariantWidth("641"), null);
  assert.equal(normalizeMediaImageVariantWidth("0"), null);
  assert.equal(normalizeMediaImageVariantWidth("not-a-number"), null);
});

test("authenticated media uses the permission-checked thumbnail route", () => {
  const media = {
    id: "d3e00000-0000-4000-8000-000000000a01",
    url: "/api/files/demo/cover.webp",
  };
  assert.equal(mediaImageSupportsVariants(media), true);
  assert.equal(
    mediaImageVariantUrl(media, 384, "cover"),
    "/api/v1/media/d3e00000-0000-4000-8000-000000000a01/thumbnail/cover/384",
  );
});

test("public share variants retain their share-scoped authorization URL", () => {
  const media = {
    id: "d3e00000-0000-4000-8000-000000000a01",
    url: "/api/public/shares/share-1/media/media-1?download=false",
  };
  assert.equal(
    mediaImageVariantUrl(media, 640, "contain", "public"),
    "/api/public/shares/share-1/media/media-1?download=false&w=640&fit=contain",
  );
  assert.deepEqual(
    parseMediaImageVariant(new URLSearchParams("w=640&fit=contain")),
    { width: 640, fit: "contain" },
  );
  assert.equal(
    parseMediaImageVariant(new URLSearchParams("w=641&fit=contain")),
    null,
  );
});

test("unidentified remote images fall back to their source URL", () => {
  const media = { url: "https://images.example.test/cover.webp" };
  assert.equal(mediaImageSupportsVariants(media), false);
  assert.equal(
    mediaImageVariantUrl(media, 384, "cover"),
    "https://images.example.test/cover.webp",
  );
});
