import "server-only";

import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import sharp from "sharp";

import {
  downloadExternalImage,
  findProductImages,
  validatePublicImageUrl,
} from "@/lib/external-image";
import {
  InventoryWebImageNotFoundError,
  type WebImageCandidate,
  type WebImagePreview,
} from "@/lib/inventory-web-image-search-contract";

type Scope = { organizationId: string; resourceId: string; actor: string };
type Download = Awaited<ReturnType<typeof downloadExternalImage>>;
type ResolvedCandidate = WebImageCandidate & { imageUrl: string };
type Match = {
  candidate: ResolvedCandidate;
  downloaded: Download;
};
type Selection = {
  candidate: ResolvedCandidate;
  model: string;
  ignoreLicense: boolean;
  digest: string;
  key: string;
  expires: number;
};

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function signature(scope: Scope, payload: string) {
  const secret = process.env.AUTH_SECRET?.trim() || process.env.NEXTAUTH_SECRET?.trim();
  if (!secret) throw new Error("Missing image selection signing secret.");
  return createHmac("sha256", secret)
    .update(JSON.stringify(["web-image-v1", scope.organizationId, scope.resourceId, scope.actor, payload]))
    .digest("base64url");
}

export function readWebImageSelection(scope: Scope, token: string): Selection | null {
  const [payload, received, ...extra] = token.split(".");
  if (!payload || !received || extra.length) return null;
  const expected = Buffer.from(signature(scope, payload));
  const supplied = Buffer.from(received);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
  const selection: Selection = JSON.parse(Buffer.from(payload, "base64url").toString());
  return selection.expires > Date.now() ? selection : null;
}

export async function downloadSelection(selection: Selection) {
  const image = await downloadExternalImage(selection.candidate.imageUrl).catch(() => null);
  return image && digest(image.bytes) === selection.digest ? image : null;
}

export async function resolveWebImages(
  candidates: WebImageCandidate[],
  ignoreLicense: boolean,
  preview: boolean,
) {
  const eligible = candidates.filter((item) => {
    if (!preview && item.suggestedModel) return false;
    return ignoreLicense || !/^(?:unknown|unclear|unbekannt|n\/a|none|all rights reserved)?$/i.test(item.license.trim());
  });
  const matches: Match[] = [];
  const seen = new Set<string>();
  const pages = new Map<string, Promise<string[]>>();
  const gallery: WebImageCandidate[] = [];
  const signal = AbortSignal.timeout(35_000);

  async function resolveMatch(candidate: WebImageCandidate, allowPage: boolean): Promise<Match | null> {
    const source = validatePublicImageUrl(candidate.sourcePageUrl).href;
    let downloaded = candidate.imageUrl
      ? await downloadExternalImage(candidate.imageUrl, signal).catch(() => null)
      : null;
    // A direct image's license cannot be assumed to cover another image on the page.
    if (!downloaded && allowPage && (!candidate.imageUrl || ignoreLicense)) {
      if (!pages.has(source)) pages.set(source, findProductImages(source, signal));
      const [main, ...others] = await pages.get(source)!;
      if (ignoreLicense && preview) {
        for (const imageUrl of others) {
          gallery.push({ ...candidate, imageUrl, altText: candidate.title, license: "", attribution: "" });
        }
      }
      if (main) {
        downloaded = await downloadExternalImage(main, signal);
        if (candidate.imageUrl && candidate.imageUrl !== main) {
          candidate = { ...candidate, license: "", attribution: "", altText: candidate.title };
        }
      }
    }
    if (!downloaded || downloaded.finalUrl.length > 4096) return null;
    return {
      candidate: { ...candidate, imageUrl: downloaded.finalUrl, sourcePageUrl: source },
      downloaded,
    };
  }

  // Check ranked results before filling empty slots from product galleries.
  async function collect(items: WebImageCandidate[], allowPage: boolean) {
    for (let i = 0; i < items.length && matches.length < 4; i += 2) {
      const batch = await Promise.all(items.slice(i, i + 2).map((candidate) =>
        resolveMatch(candidate, allowPage).catch(() => null),
      ));
      for (const match of batch) {
        if (!match) continue;
        const hash = digest(match.downloaded.bytes);
        if (seen.has(hash)) continue;
        seen.add(hash);
        matches.push(match);
        if (!preview || matches.length === 4) return;
      }
    }
  }
  await collect(eligible, true);
  const extra = Array.from(new Map(gallery.map((item) => [item.imageUrl, item])).values());
  await collect(extra.slice(0, 4 - matches.length), false);
  if (!matches.length) throw new InventoryWebImageNotFoundError(ignoreLicense);
  return matches;
}

export async function webImagePreviews(
  scope: Scope,
  matches: Match[],
  model: string,
  ignoreLicense: boolean,
): Promise<WebImagePreview[]> {
  const expires = Date.now() + 30 * 60_000;
  return Promise.all(matches.map(async ({ candidate, downloaded }) => {
    const selection: Selection = {
      candidate, model, ignoreLicense, digest: digest(downloaded.bytes), key: randomUUID(), expires,
    };
    const payload = Buffer.from(JSON.stringify(selection)).toString("base64url");
    const thumb = await sharp(downloaded.bytes)
      .resize(480, 360, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
    return {
      title: candidate.title,
      altText: candidate.altText,
      attribution: candidate.attribution,
      license: candidate.license,
      sourcePageUrl: candidate.sourcePageUrl,
      suggestedModel: candidate.suggestedModel,
      thumbnail: `data:image/jpeg;base64,${thumb.toString("base64")}`,
      token: `${payload}.${signature(scope, payload)}`,
    };
  }));
}
