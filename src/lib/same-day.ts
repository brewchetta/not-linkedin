// Shared rules for same-day jobs (migration 0058). A company posts a short gig that starts within
// the next 24 hours, at a fixed hourly rate, for N workers, with the skills it needs and a timer
// after which the offer closes. Companies then bid on available workers who have those skills; bids
// are open (a company sees the top bid on a worker, never whose it is). The worker accepts or
// declines. Pay is display only: no money moves through the app.
//
// Why a separate file with no `@/` or `server-only` imports? Like collab.ts and barter.ts: the
// Server Actions (validation), the pages (labels, links, the countdown) and the tests all need the
// SAME rules, and plain TypeScript can be unit-tested with `npm test` (same-day.test.ts, which also
// reads migration 0058 to check that the limits below equal the database's own).
//
// The database is the real gatekeeper (companies post and bid, people answer, the bid floor, the
// timer, the slot count, overlapping shifts). This file gives friendly early answers, fixed
// messages and links.
import { easternLocalToIso, parseSkillList } from "./calendar.ts";
import { cleanLine, cleanParagraphs } from "./clean-text.ts";
import { parseBoardId } from "./board.ts";

// ---------- Limits (each equals a number in migration 0058) ----------
export const MIN_RATE_CENTS = 725; // $7.25/hr, the US federal minimum wage: no bid or rate below it
export const MAX_RATE_CENTS = 50000; // $500/hr: a typo guard, not a judgement
export const MIN_TITLE = 3;
export const MAX_TITLE = 120;
export const MIN_DESCRIPTION = 20; // enough to say what the work is
export const MAX_DESCRIPTION = 2000;
export const MIN_SLOTS = 1;
export const MAX_SLOTS = 20;
export const MAX_SKILLS = 8; // collab_clean_skills refuses a 9th
export const MAX_SHIFT_HOURS = 16;
export const START_WITHIN_HOURS = 24; // "same day": the job starts within the next 24 hours
export const MIN_EXPIRY_MINUTES = 15;
export const MAX_EXPIRY_MINUTES = 720;
export const MAX_PENDING_BIDS = 100; // per job; place_same_day_bid answers 'limit' at this many
export const MAX_CANDIDATE_ROWS = 50; // same_day_candidates clamps its page size to 1-50
export const CANDIDATE_PAGE_SIZE = 30;

// The timer choices on the posting form, in minutes. The database accepts any whole number from 15
// to 720; the form offers these, and the offer never stays open past the start time.
export const EXPIRY_CHOICES = [15, 30, 60, 120, 240, 480, 720] as const;

// ---------- Addresses ----------
export const SAME_DAY_HOME = "/same-day";

// ---------- Fixed error and notice codes (travel in the URL; never free text) ----------
export const SAME_DAY_ERRORS = {
  title: `Give the job a title of ${MIN_TITLE} to ${MAX_TITLE} characters.`,
  description: `Describe the work in ${MIN_DESCRIPTION} to ${MAX_DESCRIPTION.toLocaleString("en-US")} characters.`,
  rate: `Enter an hourly rate in dollars, from $${MIN_RATE_CENTS / 100} to $${MAX_RATE_CENTS / 100}.`,
  slots: `A job takes ${MIN_SLOTS} to ${MAX_SLOTS} workers.`,
  start: `The job must start in the future and within the next ${START_WITHIN_HOURS} hours (Eastern time).`,
  end: `The shift must end after it starts and last at most ${MAX_SHIFT_HOURS} hours.`,
  expiry: "Choose when the offer closes.",
  no_skills: "List at least one skill the job needs.",
  bad_skill: "A skill name is 2 to 40 characters: letters, digits, spaces and . + # / & ( ) ' -",
  too_many_skills: `A job can ask for at most ${MAX_SKILLS} skills.`,
  min_rate: "To be available for same-day work, set the lowest hourly rate you'll take.",
  blocked:
    "That wasn't saved: it contains language that isn't allowed here. Please rewrite it. We keep a record of blocked attempts, and repeated attempts are reported to the site admins.",
  unknown: "That person can't take a bid for this job right now.",
  hired: "That person already accepted this job.",
  declined: "That person declined this job's bid.",
  overlap: "That shift overlaps another same-day job already accepted.",
  too_low: "A bid must be at least the job's posted rate and the worker's minimum rate.",
  not_higher: "A raise must be higher than your current bid.",
  limit: `This job already has ${MAX_PENDING_BIDS} bids waiting. Withdraw some, or wait for answers.`,
  closed: "That job has been closed.",
  full: "That job has all the workers it needs.",
  expired: "That offer has expired.",
  gone: "That job or bid is no longer available.",
  rate_limited: "Too many requests just now. Please wait a little and try again.",
  not_allowed: "Only companies post same-day jobs and bid, and only people answer bids.",
  failed: "Sorry, something went wrong. Please try again.",
} as const;
export type SameDayErrorCode = keyof typeof SAME_DAY_ERRORS;

export const SAME_DAY_NOTICES = {
  posted: "Your same-day job is live. Bid on the available workers below.",
  closed: "The job is closed. Bids that were waiting can no longer be accepted.",
  bid: "Bid sent. The worker sees it in their same-day inbox.",
  raised: "Bid raised.",
  withdrawn: "Bid withdrawn.",
  accepted: "You accepted the job. The company can see you on its list of workers.",
  declined: "Bid declined.",
  available: "You're available for same-day work. Companies looking for your skills can bid on you.",
  unavailable: "You're not available for same-day work. You can still answer bids already waiting.",
} as const;
export type SameDayNotice = keyof typeof SAME_DAY_NOTICES;

// Looks a code up from the URL. `Object.hasOwn` keeps "constructor" or "__proto__" from passing.
export function sameDayError(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(SAME_DAY_ERRORS, code) ? SAME_DAY_ERRORS[code as SameDayErrorCode] : null;
}
export function sameDayNotice(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(SAME_DAY_NOTICES, code) ? SAME_DAY_NOTICES[code as SameDayNotice] : null;
}

// A database error code (see create_same_day_job) as one of ours.
export function sameDayErrorFromDb(dbCode: string | undefined): SameDayErrorCode {
  switch (dbCode) {
    case "42501":
      return "not_allowed";
    case "23514":
      return "start"; // a CHECK; our own checks run first, so this is a backstop (most often the clock moved on)
    case "P0002":
    case "22P02": // an id that isn't a uuid
      return "gone";
    default:
      return "failed";
  }
}

// What place_same_day_bid answers, as a notice (it worked) or an error.
export function bidResult(result: unknown): { notice: SameDayNotice } | { error: SameDayErrorCode } {
  switch (result) {
    case "ok":
      return { notice: "bid" };
    case "raised":
      return { notice: "raised" };
    case "closed":
    case "full":
    case "expired":
    case "unknown":
    case "hired":
    case "declined":
    case "overlap":
    case "too_low":
    case "not_higher":
    case "limit":
      return { error: result };
    case "invalid":
      return { error: "rate" };
    case "denied":
      return { error: "not_allowed" };
    default:
      return { error: "failed" };
  }
}

// What respond_same_day_bid answers.
export function respondResult(result: unknown): { notice: SameDayNotice } | { error: SameDayErrorCode } {
  switch (result) {
    case "accepted":
    case "declined":
      return { notice: result };
    case "closed":
    case "full":
    case "expired":
    case "overlap":
    case "gone":
      return { error: result };
    case "denied":
      return { error: "not_allowed" };
    default:
      return { error: "failed" };
  }
}

// ---------- Money ----------
// "25", "25.5", "$25.50", "1,200" -> cents. Null for anything else (negative, three decimals, words).
// Whole cents only, so no floating-point rounding: the dollars and cents are read as integers.
export function parseDollars(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const m = /^\$?\s*(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{1,2}))?$/.exec(raw.trim());
  if (!m) return null;
  const dollars = Number(m[1].replace(/,/g, ""));
  const cents = m[2] ? Number(m[2].padEnd(2, "0")) : 0;
  return dollars * 100 + cents;
}

// A rate typed into a form, as cents within the allowed range, or null.
export function parseRate(raw: unknown): number | null {
  const cents = parseDollars(raw);
  return cents !== null && cents >= MIN_RATE_CENTS && cents <= MAX_RATE_CENTS ? cents : null;
}

// "$25" or "$25.50".
export function formatMoney(cents: number): string {
  const dollars = Math.floor(cents / 100);
  const rest = cents % 100;
  return `$${dollars.toLocaleString("en-US")}${rest ? `.${String(rest).padStart(2, "0")}` : ""}`;
}
export function formatRate(cents: number): string {
  return `${formatMoney(cents)}/hr`;
}

// The lowest bid a company may place on a worker: the job's posted rate or the worker's own minimum,
// whichever is higher (the same rule as place_same_day_bid).
export function bidFloorCents(jobRateCents: number, workerMinCents: number | null): number {
  return Math.max(jobRateCents, workerMinCents ?? 0);
}

// ---------- Shifts ----------
// Length in hours (e.g. 4.5). 0 for anything unreadable.
export function shiftHours(startsAt: string, endsAt: string): number {
  const ms = Date.parse(endsAt) - Date.parse(startsAt);
  return Number.isFinite(ms) && ms > 0 ? ms / 3_600_000 : 0;
}

// What the shift pays in total at this hourly rate, rounded to the cent.
export function totalPayCents(rateCents: number, startsAt: string, endsAt: string): number {
  return Math.round(rateCents * shiftHours(startsAt, endsAt));
}

// "4 hr", "4.5 hr", "45 min".
export function formatHours(hours: number): string {
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} hr`;
}

// The time left before the offer closes, in words (never colour alone): "Closes in 2 hr 5 min",
// "Closes in 40 sec", or "Offer closed". The countdown shows this; the database enforces it.
export function timeLeft(expiresAt: string, nowMs: number): { closed: boolean; text: string } {
  const left = Date.parse(expiresAt) - nowMs;
  if (!Number.isFinite(left) || left <= 0) return { closed: true, text: "Offer closed" };
  const totalSeconds = Math.ceil(left / 1000);
  if (totalSeconds < 60) return { closed: false, text: `Closes in ${totalSeconds} sec` };
  const totalMinutes = Math.ceil(totalSeconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return { closed: false, text: `Closes in ${minutes} min` };
  return { closed: false, text: `Closes in ${hours} hr${minutes ? ` ${minutes} min` : ""}` };
}

// "15 minutes", "1 hour", "12 hours": the labels for EXPIRY_CHOICES.
export function expiryLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} minutes`;
  const hours = minutes / 60;
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

// ---------- States ----------
// A job's state and a bid's shown state, as computed by the database (see same_day_job_state and
// same_day_bid_state in 0058). Words, so a state is never told by colour alone.
export type JobState = "open" | "full" | "expired" | "closed";
export type BidState = "pending" | "accepted" | "declined" | "withdrawn" | JobState;

const STATE_LABELS: Record<BidState, string> = {
  open: "Open",
  pending: "Waiting for an answer",
  accepted: "Accepted",
  declined: "Declined",
  withdrawn: "Withdrawn",
  full: "Filled",
  expired: "Expired",
  closed: "Closed by the company",
};
export function stateLabel(state: string): string {
  return Object.hasOwn(STATE_LABELS, state) ? STATE_LABELS[state as BidState] : "Unknown";
}

// ---------- Forms ----------
type FormGetter = (name: string) => FormDataEntryValue | null;

export type SameDayJobInput = {
  title: string;
  description: string;
  rateCents: number;
  slots: number;
  startsAt: string; // ISO instant
  endsAt: string;
  expiresMinutes: number;
  skills: string[];
};
export type Parsed<T> = { ok: true; value: T } | { ok: false; error: SameDayErrorCode };

// Checks the posting form in the order a person reads it. Times are typed as Eastern wall-clock time
// (the site's calendar zone, see calendar.ts), like every other time on the site. `nowMs` is passed
// in so the tests can fix the clock.
export function parseSameDayJobForm(get: FormGetter, nowMs: number): Parsed<SameDayJobInput> {
  const title = cleanLine(get("title"));
  const titleLength = Array.from(title).length;
  if (titleLength < MIN_TITLE || titleLength > MAX_TITLE) return { ok: false, error: "title" };

  const description = cleanParagraphs(get("description"));
  const descriptionLength = Array.from(description).length;
  if (descriptionLength < MIN_DESCRIPTION || descriptionLength > MAX_DESCRIPTION) return { ok: false, error: "description" };

  const rateCents = parseRate(get("rate"));
  if (rateCents === null) return { ok: false, error: "rate" };

  const slotsText = String(get("slots") ?? "").trim();
  const slots = /^\d{1,2}$/.test(slotsText) ? Number(slotsText) : NaN;
  if (!(slots >= MIN_SLOTS && slots <= MAX_SLOTS)) return { ok: false, error: "slots" };

  const startsAt = easternLocalToIso(get("starts_at"));
  if (!startsAt) return { ok: false, error: "start" };
  const start = Date.parse(startsAt);
  if (start <= nowMs || start > nowMs + START_WITHIN_HOURS * 3_600_000) return { ok: false, error: "start" };

  const endsAt = easternLocalToIso(get("ends_at"));
  if (!endsAt) return { ok: false, error: "end" };
  const end = Date.parse(endsAt);
  if (end <= start || end > start + MAX_SHIFT_HOURS * 3_600_000) return { ok: false, error: "end" };

  const expiresMinutes = Number(get("expires_minutes"));
  if (!(EXPIRY_CHOICES as readonly number[]).includes(expiresMinutes)) return { ok: false, error: "expiry" };

  const skills = parseSkillList(typeof get("skills") === "string" ? (get("skills") as string) : "");
  if (!skills.ok) return { ok: false, error: skills.error };
  if (skills.value.length === 0) return { ok: false, error: "no_skills" };

  return { ok: true, value: { title, description, rateCents, slots, startsAt, endsAt, expiresMinutes, skills: skills.value } };
}

// The worker's settings form: the "available" checkbox and the minimum rate. The rate may be left
// blank only while not available.
export function parseSettingsForm(get: FormGetter): Parsed<{ available: boolean; minRateCents: number | null }> {
  const available = get("available") === "on";
  const rawRate = String(get("min_rate") ?? "").trim();
  if (rawRate === "") return available ? { ok: false, error: "min_rate" } : { ok: true, value: { available, minRateCents: null } };
  const minRateCents = parseRate(rawRate);
  if (minRateCents === null) return { ok: false, error: "rate" };
  return { ok: true, value: { available, minRateCents } };
}

// A handle from a hidden form field, checked against the CHECK on accounts.handle (0001).
export function parseHandle(raw: unknown): string | null {
  return typeof raw === "string" && /^[a-z0-9][a-z0-9-]{1,38}$/.test(raw) ? raw : null;
}

// A job or bid id from the address or a form, as a lower-case uuid, or null.
export const parseSameDayId = parseBoardId;

// ---------- Links ----------
// `scout` says "list the available workers on this page load". The list takes a budget, so it runs
// only when the company pressed "Find workers" (or came back from a bid), never on every visit.
type PageOpts = { error?: SameDayErrorCode; notice?: SameDayNotice; scout?: boolean; hash?: string };

function withQuery(path: string, opts: PageOpts): string {
  const q = new URLSearchParams();
  if (opts.scout) q.set("scout", "1");
  if (opts.error) q.set("error", opts.error);
  if (opts.notice) q.set("notice", opts.notice);
  const s = q.toString();
  return `${path}${s ? `?${s}` : ""}${opts.hash ? `#${opts.hash}` : ""}`;
}
export function sameDayHref(opts: PageOpts = {}): string {
  return withQuery(SAME_DAY_HOME, opts);
}
export function sameDayJobHref(id: string, opts: PageOpts = {}): string {
  return withQuery(`${SAME_DAY_HOME}/${id}`, opts);
}

// ---------- Rows the database returns ----------
export type MyJobRow = {
  id: string;
  title: string;
  rate_cents: number;
  slots: number;
  filled: number;
  starts_at: string;
  ends_at: string;
  expires_at: string;
  state: JobState;
  pending_bids: number;
  skills: string[];
};
export type JobDetail = Omit<MyJobRow, "pending_bids"> & { description: string };
export type JobWorker = { handle: string; display_name: string; avatar_url: string | null; rate_cents: number; accepted_at: string };
export type Candidate = {
  handle: string;
  display_name: string;
  avatar_url: string | null;
  headline: string | null;
  skills: string[];
  min_rate_cents: number;
  top_bid_cents: number | null; // the highest pending bid on them from ANY company; never whose
  my_bid_id: string | null;
  my_bid_cents: number | null;
  my_bid_state: BidState | null;
};
export type InboxBid = {
  bid_id: string;
  company_handle: string;
  company_name: string;
  title: string;
  description: string;
  skills: string[];
  rate_cents: number;
  starts_at: string;
  ends_at: string;
  expires_at: string;
  state: BidState;
  clashes: boolean;
  updated_at: string;
};
