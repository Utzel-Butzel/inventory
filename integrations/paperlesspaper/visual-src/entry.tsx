import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { ScreenArtwork } from "@/components/screen-artwork";
import { labelSetupCreateSchema } from "@/lib/label-setup-contract";
import { LABEL_FONT_STACKS } from "@/lib/label-typography";
import type { LabelSetupCreate } from "@/lib/label-setup-contract";
import {
  bookingArtworkResource,
  stockArtworkResource,
} from "@/lib/screen-artwork";
import type { ScreenData } from "../assets/screen-document.js";

export function mountArtwork(
  target: HTMLElement,
  input: unknown,
  data: ScreenData,
  stock: Parameters<typeof stockArtworkResource>[0] | null,
  url: string
) {
  // The label endpoint also returns revision metadata. Only layout properties are rendered.
  const raw = input as Record<string, unknown>;
  const { name, widthMm, heightMm, elements, inverted, layout } = raw;
  const template = labelSetupCreateSchema.parse({
    name,
    widthMm,
    heightMm,
    elements,
    inverted,
    layout,
  });
  const resource = stock
    ? stockArtworkResource(
        stock,
        data.name,
        data.language,
        data.options.timeZone,
        url
      )
    : bookingArtworkResource(data, url);
  const root = createRoot(target);
  flushSync(() =>
    root.render(<ScreenArtwork template={template} resource={resource} />)
  );
  return () => root.unmount();
}

const fontLoads = new Map<string, Promise<void>>();
export async function loadArtworkFonts(template: LabelSetupCreate, base: URL) {
  const families = new Set(
    template.elements.flatMap((element) => {
      const stack =
        "fontFamily" in element &&
        element.fontFamily &&
        LABEL_FONT_STACKS[element.fontFamily];
      const match = stack && /^"(Inventory [^"]+)"/.exec(stack);
      return match ? [match[1]] : [];
    })
  );
  await Promise.all(
    Array.from(families, async (family) => {
      if (!fontLoads.has(family)) {
        const load = async () => {
          const response = await fetch(
            new URL(family.replaceAll(" ", "-") + ".json", base)
          );
          if (!response.ok) throw new Error("Font unavailable");
          for (const face of await response.json()) {
            document.fonts.add(
              new FontFace(family, face.src, {
                style: face.style,
                weight: face.weight,
              })
            );
          }
        };
        fontLoads.set(
          family,
          load().catch((e) => {
            fontLoads.delete(family);
            throw e;
          })
        );
      }
      await fontLoads.get(family);
    })
  );
}
