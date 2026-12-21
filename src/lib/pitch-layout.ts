// The layout rules for the Pitch deck designer: a brand kit + one slide's words -> a plain list of "draw this rectangle / put this
// text here, this big, in this colour". The canvas (SlideCanvas.tsx / ad-draw.ts) only plays that list back; every decision is
// made HERE, in plain code Node's test runner can check (pitch-layout.test.ts).
//
// THE IDEA is the ad generator's (ad-layout.ts): code draws, the model never draws.
//   1. READABILITY. Every piece of text sits on a colour chosen by `readableText` (the kit's own colour if it reaches the AA
//      ratio of 4.5:1 on that background, otherwise the most readable of the kit's colours plus ink, bone, black and white, which
//      always reaches it). So text is never unreadable, whatever palette the person picked.
//   2. LENGTH. A browser knows how wide text really is (canvas `measureText`), but this file must run in Node, so the measuring
//      function is PASSED IN. Headlines and lines are wrapped word by word with it and shrunk until they fit their box; a word too
//      long for a line is broken, and text that still can't fit at the smallest size is cut with "…". So nothing can run off a slide.
//
// SIX LOOKS, one per slide type, so a deck is not six copies of the same slide. They use different colour roles of the SAME kit,
// so the whole deck stays on-brand:
//   title    the cover: primary colour, the name big, the one-line description under it.
//   problem  paper: the kit's background, square markers.
//   solution dark: the kit's secondary colour, square markers.
//   market   block: the primary colour, square markers.
//   traction paper, each line on its own tinted row, so short facts stand out.
//   ask      dark, numbered lines.
//
// A photo (optional, any slide) takes the RIGHT HALF of the slide with its credit line under it, exactly like a wide ad
// (`photoBlock` in ad-layout.ts); the words stay on the solid panel, so text never sits on a picture.
//
// No framework imports, no network, no clock.
import { AA_MIN_RATIO, contrastRatio, relativeLuminance, type BrandKit } from "./creative-brief.ts";
import { previewColors } from "./brand-preview.ts";
import {
  BUTTON_MIN_RATIO,
  CREDIT_STRIP,
  CREDIT_TEXT,
  HEADLINE_LINE_HEIGHT,
  ellipsize,
  fitCreditLine,
  fitHeadline,
  fitOneLine,
  readableText,
  wrapByMeasure,
  type Measure,
  type SceneItem,
} from "./ad-layout.ts";
import { DEFAULT_ALIGN, DEFAULT_PHOTO_SIDE, DEFAULT_SCHEME, cleanTextStyle, DEFAULT_PITCH_LAYOUT, SLIDE_HEIGHT, SLIDE_WIDTH, pitchAlignById, pitchLayoutById, pitchPhotoSideById, pitchSchemeById, type PitchAlign, type PitchLayoutId, type PitchPhotoSide, type PitchScheme, type PitchSlideId, type PitchTextStyle } from "./pitch-formats.ts";
import type { PitchSlide } from "./pitch-copy.ts";

export type SlideScene = { width: number; height: number; id: PitchSlideId; items: SceneItem[] };

export type SlideSceneInput = {
  kit: BrandKit;
  slide: PitchSlide;
  // The company's name for the small footer (not the kit's name: a built-in theme's name is a placeholder).
  company: string;
  // This slide's position, 1-based, and how many slides there are, for the page number in the footer.
  number: number;
  total: number;
  measure: Measure;
  // A photo for the slide, or null/absent for none. `credit` is the (already cleaned) credit line drawn under it.
  image?: { credit: string } | null;
  // The layout template (PITCH_LAYOUTS). Absent, or anything that is not one of ours, means "classic".
  layout?: PitchLayoutId;
  // Which side the photo goes on (PITCH_PHOTO_SIDES). Absent, or not one of ours, means "right". Ignored when there is no photo.
  photoSide?: PitchPhotoSide;
  // How the headline and lines are aligned (PITCH_ALIGNS). Absent, or not one of ours, means "left".
  align?: PitchAlign;
  // True puts the words ON the photo (see `scrimAlpha`); only meaningful when there is a photo. The photo then fills the slide and
  // `photoSide` says which part of it stays uncovered.
  photoOverlay?: boolean;
  // The colour of the slide (PITCH_SCHEMES). Absent, or not one of ours, means "auto": the slide type's own colours.
  scheme?: PitchScheme;
  // Size, bold lines and capital headline (cleanTextStyle). Absent, partial or rubbish values fall back to the defaults.
  textStyle?: Partial<PitchTextStyle>;
};

// The line height of a supporting line, as a multiple of its size, and the gap between two lines, as a multiple too.
export const BULLET_LINE_HEIGHT = 1.3;
const BULLET_GAP = 0.7;

type Marker = "none" | "square" | "number" | "rows";
type Look = {
  // Which palette role the slide is painted in.
  background: "primary" | "secondary" | "accent" | "background" | "text";
  marker: Marker;
  // Where the headline goes: "top" (a list slide) or "middle" (the cover, headline and one line together in the middle).
  align: "top" | "middle";
  headlineBase: number; // as a fraction of the panel's short side
  bulletBase: number;
  // True for the two-column "split" layout: the headline in a left column and the lines in a right column.
  split: boolean;
};

const LOOKS: Record<PitchSlideId, Look> = {
  title: { background: "primary", marker: "none", align: "middle", headlineBase: 0.16, bulletBase: 0.065, split: false },
  problem: { background: "background", marker: "square", align: "top", headlineBase: 0.11, bulletBase: 0.06, split: false },
  solution: { background: "secondary", marker: "square", align: "top", headlineBase: 0.11, bulletBase: 0.06, split: false },
  market: { background: "primary", marker: "square", align: "top", headlineBase: 0.11, bulletBase: 0.06, split: false },
  traction: { background: "background", marker: "rows", align: "top", headlineBase: 0.11, bulletBase: 0.06, split: false },
  ask: { background: "secondary", marker: "number", align: "top", headlineBase: 0.11, bulletBase: 0.06, split: false },
};

// The look for a slide type in a layout template. Every template starts from the slide type's own look (LOOKS) and changes one thing,
// so all of them keep the same marker style and the same readability rules (the colours are still chosen by `readableText`).
function lookFor(id: PitchSlideId, layout: PitchLayoutId): Look {
  const base = LOOKS[id];
  switch (layout) {
    case "bold":
      return { ...base, align: "middle", headlineBase: base.headlineBase + 0.04 };
    case "split":
      return { ...base, split: true };
    case "flip":
      // A light slide becomes the kit's primary colour; a dark one (primary or secondary) becomes the kit's background colour.
      return { ...base, background: base.background === "background" ? "primary" : "background" };
    default:
      return base;
  }
}

// The smallest supporting-line size, in slide pixels. A slide is 1280 wide, shown at about a third of that on screen and filling
// a projector in use, so 20 px is the floor for readable lines at the size the PDF is viewed.
export const MIN_BULLET_SIZE = 20;

// Shifts every item by (dx, dy).
function shifted(items: readonly SceneItem[], dx: number, dy: number): SceneItem[] {
  return items.map((item) => ({ ...item, x: item.x + dx, y: item.y + dy }));
}

// The left edge for a line of width `textWidth` in a column that starts at `columnX` and is `columnWidth` wide.
export function alignedX(align: PitchAlign, columnX: number, columnWidth: number, textWidth: number): number {
  if (align === "center") return columnX + (columnWidth - textWidth) / 2;
  if (align === "right") return columnX + columnWidth - textWidth;
  return columnX;
}

// ---------- 0. Words on a photo ----------
//
// Until now no text ever sat on a picture, because nothing can be promised about a photo's pixels. The "text on the photo" layout keeps
// the promise a different way: the words sit on a SCRIM, a rectangle in the slide's own colour painted over the photo with some
// transparency, and the transparency is only as much as is SAFE for ANY photo.
//   The brightest a photo pixel can be is white and the darkest is black, so under a scrim of opacity `a` the colour behind the words is
//   somewhere between `a x colour + (1 - a) x black` and `a x colour + (1 - a) x white` (the sums are on the 0-255 channel values, which is
//   how a canvas blends). The words are readable on EVERY photo when BOTH ends are on the same side of the text colour (so no photo pixel
//   can match it) and the nearer end reaches 4.5:1. At an opacity of 1 the scrim is the plain colour, which is readable by construction,
//   so there is always a safe answer.
export const SCRIM_ALPHAS = [0.6, 0.7, 0.8, 0.9, 1] as const;

// `colour` blended over a pixel of this grey level (0 = black, 255 = white) at this opacity, as a "#rrggbb" string.
function blendOver(hex: string, grey: 0 | 255, alpha: number): string {
  const channels = [1, 3, 5].map((i) => Math.round(alpha * parseInt(hex.slice(i, i + 2), 16) + (1 - alpha) * grey));
  return `#${channels.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

// The smallest opacity in SCRIM_ALPHAS (the most photo showing through) at which `text` is readable (4.5:1) on `background` whatever the
// photo behind it is. Always answers: 1 at worst.
export function scrimAlpha(background: string, text: string): number {
  const lt = relativeLuminance(text);
  for (const alpha of SCRIM_ALPHAS) {
    const ld = relativeLuminance(blendOver(background, 0, alpha)); // the darkest the scrim can look
    const ll = relativeLuminance(blendOver(background, 255, alpha)); // the lightest it can look
    const ok = lt >= ll ? (lt + 0.05) / (ll + 0.05) >= AA_MIN_RATIO : lt <= ld ? (ld + 0.05) / (lt + 0.05) >= AA_MIN_RATIO : false;
    if (ok) return alpha;
  }
  return 1;
}

// ---------- 1. The supporting lines ----------

// Lays the lines out in a box: the biggest size (stepping down from `base` to MIN_BULLET_SIZE) at which every line, wrapped, fits
// `maxHeight`; if even the smallest does not fit, whole lines are dropped from the END and the last one kept ends with "…".
// Returns the items and the height used.
function bulletBlock(opts: {
  bullets: readonly string[];
  x: number;
  top: number;
  maxWidth: number;
  maxHeight: number;
  base: number;
  marker: Marker;
  fg: string;
  markerFill: string;
  rowFill: string;
  rowText: string;
  align: PitchAlign;
  bold: boolean;
  measure: Measure;
}): { items: SceneItem[]; height: number } {
  const { bullets, x, top, maxWidth, maxHeight, marker, fg, markerFill, rowFill, rowText, align, bold, measure } = opts;

  // How one bullet is wrapped at a size: the text sits right of the marker's indent, and inside the row's padding.
  const indentFor = (size: number) => (marker === "square" || marker === "number" ? Math.round(size * 1.5) : 0);
  const padFor = (size: number) => (marker === "rows" ? Math.round(size * 0.6) : 0);
  const wrapAt = (size: number): string[][] =>
    bullets.map((b) => wrapByMeasure(b, Math.max(1, maxWidth - indentFor(size) - 2 * padFor(size)), size, "body", bold, measure));
  const heightOf = (wrapped: readonly string[][], size: number) =>
    wrapped.reduce((sum, lines) => sum + lines.length * size * BULLET_LINE_HEIGHT + 2 * padFor(size), 0) + Math.max(0, wrapped.length - 1) * Math.round(size * BULLET_GAP);

  let size = Math.max(opts.base, MIN_BULLET_SIZE);
  let wrapped = wrapAt(size);
  while (heightOf(wrapped, size) > maxHeight && size > MIN_BULLET_SIZE) {
    size = Math.max(MIN_BULLET_SIZE, size - 2);
    wrapped = wrapAt(size);
  }
  // Nothing fit even at the smallest size: drop lines from the end (a bullet with one line left goes entirely) and mark the cut.
  let cut = false;
  while (heightOf(wrapped, size) > maxHeight && wrapped.length > 0 && !(wrapped.length === 1 && wrapped[0].length === 1)) {
    const last = wrapped[wrapped.length - 1];
    if (last.length > 1) last.pop();
    else wrapped.pop();
    cut = true;
  }
  if (cut) {
    const last = wrapped[wrapped.length - 1];
    last[last.length - 1] = ellipsize(last[last.length - 1], Math.max(1, maxWidth - indentFor(size) - 2 * padFor(size)), size, "body", bold, measure);
  }

  const items: SceneItem[] = [];
  const lineHeight = size * BULLET_LINE_HEIGHT;
  const gap = Math.round(size * BULLET_GAP);
  const indent = indentFor(size);
  const pad = padFor(size);
  let y = top;
  wrapped.forEach((lines, n) => {
    const blockHeight = lines.length * lineHeight + 2 * pad;
    if (marker === "rows") items.push({ kind: "rect", x, y, width: maxWidth, height: blockHeight, fill: rowFill });
    if (marker === "square") {
      const side = Math.round(size * 0.5);
      items.push({ kind: "rect", x, y: y + pad + (lineHeight - side) / 2, width: side, height: side, fill: markerFill });
    }
    if (marker === "number") {
      items.push({ kind: "text", text: String(n + 1), x, y: y + pad + lineHeight / 2, size: Math.round(size * 1.15), font: "heading", bold: false, fill: markerFill });
    }
    lines.forEach((line, i) => {
      // Each line is aligned on its own inside the text column (right of the marker's indent and inside the row's padding).
      const lineX = alignedX(align, x + pad + indent, maxWidth - 2 * pad - indent, measure(line, size, "body", bold));
      items.push({ kind: "text", text: line, x: lineX, y: y + pad + lineHeight * i + lineHeight / 2, size, font: "body", bold, fill: marker === "rows" ? rowText : fg });
    });
    y += blockHeight + gap;
  });
  const height = wrapped.length === 0 ? 0 : y - gap - top;
  return { items, height };
}

// ---------- 2. One panel (the whole slide, or the half left of a photo) ----------

// `scrim` is true when the panel is drawn over a photo (the "text on the photo" layout): its background rectangle is then see-through by the
// `alpha` that is safe for the text colour (see `scrimAlpha`), and the ask's numbers use the plain text colour so they are safe too.
function buildPanel(input: SlideSceneInput, id: PitchSlideId, width: number, height: number, scrim = false): { items: SceneItem[]; background: string; fg: string; alpha: number } {
  const { kit, slide, measure } = input;
  // The layout template decides the slide's look; a colour chosen from the palette then replaces just the slide's colour (so choosing a
  // colour wins over the colours of "Flip colours", while everything else about the layout stays).
  const chosen = pitchSchemeById(input.scheme) ?? pitchSchemeById(DEFAULT_SCHEME)!;
  const baseLook = lookFor(id, pitchLayoutById(input.layout)?.id ?? DEFAULT_PITCH_LAYOUT);
  const look: Look = chosen.role === null ? baseLook : { ...baseLook, background: chosen.role };
  const align = pitchAlignById(input.align)?.id ?? DEFAULT_ALIGN;
  // The markers (squares, numbers) belong at the left edge: centred or right-aligned text has none. The traction rows stay.
  const marker: Marker = align === "left" || look.marker === "rows" ? look.marker : "none";
  const style = cleanTextStyle(input.textStyle);
  const colors = previewColors(kit);
  const unit = Math.min(width, height);
  const margin = Math.round(unit * 0.09);
  const contentWidth = width - 2 * margin;
  const gap = Math.round(unit * 0.05);

  const background = colors[look.background];
  const fg = readableText(background, [colors.background, colors.text]);
  // A decorative colour (markers, rules, stripes) must stand out from the background (3:1), else it falls back to the text colour.
  const accent = [colors.accent, colors.primary, colors.secondary, colors.text, colors.background].find((c) => contrastRatio(background, c) >= BUTTON_MIN_RATIO) ?? fg;
  // The numbers of the ask are TEXT, so they must be readable (4.5:1), not just visible (3:1) like a bar or a square.
  const textAccent = scrim ? fg : [colors.accent, colors.primary, colors.secondary, colors.text, colors.background].find((c) => contrastRatio(background, c) >= AA_MIN_RATIO) ?? fg;
  // A traction row is tinted with a palette colour that is readable under its own text colour.
  const rowFill = look.background === "background" ? colors.secondary : colors.background;
  const rowText = readableText(rowFill, [colors.background, colors.text]);

  // The panel's own background: solid, or (over a photo) see-through by the alpha that is safe for the text colour.
  const alpha = scrim ? scrimAlpha(background, fg) : 1;
  const items: SceneItem[] = [{ kind: "rect", x: 0, y: 0, width, height, fill: background, ...(alpha < 1 ? { alpha } : {}) }];

  // The footer: the company on the left, "n / total" on the right, in the body font, shrunk to fit; kept clear of the content.
  const footerSize = Math.max(14, Math.round(unit * 0.03));
  const footerY = height - margin + Math.round(footerSize * 0.2);
  const pageText = `${input.number} / ${input.total}`;
  const pageWidth = Math.ceil(measure(pageText, footerSize, "body", false));
  const company = fitOneLine(input.company, Math.max(1, contentWidth - pageWidth - gap), footerSize, 12, "body", false, measure);
  const footerTop = footerY - Math.round(footerSize * 0.8);
  items.push({ kind: "text", text: company.text, x: margin, y: footerY, size: company.size, font: "body", bold: false, fill: fg });
  items.push({ kind: "text", text: pageText, x: width - margin - pageWidth, y: footerY, size: footerSize, font: "body", bold: false, fill: fg });

  // The space for the headline and the lines: between the top margin and the footer.
  const areaTop = margin;
  const areaBottom = footerTop - gap;
  const area = Math.max(0, areaBottom - areaTop);

  // The headline, in the heading font, shrunk to fit its share of the area. In the two-column "split" layout it gets the LEFT column
  // (38% of the content width) and the whole height; otherwise the full width and a share of the height.
  const leftWidth = look.split ? Math.round(contentWidth * 0.38) : contentWidth;
  const columnGap = Math.round(gap * 1.5);
  const rightX = margin + leftWidth + columnGap;
  const rightWidth = contentWidth - leftWidth - columnGap;
  const headlineMin = Math.round(unit * 0.05);
  const fit = fitHeadline({
    text: style.upper ? slide.headline.toUpperCase() : slide.headline,
    maxWidth: leftWidth,
    maxHeight: look.split ? area : Math.round(area * (look.align === "middle" ? 0.5 : 0.36)),
    // The scale moves the starting size; the size is never below the headline's smallest (the layout shrinks what does not fit anyway).
    base: Math.max(headlineMin, Math.round(unit * look.headlineBase * style.scale)),
    min: headlineMin,
    font: "heading",
    measure,
  });
  const headlineLine = fit.size * HEADLINE_LINE_HEIGHT;
  const headlineHeight = headlineLine * fit.lines.length;
  const bulletBase = Math.max(MIN_BULLET_SIZE, Math.round(unit * look.bulletBase * style.scale));

  let headlineTop = areaTop;
  let block;
  const divider: SceneItem[] = [];
  if (look.split) {
    // Two columns, each centred in the area on its own. The lines are laid out twice: once to learn their height, then again at
    // the top that centres them.
    const lay = (top: number) => bulletBlock({ bullets: slide.bullets, x: rightX, top, maxWidth: rightWidth, maxHeight: area, base: bulletBase, marker, fg, align, bold: style.bold, markerFill: marker === "number" ? textAccent : accent, rowFill, rowText, measure });
    const measured = lay(areaTop);
    block = lay(areaTop + Math.max(0, (area - measured.height) / 2));
    headlineTop = areaTop + Math.max(0, (area - headlineHeight) / 2);
    // A thin rule between the columns, from the top of the area to the bottom.
    divider.push({ kind: "rect", x: margin + leftWidth + Math.round(columnGap / 2) - 2, y: areaTop, width: 4, height: area, fill: accent });
  } else {
    // Lay the lines out first when the group is centred (the cover, "bold"), so the headline and the lines under it can be centred together.
    const bulletsMaxHeight = (headlineBottom: number) => Math.max(0, areaBottom - (headlineBottom + gap));
    const lay = (top: number, maxHeight: number) => bulletBlock({ bullets: slide.bullets, x: margin, top, maxWidth: contentWidth, maxHeight, base: bulletBase, marker, fg, align, bold: style.bold, markerFill: marker === "number" ? textAccent : accent, rowFill, rowText, measure });
    block = lay(areaTop + headlineHeight + gap, bulletsMaxHeight(headlineTop + headlineHeight));
    if (look.align === "middle") {
      const total = headlineHeight + gap + block.height;
      headlineTop = areaTop + Math.max(0, (area - total) / 2);
      block = lay(headlineTop + headlineHeight + gap, bulletsMaxHeight(headlineTop + headlineHeight));
    }
  }

  // Decoration (the part of each look that is not text), added BEFORE the text so text is drawn on top.
  const bar = Math.max(6, Math.round(unit * 0.02));
  if (id === "title" || (look.align === "middle" && !look.split)) {
    const barWidth = Math.round(unit * 0.16);
    items.push({ kind: "rect", x: alignedX(align, margin, leftWidth, barWidth), y: headlineTop - gap, width: barWidth, height: bar, fill: accent });
  } else if (look.background === "background") items.push({ kind: "rect", x: 0, y: 0, width, height: bar, fill: accent });
  else items.push({ kind: "rect", x: 0, y: 0, width: bar, height, fill: accent });

  items.push(...divider);
  fit.lines.forEach((line, i) => {
    const lineX = alignedX(align, margin, leftWidth, measure(line, fit.size, "heading", false));
    items.push({ kind: "text", text: line, x: lineX, y: headlineTop + headlineLine * i + headlineLine / 2, size: fit.size, font: "heading", bold: false, fill: fg });
  });
  items.push(...block.items);
  return { items, background, fg, alpha };
}

// ---------- 3. Where the photo goes ----------

export type Box = { x: number; y: number; width: number; height: number };
export type SlidePhotoBlock = { photo: Box; strip: Box; panel: Box };

// How much of a slide a photo takes: half the width for "left" and "right", 38% of the height for "top" and "bottom". The credit line
// is a strip of its own, in the panel's colour, right under the photo (at the very bottom of the slide for "bottom"); without a credit
// there is no strip and the photo grows by its height. Exported so the page can ask Unsplash for a picture cropped to exactly the block.
export const PHOTO_SHARE_ACROSS = 0.38;

export function slidePhotoBlock(side: PitchPhotoSide, hasCredit: boolean): SlidePhotoBlock {
  const w = SLIDE_WIDTH;
  const h = SLIDE_HEIGHT;
  const strip = hasCredit ? Math.round(Math.min(w, h) * CREDIT_STRIP) : 0;
  const half = Math.round(w / 2);
  if (side === "right" || side === "left") {
    const photoX = side === "right" ? w - half : 0;
    return {
      photo: { x: photoX, y: 0, width: half, height: h - strip },
      strip: { x: photoX, y: h - strip, width: half, height: strip },
      panel: { x: side === "right" ? 0 : half, y: 0, width: w - half, height: h },
    };
  }
  const photoH = Math.round(h * PHOTO_SHARE_ACROSS);
  const panelH = h - photoH - strip;
  if (side === "top") {
    return {
      photo: { x: 0, y: 0, width: w, height: photoH },
      strip: { x: 0, y: photoH, width: w, height: strip },
      panel: { x: 0, y: photoH + strip, width: w, height: panelH },
    };
  }
  return {
    photo: { x: 0, y: panelH, width: w, height: photoH },
    strip: { x: 0, y: panelH + photoH, width: w, height: strip },
    panel: { x: 0, y: 0, width: w, height: panelH },
  };
}

// The geometry of the "text on the photo" layout: the photo fills the whole slide (less the credit strip, which stays solid so the
// credit is always readable), and the words go on a scrim over the part of the photo that is NOT the uncovered one. `side` is the side the
// photo stays clear on, exactly as in `slidePhotoBlock`: "right" leaves the right half clear and puts the words over the left half, and so on.
export function slideOverlayBlock(side: PitchPhotoSide, hasCredit: boolean): SlidePhotoBlock {
  const w = SLIDE_WIDTH;
  const h = SLIDE_HEIGHT;
  const strip = hasCredit ? Math.round(Math.min(w, h) * CREDIT_STRIP) : 0;
  const areaH = h - strip;
  const half = Math.round(w / 2);
  const clearH = Math.round(h * PHOTO_SHARE_ACROSS);
  let panel: Box;
  if (side === "right") panel = { x: 0, y: 0, width: w - half, height: areaH };
  else if (side === "left") panel = { x: half, y: 0, width: w - half, height: areaH };
  else if (side === "top") panel = { x: 0, y: clearH, width: w, height: areaH - clearH };
  else panel = { x: 0, y: 0, width: w, height: areaH - clearH };
  return { photo: { x: 0, y: 0, width: w, height: areaH }, strip: { x: 0, y: areaH, width: w, height: strip }, panel };
}

// ---------- 4. The scene ----------

export function buildSlideScene(input: SlideSceneInput): SlideScene {
  const width = SLIDE_WIDTH;
  const height = SLIDE_HEIGHT;
  const id = input.slide.id;
  if (!input.image) {
    const panel = buildPanel(input, id, width, height);
    return { width, height, id, items: panel.items };
  }

  const credit = input.image.credit.trim();
  const unit = Math.min(width, height);
  const side = pitchPhotoSideById(input.photoSide)?.id ?? DEFAULT_PHOTO_SIDE;
  const overlay = input.photoOverlay === true;
  const block = overlay ? slideOverlayBlock(side, credit !== "") : slidePhotoBlock(side, credit !== "");
  const panelBox = block.panel;
  const panel = buildPanel(input, id, panelBox.width, panelBox.height, overlay);
  const items: SceneItem[] = [
    // The whole slide in the panel's colour first (this also colours the credit strip), then the photo, then the panel's content.
    { kind: "rect", x: 0, y: 0, width, height, fill: panel.background },
    { kind: "image", ...block.photo },
    // Over a photo, the panel's own background goes on top of it as a scrim (see-through by the safe alpha); beside a photo it is
    // simply part of the first rectangle above, so there is nothing more to draw.
    ...(overlay ? [{ kind: "rect" as const, ...panelBox, fill: panel.background, ...(panel.alpha < 1 ? { alpha: panel.alpha } : {}) }] : []),
    ...shifted(panel.items.slice(1), panelBox.x, panelBox.y),
  ];
  if (credit !== "") {
    const pad = Math.round(unit * 0.04);
    const base = Math.min(Math.round(unit * CREDIT_TEXT), Math.floor(block.strip.height * 0.7));
    const line = fitCreditLine(credit, block.strip.width - 2 * pad, base, input.measure);
    items.push({ kind: "text", text: line.text, x: block.strip.x + pad, y: block.strip.y + block.strip.height / 2, size: line.size, font: "body", bold: false, fill: panel.fg });
  }
  return { width, height, id, items };
}
