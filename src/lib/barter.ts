// Shared rules for Barter / Trade in Happy Hour (migration 0051): find people near you who offer
// a skill you are looking for, then swipe to say yes or pass.
//
// Why a separate file with no `@/` or `server-only` imports? Like board.ts: the Server Actions
// (validation), the pages (links, labels) and the tests all need the SAME rules, and plain
// TypeScript can be unit-tested with `npm test` (barter.test.ts, which also reads migration 0051
// to check the limits below equal the database's own).
//
// The database is the real gatekeeper (who may search, the opt-in, the grid rounding). This file
// only gives friendly early answers and builds links.
import { DEFAULT_RADIUS, parseRadius } from "./geo.ts";

// ---------- Limits (each equals a number in migration 0051) ----------
export const MAX_WANTS = 10; // add_my_barter_want refuses an 11th
export const MAX_SKILL_LENGTH = 40; // add_my_barter_want's length check
export const MAX_SEARCH_ROWS = 50; // barter_search clamps its page size to 1-50
export const CARDS_PER_SEARCH = 30; // how many people one search shows (the default page size)

// The page address. Static segment under /happy-hour, so it wins over the [category] route.
export const BARTER_HOME = "/happy-hour/barter";

// ---------- Fixed error and notice codes (travel in the URL; never free text) ----------
export const BARTER_ERRORS = {
  zip: "Enter a 5-digit US ZIP code we recognise. Barter / Trade only works in the United States for now.",
  limit: `You can look for up to ${MAX_WANTS} skills at once. Remove one to add another.`,
  invalid: `A skill name is 1 to ${MAX_SKILL_LENGTH} characters.`,
  blocked: "That skill name isn't allowed here. Please use a different word.",
  rate_limited: "Too many requests just now. Please wait a little and try again.",
  not_allowed: "Only people can use Barter / Trade, and you need to switch it on first.",
  failed: "Something went wrong. Please try again.",
} as const;
export type BarterErrorCode = keyof typeof BARTER_ERRORS;

export const BARTER_NOTICES = {
  on: "Barter / Trade is on. You can now be found by people near you, and you can search for them.",
  off: "Barter / Trade is off. You no longer appear in anyone's search, and your saved location was deleted.",
  matched: "It's a match! Their profile link is in your matches below.",
} as const;
export type BarterNotice = keyof typeof BARTER_NOTICES;

// Looks a code up from the URL. `Object.hasOwn` keeps "constructor" or "__proto__" from passing.
export function barterError(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(BARTER_ERRORS, code) ? BARTER_ERRORS[code as BarterErrorCode] : null;
}
export function barterNotice(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(BARTER_NOTICES, code) ? BARTER_NOTICES[code as BarterNotice] : null;
}

// What add_my_barter_want answers (a short code) as one of our error codes; "ok" is no error.
export function wantResultError(result: unknown): BarterErrorCode | null {
  switch (result) {
    case "ok":
      return null;
    case "limit":
      return "limit";
    case "invalid":
      return "invalid";
    case "blocked":
      return "blocked";
    case "denied":
      return "not_allowed";
    default:
      return "failed";
  }
}

// ---------- Skill names ----------
// Cleans one typed skill name the way the database will: trimmed, inner whitespace collapsed,
// 1-40 characters, no control characters. Returns null when it can't be used.
export function parseSkillName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const name = input.replace(/\s+/g, " ").trim();
  if (name.length < 1 || name.length > MAX_SKILL_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}

// The skills filter in the page address is "a,b,c". Returns the valid names only: at most
// MAX_WANTS, no repeats (ignoring case), each cleaned by parseSkillName.
export function parseSkillList(input: unknown): string[] {
  const raw = Array.isArray(input) ? input[0] : input;
  if (typeof raw !== "string") return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const name = parseSkillName(part);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
    if (out.length === MAX_WANTS) break;
  }
  return out;
}

// ---------- Links ----------
export type BarterView = "list" | "swipe";
export function parseView(value: unknown): BarterView {
  return (Array.isArray(value) ? value[0] : value) === "swipe" ? "swipe" : "list";
}

// The dashboard address with a search, a view, and optionally a one-off error or notice.
export function barterHref(opts: {
  radius?: number;
  skills?: string[];
  view?: BarterView;
  error?: BarterErrorCode;
  notice?: BarterNotice;
} = {}): string {
  const q = new URLSearchParams();
  if (opts.radius && parseRadius(opts.radius) !== DEFAULT_RADIUS) q.set("radius", String(parseRadius(opts.radius)));
  if (opts.skills?.length) q.set("skills", opts.skills.join(","));
  if (opts.view === "swipe") q.set("view", "swipe");
  if (opts.error) q.set("error", opts.error);
  if (opts.notice) q.set("notice", opts.notice);
  const s = q.toString();
  return s ? `${BARTER_HOME}?${s}` : BARTER_HOME;
}

// ---------- Rows the database returns ----------
export type BarterPerson = {
  handle: string;
  display_name: string;
  avatar_url: string | null;
  headline: string | null;
  offers: string[]; // their skills that match what was searched for
  band: number; // 1..5, see geo.ts BANDS
};
export type BarterMatch = {
  handle: string;
  display_name: string;
  avatar_url: string | null;
  headline: string | null;
  they_offer: string[]; // their skills you are looking for
  you_offer: string[]; // your skills they are looking for
  matched_at: string;
};

// "Photography, Editing and Copywriting": a plain-words list for a card or a match.
export function joinSkills(skills: string[]): string {
  if (skills.length === 0) return "";
  if (skills.length === 1) return skills[0];
  return `${skills.slice(0, -1).join(", ")} and ${skills[skills.length - 1]}`;
}

// One sentence saying what a match could swap, from both sides. Used on the match card.
export function matchSummary(m: Pick<BarterMatch, "they_offer" | "you_offer">): string {
  const they = m.they_offer.length ? `They can help with ${joinSkills(m.they_offer)}.` : "";
  const you = m.you_offer.length ? `You can help with ${joinSkills(m.you_offer)}.` : "";
  return [they, you].filter(Boolean).join(" ") || "You both said yes. Say hello and see what you could swap.";
}
