import { z } from "zod";

// Validate URLs individually during download. A broken link must not discard
// the other candidates, and Structured Outputs does not support format: uri.
const webImageCandidateSchema = z.object({
  imageUrl: z.string().max(4_096).nullable(),
  sourcePageUrl: z.string().max(4_096),
  title: z.string().trim().min(1).max(240),
  altText: z.string().trim().min(1).max(500),
  attribution: z.string().trim().max(500),
  license: z.string().trim().max(240),
  confidence: z.number().min(0).max(1),
  suggestedModel: z.string().trim().min(1).max(160).nullable(),
});

export const inventoryWebImageSearchResultSchema = z.object({
  candidates: z.array(webImageCandidateSchema).max(4),
});

export type WebImageCandidate = z.infer<typeof webImageCandidateSchema>;
export type WebImagePreview = Pick<WebImageCandidate,
  "title" | "sourcePageUrl" | "altText" | "license" | "attribution" | "suggestedModel"
> & {
  thumbnail: string;
  token: string;
};

export function webImageLicenseInstructions(ignoreLicense = false) {
  return ignoreLicense
    ? `- Do not filter images by license or reuse permission. Prefer official manufacturer product images.
- A missing or unclear license must not exclude an otherwise accurate match.
- Still return the source page and any known attribution and license. Use an empty string when unknown; never invent permission.`
    : `- Prefer Wikimedia Commons, an official manufacturer media page with clear reuse terms, or another source that explicitly permits reuse.
- Exclude images whose reuse rights cannot be identified. State the actual license for each image. Only return a page without a direct image URL when reuse explicitly covers its main image.`;
}

export class InventoryWebImageNotFoundError extends Error {
  readonly code: string;

  constructor(ignoreLicense = false) {
    super(ignoreLicense
      ? "No matching image was found. Check the brand and model or upload an image."
      : "No matching image with confirmed reuse rights was found. Refine your search, enable Ignore license to include images with unclear rights, or upload an image.");
    this.name = "InventoryWebImageNotFoundError";
    this.code = ignoreLicense ? "AI_IMAGE_NOT_FOUND" : "AI_REUSABLE_IMAGE_NOT_FOUND";
  }
}
