// The pure rules for EDITING a brand kit and EXPORTING it (Stage 3 of the brand identity starter kit).
//
// WHY a separate file: the editor and the export buttons live in a Client Component, but every rule (is this edit
// allowed? what does the CSS look like?) is plain code that Node's test runner can check (kit-export.test.ts).
//
// THE KEY IDEA: an edited kit goes through the SAME validator (`parseBrandKit`) as Claude's answer. The person's
// edits are not more trusted than the model's: a name that is too long, a colour that is not `#rrggbb` or a font
// that is not on our list is refused the same way. That keeps the exports (CSS, JSON) free of surprises, because
// they are only ever built from a kit that passed those checks.
//
// No framework imports, no network, no clock.
import {
  FONT_PAIRINGS,
  MAX_COLOR_NAME_LENGTH,
  MAX_NAME_LENGTH,
  MAX_TAGLINE_LENGTH,
  MAX_VOICE_NOTES,
  MAX_VOICE_NOTE_LENGTH,
  MIN_VOICE_NOTES,
  PALETTE_ROLES,
  parseBrandKit,
  type BrandKit,
  type FontPairing,
  type KitErrorCode,
  type PaletteColor,
} from "./creative-brief.ts";

// ---------- 1. Editing ----------

// What the editor holds while the person types: every field is plain text (the voice notes are ONE text box, one
// note per line), so a half-typed value is representable. It becomes a real `BrandKit` only by passing `kitFromDraft`.
export type KitDraft = {
  name: string;
  tagline: string;
  voiceText: string;
  palette: PaletteColor[];
  fontId: string;
};

// A kit that passed the checks -> the draft the editor starts with.
export function draftFromKit(kit: BrandKit): KitDraft {
  return {
    name: kit.name,
    tagline: kit.tagline,
    voiceText: kit.voice.join("\n"),
    palette: kit.palette.map((c) => ({ ...c })), // copies, so editing never changes the original kit
    fontId: kit.fonts.id,
  };
}

// Turns the draft back into the shape the validator expects (the same one Claude's tool answer has) and runs it.
// Blank lines in the voice box are ignored, so a trailing newline does not count as a note.
export function kitFromDraft(draft: KitDraft): { ok: true; kit: BrandKit } | { ok: false; error: KitErrorCode } {
  const notes = draft.voiceText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return parseBrandKit({
    name: draft.name,
    tagline: draft.tagline,
    voice_notes: notes,
    palette: draft.palette,
    font_pairing: draft.fontId,
  });
}

// One plain sentence per way an edit can fail, naming the limit. The numbers come from the same constants the
// validator uses, so a message can never disagree with the rule.
export const EDIT_ERRORS: Record<KitErrorCode, string> = Object.assign(Object.create(null), {
  not_called: "Nothing to check yet.",
  bad_shape: "Something in the kit isn't filled in.",
  bad_name: `The name must be 1 to ${MAX_NAME_LENGTH} characters.`,
  bad_tagline: `The tagline must be 1 to ${MAX_TAGLINE_LENGTH} characters.`,
  bad_voice: `Write ${MIN_VOICE_NOTES} to ${MAX_VOICE_NOTES} voice notes, one per line, each up to ${MAX_VOICE_NOTE_LENGTH} characters.`,
  bad_palette: `Every colour needs a name (up to ${MAX_COLOR_NAME_LENGTH} characters) and a colour value like #1a2b3c.`,
  bad_fonts: "Pick one of the font pairings in the list.",
});

// `Object.hasOwn` so a code like "constructor" finds nothing (the same habit as every other message table here).
export function editErrorMessage(code: string): string | undefined {
  return Object.hasOwn(EDIT_ERRORS, code) ? EDIT_ERRORS[code as KitErrorCode] : undefined;
}

// ---------- 2. Export ----------

// What to fall back to while a web font loads (or if it fails). Keyed by the pairing id; a test checks every
// pairing has an entry, so adding a pairing without one fails loudly.
export const FONT_FALLBACKS: Record<FontPairing["id"], { heading: string; body: string }> = {
  poster: { heading: "Impact, sans-serif", body: "sans-serif" },
  editorial: { heading: "Georgia, serif", body: "sans-serif" },
  friendly: { heading: "sans-serif", body: "sans-serif" },
  technical: { heading: "sans-serif", body: "sans-serif" },
  classic: { heading: "Georgia, serif", body: "sans-serif" },
  handmade: { heading: "cursive", body: "sans-serif" },
};

// The Google Fonts address for a pairing. Font names come from OUR list (never from the model or the person), and
// spaces become `+` as Google expects. The body font asks for regular and bold; the heading font asks for its
// default weight only, because display fonts like Anton and Permanent Marker have no bold and Google rejects a
// request for a weight a family doesn't have.
export function googleFontsUrl(fonts: Pick<FontPairing, "heading" | "body">): string {
  const family = (name: string) => name.replace(/ /g, "+");
  return `https://fonts.googleapis.com/css2?family=${family(fonts.heading)}&family=${family(fonts.body)}:wght@400;700&display=swap`;
}

// The font's page on Google Fonts, for a person to look at if the live sample doesn't load. The name comes from
// OUR list, so it is only letters, digits and spaces; spaces become `+` as Google expects.
export function specimenUrl(fontName: string): string {
  return `https://fonts.google.com/specimen/${fontName.replace(/ /g, "+")}`;
}

// Text that goes inside a CSS comment must not be able to close it. "*/" becomes "* /" (the meaning is unchanged
// for a human reader, and the comment can't end early).
function commentSafe(text: string): string {
  return text.replaceAll("*/", "* /");
}

// The kit as CSS custom properties, ready to paste into a stylesheet. Every value was validated: the colours are
// exactly `#rrggbb`, the fonts come from our list; the only free text (name and colour names) sits in comments.
export function toCssVariables(kit: BrandKit): string {
  const lines: string[] = [];
  lines.push(`/* Brand kit: ${commentSafe(kit.name)} */`);
  lines.push(`@import url("${googleFontsUrl(kit.fonts)}");`);
  lines.push("");
  lines.push(":root {");
  for (const color of kit.palette) {
    lines.push(`  --brand-${color.role}: ${color.hex}; /* ${commentSafe(color.name)} */`);
  }
  const fallback = FONT_FALLBACKS[kit.fonts.id];
  lines.push(`  --brand-font-heading: "${kit.fonts.heading}", ${fallback.heading};`);
  lines.push(`  --brand-font-body: "${kit.fonts.body}", ${fallback.body};`);
  lines.push("}");
  return lines.join("\n") + "\n";
}

// The kit as JSON, in the SAME shape Claude's tool answer has (so `parseBrandKit(JSON.parse(toJson(kit)))` gives
// the kit back: a test checks that round trip). Colours stay in the fixed role order.
export function toJson(kit: BrandKit): string {
  return (
    JSON.stringify(
      {
        name: kit.name,
        tagline: kit.tagline,
        voice_notes: kit.voice,
        palette: PALETTE_ROLES.map((role) => kit.palette.find((c) => c.role === role)),
        font_pairing: kit.fonts.id,
      },
      null,
      2,
    ) + "\n"
  );
}

// The pairing's display data for a font id, or undefined (used by the font picker; the list is ours).
export function pairingById(id: string): FontPairing | undefined {
  return FONT_PAIRINGS.find((p) => p.id === id);
}

// ---------- 3. Remembering earlier palettes (so "Another palette" can be undone) ----------
//
// The editor keeps the palettes you moved away from, in memory only (leave the page and they are gone, like the
// kit itself). These pure helpers decide what is kept; the editor just shows the list.

// How many earlier palettes are kept. The newest stay; the oldest fall off.
export const MAX_SAVED_PALETTES = 10;

// Two palettes are "the same" when all five colour VALUES match (names and edits to names don't count).
export function samePalette(a: readonly PaletteColor[], b: readonly PaletteColor[]): boolean {
  return a.length === b.length && a.every((c, i) => c.hex === b[i].hex);
}

// Adds `palette` to the FRONT of the saved list (newest first). A palette already in the list is moved to the
// front instead of appearing twice, and the list is cut to MAX_SAVED_PALETTES. Never changes its input.
export function savePalette(saved: readonly PaletteColor[][], palette: readonly PaletteColor[]): PaletteColor[][] {
  const copy = palette.map((c) => ({ ...c }));
  return [copy, ...saved.filter((p) => !samePalette(p, palette))].slice(0, MAX_SAVED_PALETTES);
}

// Goes back to saved palette number `index`: it becomes the current one, and the palette you were on is saved in
// its place (so you can flip back and forth). An index that isn't in the list changes nothing (returns null).
export function restorePalette(
  saved: readonly PaletteColor[][],
  current: readonly PaletteColor[],
  index: number,
): { palette: PaletteColor[]; saved: PaletteColor[][] } | null {
  if (!Number.isInteger(index) || index < 0 || index >= saved.length) return null;
  const chosen = saved[index].map((c) => ({ ...c }));
  const rest = saved.filter((_, i) => i !== index);
  return { palette: chosen, saved: savePalette(rest, current) };
}
