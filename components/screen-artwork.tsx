"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { LabelRenderer } from "@/components/label-renderer";
import type { LabelResource } from "@/lib/label-target";
import type { LabelSetupCreate } from "@/lib/label-setup-contract";

// Fit the actual rendered artwork, including auto-width frames, into the device viewport.
export function ScreenArtwork({
  template,
  resource,
}: {
  template: LabelSetupCreate;
  resource: LabelResource;
}) {
  const container = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  const setup = useMemo(
    () => ({
      ...template,
      id: "screen",
      revision: 1,
      createdAt: "",
      updatedAt: "",
    }),
    [template]
  );
  useLayoutEffect(() => {
    const outer = container.current!,
      inner = content.current!;
    const fit = () =>
      setScale(
        Math.min(
          outer.clientWidth / Math.max(1, inner.offsetWidth),
          outer.clientHeight / Math.max(1, inner.offsetHeight)
        )
      );
    const observer = new ResizeObserver(fit);
    observer.observe(outer);
    observer.observe(inner);
    fit();
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={container}
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
        background: template.inverted ? "black" : "white",
      }}
    >
      <div
        ref={content}
        style={{
          position: "absolute",
          width: "max-content",
          left: "50%",
          top: "50%",
          transform: `translate(-50%, -50%) scale(${scale})`,
        }}
      >
        <LabelRenderer
          setup={setup}
          resource={resource}
          origin=""
          pixelsPerMm={8}
        />
      </div>
    </div>
  );
}
