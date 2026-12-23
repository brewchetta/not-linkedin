// The pure rules for SAVED brand kits (migration 0048, table `brand_kits`) and for loading a kit from a file.
//
// WHY a separate file: the Server Actions (src/app/brand-kit-actions.ts) and the Client Components need the same
// rules, and Node's test runner can only import files with no `server-only` and no `@/` imports. Everything here
// is plain code: no network, no database, no clock.
//
// THE KEY IDEA (the same as kit-export.ts): a kit that comes from the database, from a file or from the browser is
// NOT more trusted than one Claude wrote. Every kit goes through `parseBrandKit` before it is used, so the ad
// generator, the saved list and the exports are only ever built from a kit that passed the checks. The database
// repeats the same limits in CHECK constraints (the drift test brand-kit-store.test.ts reads the migration to prove
// the two agree), because anyone with the public API key can call the save function directly.
import {
  FONT_PAIRING_IDS,
  PALETTE_ROLES,
  parseBrandKit,
  type BrandKit,
  type KitErrorCode,
} from "./creative-brief.ts";
import { isUuid } from "./security-log.ts";
import { COMPANIES_ONLY_MESSAGE } from "./resources.ts";

// How many kits one account may keep. The database trigger enforces the same number (error 54000); the drift test
// ties this constant to the migration.
export const MAX_SAVED_KITS = 3;

// A kit file is a few hundred bytes (name, tagline, five notes, five colours). 20,000 characters is far above any
// real file and far below anything that could slow the page, so a huge paste is refused before it is parsed.
export const MAX_KIT_FILE_CHARS = 20_000;

// A kit that is saved: the database id (used to delete it) and the validated kit.
export type SavedKit = { id: string; kit: BrandKit };

// ---------- 1. Saving ----------

// The arguments of the `save_brand_kit` database function for a validated kit. The palette is written as plain
// `{role, name, hex}` objects in the fixed role order, so the database CHECK sees exactly the shape it expects.
export function kitToRpcArgs(kit: BrandKit): {
  p_name: string;
  p_tagline: string;
  p_voice_notes: string[];
  p_palette: { role: string; name: string; hex: string }[];
  p_font_pairing: string;
} {
  return {
    p_name: kit.name,
    p_tagline: kit.tagline,
    p_voice_notes: [...kit.voice],
    p_palette: PALETTE_ROLES.flatMap((role) => {
      const colour = kit.palette.find((c) => c.role === role);
      return colour === undefined ? [] : [{ role: colour.role, name: colour.name, hex: colour.hex }];
    }),
    p_font_pairing: kit.fonts.id,
  };
}

// What the browser sends to the save action: the in-page kit (`BrandKit`: `voice`, `fonts`) as a plain value. A
// browser can send anything, so it is rebuilt field by field into the shape the validator expects (the same one
// the exported brand-kit.json has) and checked. Only the font's `id` is read: the pairing's names come from OUR
// list, never from the browser.
export function parseKitInput(raw: unknown): { ok: true; kit: BrandKit } | { ok: false; error: KitErrorCode } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "bad_shape" };
  const r = raw as Record<string, unknown>;
  const fonts = typeof r.fonts === "object" && r.fonts !== null ? (r.fonts as Record<string, unknown>) : null;
  return parseBrandKit({
    name: r.name,
    tagline: r.tagline,
    voice_notes: r.voice,
    palette: r.palette,
    font_pairing: fonts?.id,
  });
}

// Short fixed codes (never free text from the database or the URL), each with one plain sentence for the person.
// `companies_only`: the account isn't a company (Resources are companies-only, Dec 23 2026). Only SAVING refuses it: a person may
// still delete kits saved before the rule, so they are never stuck with data they can't remove.
export type KitSaveErrorCode = "limit_reached" | "invalid" | "rate_limited" | "not_allowed" | "companies_only" | "failed";

export const KIT_SAVE_ERRORS: Record<KitSaveErrorCode, string> = Object.assign(Object.create(null), {
  limit_reached: `You can save up to ${MAX_SAVED_KITS} brand kits. Delete one to make room for another.`,
  invalid: "That kit has something we can't save. Check the name, tagline, voice notes, colours and font.",
  rate_limited: "You're saving or deleting kits a little fast. Wait a few minutes and try again.",
  not_allowed: "We couldn't save that kit for this account.",
  companies_only: COMPANIES_ONLY_MESSAGE,
  failed: "Sorry, we couldn't save that kit just now. Please try again in a moment.",
});

// `Object.hasOwn` so a code like "constructor" finds nothing (the same habit as every other message table here).
export function kitSaveErrorMessage(code: string | undefined): string | undefined {
  if (code === undefined) return undefined;
  return Object.hasOwn(KIT_SAVE_ERRORS, code) ? KIT_SAVE_ERRORS[code as KitSaveErrorCode] : undefined;
}

// What the database says when a save is refused -> our code. 54000 is the cap trigger, 23514 a CHECK (a shape the
// validator should already have caught), 42501 "not signed in" or no privilege. Anything else is a plain failure.
export function kitSaveErrorFromDb(pgCode: string | undefined): KitSaveErrorCode {
  if (pgCode === "54000") return "limit_reached";
  if (pgCode === "23514") return "invalid";
  if (pgCode === "42501") return "not_allowed";
  return "failed";
}

// What the Server Actions return to the browser (plain values).
export type KitSaveState = { status: "done"; id: string } | { status: "error"; error: KitSaveErrorCode };
export type KitDeleteState = { status: "done" } | { status: "error"; error: KitSaveErrorCode };

// ---------- 2. Reading ----------

// One row of `brand_kits` -> a validated kit, or null. The database only ever holds kits that passed its CHECKs, but
// the row is still run through the validator: a kit is never used on trust, and a bad row is dropped, not shown.
// `palette` comes back from the database as parsed JSON; `parseBrandKit` puts the colours in role order.
export function kitFromRow(row: unknown): SavedKit | null {
  if (typeof row !== "object" || row === null) return null;
  const r = row as Record<string, unknown>;
  if (typeof r.id !== "string" || !isUuid(r.id)) return null;
  const result = parseBrandKit({
    name: r.name,
    tagline: r.tagline,
    voice_notes: r.voice_notes,
    palette: r.palette,
    font_pairing: r.font_pairing,
  });
  return result.ok ? { id: r.id.toLowerCase(), kit: result.kit } : null;
}

// A whole query result -> the usable kits, at most MAX_SAVED_KITS (the database cap, but a stray extra row would
// still never be offered). A non-array gives an empty list.
export function savedKitsFromRows(rows: unknown): SavedKit[] {
  if (!Array.isArray(rows)) return [];
  const kits: SavedKit[] = [];
  for (const row of rows) {
    const kit = kitFromRow(row);
    if (kit !== null) kits.push(kit);
    if (kits.length === MAX_SAVED_KITS) break;
  }
  return kits;
}

// ---------- 3. Loading a kit from the file the Brand Kit page exports (brand-kit.json) ----------

export type KitFileError = "too_big" | "not_json" | KitErrorCode;
export type KitFileResult = { ok: true; kit: BrandKit } | { ok: false; error: KitFileError };

// Text from a file the person chose -> a validated kit. It never throws: a huge file, text that isn't JSON and a
// JSON file that isn't a kit all come back as a code. The file's own keys beyond the five we read are ignored.
export function parseKitFile(text: string): KitFileResult {
  if (text.length > MAX_KIT_FILE_CHARS) return { ok: false, error: "too_big" };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "not_json" };
  }
  return parseBrandKit(raw);
}

export const KIT_FILE_ERRORS: Record<KitFileError, string> = Object.assign(Object.create(null), {
  too_big: "That file is too big to be a brand kit.",
  not_json: "That file isn't a brand kit. Use the brand-kit.json file from the Brand kit page.",
  not_called: "That file isn't a brand kit.",
  bad_shape: "That file isn't a brand kit. Use the brand-kit.json file from the Brand kit page.",
  bad_name: "The kit's name is missing or too long.",
  bad_tagline: "The kit's tagline is missing or too long.",
  bad_voice: "The kit's voice notes are missing or the wrong length.",
  bad_palette: "The kit's colours must be five colours like #1a2b3c, one for each role.",
  bad_fonts: `The kit's font pairing must be one of: ${FONT_PAIRING_IDS.join(", ")}.`,
});

export function kitFileErrorMessage(code: string): string | undefined {
  return Object.hasOwn(KIT_FILE_ERRORS, code) ? KIT_FILE_ERRORS[code as KitFileError] : undefined;
}

// ---------- 4. A starter kit ----------

// For a person who has not made or saved a kit yet, so the ad generator is usable straight away. Written by hand
// (never from a model), and a test checks that it passes `parseBrandKit` and that its text colours are readable.
// The colours are deliberately plain: a deep green, a slate blue, a brick red on warm paper.
export const STARTER_KIT: BrandKit = {
  name: "Your brand",
  tagline: "Say what you do in one line",
  voice: ["Plain and friendly", "Short sentences", "Say what you offer, not how great you are"],
  palette: [
    { role: "primary", name: "Forest", hex: "#1b4d3e" },
    { role: "secondary", name: "Slate", hex: "#3a4a6b" },
    { role: "accent", name: "Brick", hex: "#a8321f" },
    { role: "background", name: "Paper", hex: "#f6f1e7" },
    { role: "text", name: "Ink", hex: "#1a1a1a" },
  ],
  fonts: { id: "friendly", heading: "Poppins", body: "Nunito Sans", feel: "round, approachable and modern" },
};
