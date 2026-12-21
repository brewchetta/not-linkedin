// The layout rules for the Social ad generator: a brand kit + one ad variant + an ad size -> a plain list of
// "draw this rectangle / put this text here, this big, in this colour". The canvas component (AdCanvas.tsx) only draws
// that list; every decision is made HERE, in plain code that Node's test runner can check (ad-layout.test.ts).
//
// THE IDEA: code draws, the model never draws. The kit's colours and fonts and the variant's words are already
// validated (parseBrandKit, checkAdVariant). This file adds the two things a validator can't: readability and length.
//   1. READABILITY. Every piece of text sits on a colour chosen by `readableText`: the kit's own text colour if it
//      reaches the AA contrast ratio (4.5:1) on that background, otherwise whichever of the kit's colours plus ink,
//      bone, black and white is easiest to read. Black and white together always reach 4.5:1, so text is never
//      unreadable, whatever palette the person picked. A button must also stand out from the ad behind it (3:1).
//   2. LENGTH. A browser knows how wide text really is (canvas `measureText`), but this file must run in Node tests,
//      so the measuring function is PASSED IN. The headline is wrapped word by word with it and shrunk until it fits
//      its box; a word too long for a line is broken, and a headline that still can't fit is cut with "…", so
//      nothing can ever run off the ad.
//
// Three looks (block, paper, dark) so the three variants of one brief don't look identical. They use different colour
// roles of the SAME kit, so all three stay on-brand.
//
// No framework imports, no network, no clock.
import { AA_MIN_RATIO, BONE_HEX, INK_HEX, contrastRatio, type BrandKit } from "./creative-brief.ts";
import { readableOn, previewColors } from "./brand-preview.ts";

// ---------- 1. The shapes ----------

export const AD_LAYOUTS = ["block", "paper", "dark"] as const;
export type AdLayoutId = (typeof AD_LAYOUTS)[number];

// Which look a variant gets: the first variant is "block", the second "paper", the third "dark".
export function layoutForVariant(index: number): AdLayoutId {
  return AD_LAYOUTS[((Math.trunc(index) % AD_LAYOUTS.length) + AD_LAYOUTS.length) % AD_LAYOUTS.length];
}

// `heading` and `bold`: the kit's heading font only has its default weight loaded (display fonts like Anton have no
// bold), so only the BODY font is ever drawn bold.
export type FontRole = "heading" | "body";

// Measures `text` in pixels at this size and font role. The canvas supplies the real thing; tests supply a stand-in.
export type Measure = (text: string, size: number, font: FontRole, bold: boolean) => number;

// `alpha` (0 to 1, absent means fully solid) is used only by the pitch deck's "text on the photo" layout, whose panel is a see-through
// scrim over a photo (pitch-layout.ts explains how its readability is still guaranteed).
export type SceneRect = { kind: "rect"; x: number; y: number; width: number; height: number; fill: string; alpha?: number };
// `y` is the vertical CENTRE of the line (the canvas draws with textBaseline "middle"), `x` the left edge.
export type SceneText = { kind: "text"; text: string; x: number; y: number; size: number; font: FontRole; bold: boolean; fill: string };
// Where a PHOTO goes (the canvas draws the picture's pixels there, cropped to fill it: coverCrop in ad-photo.ts). The
// scene never holds pixels: it only says where. A scene has at most one.
export type SceneImage = { kind: "image"; x: number; y: number; width: number; height: number };
export type SceneItem = SceneRect | SceneText | SceneImage;
export type AdScene = { width: number; height: number; layout: AdLayoutId; items: SceneItem[] };

export type SceneInput = {
  kit: BrandKit;
  headline: string;
  cta: string;
  width: number;
  height: number;
  layout: AdLayoutId;
  measure: Measure;
  // A photo for the ad, or null/absent for none. `credit` is the (already cleaned) copyright / credit line drawn under it;
  // an empty credit draws no line. The photo gets a block of its own and the words stay on the solid panel, so text never
  // sits on a picture and the readability guarantee above still holds whatever the picture is.
  image?: { credit: string } | null;
};

// ---------- 2. Colours ----------

// The smallest contrast ratio for a button against the ad behind it (WCAG's non-text contrast level).
export const BUTTON_MIN_RATIO = 3;

// Black and white are added to the fallbacks: ink and bone are friendlier, but for a mid-grey background neither
// reaches 4.5:1, while black or white always does (the worst case, about 4.58:1, is a grey of luminance 0.18).
const FALLBACKS = [INK_HEX, BONE_HEX, "#000000", "#ffffff"] as const;

// The first preferred colour that is readable (>= 4.5:1) on `background`, else the most readable of everything.
export function readableText(background: string, preferred: readonly string[]): string {
  const good = preferred.find((c) => contrastRatio(background, c) >= AA_MIN_RATIO);
  return good ?? readableOn(background, [...preferred, ...FALLBACKS]);
}

// A button colour: the first candidate that stands out from the ad (>= 3:1), else the plain readable text colour
// (which stands out by construction). Returns the fill and the readable label colour for it.
export function pickButton(background: string, candidates: readonly string[], foreground: string, labelPreferred: readonly string[]): { fill: string; label: string } {
  const fill = candidates.find((c) => contrastRatio(background, c) >= BUTTON_MIN_RATIO) ?? foreground;
  return { fill, label: readableText(fill, labelPreferred) };
}

// ---------- 3. Fitting text ----------

// The headline's line height, as a multiple of its size.
export const HEADLINE_LINE_HEIGHT = 1.15;
export const HEADLINE_MAX_LINES = 6;

// Breaks `text` into lines no wider than `maxWidth` at this size, at spaces; a single word wider than a line is broken
// into pieces (so every line fits, always). Uses `measure`, so the real font decides.
export function wrapByMeasure(text: string, maxWidth: number, size: number, font: FontRole, bold: boolean, measure: Measure): string[] {
  const lines: string[] = [];
  let current = "";
  const fits = (s: string) => measure(s, size, font, bold) <= maxWidth;
  for (const word of text.split(/\s+/).filter((w) => w.length > 0)) {
    let rest = word;
    // A word that does not fit a line by itself: put the biggest piece that fits on its own line, repeat.
    while (!fits(rest)) {
      const chars = Array.from(rest);
      let n = chars.length - 1;
      while (n > 1 && !fits(chars.slice(0, n).join(""))) n -= 1;
      if (current !== "") {
        lines.push(current);
        current = "";
      }
      lines.push(chars.slice(0, Math.max(1, n)).join(""));
      rest = chars.slice(Math.max(1, n)).join("");
      if (rest === "") break;
    }
    if (rest === "") continue;
    if (current === "") current = rest;
    else if (fits(`${current} ${rest}`)) current = `${current} ${rest}`;
    else {
      lines.push(current);
      current = rest;
    }
  }
  if (current !== "") lines.push(current);
  return lines;
}

// Cuts a line until `line + "…"` fits, and adds the "…". (A line that already fits is returned with the "…" too only
// when asked: the caller uses it for the LAST allowed line when more text remained.)
export function ellipsize(line: string, maxWidth: number, size: number, font: FontRole, bold: boolean, measure: Measure): string {
  const chars = Array.from(line);
  while (chars.length > 0 && measure(`${chars.join("").trimEnd()}…`, size, font, bold) > maxWidth) chars.pop();
  return `${chars.join("").trimEnd()}…`;
}

// The biggest headline size (stepping down from `base` to `min`) at which the wrapped text has at most `maxLines`
// lines and fits `maxHeight`. If even `min` does not fit, the text is cut to the lines that fit and ends with "…".
export function fitHeadline(opts: {
  text: string;
  maxWidth: number;
  maxHeight: number;
  base: number;
  min: number;
  font: FontRole;
  measure: Measure;
}): { size: number; lines: string[] } {
  const { text, maxWidth, maxHeight, base, min, font, measure } = opts;
  for (let size = base; size >= min; size -= 2) {
    const lines = wrapByMeasure(text, maxWidth, size, font, false, measure);
    if (lines.length <= HEADLINE_MAX_LINES && lines.length * size * HEADLINE_LINE_HEIGHT <= maxHeight) return { size, lines };
  }
  // Nothing fit at any size: use the smallest, keep as many lines as the box and the cap allow, and end with "…".
  const room = Math.max(1, Math.min(HEADLINE_MAX_LINES, Math.floor(maxHeight / (min * HEADLINE_LINE_HEIGHT))));
  const all = wrapByMeasure(text, maxWidth, min, font, false, measure);
  if (all.length <= room) return { size: min, lines: all };
  const kept = all.slice(0, room);
  kept[room - 1] = ellipsize(kept[room - 1], maxWidth, min, font, false, measure);
  return { size: min, lines: kept };
}

// One line of text shrunk (down to `min`) until it fits `maxWidth`, then cut with "…" if it still doesn't.
export function fitOneLine(text: string, maxWidth: number, base: number, min: number, font: FontRole, bold: boolean, measure: Measure): { size: number; text: string } {
  // Start no lower than `min` (a very small ad can have a base below it), so text that fits at `min` is never cut.
  for (let size = Math.max(base, min); size >= min; size -= 1) {
    if (measure(text, size, font, bold) <= maxWidth) return { size, text };
  }
  return { size: min, text: ellipsize(text, maxWidth, min, font, bold, measure) };
}

// ---------- 4. The scene ----------

// The words, the brand name, the button and the decoration, laid out inside a `width x height` box whose top left is (0, 0).
// Everything is a fraction of the SHORT side (times `unitScale`), so the same look works for a square, a tall story, a wide
// banner, and for the smaller panel that is left when a photo takes part of the ad. The FIRST item is the panel's own
// background rectangle (`buildAdScene` replaces it with a full-size one when there is a photo).
function buildPanel(input: SceneInput, width: number, height: number, unitScale: number): { items: SceneItem[]; background: string; fg: string } {
  const { kit, headline, cta, layout, measure } = input;
  const unit = Math.min(width, height) * unitScale;
  const margin = Math.round(unit * 0.08);
  const contentWidth = width - 2 * margin;
  const gap = Math.round(unit * 0.05);
  const colors = previewColors(kit);

  // The three looks differ in which colour roles they use. `fg` is the readable text colour on the ad's background.
  let background: string;
  let fg: string;
  let buttonCandidates: string[];
  let buttonLabelPreferred: string[];
  switch (layout) {
    case "paper":
      background = colors.background;
      fg = readableText(background, [colors.text]);
      buttonCandidates = [colors.primary, colors.accent, colors.secondary, colors.text];
      buttonLabelPreferred = [colors.background, colors.text];
      break;
    case "dark":
      background = colors.secondary;
      fg = readableText(background, [colors.background, colors.text]);
      buttonCandidates = [colors.accent, colors.primary, colors.background, colors.text];
      buttonLabelPreferred = [colors.text, colors.background];
      break;
    case "block":
    default:
      background = colors.primary;
      fg = readableText(background, [colors.background, colors.text]);
      buttonCandidates = [colors.accent, colors.background, colors.text, colors.secondary];
      buttonLabelPreferred = [colors.text, colors.background];
      break;
  }
  const button = pickButton(background, buttonCandidates, fg, buttonLabelPreferred);

  const items: SceneItem[] = [{ kind: "rect", x: 0, y: 0, width, height, fill: background }];

  // The brand name, top left, in the body font (bold), shrunk to fit.
  const brand = fitOneLine(kit.name, contentWidth, Math.round(unit * 0.04), 14, "body", true, measure);
  const brandTop = margin;
  const brandBottom = brandTop + Math.round(brand.size * 1.3);
  items.push({ kind: "text", text: brand.text, x: margin, y: brandTop + (brandBottom - brandTop) / 2, size: brand.size, font: "body", bold: true, fill: fg });

  // The call-to-action button, bottom left: the label in the heading font, shrunk to fit, on a rectangle.
  const label = fitOneLine(cta, contentWidth - 2 * Math.round(unit * 0.05), Math.round(unit * 0.05), 14, "heading", false, measure);
  const padX = Math.round(label.size * 1.1);
  const padY = Math.round(label.size * 0.6);
  const buttonWidth = Math.round(measure(label.text, label.size, "heading", false)) + 2 * padX;
  const buttonHeight = Math.round(label.size * 1.15) + 2 * padY;
  const buttonY = height - margin - buttonHeight;

  // The headline gets the space between the brand name and the button, centred in it.
  const areaTop = brandBottom + gap;
  const areaBottom = buttonY - gap;
  const fit = fitHeadline({
    text: headline,
    maxWidth: contentWidth,
    maxHeight: Math.max(0, areaBottom - areaTop),
    base: Math.round(unit * 0.13),
    min: Math.round(unit * 0.05),
    font: "heading",
    measure,
  });
  const lineHeight = fit.size * HEADLINE_LINE_HEIGHT;
  const blockHeight = lineHeight * fit.lines.length;
  const blockTop = areaTop + Math.max(0, (areaBottom - areaTop - blockHeight) / 2);

  // Decoration (the part of each look that is not text), added BEFORE the text so text is drawn on top.
  if (layout === "block") {
    const stripe = Math.round(unit * 0.025);
    const stripeFill = contrastRatio(background, colors.accent) >= BUTTON_MIN_RATIO ? colors.accent : fg;
    items.push({ kind: "rect", x: 0, y: height - stripe, width, height: stripe, fill: stripeFill });
  } else if (layout === "paper") {
    const bar = Math.round(unit * 0.025);
    const barFill = contrastRatio(background, colors.primary) >= BUTTON_MIN_RATIO ? colors.primary : fg;
    items.push({ kind: "rect", x: 0, y: 0, width, height: bar, fill: barFill });
  } else {
    const rule = Math.max(4, Math.round(unit * 0.008));
    const ruleFill = contrastRatio(background, colors.accent) >= BUTTON_MIN_RATIO ? colors.accent : fg;
    items.push({ kind: "rect", x: margin, y: brandBottom + Math.round(gap * 0.4), width: Math.round(unit * 0.12), height: rule, fill: ruleFill });
  }

  fit.lines.forEach((line, i) => {
    items.push({ kind: "text", text: line, x: margin, y: blockTop + lineHeight * i + lineHeight / 2, size: fit.size, font: "heading", bold: false, fill: fg });
  });

  items.push({ kind: "rect", x: margin, y: buttonY, width: buttonWidth, height: buttonHeight, fill: button.fill });
  items.push({ kind: "text", text: label.text, x: margin + padX, y: buttonY + buttonHeight / 2, size: label.size, font: "heading", bold: false, fill: button.label });

  return { items, background, fg };
}

// ---------- 5. A photo in the ad ----------

// How much of the ad a photo takes, and how it is split from the words.
//   - A WIDE ad (wider than 1.3 : 1): the photo is the right half, full height (less the credit line), the words the left half.
//   - A SQUARE ad: the photo is the top 45%. A TALL ad (a Story): the top 36%. The words are on the panel below.
// The credit line is a strip just under the photo, in the panel's colour, with text in the panel's readable colour.
export const PHOTO_SHARE_SQUARE = 0.45;
export const PHOTO_SHARE_TALL = 0.36;
export const PHOTO_SHARE_WIDE = 0.5; // the photo's share of the WIDTH in a wide ad
export const WIDE_RATIO = 1.3;
export const CREDIT_STRIP = 0.055; // the credit strip's height, as a fraction of the short side
export const CREDIT_TEXT = 0.026; // the credit text's size, as a fraction of the short side

// Shifts every item by (dx, dy).
function shifted(items: readonly SceneItem[], dx: number, dy: number): SceneItem[] {
  return items.map((item) => ({ ...item, x: item.x + dx, y: item.y + dy }));
}

export type Box = { x: number; y: number; width: number; height: number };
export type PhotoBlock = { photo: Box; strip: Box; panel: Box; unitScale: number; sideBySide: boolean };

// Where the photo, its credit strip and the panel for the words go in a `width x height` ad. `hasCredit` says whether the
// credit strip exists (no credit, no strip, and the photo block grows by its height). Exported so the photo finder can ask
// Unsplash for a picture cropped to exactly this block.
export function photoBlock(width: number, height: number, hasCredit: boolean): PhotoBlock {
  const unit = Math.min(width, height);
  const stripHeight = hasCredit ? Math.round(unit * CREDIT_STRIP) : 0;
  if (width / height > WIDE_RATIO) {
    const panelWidth = Math.round(width * (1 - PHOTO_SHARE_WIDE));
    return {
      photo: { x: panelWidth, y: 0, width: width - panelWidth, height: height - stripHeight },
      strip: { x: panelWidth, y: height - stripHeight, width: width - panelWidth, height: stripHeight },
      panel: { x: 0, y: 0, width: panelWidth, height },
      unitScale: 1,
      sideBySide: true,
    };
  }
  const photoHeight = Math.round(height * (height > width ? PHOTO_SHARE_TALL : PHOTO_SHARE_SQUARE));
  return {
    photo: { x: 0, y: 0, width, height: photoHeight },
    strip: { x: 0, y: photoHeight, width, height: stripHeight },
    panel: { x: 0, y: photoHeight + stripHeight, width, height: height - photoHeight - stripHeight },
    // A square ad's panel is shorter than it is wide, so its type would come out small: scale it up (the headline still
    // shrinks to fit, so it can never overflow). A tall ad's panel is roomy already.
    unitScale: height <= width ? 1.25 : 1,
    sideBySide: false,
  };
}

export function buildAdScene(input: SceneInput): AdScene {
  const { width, height, layout, measure } = input;
  if (!input.image) {
    const panel = buildPanel(input, width, height, 1);
    return { width, height, layout, items: panel.items };
  }

  const credit = input.image.credit.trim();
  const unit = Math.min(width, height);
  const block = photoBlock(width, height, credit !== "");
  const photo = block.photo;
  const strip = block.strip;
  const panelBox = block.panel;
  const unitScale = block.unitScale;
  const stripHeight = strip.height;

  const panel = buildPanel(input, panelBox.width, panelBox.height, unitScale);
  const items: SceneItem[] = [
    // The whole ad in the panel's colour first (this also colours the credit strip), then the photo, then the panel's content.
    { kind: "rect", x: 0, y: 0, width, height, fill: panel.background },
    { kind: "image", ...photo },
    ...shifted(panel.items.slice(1), panelBox.x, panelBox.y),
  ];

  if (credit !== "") {
    const pad = Math.round(unit * 0.04);
    const base = Math.min(Math.round(unit * CREDIT_TEXT), Math.floor(stripHeight * 0.7));
    const line = fitCreditLine(credit, strip.width - 2 * pad, base, measure);
    items.push({ kind: "text", text: line.text, x: strip.x + pad, y: strip.y + stripHeight / 2, size: line.size, font: "body", bold: false, fill: panel.fg });
  }
  return { width, height, layout, items };
}

// The credit shrunk (down to 12 px, never below) until it fits `maxWidth`, then cut with "…" if it still doesn't.
export function fitCreditLine(text: string, maxWidth: number, base: number, measure: Measure): { size: number; text: string } {
  const min = 12;
  for (let size = Math.max(base, min); size >= min; size -= 1) {
    if (measure(text, size, "body", false) <= maxWidth) return { size, text };
  }
  return { size: min, text: ellipsize(text, maxWidth, min, "body", false, measure) };
}
