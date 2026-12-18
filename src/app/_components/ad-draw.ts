// Draws an ad on a canvas. This is the ONLY browser-specific part of the ad drawing: every decision (colours, sizes,
// wrapping, which text goes where) was already made by `buildAdScene` in src/lib/ad-layout.ts, which returns a plain list
// of rectangles and text lines. This file just plays that list back on a 2D canvas.
//
// Not a "use client" component and not in src/lib: it needs `CanvasRenderingContext2D`, so Node's test runner can't load
// it (the layout it plays back is what is tested). It is called from effects and event handlers, never during rendering.
import { buildAdScene, type AdLayoutId, type AdScene, type FontRole, type Measure } from "@/lib/ad-layout";
import { fontStacks } from "@/lib/brand-preview";
import { coverCrop } from "@/lib/ad-photo";
import type { BrandKit } from "@/lib/creative-brief";
import type { AdFormat } from "@/lib/ad-formats";

// The canvas `font` shorthand for a role and size. The heading font only has its default weight loaded, so only the
// body font is ever drawn bold (ad-layout.ts).
function fontString(stacks: { heading: string; body: string }, role: FontRole, size: number, bold: boolean): string {
  return `${bold ? 700 : 400} ${size}px ${stacks[role]}`;
}

// A photo ready to draw: the decoded picture (an <img> loaded for Unsplash, or an ImageBitmap decoded from a file the
// person chose), its pixel size, and the credit line to print under it. The credit is already cleaned (cleanCredit).
export type AdPicture = { source: CanvasImageSource; width: number; height: number; credit: string };

// Draws one ad at the format's full pixel size and returns the scene that was drawn. With a `picture` the layout makes room
// for it (buildAdScene) and the picture is drawn into its block, cropped to fill it without stretching.
export function renderAd(
  ctx: CanvasRenderingContext2D,
  input: { kit: BrandKit; headline: string; cta: string; format: Pick<AdFormat, "width" | "height">; layout: AdLayoutId; picture?: AdPicture | null },
): AdScene {
  const stacks = fontStacks(input.kit);
  // The layout asks the canvas how wide text really is in the real, loaded font.
  const measure: Measure = (text, size, role, bold) => {
    ctx.font = fontString(stacks, role, size, bold);
    return ctx.measureText(text).width;
  };
  const scene = buildAdScene({
    kit: input.kit,
    headline: input.headline,
    cta: input.cta,
    width: input.format.width,
    height: input.format.height,
    layout: input.layout,
    measure,
    image: input.picture ? { credit: input.picture.credit } : null,
  });
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.imageSmoothingQuality = "high";
  for (const item of scene.items) {
    if (item.kind === "image") {
      // The part of the picture that fills this block without stretching (coverCrop, src/lib/ad-photo.ts).
      const pic = input.picture;
      if (!pic) continue;
      const crop = coverCrop(pic.width, pic.height, item.width, item.height);
      ctx.drawImage(pic.source, crop.sx, crop.sy, crop.sw, crop.sh, item.x, item.y, item.width, item.height);
    } else if (item.kind === "rect") {
      ctx.fillStyle = item.fill;
      ctx.fillRect(item.x, item.y, item.width, item.height);
    } else {
      ctx.fillStyle = item.fill;
      ctx.font = fontString(stacks, item.font, item.size, item.bold);
      ctx.fillText(item.text, item.x, item.y);
    }
  }
  return scene;
}

// An ad as JPEG bytes (a canvas can't hold transparency here: the first item of every scene paints the whole
// background, so the picture is fully opaque and JPEG loses nothing). Resolves null if the browser can't encode.
export async function renderAdJpeg(input: Parameters<typeof renderAd>[1]): Promise<Uint8Array | null> {
  const canvas = document.createElement("canvas");
  canvas.width = input.format.width;
  canvas.height = input.format.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  renderAd(ctx, input);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
  if (!blob) return null;
  return new Uint8Array(await blob.arrayBuffer());
}
