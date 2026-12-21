"use client";

// One pitch deck slide, drawn on a canvas at its full pixel size (1280 x 720) and shown scaled down. The drawing itself is
// `renderSlide` (ad-draw.ts), which plays back the list of shapes from `buildSlideScene` (src/lib/pitch-layout.ts).
//
// It redraws whenever the kit, the words or the picture change, and again when the kit's fonts finish loading (`useKitFonts`), so the
// preview never keeps a fallback font after the real one arrives. (Same approach as AdCanvas.tsx.)
import { useEffect, useRef } from "react";
import type { BrandKit } from "@/lib/creative-brief";
import type { PitchSlide } from "@/lib/pitch-copy";
import { SLIDE_HEIGHT, SLIDE_WIDTH, type PitchAlign, type PitchLayoutId, type PitchPhotoSide, type PitchScheme, type PitchTextStyle } from "@/lib/pitch-formats";
import { renderSlide, type AdPicture } from "./ad-draw";
import { useKitFonts } from "./useKitFonts";

export default function SlideCanvas({
  kit,
  slide,
  company,
  number,
  total,
  layout,
  photoSide,
  align,
  photoOverlay,
  scheme,
  textStyle,
  picture,
}: {
  kit: BrandKit;
  slide: PitchSlide;
  company: string;
  number: number;
  total: number;
  // The layout template chosen for this slide (PITCH_LAYOUTS); absent means classic.
  layout?: PitchLayoutId;
  // Which side the photo goes on (PITCH_PHOTO_SIDES); absent means the right.
  photoSide?: PitchPhotoSide;
  // How the text is aligned (PITCH_ALIGNS); absent means left.
  align?: PitchAlign;
  // True puts the text on the photo, on a scrim that keeps it readable (pitch-layout.ts).
  photoOverlay?: boolean;
  // The colour of the slide, taken from the palette (PITCH_SCHEMES); absent means the slide's default colours.
  scheme?: PitchScheme;
  // Text size, bold lines and capital headline (cleanTextStyle). The fonts are chosen by the caller, in the `kit` it passes.
  textStyle?: Partial<PitchTextStyle>;
  // A photo to draw in its own block, with the credit line under it, or none.
  picture?: AdPicture | null;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  // The text this canvas draws, so the fonts' character pieces it needs are downloaded before it draws.
  // (With a capital headline the capital letters are needed too, so the capitalised words are part of what the fonts must load.)
  const fonts = useKitFonts(kit.fonts, `${company} ${slide.headline} ${textStyle?.upper ? slide.headline.toUpperCase() : ""} ${slide.bullets.join(" ")} ${picture?.credit ?? ""}`);

  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ctx) return;
    renderSlide(ctx, { kit, slide, company, number, total, layout, photoSide, align, photoOverlay, scheme, textStyle, picture });
    // `fonts.version` is here on purpose: it changes when the fonts finish loading, which should redraw.
  }, [kit, slide, company, number, total, layout, photoSide, align, photoOverlay, scheme, textStyle, picture, fonts.version]);

  return (
    <div className="grid gap-1">
      <canvas
        ref={ref}
        width={SLIDE_WIDTH}
        height={SLIDE_HEIGHT}
        role="img"
        aria-label={`Slide ${number} of ${total}: ${slide.headline}. ${slide.bullets.join(". ")}.${picture ? " With a photo." : ""}${picture && picture.credit ? ` Credit: ${picture.credit}.` : ""}`}
        className="block h-auto w-full border border-line"
        style={{ maxWidth: SLIDE_WIDTH, aspectRatio: `${SLIDE_WIDTH} / ${SLIDE_HEIGHT}` }}
      />
      {fonts.failed && <p className="eyebrow m-0 text-muted">One of this kit&apos;s fonts could not be loaded, so this slide uses a similar font on your device.</p>}
    </div>
  );
}
