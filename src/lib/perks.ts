// Rules for company benefits and perks (the `company_perks` table, migration 0041), in one place so the Server
// Actions, the public profile, the edit form and the tests agree. No framework imports: Node's test runner can
// load it (perks.test.ts).
import { cleanLine } from "./clean-text.ts";

// ---------- The limits (migration 0041 repeats every one; a drift test reads that file) ----------
export const MAX_PERK_DETAIL_LENGTH = 200;
export const MAX_PERKS_PER_COMPANY = 30;

// ---------- The fixed category list, in the order they are shown ----------
// `slug` is what the database stores; `label` is what people read. Order matters: the profile lists perks
// in this order (money and health first, the catch-all last).
export const PERK_CATEGORIES = [
  { slug: "health_insurance", label: "Health insurance" },
  { slug: "dental_vision", label: "Dental and vision" },
  { slug: "retirement_match", label: "Retirement plan / 401(k) match" },
  { slug: "equity", label: "Equity or stock options" },
  { slug: "bonus", label: "Bonus or profit sharing" },
  { slug: "paid_time_off", label: "Paid time off" },
  { slug: "parental_leave", label: "Parental leave" },
  { slug: "remote_work", label: "Remote work" },
  { slug: "flexible_hours", label: "Flexible hours" },
  { slug: "learning_budget", label: "Learning and training budget" },
  { slug: "tuition", label: "Tuition reimbursement" },
  { slug: "wellness", label: "Wellness or gym" },
  { slug: "mental_health", label: "Mental health support" },
  { slug: "childcare", label: "Childcare support" },
  { slug: "home_office", label: "Home-office stipend" },
  { slug: "commuter", label: "Commuter benefits" },
  { slug: "relocation", label: "Relocation help" },
  { slug: "free_meals", label: "Free meals or snacks" },
  { slug: "other", label: "Other" },
] as const;

export type PerkCategory = (typeof PERK_CATEGORIES)[number]["slug"];

// Only "other" may be listed more than once (and must have a detail).
export const REPEATABLE_CATEGORY: PerkCategory = "other";

// Turns what arrives from a form into a known category, or null. `Object.hasOwn`-style lookup over an array,
// never `obj[userText]`: a made-up value such as "constructor" must not count as a category.
export function perkCategory(value: unknown): PerkCategory | null {
  if (typeof value !== "string") return null;
  const found = PERK_CATEGORIES.find((c) => c.slug === value);
  return found ? found.slug : null;
}

export function perkLabel(slug: string): string {
  return PERK_CATEGORIES.find((c) => c.slug === slug)?.label ?? slug;
}

// ---------- One perk from untrusted input ----------

export type PerkInput = { category: PerkCategory; detail: string | null };

// Fixed error codes (the page turns a code into a sentence with `perkErrorMessage`, so free text from the
// URL is never shown). Same pattern as education.ts.
export const PERK_ERRORS: Record<string, string> = Object.assign(Object.create(null), {
  category_invalid: "Please choose a benefit from the list.",
  detail_long: `The detail can be at most ${MAX_PERK_DETAIL_LENGTH} characters.`,
  other_needs_detail: "Please describe the perk when you choose “Other”.",
  already_listed: "That benefit is already on your list.",
  too_many: `You can list at most ${MAX_PERKS_PER_COMPANY} perks.`,
  rate_limited: "You're changing your perks very quickly. Please wait a little and try again.",
  save_failed: "Sorry, we couldn't save that. Please try again.",
});

export type PerkErrorCode = "category_invalid" | "detail_long" | "other_needs_detail";

export function perkErrorMessage(code: string | undefined): string | undefined {
  return code !== undefined && Object.hasOwn(PERK_ERRORS, code) ? PERK_ERRORS[code] : undefined;
}

export type PerkResult = { ok: true; value: PerkInput } | { ok: false; error: PerkErrorCode };

// Checks one perk. The detail is cleaned to a single line (control and direction-override characters removed,
// spaces collapsed); a blank detail becomes null; an over-long one is REFUSED, not cut (the company typed it, so
// it should see the problem). The FIRST problem found is returned.
export function parsePerk(raw: { category?: unknown; detail?: unknown }): PerkResult {
  const category = perkCategory(raw.category);
  if (!category) return { ok: false, error: "category_invalid" };
  const detail = cleanLine(raw.detail);
  if ([...detail].length > MAX_PERK_DETAIL_LENGTH) return { ok: false, error: "detail_long" };
  if (category === REPEATABLE_CATEGORY && detail === "") return { ok: false, error: "other_needs_detail" };
  return { ok: true, value: { category, detail: detail === "" ? null : detail } };
}

export function parsePerkForm(formData: FormData): PerkResult {
  return parsePerk({ category: formData.get("category"), detail: formData.get("detail") });
}

// Maps a database error code from an insert to one of our fixed codes.
//   23505 unique violation (that category is already listed)   -> already_listed
//   54000 the 30-perk cap trigger                              -> too_many
//   23514 a CHECK refused it (should be caught above already)  -> the matching parse code is not known here
//                                                                 so it is a plain save_failed
//   anything else                                              -> save_failed
export function perkErrorFromDb(code: string | undefined): keyof typeof PERK_ERRORS {
  if (code === "23505") return "already_listed";
  if (code === "54000") return "too_many";
  return "save_failed";
}

// ---------- Showing them ----------

export type PerkRow = { id: string; category: string; detail: string | null; created_at?: string };

// Orders perks for display: by the fixed category order, and inside "other" by when they were added.
// Unknown categories (a future list change) sort last. Never changes its input.
export function sortPerks<T extends { category: string; created_at?: string }>(perks: T[]): T[] {
  const rank = (c: string) => {
    const i = PERK_CATEGORIES.findIndex((x) => x.slug === c);
    return i === -1 ? PERK_CATEGORIES.length : i;
  };
  return perks
    .map((p, index) => ({ p, index }))
    .sort((a, b) => {
      const byCategory = rank(a.p.category) - rank(b.p.category);
      if (byCategory !== 0) return byCategory;
      const ta = Date.parse(a.p.created_at ?? "");
      const tb = Date.parse(b.p.created_at ?? "");
      if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return ta - tb;
      return a.index - b.index;
    })
    .map((x) => x.p);
}

// The categories still available in the "add" form: every category not listed yet, plus "other" always.
export function availableCategories(listed: string[]): typeof PERK_CATEGORIES[number][] {
  const taken = new Set(listed);
  return PERK_CATEGORIES.filter((c) => c.slug === REPEATABLE_CATEGORY || !taken.has(c.slug));
}
