// Rules for the admin page that manages the language screen's blocked list (/admin/words).
//
// The list itself lives in the table `blocked_terms` (migrations 0029 and 0042). Admins manage it
// through the `admin_get_blocked_terms`, `admin_add_blocked_term`, `admin_set_blocked_term_enabled`
// and `admin_check_text` database functions, which check `site_admins` INSIDE Postgres. This file is
// only the friendly layer: it reads what the forms sent, gives early answers and builds addresses.
//
// Same style as moderation.ts and board.ts: no `server-only` or `@/` imports, so the Server Actions,
// the page and the unit tests (blocked-words.test.ts, which also reads the migration) share ONE
// definition.
import { MAX_SEARCH_TERM_LENGTH } from "./search-terms.ts";

// ---------- Limits ----------
// The table refuses a term longer than this many characters AFTER cleaning (the CHECK in 0042).
export const MAX_TERM_LENGTH = 60;
// What the form may send before cleaning. Cleaning can ADD spaces (one around every emoji), so the
// raw text is allowed to be longer than a finished term; the database CHECK is the real judge.
export const MAX_TERM_INPUT_LENGTH = 120;
// "Check a text" box: the database cuts at 3200 too; the text travels in the address, so a much
// shorter cap keeps the address small.
export const MAX_CHECK_LENGTH = 300;
// Rows per page. The database clamps its page size to 1-100.
export const WORDS_PER_PAGE = 50;

// The categories, most serious first (the order the matcher uses when a text matches several).
export const WORD_CATEGORIES = {
  slur: "Slur",
  hate: "Hate",
  threat: "Threat",
  profanity: "Profanity",
  sexual: "Sexual",
} as const;
export type WordCategory = keyof typeof WORD_CATEGORIES;

export function isWordCategory(value: unknown): value is WordCategory {
  return typeof value === "string" && Object.hasOwn(WORD_CATEGORIES, value);
}

// ---------- Reading what a form sent ----------
type FormGetter = (name: string) => FormDataEntryValue | null;
const text = (get: FormGetter, name: string) => String(get(name) ?? "").trim();

export type WordErrorCode = keyof typeof WORD_ERRORS;
export type Parsed<T> = { ok: true; value: T } | { ok: false; error: WordErrorCode };

export type AddTermInput = { term: string; category: WordCategory };

// Checks the "add a term" form. The term is sent as typed; the DATABASE cleans it (lower-case, no
// apostrophes, a space around every emoji) and refuses what is not a valid term.
export function parseAddTermForm(get: FormGetter): Parsed<AddTermInput> {
  const term = text(get, "term");
  if (term === "") return { ok: false, error: "term_required" };
  if (term.length > MAX_TERM_INPUT_LENGTH) return { ok: false, error: "term_too_long" };
  const category = text(get, "category");
  if (!isWordCategory(category)) return { ok: false, error: "bad_category" };
  return { ok: true, value: { term, category } };
}

// A term id is an `int` in the database: 1 to 9 digits, no leading zero (so safely a plain number).
const TERM_ID = /^[1-9][0-9]{0,8}$/;
export function parseTermId(value: unknown): number | null {
  return typeof value === "string" && TERM_ID.test(value) ? Number(value) : null;
}

export type SwitchInput = { id: number; enabled: boolean };

// Checks the on/off button next to a term: which term, and the state WANTED ("on" or "off"). Sending
// the wanted state, not "toggle", makes a double click harmless (same idea as the like and
// reminder buttons).
export function parseSwitchForm(get: FormGetter): Parsed<SwitchInput> {
  const id = parseTermId(text(get, "term_id"));
  if (id === null) return { ok: false, error: "gone" };
  const want = text(get, "enabled");
  if (want !== "on" && want !== "off") return { ok: false, error: "gone" };
  return { ok: true, value: { id, enabled: want === "on" } };
}

// The text typed into the "check a text" box (from the address). Whitespace squeezed, cut to the cap.
export function parseCheckText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MAX_CHECK_LENGTH) : "";
}

// The look-up text for the list's search box: same rule as the account search.
export function parseWordSearch(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MAX_SEARCH_TERM_LENGTH).trim() : "";
}

// ---------- Messages ----------
// Fixed codes in the address, words looked up here (a crafted link can't make the page show
// arbitrary text), same pattern as ADMIN_ERRORS.
export const WORD_ERRORS = {
  term_required: "Type the word or phrase to block.",
  term_too_long: `That is too long. A term can be at most ${MAX_TERM_LENGTH} characters.`,
  bad_category: "Pick a category for the term.",
  bad_term:
    "That isn't a valid term. Use letters and digits (no punctuation), single spaces between words, emoji one after another, and at most " +
    `${MAX_TERM_LENGTH} characters. Apostrophes are dropped for you.`,
  duplicate: "That term is already on the list. Switch it back on instead of adding it again.",
  gone: "That term no longer exists.",
  not_allowed: "You can't do that.",
  rate_limited: "You're doing that too often. Please wait a moment and try again.",
  failed: "Sorry, something went wrong. Please try again.",
} as const;

export function wordErrorMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(WORD_ERRORS, code) ? WORD_ERRORS[code as WordErrorCode] : null;
}

// Turns a database error code from an admin_* word function into one of our codes.
//   23514 = the cleaned term is not valid (or the category is unknown); 23502 = a missing value;
//   23505 = already on the list; P0002 = no such term; 42501 = not staff.
export function wordErrorFromDb(dbCode: string | undefined): WordErrorCode {
  switch (dbCode) {
    case "23514":
    case "23502":
      return "bad_term";
    case "23505":
      return "duplicate";
    case "P0002":
      return "gone";
    case "42501":
      return "not_allowed";
    default:
      return "failed";
  }
}

export const WORD_NOTICES = {
  added: "Term added. The screen uses it straight away.",
  switched_on: "Term switched on. The screen uses it again.",
  switched_off: "Term switched off. The screen no longer uses it (it stays in the list).",
} as const;
export type WordNotice = keyof typeof WORD_NOTICES;

export function wordNoticeMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(WORD_NOTICES, code) ? WORD_NOTICES[code as WordNotice] : null;
}

// ---------- Addresses ----------
export const WORDS_HOME = "/admin/words";

// The list page with its search, page, check text and a message. Only non-empty parts are written.
export function wordsHref(
  opts: { q?: string; page?: number; check?: string; error?: WordErrorCode; notice?: WordNotice } = {},
): string {
  const params = new URLSearchParams();
  if (opts.q) params.set("q", opts.q);
  if (opts.page && opts.page > 1) params.set("page", String(opts.page));
  if (opts.check) params.set("check", opts.check);
  if (opts.error) params.set("error", opts.error);
  if (opts.notice) params.set("notice", opts.notice);
  const qs = params.toString();
  return qs ? `${WORDS_HOME}?${qs}` : WORDS_HOME;
}

// ---------- Rows returned by the database functions ----------
export type WordRow = {
  id: number;
  term: string;
  category: string;
  enabled: boolean;
  created_at: string;
  total_count: number | string;
};

export type CheckRow = { category: string | null; normalized: string };
