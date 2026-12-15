// A small, pure language check for TEXT THAT A MODEL WROTE (used by the brand kit, see creative-brief.ts).
//
// WHY EXISTS: the model's answer is untrusted. A brand name or tagline is going to be shown on a page and
// exported, so before it is shown we refuse a draft that contains clearly unacceptable words, or markup / links
// that have no place in a plain brand name. The person simply gets "try again"; nothing is stored.
//
// HOW IT DIFFERS FROM THE BOARD'S SCREEN (migration 0029, in the database): that one screens what PEOPLE post, has
// about 100 terms and is edited in the Supabase SQL editor. This one is a deliberately SHORT list in code, because
// this text is private to the person who asked for it and is not published to anyone else. It is a speed bump, not
// a guarantee, and:
//   - it does NOT list slurs (they are in the board's database list; do not copy them into source code). If this
//     output ever becomes shared or saved, move it onto the same database matcher instead of growing this list.
//   - it does not catch changed letters (`fvck`), lookalike letters from other alphabets, or symbols that stand
//     in for a letter such as `f*ck`.
//
// No framework imports, no network, no clock: Node's test runner loads it (output-screen.test.ts).

// Most serious first: when text matches several, the first category in this order is reported.
export const SCREEN_CATEGORIES = ["hate", "threat", "profanity", "sexual", "markup"] as const;
export type ScreenCategory = (typeof SCREEN_CATEGORIES)[number];

// Whole words or phrases, lower-case letters and single spaces only (apostrophes are dropped before matching,
// so write "dont" not "don't"). `markup` is handled separately below (it is a pattern, not a word list).
export const BLOCKED_WORDS: Record<Exclude<ScreenCategory, "markup">, readonly string[]> = {
  hate: ["nazi", "nazis", "white power"],
  threat: ["kill yourself", "kill you", "kill them", "kill him", "kill her"],
  profanity: ["fuck", "fucks", "fucked", "fucking", "fucker", "fuckers", "motherfucker", "cunt", "cunts"],
  sexual: ["porn", "porno", "pornography", "blowjob", "slut", "sluts", "whore", "whores"],
};

// What a brand name or tagline must not contain: angle brackets (markup), a web address or an email address.
// These break the SVG / export later, and a model could be tricked into planting a link. The brief asks for plain
// text, so none of this is ever legitimate.
const MARKUP = /[<>]|https?:|www\.|\b[a-z0-9._-]+@[a-z0-9-]+\.[a-z]{2,}\b/i;

// Characters people use for letters ("sh1t"). `!` between letters is an i.
const LEET: Record<string, string> = { "@": "a", $: "s", "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "!": "i" };

// Lower-case, fold accents, drop invisible characters and apostrophes, read leetspeak, turn every other
// non-letter into a space, and join letters that were spaced out ("f u c k" -> "fuck").
export function normalizeForScreen(text: string): string {
  const folded = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // accents
    .replace(/[​-‍⁠﻿]/g, "") // zero-width characters
    .replace(/['’]/g, "")
    .toLowerCase();
  const letters = Array.from(folded, (ch) => LEET[ch] ?? ch)
    .join("")
    .replace(/[^a-z]+/g, " ")
    .trim();
  // A run of four or more single letters separated by spaces is someone spacing a word out; join it.
  return letters.replace(/\b(?:[a-z] ){3,}[a-z]\b/g, (run) => run.replace(/ /g, ""));
}

// A regex for one word or phrase: each letter may repeat ("fuuuck"), but a letter the word itself doubles ("kill")
// must appear at least that many times; it must be a WHOLE word (so "Scunthorpe" is fine). Spaces in the phrase match one space.
function wordPattern(term: string): RegExp {
  const body = term
    .split(" ")
    .map((word) => word.replace(/(.)\1*/g, (run, ch: string) => `${ch}{${run.length},}`))
    .join(" ");
  return new RegExp(`(^| )${body}( |$)`);
}

const PATTERNS: [ScreenCategory, RegExp][] = (Object.keys(BLOCKED_WORDS) as Exclude<ScreenCategory, "markup">[]).flatMap((category) =>
  BLOCKED_WORDS[category].map((term): [ScreenCategory, RegExp] => [category, wordPattern(term)]),
);

// Returns the category of the first problem found, or null if the text is fine. `markup` is checked on the
// ORIGINAL text (the normaliser would throw the brackets away).
export function screenText(text: string): ScreenCategory | null {
  const found = new Set<ScreenCategory>();
  if (MARKUP.test(text)) found.add("markup");
  const normalized = normalizeForScreen(text);
  for (const [category, pattern] of PATTERNS) if (pattern.test(normalized)) found.add(category);
  return SCREEN_CATEGORIES.find((c) => found.has(c)) ?? null;
}

// The first problem found in a list of texts (the order of `texts` decides ties between categories only by
// severity, never by position), or null.
export function screenAll(texts: readonly string[]): ScreenCategory | null {
  const found = new Set<ScreenCategory>();
  for (const text of texts) {
    const category = screenText(text);
    if (category !== null) found.add(category);
  }
  return SCREEN_CATEGORIES.find((c) => found.has(c)) ?? null;
}
