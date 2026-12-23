// The rules for the "Post a same-day job" form (migration 0058), in a file the BROWSER can load.
//
// Why a separate file from same-day.ts? The posting form now checks itself before it is sent
// (SameDayJobForm.tsx, a client component), and it must use exactly the SAME rules as the Server
// Action, or the page would wave through what the server then refuses (or the other way round). But
// same-day.ts also turns ZIP codes into map points with the bundled ZIP table (src/lib/zip-data.ts,
// about 650 KB), which must never be sent to a browser. So the shared rules live here, with only light
// imports, and same-day.ts re-exports them (`export * from "./same-day-rules.ts"`), so every existing
// import keeps working. The server adds the one check a browser can't do: whether a ZIP is real.
//
// The checks in the browser are a convenience, never the protection: anyone can skip them, so the
// Server Action and the database check everything again.
//
// No `@/` or `server-only` imports, so `npm test` can load it (same-day-rules.test.ts).
import { CALENDAR_TIME_ZONE, easternLocalToIso, parseSkillList } from "./calendar.ts";
import { cleanLine, cleanParagraphs } from "./clean-text.ts";
import { RADIUS_OPTIONS } from "./geo.ts";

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

const HOUR_MS = 3_600_000;

// ---------- Fixed error codes (travel in the URL; never free text) ----------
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
  work_mode: "Say whether the work is remote or on site.",
  site_zip: "Enter the 5-digit US ZIP code where the work is. On-site jobs only work in the United States for now.",
  radius: `Choose how far away a worker may be: ${RADIUS_OPTIONS.join(", ")} miles.`,
  zip: "Enter a 5-digit US ZIP code we recognise, or leave it blank to keep the one you saved.",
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

// ---------- Default shift times ----------
// "YYYY-MM-DDThh:mm" as an <input type="datetime-local"> shows it, for an instant in Eastern time (the
// site's calendar zone, which the posting form says its times are in).
export function easternLocal(ms: number): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: CALENDAR_TIME_ZONE,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

// What the posting form starts with (owner, Dec 2026): the TOP OF THE NEXT HOUR, ending an hour later.
// "Next" is strict: at exactly 2:00 the default is 3:00, because a job can't start "now". Eastern time
// is a whole number of hours from UTC all year, so the top of a UTC hour is the top of an Eastern hour.
export function defaultShiftTimes(nowMs: number): { start: string; end: string } {
  const start = (Math.floor(nowMs / HOUR_MS) + 1) * HOUR_MS;
  return { start: easternLocal(start), end: easternLocal(start + HOUR_MS) };
}

// When the company changes the start and hasn't touched the end, the end follows: an hour after the
// new start. Null when the start can't be read (then the end is left alone).
export function endAnHourAfter(startLocal: string): string | null {
  const iso = easternLocalToIso(startLocal);
  return iso ? easternLocal(Date.parse(iso) + HOUR_MS) : null;
}

// ---------- Checking the form, field by field ----------
type FormGetter = (name: string) => FormDataEntryValue | null;

// The form fields, by their `name`, in the order they appear on the page. The browser marks each one
// that has a problem and moves focus to the first.
export const JOB_FORM_FIELDS = [
  "title",
  "skills",
  "description",
  "rate",
  "slots",
  "expires_minutes",
  "starts_at",
  "ends_at",
  "work_mode",
  "site_zip",
  "radius_mi",
] as const;
export type JobFormField = (typeof JOB_FORM_FIELDS)[number];

// "25301" or "25301-1234" -> "25301", else null. The same shape as parseZip in zip-lookup.ts (a test
// checks they agree), written out here because that file carries the whole ZIP table with it.
export function zipShape(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const m = /^(\d{5})(?:-\d{4})?$/.exec(raw.trim());
  return m ? m[1] : null;
}

export type JobFormValues = {
  title: string;
  description: string;
  rateCents: number;
  slots: number;
  startsAt: string; // ISO instant
  endsAt: string;
  expiresMinutes: number;
  skills: string[];
  workMode: "remote" | "onsite";
  // On-site only: the ZIP as typed (its SHAPE is checked here; the server checks it's a real ZIP) and the radius.
  site: { zip: string; radiusMi: number } | null;
};

// Every problem on the form at once, keyed by field. Each field is checked on its own, so the page can
// mark all of them, not just the first. The end time is only compared with the start when the start
// itself is fine (an end can't be "after" an unreadable start). `nowMs` is passed in for the tests.
export function jobFormProblems(get: FormGetter, nowMs: number): Partial<Record<JobFormField, SameDayErrorCode>> {
  return checkFields(get, nowMs).problems;
}

// The first problem in the SERVER's order (title, description, rate, headcount, start, end, timer,
// skills, place), or the cleaned values. parseSameDayJobForm (same-day.ts) is this plus the ZIP lookup,
// so the error code the server sends back is the same one the browser would have shown.
export function checkJobForm(
  get: FormGetter,
  nowMs: number,
): { ok: true; value: JobFormValues } | { ok: false; error: SameDayErrorCode; field: JobFormField } {
  const { problems, values } = checkFields(get, nowMs);
  const serverOrder: JobFormField[] = ["title", "description", "rate", "slots", "starts_at", "ends_at", "expires_minutes", "skills", "work_mode", "site_zip", "radius_mi"];
  for (const field of serverOrder) {
    const error = problems[field];
    if (error) return { ok: false, error, field };
  }
  return { ok: true, value: values as JobFormValues };
}

function checkFields(get: FormGetter, nowMs: number): { problems: Partial<Record<JobFormField, SameDayErrorCode>>; values: Partial<JobFormValues> } {
  const problems: Partial<Record<JobFormField, SameDayErrorCode>> = {};
  const values: Partial<JobFormValues> = {};

  const title = cleanLine(get("title"));
  const titleLength = Array.from(title).length;
  if (titleLength < MIN_TITLE || titleLength > MAX_TITLE) problems.title = "title";
  else values.title = title;

  const description = cleanParagraphs(get("description"));
  const descriptionLength = Array.from(description).length;
  if (descriptionLength < MIN_DESCRIPTION || descriptionLength > MAX_DESCRIPTION) problems.description = "description";
  else values.description = description;

  const rateCents = parseRate(get("rate"));
  if (rateCents === null) problems.rate = "rate";
  else values.rateCents = rateCents;

  const slotsText = String(get("slots") ?? "").trim();
  const slots = /^\d{1,2}$/.test(slotsText) ? Number(slotsText) : NaN;
  if (!(slots >= MIN_SLOTS && slots <= MAX_SLOTS)) problems.slots = "slots";
  else values.slots = slots;

  const startsAt = easternLocalToIso(get("starts_at"));
  const start = startsAt ? Date.parse(startsAt) : NaN;
  const startOk = startsAt !== null && start > nowMs && start <= nowMs + START_WITHIN_HOURS * HOUR_MS;
  if (!startOk) problems.starts_at = "start";
  else values.startsAt = startsAt;

  const endsAt = easternLocalToIso(get("ends_at"));
  if (!endsAt) problems.ends_at = "end";
  else if (startOk) {
    const end = Date.parse(endsAt);
    if (end <= start || end > start + MAX_SHIFT_HOURS * HOUR_MS) problems.ends_at = "end";
    else values.endsAt = endsAt;
  }

  const expiresMinutes = Number(get("expires_minutes"));
  if (!(EXPIRY_CHOICES as readonly number[]).includes(expiresMinutes)) problems.expires_minutes = "expiry";
  else values.expiresMinutes = expiresMinutes;

  const rawSkills = get("skills");
  const skills = parseSkillList(typeof rawSkills === "string" ? rawSkills : "");
  if (!skills.ok) problems.skills = skills.error;
  else if (skills.value.length === 0) problems.skills = "no_skills";
  else values.skills = skills.value;

  // Where: exactly "remote" or "onsite". On site needs a ZIP of the right shape and one of the five
  // radii; a radius outside them is refused rather than snapped, so the company gets what it chose.
  const workMode = get("work_mode");
  if (workMode !== "remote" && workMode !== "onsite") problems.work_mode = "work_mode";
  else {
    values.workMode = workMode;
    values.site = null;
    if (workMode === "onsite") {
      const zip = zipShape(get("site_zip"));
      const radiusMi = Number(get("radius_mi"));
      if (!zip) problems.site_zip = "site_zip";
      if (!(RADIUS_OPTIONS as readonly number[]).includes(radiusMi)) problems.radius_mi = "radius";
      if (zip && !problems.radius_mi) values.site = { zip, radiusMi };
    }
  }
  return { problems, values };
}
