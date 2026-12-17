// Colour parsing and contrast maths for the interactive design tools (/resources/design-tools).
//
// WHY a new file when `creative-brief.ts` already has `contrastRatio`? That one only accepts `#rrggbb` and THROWS on
// anything else, because the brand kit validator guarantees the format first. The design tools take colours from
// arbitrary imported design systems, so this file also understands `#rgb`, `#rgba`, `#rrggbbaa`, `rgb()` and `hsl()`,
// understands transparency (a `rgba(...)` highlight has no contrast until it is laid over a background), and answers
// "not a colour I can check" with `null` instead of an exception. A test pins that both files agree on `#rrggbb`.
//
// THE RULES (the project owner's, stricter than plain WCAG; see CLAUDE.md and globals.css):
//   - Nothing below 4.05:1, not even large text (WCAG alone would allow 3:1 for large text).
//   - Small text needs 4.5:1. "Large" means 24px and up, or bold 19px and up.
//   - 7:1 is reported as AAA, a bonus level.
// The words are the signal ("Passes", "Fails"), never colour alone.
//
// Pure: no framework imports, no network, no clock (color-contrast.test.ts).

/** A colour as the screen shows it: channels 0-255 whole numbers (8-bit, like a real pixel), alpha 0 (clear) to 1 (solid). */
export type Rgba = { r: number; g: number; b: number; a: number };

// ---------- 1. The thresholds (policy numbers; pinned as literals in the test) ----------

/** The lowest contrast any text may have on this site, large or small. */
export const FLOOR_RATIO = 4.05;
/** The minimum for small text (WCAG AA for normal text). Exactly 4.5 passes. */
export const SMALL_TEXT_RATIO = 4.5;
/** The bonus level (WCAG AAA for normal text). */
export const AAA_RATIO = 7;

// ---------- 2. Parsing ----------

// Longer than any real colour: stops a huge pasted string from ever reaching the regular expressions.
const MAX_COLOR_LENGTH = 64;

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNCTION = /^(rgba?|hsla?)\(([^()]*)\)$/i;
// A CSS number: digits, optionally with a fractional part that has digits ("1.5", ".5"), never "1." (invalid CSS, and
// the design tools re-export what they accept, so accepting it here would produce a broken stylesheet).
const NUMBER = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const PERCENT = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))%$/;
const DEGREES = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))(?:deg)?$/i;

const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));

// "50%" -> 0.5 ; "0.25" -> 0.25 ; anything else -> null. (CSS lets alpha be either form.)
function fraction(token: string): number | null {
  const percent = PERCENT.exec(token);
  if (percent) return Number(percent[1]) / 100;
  return NUMBER.test(token) ? Number(token) : null;
}

// Splits the inside of `rgb( ... )` / `hsl( ... )` into three channel tokens and an optional alpha token.
// Both CSS spellings are accepted: "255, 0, 0, 0.5" (commas) and "255 0 0 / 0.5" (spaces and a slash), but not a mix.
function splitArguments(inside: string): { channels: string[]; alpha: string | null } | null {
  const text = inside.trim();
  if (text.includes(",")) {
    if (text.includes("/")) return null;
    const parts = text.split(",").map((p) => p.trim());
    if (parts.length !== 3 && parts.length !== 4) return null;
    return { channels: parts.slice(0, 3), alpha: parts[3] ?? null };
  }
  const [main, alpha, ...extra] = text.split("/").map((p) => p.trim());
  if (extra.length > 0) return null;
  const channels = main.split(/\s+/);
  if (channels.length !== 3) return null;
  return { channels, alpha: alpha ?? null };
}

function parseHex(digits: string): Rgba {
  // "abc" -> "aabbcc" (each digit doubled); "abcd" -> "aabbccdd".
  const full = digits.length <= 4 ? Array.from(digits, (d) => d + d).join("") : digits;
  const byte = (i: number) => parseInt(full.slice(i, i + 2), 16);
  return { r: byte(0), g: byte(2), b: byte(4), a: full.length === 8 ? byte(6) / 255 : 1 };
}

// hsl -> rgb with the standard formula. h in degrees, s and l as fractions 0..1.
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hue = ((h % 360) + 360) % 360;
  const amount = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    return l - amount * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [channel(0), channel(8), channel(4)].map((c) => Math.round(c * 255)) as [number, number, number];
}

/**
  Reads a colour written the way CSS writes it. Returns `null` for anything it can't read (so the caller can say
  "contrast not checked" instead of crashing).

  Accepted: `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`/`rgba()` (numbers or percentages) and `hsl()`/`hsla()`
  (degrees, percentages), in the comma form or the space-and-slash form. Out-of-range channels are clamped, as CSS does.
  NOT accepted (they come back `null`): colour names, `oklch()`, `color-mix()`, `var()`, `currentColor`.
*/
export function parseColor(text: string): Rgba | null {
  const value = text.trim();
  if (value.length === 0 || value.length > MAX_COLOR_LENGTH) return null;

  const hex = HEX.exec(value);
  if (hex) return parseHex(hex[1]);

  const fn = FUNCTION.exec(value);
  if (!fn) return null;
  const isRgb = fn[1].toLowerCase().startsWith("rgb");
  const args = splitArguments(fn[2]);
  if (!args) return null;

  let alpha = 1;
  if (args.alpha !== null) {
    const parsed = fraction(args.alpha);
    if (parsed === null) return null;
    alpha = clamp(parsed, 0, 1);
  }

  if (isRgb) {
    const rgb: number[] = [];
    for (const token of args.channels) {
      const percent = PERCENT.exec(token);
      let channel: number;
      if (percent) channel = (Number(percent[1]) / 100) * 255;
      else if (NUMBER.test(token)) channel = Number(token);
      else return null;
      rgb.push(Math.round(clamp(channel, 0, 255)));
    }
    return { r: rgb[0], g: rgb[1], b: rgb[2], a: alpha };
  }

  // hsl: hue is a plain number or degrees; saturation and lightness must be percentages.
  const hue = DEGREES.exec(args.channels[0]);
  const sat = PERCENT.exec(args.channels[1]);
  const light = PERCENT.exec(args.channels[2]);
  if (!hue || !sat || !light) return null;
  const [r, g, b] = hslToRgb(
    Number(hue[1]),
    clamp(Number(sat[1]), 0, 100) / 100,
    clamp(Number(light[1]), 0, 100) / 100,
  );
  return { r, g, b, a: alpha };
}

// ---------- 3. Maths ----------

/**
  Lays `top` over `under` and returns what the eye sees (standard "source over" blending), rounded to whole 8-bit
  channels like a real screen. Used for translucent colours: a `rgba(226, 36, 31, 0.32)` highlight only has a contrast
  once it sits on the page colour behind it.
*/
export function compositeOver(top: Rgba, under: Rgba): Rgba {
  const a = top.a + under.a * (1 - top.a);
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
  const mix = (t: number, u: number) => Math.round((t * top.a + u * under.a * (1 - top.a)) / a);
  return { r: mix(top.r, under.r), g: mix(top.g, under.g), b: mix(top.b, under.b), a };
}

// Relative luminance (WCAG 2.x): 0 = black, 1 = white. Each channel is first "un-gamma'd" to linear light.
// A translucent colour has no luminance of its own, so asking for one is a bug in the caller: it throws.
export function relativeLuminance(color: Rgba): number {
  if (color.a < 1) throw new RangeError("a translucent colour has no luminance: composite it over its background first");
  const [r, g, b] = [color.r, color.g, color.b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast ratio of two SOLID colours, 1 (identical) to 21 (black on white). Order does not matter. */
export function contrastRatio(a: Rgba, b: Rgba): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
  The contrast of text colour `foreground` on `background`, both written as CSS text, or `null` when it can't be
  checked (a colour we can't read, or a translucent background with no `ground` to lay it on).

  Translucent colours are handled the way the browser draws them: the background is laid over `ground` (the colour
  behind it, e.g. the page), then the text is laid over that. `ground` is ignored when the background is solid.
*/
export function contrastBetween(foreground: string, background: string, ground?: string): number | null {
  const fg = parseColor(foreground);
  let bg = parseColor(background);
  if (!fg || !bg) return null;
  if (bg.a < 1) {
    const under = ground === undefined ? null : parseColor(ground);
    if (!under || under.a < 1) return null;
    bg = compositeOver(bg, under);
  }
  return contrastRatio(compositeOver(fg, bg), bg);
}

// ---------- 4. Verdicts ----------

export type TextSize = "small" | "large";
export type Level = "fail" | "floor" | "aa" | "aaa";
export type Verdict = {
  /** Where the ratio sits: below the floor, between the floor and 4.5, 4.5 to 7, or 7 and up. */
  level: Level;
  /** Is this ratio allowed for this text size under the project's rules? */
  passes: boolean;
  /** The words shown next to the number (never colour alone). */
  label: string;
};

/**
  Judges a contrast ratio for text of a given size.
    - below 4.05      -> fails for any text
    - 4.05 to < 4.5   -> passes for LARGE text only
    - 4.5 to < 7      -> passes
    - 7 and up        -> passes (AAA)
  The comparison uses the exact ratio, not a rounded one: 4.0499 fails, 4.05 passes, 4.5 passes.
*/
export function verdict(ratio: number, size: TextSize): Verdict {
  if (!(ratio >= 1)) throw new RangeError(`not a contrast ratio: ${ratio}`);
  if (ratio >= AAA_RATIO) return { level: "aaa", passes: true, label: "Passes (AAA)" };
  if (ratio >= SMALL_TEXT_RATIO) return { level: "aa", passes: true, label: "Passes" };
  if (ratio >= FLOOR_RATIO) {
    return size === "large"
      ? { level: "floor", passes: true, label: "Passes for large text only" }
      : { level: "floor", passes: false, label: "Fails for small text (large text only)" };
  }
  return { level: "fail", passes: false, label: "Fails" };
}
