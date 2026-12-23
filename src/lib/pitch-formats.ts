// The fixed lists and limits of the Pitch deck designer (/pitch-deck, people only): the six slides every deck has, how long
// each piece of text may be, and the built-in colour themes.
//
// WHY one small file of numbers: the SAME limits are used in five places (the form's `maxLength`, the server's brief check,
// the validator for Claude's answer, the tool's JSON Schema, and the slide layout that must fit the longest allowed text).
// Keeping them here means a limit can never be changed in one place and forgotten in another (pitch-copy.test.ts pins every
// number as a literal, and pitch-layout.test.ts draws the LONGEST allowed text on every slide to prove it fits).
//
// No framework imports, no network, no clock (Node's test runner loads it).
import { FONT_PAIRINGS, type BrandKit } from "./creative-brief.ts";

// ---------- 1. The slides ----------

// A deck is always these six slides, in this order. The model fills them in; it never adds, drops or reorders a slide.
// `words` is OUR description of what the slide is for (given to the model), `minBullets`..`maxBullets` how many lines of
// supporting text it has, and `label` is what the page shows.
//   title:    the company name as the headline and ONE line under it saying what it does.
//   traction: the proof so far. Short numeric facts read best here, and ONLY facts the person gave (see PITCH_HONESTY_RULE).
export const PITCH_SLIDES = [
  { id: "title", label: "Title", words: "the company name as the headline and one line saying what it does", minBullets: 1, maxBullets: 1 },
  { id: "problem", label: "Problem", words: "the problem customers have today and why it matters", minBullets: 2, maxBullets: 4 },
  { id: "solution", label: "Solution", words: "what the product does about the problem", minBullets: 2, maxBullets: 4 },
  { id: "market", label: "Market", words: "who the customers are and how big the opportunity is", minBullets: 2, maxBullets: 4 },
  { id: "traction", label: "Traction", words: "the progress and proof so far", minBullets: 2, maxBullets: 4 },
  { id: "ask", label: "The ask", words: "what the founder is asking for and what it will be used for", minBullets: 2, maxBullets: 4 },
] as const;

export type PitchSlideDef = (typeof PITCH_SLIDES)[number];
export type PitchSlideId = PitchSlideDef["id"];
export const PITCH_SLIDE_IDS: readonly string[] = PITCH_SLIDES.map((s) => s.id);
export const PITCH_SLIDE_COUNT = PITCH_SLIDES.length; // 6: also the most pages one PDF may have

// The slide with this id, or undefined (so a made-up id from a hand-made request finds nothing).
export function pitchSlideById(id: unknown): PitchSlideDef | undefined {
  return PITCH_SLIDES.find((s) => s.id === id);
}

// The layout templates a person can choose for any slide (a choice made in the browser after the deck is written; the model never
// chooses one and nothing about it is stored or sent anywhere). `words` is the plain description shown next to the choice.
//   classic: the look made for this kind of slide (the default).
//   bold:    a bigger headline with the lines right under it, the pair centred on the slide.
//   split:   the headline in a column on the left and the lines in a column on the right.
//   flip:    the classic layout in the opposite colours (a dark slide becomes light, a light one dark).
export const PITCH_LAYOUTS = [
  { id: "classic", label: "Classic", words: "the look made for this kind of slide" },
  { id: "bold", label: "Bold", words: "a bigger headline with the lines under it, centred" },
  { id: "split", label: "Split", words: "the headline on the left, the lines on the right" },
  { id: "flip", label: "Flip colours", words: "the classic layout in the opposite colours" },
] as const;

export type PitchLayoutDef = (typeof PITCH_LAYOUTS)[number];
export type PitchLayoutId = PitchLayoutDef["id"];
export const DEFAULT_PITCH_LAYOUT: PitchLayoutId = "classic";

// The layout with this id, or undefined (so a made-up id, or a prototype name such as "constructor", finds nothing).
export function pitchLayoutById(id: unknown): PitchLayoutDef | undefined {
  return PITCH_LAYOUTS.find((l) => l.id === id);
}

// Where a slide's photo goes (a choice made in the browser, like the layout template; only used when the slide has a photo). The
// words always stay on a solid panel, so text never sits on a picture, whichever side is chosen.
export const PITCH_PHOTO_SIDES = [
  { id: "right", label: "Right", words: "the photo fills the right half" },
  { id: "left", label: "Left", words: "the photo fills the left half" },
  { id: "top", label: "Top", words: "a wide photo across the top" },
  { id: "bottom", label: "Bottom", words: "a wide photo across the bottom" },
] as const;

export type PitchPhotoSideDef = (typeof PITCH_PHOTO_SIDES)[number];
export type PitchPhotoSide = PitchPhotoSideDef["id"];
export const DEFAULT_PHOTO_SIDE: PitchPhotoSide = "right";

// The side with this id, or undefined (so a made-up id, or a prototype name such as "constructor", finds nothing).
export function pitchPhotoSideById(id: unknown): PitchPhotoSideDef | undefined {
  return PITCH_PHOTO_SIDES.find((p) => p.id === id);
}

// How a slide's headline and lines are aligned (a choice made in the browser, like the layout template). Centre and right drop the small
// square and number markers, which only make sense at the left edge; the traction rows keep theirs (the text moves inside the row).
export const PITCH_ALIGNS = [
  { id: "left", label: "Left", words: "text starts at the left edge" },
  { id: "center", label: "Centre", words: "text is centred" },
  { id: "right", label: "Right", words: "text ends at the right edge" },
] as const;

export type PitchAlignDef = (typeof PITCH_ALIGNS)[number];
export type PitchAlign = PitchAlignDef["id"];
export const DEFAULT_ALIGN: PitchAlign = "left";

// The alignment with this id, or undefined (so a made-up id, or a prototype name such as "constructor", finds nothing).
export function pitchAlignById(id: unknown): PitchAlignDef | undefined {
  return PITCH_ALIGNS.find((a) => a.id === id);
}

// The colour a slide is drawn in (a choice made in the browser, like the layout template), taken from the person's own palette: the
// kit's primary, secondary or accent colour, its light background colour, or its dark text colour becomes the colour of the whole slide.
// The words and marks on it are still chosen for readability (pitch-layout.ts), so any choice is safe. `role` is the palette role used
// ("auto" has none: it is the colour made for the slide's own kind, and it follows the layout template).
export const PITCH_SCHEMES = [
  { id: "auto", label: "Slide default", words: "the colours made for this kind of slide", role: null },
  { id: "primary", label: "Primary", words: "your primary colour", role: "primary" },
  { id: "secondary", label: "Secondary", words: "your secondary colour", role: "secondary" },
  { id: "accent", label: "Accent", words: "your accent colour", role: "accent" },
  { id: "light", label: "Light", words: "your light background colour", role: "background" },
  { id: "dark", label: "Dark", words: "your dark text colour", role: "text" },
] as const;

export type PitchSchemeDef = (typeof PITCH_SCHEMES)[number];
export type PitchScheme = PitchSchemeDef["id"];
export const DEFAULT_SCHEME: PitchScheme = "auto";

// The scheme with this id, or undefined (so a made-up id, or a prototype name such as "constructor", finds nothing).
export function pitchSchemeById(id: unknown): PitchSchemeDef | undefined {
  return PITCH_SCHEMES.find((c) => c.id === id);
}

// ---------- Text style (a choice made in the browser, per slide) ----------
//
// Four things a person can change about the text on a slide:
//   - the SIZE, as a scale on the sizes the layout would use (70% to 140%, in steps of 5). The layout still shrinks text that does not fit,
//     so a bigger scale never makes anything overflow: it just stops helping once a slide is full;
//   - the FONTS, one of the six font pairings a brand kit may use (the same fixed list, so every font is a real, loadable one), or the
//     kit's own;
//   - BOLD lines (the body font; the heading font only has its regular weight);
//   - the headline in CAPITAL letters.
export const MIN_TEXT_SCALE = 0.7;
export const MAX_TEXT_SCALE = 1.4;
export const TEXT_SCALE_STEP = 0.05;

export type PitchTextStyle = { scale: number; bold: boolean; upper: boolean };
export const DEFAULT_TEXT_STYLE: PitchTextStyle = { scale: 1, bold: false, upper: false };

// Any value (a partial object, nothing, rubbish) turned into a text style that is safe to draw with: the scale must be a finite number
// and is kept between the limits and rounded to the nearest step; bold and capitals are on only for exactly `true`.
export function cleanTextStyle(raw: unknown): PitchTextStyle {
  if (typeof raw !== "object" || raw === null) return { ...DEFAULT_TEXT_STYLE };
  const input = raw as Record<string, unknown>;
  const n = input.scale;
  const scale = typeof n === "number" && Number.isFinite(n) ? Math.round(Math.min(MAX_TEXT_SCALE, Math.max(MIN_TEXT_SCALE, n)) / TEXT_SCALE_STEP) * TEXT_SCALE_STEP : 1;
  // Round to 2 decimals so 0.7 + 0.05 x k never shows floating-point dust (0.7000000000000001).
  return { scale: Math.round(scale * 100) / 100, bold: input.bold === true, upper: input.upper === true };
}

// The id used for "the kit's own fonts" in the font choice; every other id is one of the brand kit font pairings.
export const KIT_FONTS_ID = "kit";

// The kit to DRAW with: the same kit, but with the chosen font pairing in place of its own. An id that is not one of the six pairings (or
// "kit", or a prototype name) leaves the kit as it is.
export function kitWithFonts(kit: BrandKit, fontId: unknown): BrandKit {
  const pairing = FONT_PAIRINGS.find((f) => f.id === fontId);
  return pairing === undefined ? kit : { ...kit, fonts: pairing };
}

// A slide is drawn at this size (16:9, the shape every projector and screen-share expects).
export const SLIDE_WIDTH = 1280;
export const SLIDE_HEIGHT = 720;

// ---------- 2. The brief (what the person types) ----------

// Only the company name, what it does and the problem are required: those are what a deck cannot be written without.
export const MAX_PITCH_COMPANY = 40; // the same limit as a brand kit's name
export const MAX_PITCH_WHAT = 200;
export const MAX_PITCH_PROBLEM = 200;
export const MAX_PITCH_SOLUTION = 200;
export const MAX_PITCH_MARKET = 150;
export const MAX_PITCH_TRACTION = 200;
export const MAX_PITCH_ASK = 150;
export const MAX_PITCH_TONE = 100;

// ---------- 3. The copy (what Claude writes and the person may edit). Counted in whole characters (code points) ----------

export const MIN_SLIDE_HEADLINE = 3;
export const MAX_SLIDE_HEADLINE = 60;
export const MIN_SLIDE_BULLET = 3;
export const MAX_SLIDE_BULLET = 90;

// The reminder that decks are never kept, shown on the page and again beside the download button. One sentence in one
// place, so the two can't drift apart (a test pins that it says "temporary" and mentions the PDF).
export const PITCH_TEMPORARY_NOTE = "Decks are temporary. We don't save them. When you leave this page they are gone, so download the PDF to keep it.";

// The names of the form fields (the page's <input name="...">).
export const PITCH_FIELDS = {
  company: "company",
  what: "what",
  problem: "problem",
  solution: "solution",
  market: "market",
  traction: "traction",
  ask: "ask",
  tone: "tone",
} as const;

// ---------- 4. Built-in themes ----------

// A theme is a plain brand kit, so the deck is drawn by the same colour and font code as a person's own kit. They are for
// people who have no saved kit. Each pairs colours that read well together (pitch-layout.test.ts checks the contrast of every
// text and background pair the layouts use, for every theme) with one of the fixed font pairings.
// `kit.name` is a placeholder: the deck's text comes from the brief, never from a theme.
const theme = (name: string, hexes: readonly [string, string, string, string, string], fonts: BrandKit["fonts"]): BrandKit => ({
  name,
  tagline: "A built-in theme",
  voice: ["Clear", "Direct", "Confident"],
  palette: [
    { role: "primary", name: "Primary", hex: hexes[0] },
    { role: "secondary", name: "Secondary", hex: hexes[1] },
    { role: "accent", name: "Accent", hex: hexes[2] },
    { role: "background", name: "Background", hex: hexes[3] },
    { role: "text", name: "Text", hex: hexes[4] },
  ],
  fonts,
});

export const PITCH_THEMES: readonly { id: string; label: string; kit: BrandKit }[] = [
  {
    id: "forest",
    label: "Forest (green and cream, friendly)",
    kit: theme("Your company", ["#1b4d3e", "#3a4a6b", "#a8321f", "#f6f1e7", "#1a1a1a"], {
      id: "friendly",
      heading: "Poppins",
      body: "Nunito Sans",
      feel: "round, approachable and modern",
    }),
  },
  {
    id: "midnight",
    label: "Midnight (navy and sky, technical)",
    kit: theme("Your company", ["#14213d", "#1f3a68", "#2f6fd0", "#eef2f8", "#101828"], {
      id: "technical",
      heading: "Space Grotesk",
      body: "IBM Plex Sans",
      feel: "precise, engineered, a little futuristic",
    }),
  },
  {
    id: "paper",
    label: "Paper (ink and brick, classic)",
    kit: theme("Your company", ["#2b2b2b", "#5a3e36", "#9c2f1e", "#faf7f0", "#1a1a1a"], {
      id: "classic",
      heading: "Libre Baskerville",
      body: "Lato",
      feel: "traditional, trustworthy, bookish",
    }),
  },
];

// The theme with this id, or undefined.
export function pitchThemeById(id: unknown): (typeof PITCH_THEMES)[number] | undefined {
  return PITCH_THEMES.find((t) => t.id === id);
}
