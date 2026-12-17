// A tiny Code 39 barcode encoder (pure: no imports, so Node's test runner can load it).
//
// Why Code 39? It is the simplest real barcode: every character is drawn as 9 stripes (5 bars and 4
// gaps, alternating, starting with a bar), exactly 3 of the 9 are WIDE and 6 are NARROW. A phone's
// barcode scanner that reads Code 39 will read what the masthead draws as the words CHECK OUT.
// The site uses it for the "clock out" barcode in the worker masthead (SiteNav.tsx).
//
// How the picture is built: the text is wrapped in the start/stop character "*", each character's 9
// stripes are laid out left to right, and one narrow gap sits between characters. We return only the
// BARS (as x position + width in "units"); the gaps are just the empty space between bars.

/**
 * The stripe pattern of every character: "n" = narrow, "w" = wide, in the order
 * bar, gap, bar, gap, bar, gap, bar, gap, bar. Cross-checked in code39.test.ts against the table of an
 * independent library.
 */
const PATTERNS: Readonly<Record<string, string>> = Object.freeze({
  "0": "nnnwwnwnn", "1": "wnnwnnnnw", "2": "nnwwnnnnw", "3": "wnwwnnnnn", "4": "nnnwwnnnw",
  "5": "wnnwwnnnn", "6": "nnwwwnnnn", "7": "nnnwnnwnw", "8": "wnnwnnwnn", "9": "nnwwnnwnn",
  A: "wnnnnwnnw", B: "nnwnnwnnw", C: "wnwnnwnnn", D: "nnnnwwnnw", E: "wnnnwwnnn",
  F: "nnwnwwnnn", G: "nnnnnwwnw", H: "wnnnnwwnn", I: "nnwnnwwnn", J: "nnnnwwwnn",
  K: "wnnnnnnww", L: "nnwnnnnww", M: "wnwnnnnwn", N: "nnnnwnnww", O: "wnnnwnnwn",
  P: "nnwnwnnwn", Q: "nnnnnnwww", R: "wnnnnnwwn", S: "nnwnnnwwn", T: "nnnnwnwwn",
  U: "wwnnnnnnw", V: "nwwnnnnnw", W: "wwwnnnnnn", X: "nwnnwnnnw", Y: "wwnnwnnnn",
  Z: "nwwnwnnnn", "-": "nwnnnnwnw", ".": "wwnnnnwnn", " ": "nwwnnnwnn",
  $: "nwnwnwnnn", "/": "nwnwnnnwn", "+": "nwnnnwnwn", "%": "nnnwnwnwn",
  // The start/stop character. It is not typeable: only the encoder adds it.
  "*": "nwnnwnwnn",
});

/** Width of a narrow stripe and of a wide one, in drawing units (a 3:1 ratio is the standard's widest allowed). */
export const NARROW_UNITS = 1;
export const WIDE_UNITS = 3;
/** Width of the gap between two characters. */
export const CHAR_GAP_UNITS = 1;

/** True when every character of `text` can be drawn (letters are upper case; `*` is reserved). */
export function canEncode(text: string): boolean {
  if (text.length === 0) return false;
  for (const ch of text) {
    if (ch === "*" || !Object.hasOwn(PATTERNS, ch)) return false;
  }
  return true;
}

export type Code39Bars = {
  /** Every black bar as [x, width], left to right, in drawing units. */
  bars: [number, number][];
  /** Total width of the picture in drawing units (ends with the last bar: no trailing gap). */
  width: number;
};

/**
 * Turns text into bars, or returns null when the text has a character Code 39 cannot draw
 * (lower case, punctuation other than `- . $ / + %` and space, `*`, or an empty string).
 */
export function code39(text: string): Code39Bars | null {
  if (!canEncode(text)) return null;
  const bars: [number, number][] = [];
  let x = 0;
  const wrapped = `*${text}*`;
  [...wrapped].forEach((ch, charIndex) => {
    if (charIndex > 0) x += CHAR_GAP_UNITS; // the narrow gap between characters
    [...PATTERNS[ch]].forEach((stripe, i) => {
      const w = stripe === "w" ? WIDE_UNITS : NARROW_UNITS;
      // Even positions (0, 2, 4, 6, 8) are bars; odd positions are the gaps between them.
      if (i % 2 === 0) bars.push([x, w]);
      x += w;
    });
  });
  return { bars, width: x };
}
