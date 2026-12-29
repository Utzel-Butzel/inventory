import "server-only";

import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";

import { Parser } from "htmlparser2";
import sharp from "sharp";

import { isPrivateWebhookAddress } from "@/lib/webhook-contract";

const maximumDownloadBytes = 15_000_000;
const maximumInputPixels = 64_000_000;
const maximumOutputDimension = 2_048;
const maximumRedirects = 4;

export function validatePublicImageUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("The image search returned an invalid image URL.");
  }
  if (url.protocol !== "https:") {
    throw new Error("The searched image must be available over HTTPS.");
  }
  if (url.username || url.password) {
    throw new Error("The searched image URL must not contain credentials.");
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !hostname ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    isPrivateWebhookAddress(hostname)
  ) {
    throw new Error("The searched image must be hosted on a public network.");
  }
  url.hostname = hostname;
  url.hash = "";
  return url;
}

async function resolvePublicAddresses(url: URL) {
  const lookupPromise = lookup(url.hostname, { all: true, verbatim: true });
  const addresses = await Promise.race([
    lookupPromise,
    new Promise<never>((_, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("The searched image host did not resolve in time.")),
        10_000,
      );
      timeout.unref?.();
    }),
  ]);
  if (!addresses.length) {
    throw new Error("The searched image host could not be resolved.");
  }
  if (addresses.some(({ address }) => isPrivateWebhookAddress(address))) {
    throw new Error("The searched image host resolves to a private network.");
  }
  return addresses;
}

function pinnedLookupFor(
  addresses: Awaited<ReturnType<typeof resolvePublicAddresses>>,
): LookupFunction {
  return (_hostname, options, callback) => {
    const candidates =
      options.family === 4 || options.family === 6
        ? addresses.filter(({ family }) => family === options.family)
        : addresses;
    if (!candidates.length) {
      const error = new Error(
        "The searched image host has no address in the requested family.",
      ) as NodeJS.ErrnoException;
      error.code = "ENOTFOUND";
      callback(error, []);
      return;
    }
    if (options.all) {
      callback(null, candidates);
      return;
    }
    const [candidate] = candidates;
    callback(null, candidate!.address, candidate!.family);
  };
}

async function downloadOnce(url: URL, page: boolean, signal: AbortSignal) {
  signal.throwIfAborted();
  const byteLimit = page ? 2_000_000 : maximumDownloadBytes;
  const addresses = await resolvePublicAddresses(url);

  return new Promise<
    | { kind: "redirect"; location: string }
    | { kind: "content"; bytes: Buffer; contentType: string }
  >((resolve, reject) => {
    const request = httpsRequest(
      url,
      {
        method: "GET",
        headers: {
          Accept: page ? "text/html" : "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8",
          "User-Agent": "InventoryImageFetcher/1.0",
        },
        lookup: pinnedLookupFor(addresses),
        signal,
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        if ([301, 302, 303, 307, 308].includes(status) && location) {
          response.destroy();
          resolve({ kind: "redirect", location });
          return;
        }
        if (status < 200 || status >= 300) {
          response.destroy();
          reject(
            new Error(`Unable to download the searched image (HTTP ${status}).`),
          );
          return;
        }

        const contentTypeHeader = response.headers["content-type"];
        const contentType = (
          Array.isArray(contentTypeHeader)
            ? contentTypeHeader[0]
            : contentTypeHeader
        )
          ?.split(";", 1)[0]
          ?.trim()
          .toLowerCase();
        if (!contentType || (page ? contentType !== "text/html" : !contentType.startsWith("image/"))) {
          response.destroy();
          reject(new Error("The searched URL did not return an image."));
          return;
        }

        const declaredLength = Number(response.headers["content-length"] ?? 0);
        if (Number.isFinite(declaredLength) && !page && declaredLength > byteLimit) {
          response.destroy();
          reject(new Error("The searched image is too large to import."));
          return;
        }

        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer | Uint8Array) => {
          const bytes = Buffer.from(chunk);
          if (page && size + bytes.length >= byteLimit) {
            chunks.push(bytes.subarray(0, byteLimit - size));
            resolve({ kind: "content", bytes: Buffer.concat(chunks, byteLimit), contentType });
            response.destroy();
            return;
          }
          size += bytes.length;
          if (size > byteLimit) {
            response.destroy(new Error("The searched image is too large to import."));
            return;
          }
          chunks.push(bytes);
        });
        response.once("end", () => {
          resolve({
            kind: "content",
            bytes: Buffer.concat(chunks, size),
            contentType,
          });
        });
        response.once("error", reject);
      },
    );
    request.once("error", reject);
    request.end();
  });
}

async function downloadPublicContent(value: string, page: boolean, signal: AbortSignal) {
  let url = validatePublicImageUrl(value);
  for (let redirectCount = 0; redirectCount <= maximumRedirects; redirectCount += 1) {
    if (!page && decorativeImage.test(url.pathname)) {
      throw new Error("The image looks like a logo or placeholder.");
    }
    const result = await downloadOnce(url, page, signal);
    if (result.kind === "redirect") {
      if (redirectCount === maximumRedirects) {
        throw new Error("The searched image redirected too many times.");
      }
      url = validatePublicImageUrl(new URL(result.location, url).toString());
      continue;
    }

    return { bytes: result.bytes, finalUrl: url.toString() };
  }
  throw new Error("Unable to download the searched image.");
}

const decorativeImage = /(?:^|[\/_.-])(?:logos?|favicon|icons?|placeholder|tracking-pixel)(?:[\/_.-]|$)/i;

export function productImageUrls(html: string, pageUrl: string) {
  const links = new Map<string, string>();
  const gallery = new Set<string>();
  new Parser({
    onopentag(name, attrs) {
      const key = (attrs.property || attrs.name || "").toLowerCase();
      if (name === "meta" && attrs.content && !links.has(key)) {
        links.set(key, attrs.content);
      }
      if (name === "link" && attrs.rel === "image_src" && attrs.href) {
        links.set("image_src", attrs.href);
      }
      if (name !== "img" || gallery.size >= 12) return;
      const src = attrs["data-src"] || attrs.src;
      if (!src || Number(attrs.width) < 150 || Number(attrs.height) < 100) return;
      const hints = [attrs.id, attrs.class, attrs.itemprop, src].join(" ");
      if (/product[-_ ]?(?:image|gallery|photo)|media[-_]gallery|gallery[-_]image/i.test(hints)) {
        gallery.add(src);
      }
    },
  }).end(html);
  const images = new Set<string>();
  const metadata = ["og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src", "image_src"];
  for (const link of [...metadata.map((key) => links.get(key)), ...gallery]) {
    if (!link) continue;
    try {
      const url = validatePublicImageUrl(new URL(link, pageUrl).href);
      if (url.href.length <= 4096 && !decorativeImage.test(url.pathname)) images.add(url.href);
    } catch {
      // Ignore unusable metadata and try the next image declaration.
    }
  }
  return [...images].slice(0, 4);
}

export async function findProductImages(source: string, signal: AbortSignal) {
  const page = await downloadPublicContent(source, true, signal);
  return productImageUrls(page.bytes.toString("utf8"), page.finalUrl);
}

export async function downloadExternalImage(value: string, signal = AbortSignal.timeout(30_000)) {
  const result = await downloadPublicContent(value, false, signal);
  const image = sharp(result.bytes, {
    failOn: "warning",
    limitInputPixels: maximumInputPixels,
  });
  const metadata = await image.metadata();
  if (!metadata.width || !metadata.height) {
    throw new Error("The searched image dimensions could not be read.");
  }
  if ((metadata.pages ?? 1) !== 1) {
    throw new Error("Animated or multi-page searched images are not supported.");
  }
  const bytes = await image
    .rotate()
    .flatten({ background: "#ffffff" })
    .resize({
      width: maximumOutputDimension,
      height: maximumOutputDimension,
      fit: "inside",
      withoutEnlargement: true,
    })
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer();
  return {
    bytes,
    mimeType: "image/jpeg" as const,
    finalUrl: result.finalUrl,
  };
}
