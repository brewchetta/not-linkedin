"use client";

// One ad, drawn on a canvas at its full pixel size and shown scaled down. The drawing itself is `renderAd`
// (ad-draw.ts), which plays back the list of shapes from `buildAdScene` (src/lib/ad-layout.ts).
//
// It redraws whenever the kit, the words, the size or the look changes, and again when the kit's fonts finish loading
// (`useKitFonts`), so the preview never keeps a fallback font after the real one arrives.
import { useEffect, useRef } from "react";
import type { BrandKit } from "@/lib/creative-brief";
import type { AdFormat } from "@/lib/ad-formats";
import type { AdLayoutId } from "@/lib/ad-layout";
import { renderAd, type AdPicture } from "./ad-draw";
import { useKitFonts } from "./useKitFonts";

// How wide the preview is shown, by ad size. A tall Story would be enormous at full width, so it is narrower.
const PREVIEW_WIDTH: Record<AdFormat["id"], number> = { square: 440, story: 300, wide: 560 };

export default function AdCanvas({
  kit,
  headline,
  cta,
  format,
  layout,
  picture,
}: {
  kit: BrandKit;
  headline: string;
  cta: string;
  format: AdFormat;
  layout: AdLayoutId;
  // A photo to draw in its own block, with the credit line under it (ad-draw.ts), or none.
  picture?: AdPicture | null;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  // The text this canvas draws, so the fonts' character pieces it needs are downloaded before it draws.
  const fonts = useKitFonts(kit.fonts, `${kit.name} ${headline} ${cta}`);

  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ctx) return;
    renderAd(ctx, { kit, headline, cta, format, layout, picture });
    // `fonts.version` is here on purpose: it changes when the fonts finish loading, which should redraw.
  }, [kit, headline, cta, format, layout, picture, fonts.version]);

  return (
    <div className="grid gap-1">
      <canvas
        ref={ref}
        width={format.width}
        height={format.height}
        role="img"
        aria-label={`Ad preview, ${format.label.toLowerCase()}: ${headline}. Button: ${cta}.${picture ? " With a photo." : ""}${picture && picture.credit ? ` Credit: ${picture.credit}.` : ""}`}
        className="block h-auto border border-line"
        style={{ width: "100%", maxWidth: PREVIEW_WIDTH[format.id], aspectRatio: `${format.width} / ${format.height}` }}
      />
      {fonts.failed && (
        <p className="eyebrow m-0 text-muted">
          One of this kit&apos;s fonts could not be loaded, so this ad uses a similar font on your device.
        </p>
      )}
    </div>
  );
}
