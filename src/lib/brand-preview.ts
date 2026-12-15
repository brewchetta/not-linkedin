// The layout rules for the brand PREVIEW (Stage 4 of the brand identity starter kit): the kit drawn as a logo
// lockup, a business card and a landing-page hero.
//
// THE IDEA: code draws, the model never draws. Everything here is arithmetic on a kit that already passed
// `parseBrandKit` (so colours are exact `#rrggbb` and fonts come from our fixed list). This file turns a kit into
// plain numbers and text lines ("put this text here, this big, in this colour"); the React component
// (`BrandPreview.tsx`) only draws them as SVG, so React escapes every piece of text.
//
// TWO PROBLEMS A PREVIEW MUST SOLVE, both solved in code:
//   1. Readability. A kit's colours are not guaranteed to be readable together, so every piece of text on a
//      coloured block uses `readableOn`: whichever candidate colour has the best contrast on that block.
//   2. Length. Names (up to 40 characters) and taglines (up to 80) must fit. A browser can't tell us how wide text
//      is before drawing it, so we ESTIMATE with a deliberately wide average letter (`CHAR_WIDTH`), shrink the type
//      for long names (`fitFontSize`) and wrap long taglines onto a few lines (`wrapText`).
//
// No framework imports, no network, no clock (Node's test runner loads it: brand-preview.test.ts).
import { BONE_HEX, INK_HEX, contrastRatio, type BrandKit, type PaletteColor } from "./creative-brief.ts";
import { FONT_FALLBACKS } from "./kit-export.ts";

// ---------- 1. Small helpers ----------

// One letter is estimated as this fraction of the font size wide. 0.62 is wider than the average letter of all six
// pairings, so the estimate leans toward "too wide" and text shrinks or wraps a little early instead of overflowing.
export const CHAR_WIDTH = 0.62;

// Text length in whole characters (code points), so an emoji or an accented letter counts once.
const length = (text: string): number => Array.from(text).length;

// A monogram for the logo mark: the first letter or digit of each of the first two words that have one, upper case.
// "Crumb & Corner" -> "CC" (the "&" has no letter), "Seamline" -> "S", "7-Eleven Bakery" -> "7B", nothing usable -> "?".
export function initials(name: string): string {
  const letters: string[] = [];
  for (const word of name.split(/\s+/)) {
    const first = Array.from(word).find((ch) => /[\p{L}\p{N}]/u.test(ch));
    if (first !== undefined) letters.push(first.toUpperCase());
    if (letters.length === 2) break;
  }
  return letters.length === 0 ? "?" : letters.join("");
}

// The biggest font size (a whole number) that is at most `base` and at least `min`, for which `text` is estimated
// to fit in `maxWidth`: floor(maxWidth / (characters * CHAR_WIDTH)), kept between min and base.
export function fitFontSize(text: string, opts: { maxWidth: number; base: number; min: number }): number {
  const count = Math.max(1, length(text));
  const fit = Math.floor(opts.maxWidth / (count * CHAR_WIDTH));
  return Math.max(opts.min, Math.min(opts.base, fit));
}

// How many characters of this size fit on a line of `maxWidth` (at least 1).
export function charsPerLine(maxWidth: number, size: number): number {
  return Math.max(1, Math.floor(maxWidth / (size * CHAR_WIDTH)));
}

// Breaks `text` into lines of at most `maxChars` characters at spaces (a single word longer than a line is cut into
// pieces). If more than `maxLines` lines are needed, the last allowed line ends with "…" (and still fits).
export function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const width = Math.max(1, Math.floor(maxChars));
  const lines: string[] = [];
  let current = "";
  for (const word of text.split(/\s+/).filter((w) => w.length > 0)) {
    let rest = Array.from(word);
    // A word wider than a whole line: put the full-width pieces on their own lines.
    while (rest.length > width) {
      if (current !== "") {
        lines.push(current);
        current = "";
      }
      lines.push(rest.slice(0, width).join(""));
      rest = rest.slice(width);
    }
    const piece = rest.join("");
    if (current === "") current = piece;
    else if (length(current) + 1 + rest.length <= width) current += ` ${piece}`;
    else {
      lines.push(current);
      current = piece;
    }
  }
  if (current !== "") lines.push(current);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, Math.max(1, maxLines));
  const last = Array.from(kept[kept.length - 1]);
  kept[kept.length - 1] = `${last.slice(0, Math.max(0, width - 1)).join("").trimEnd()}…`;
  return kept;
}

// Of the candidate colours, the one easiest to read on `background` (highest contrast ratio; the first wins a tie).
export function readableOn(background: string, candidates: readonly string[]): string {
  let best = candidates[0];
  let bestRatio = -1;
  for (const candidate of candidates) {
    const ratio = contrastRatio(background, candidate);
    if (ratio > bestRatio) {
      best = candidate;
      bestRatio = ratio;
    }
  }
  return best;
}

// ---------- 2. Colours and fonts ----------

const byRole = (kit: Pick<BrandKit, "palette">, role: PaletteColor["role"]): string => (kit.palette.find((c) => c.role === role) as PaletteColor).hex;

export type PreviewColors = {
  background: string;
  text: string;
  primary: string;
  secondary: string;
  accent: string;
  /** Readable text colours for each coloured block (chosen by contrast, from the kit's own colours plus ink and bone). */
  onPrimary: string;
  onSecondary: string;
  onAccent: string;
};

export function previewColors(kit: Pick<BrandKit, "palette">): PreviewColors {
  const background = byRole(kit, "background");
  const text = byRole(kit, "text");
  const primary = byRole(kit, "primary");
  const secondary = byRole(kit, "secondary");
  const accent = byRole(kit, "accent");
  // Candidates: the kit's own text and background first (so a kit that works keeps its own look), then ink and bone.
  const candidates = [text, background, INK_HEX, BONE_HEX];
  return {
    background,
    text,
    primary,
    secondary,
    accent,
    onPrimary: readableOn(primary, candidates),
    onSecondary: readableOn(secondary, candidates),
    onAccent: readableOn(accent, candidates),
  };
}

// CSS font-family values: the pairing's names (from OUR list) plus fallbacks while a web font loads.
export function fontStacks(kit: Pick<BrandKit, "fonts">): { heading: string; body: string } {
  const fallback = FONT_FALLBACKS[kit.fonts.id];
  return { heading: `"${kit.fonts.heading}", ${fallback.heading}`, body: `"${kit.fonts.body}", ${fallback.body}` };
}

// ---------- 3. Layouts (plain data the component draws) ----------

export type Text = { text: string; x: number; y: number; size: number; fill: string };
export type TextBlock = { lines: string[]; x: number; y: number; size: number; lineHeight: number; fill: string };
export type Rect = { x: number; y: number; width: number; height: number; fill: string };
export type Circle = { cx: number; cy: number; r: number; fill: string };

// Lines of a block as positioned text (one entry per line), so the component draws them with a simple map.
export function blockLines(block: TextBlock): Text[] {
  return block.lines.map((text, i) => ({ text, x: block.x, y: block.y + i * block.lineHeight, size: block.size, fill: block.fill }));
}

// --- Logo lockup: a round monogram mark, the name, and the tagline, on the kit's background or reversed on its primary.
export type LockupVariant = "light" | "reversed";
export type LockupLayout = { width: number; height: number; background: Rect; mark: Circle; monogram: Text; name: Text; tagline: TextBlock };

export const LOCKUP_SIZE = { width: 480, height: 180 } as const;

export function lockupLayout(kit: BrandKit, variant: LockupVariant): LockupLayout {
  const c = previewColors(kit);
  const { width, height } = LOCKUP_SIZE;
  // Light: the kit's background, a primary mark with readable letters, text in the kit's text colour.
  // Reversed: a primary background; the mark takes the readable colour and its letters the primary (the same ratio).
  const bg = variant === "light" ? c.background : c.primary;
  const markFill = variant === "light" ? c.primary : c.onPrimary;
  const monogramFill = variant === "light" ? c.onPrimary : c.primary;
  const ink = variant === "light" ? c.text : c.onPrimary;
  const textX = 140; // right of the mark
  const room = width - textX - 16; // 324
  const nameSize = fitFontSize(kit.name, { maxWidth: room, base: 44, min: 12 });
  const taglineSize = 14;
  const monogram = initials(kit.name);
  return {
    width,
    height,
    background: { x: 0, y: 0, width, height, fill: bg },
    mark: { cx: 72, cy: 90, r: 48, fill: markFill },
    // Two letters are drawn smaller than one; the baseline sits a third of the size below the circle's centre.
    monogram: { text: monogram, x: 72, y: 90 + Math.round((monogram.length > 1 ? 34 : 44) / 3), size: monogram.length > 1 ? 34 : 44, fill: monogramFill },
    name: { text: kit.name, x: textX, y: 88, size: nameSize, fill: ink },
    tagline: { lines: wrapText(kit.tagline, charsPerLine(room, taglineSize), 3), x: textX, y: 88 + 28, size: taglineSize, lineHeight: 19, fill: ink },
  };
}

// --- Business card: 350 x 200, a primary stripe down the left, name and tagline, then clearly fake contact details.
export type CardLayout = { width: number; height: number; background: Rect; stripe: Rect; accentBar: Rect; name: Text; tagline: TextBlock; person: Text; contact: Text };

export const CARD_SIZE = { width: 350, height: 200 } as const;
// Placeholder contact lines. Deliberately generic and obviously fake (the .example domain is reserved for examples).
export const CARD_PERSON = "Your Name";
export const CARD_CONTACT = "Job title · you@yourbrand.example";

export function cardLayout(kit: BrandKit): CardLayout {
  const c = previewColors(kit);
  const { width, height } = CARD_SIZE;
  const x = 32;
  const room = width - x - 24; // 294
  const taglineSize = 11;
  return {
    width,
    height,
    background: { x: 0, y: 0, width, height, fill: c.background },
    stripe: { x: 0, y: 0, width: 12, height, fill: c.primary },
    accentBar: { x, y: 36, width: 40, height: 4, fill: c.accent },
    name: { text: kit.name, x, y: 78, size: fitFontSize(kit.name, { maxWidth: room, base: 28, min: 11 }), fill: c.text },
    tagline: { lines: wrapText(kit.tagline, charsPerLine(room, taglineSize), 2), x, y: 100, size: taglineSize, lineHeight: 14, fill: c.text },
    person: { text: CARD_PERSON, x, y: 152, size: 12, fill: c.text },
    contact: { text: CARD_CONTACT, x, y: 168, size: 10, fill: c.text },
  };
}

// --- Landing hero: a nav bar, the tagline as the headline, one voice note as the sub-line, a button, a footer band.
export type HeroLayout = {
  width: number;
  height: number;
  background: Rect;
  mark: Circle;
  monogram: Text;
  brand: Text;
  links: Text[];
  headline: TextBlock;
  subline: TextBlock;
  button: Rect;
  buttonLabel: Text;
  band: Rect;
  bandText: Text;
};

export const HERO_SIZE = { width: 640, height: 420 } as const;
export const HERO_LINKS = ["About", "Contact"] as const;
export const HERO_BUTTON_LABEL = "Get started";

// Longer taglines get smaller type so they stay on three lines at most: up to 30 characters 40px, up to 60 32px, else 26px.
export function headlineSize(tagline: string): number {
  const count = length(tagline);
  if (count <= 30) return 40;
  if (count <= 60) return 32;
  return 26;
}

export function heroLayout(kit: BrandKit): HeroLayout {
  const c = previewColors(kit);
  const { width, height } = HERO_SIZE;
  const x = 40;
  const room = width - 2 * x; // 560
  const headSize = headlineSize(kit.tagline);
  const headLine = Math.round(headSize * 1.2);
  const headlineLines = wrapText(kit.tagline, charsPerLine(room, headSize), 3);
  const headY = 130;
  const subSize = 15;
  // The sub-line starts a little below the last headline line.
  const subY = headY + (headlineLines.length - 1) * headLine + 34;
  const sublineLines = wrapText(kit.voice[0] ?? "", charsPerLine(room, subSize), 2);
  const buttonY = subY + (sublineLines.length - 1) * 22 + 22;
  const monogram = initials(kit.name);
  return {
    width,
    height,
    background: { x: 0, y: 0, width, height, fill: c.background },
    mark: { cx: x + 14, cy: 36, r: 14, fill: c.primary },
    monogram: { text: monogram, x: x + 14, y: 36 + 5, size: monogram.length > 1 ? 12 : 15, fill: c.onPrimary },
    brand: { text: kit.name, x: x + 38, y: 42, size: fitFontSize(kit.name, { maxWidth: 280, base: 20, min: 10 }), fill: c.text },
    links: HERO_LINKS.map((label, i) => ({ text: label, x: width - x - (HERO_LINKS.length - 1 - i) * 76, y: 41, size: 13, fill: c.text })),
    headline: { lines: headlineLines, x, y: headY, size: headSize, lineHeight: headLine, fill: c.text },
    subline: { lines: sublineLines, x, y: subY, size: subSize, lineHeight: 22, fill: c.text },
    button: { x, y: buttonY, width: 150, height: 44, fill: c.accent },
    buttonLabel: { text: HERO_BUTTON_LABEL, x: x + 75, y: buttonY + 28, size: 15, fill: c.onAccent },
    band: { x: 0, y: height - 48, width, height: 48, fill: c.secondary },
    bandText: { text: kit.name, x, y: height - 48 + 29, size: 13, fill: c.onSecondary },
  };
}
