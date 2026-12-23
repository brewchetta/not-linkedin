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
import { parseBoardId } from "./board.ts";
// Location works like Barter / Trade (0051): a typed US ZIP becomes a point from a table bundled
// with the app (no outside geocoder), the database rounds it to a 5 km grid, and companies only ever
// see a distance band. The radius choices and bands are Barter's, so the site has one set.
import { bandLabel } from "./geo.ts";
import { lookupZip } from "./zip-lookup.ts";
// The posting form's rules (limits, error messages, money, default times, field checks) live in a
// file the BROWSER can load without the ZIP table; everything in it is re-exported from here.
import { SAME_DAY_ERRORS, checkJobForm, parseRate, type SameDayErrorCode } from "./same-day-rules.ts";
export * from "./same-day-rules.ts";

// ---------- Addresses ----------
export const SAME_DAY_HOME = "/same-day";

// ---------- Fixed notice codes (travel in the URL; never free text) ----------
// The error codes (SAME_DAY_ERRORS) are in same-day-rules.ts, because the posting form shows them too.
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
  travel_on: "Travel estimates are on. Press \"Estimate travel time\" on an on-site job to get one.",
  travel_off: "Travel estimates are off. Nothing is sent to Mapbox.",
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
// (parseDollars and parseRate are in same-day-rules.ts: the posting form checks rates in the browser.)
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

// ---------- Where the work is ----------
// 'remote': anyone with the skills. 'onsite': a job-site ZIP and a radius (same_day_jobs in 0058).
export const WORK_MODES = ["remote", "onsite"] as const;
export type WorkMode = (typeof WORK_MODES)[number];

// "Remote" or "On site, ZIP 25301 (workers within 10 mi)". Unknown values from the network read as
// on-site without a ZIP rather than throwing.
export function placeLabel(job: { work_mode: string; site_zip: string | null; radius_mi: number | null }): string {
  if (job.work_mode === "remote") return "Remote";
  const zip = job.site_zip ? `, ZIP ${job.site_zip}` : "";
  const radius = job.radius_mi ? ` (workers within ${job.radius_mi} mi)` : "";
  return `On site${zip}${radius}`;
}

// Where to put an on-site job on a map: the centre of its ZIP, from the table bundled with the app.
// Null for a remote job, or a ZIP we don't know (then the page shows the ZIP in words only). The
// pages call this on the SERVER and pass two numbers to the map, so the ZIP table never ships to the
// browser. It is no more precise than the ZIP the viewer already sees.
export function sitePoint(job: { work_mode: string; site_zip: string | null }): { lat: number; lng: number } | null {
  return job.work_mode === "onsite" ? lookupZip(job.site_zip) : null;
}

// How far an on-site job is, as the band label ("5 to 10 mi"), or null when there's nothing to say
// (remote, or the database gave no band). Never an exact distance: the database only sends a band.
export function distanceLabel(band: number | null): string | null {
  return typeof band === "number" && band >= 1 ? bandLabel(band) : null;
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
  workMode: WorkMode;
  // Only for on-site jobs: the site's ZIP (shown to workers), its point (rounded to the grid by the
  // database) and how far away a worker may be.
  site: { zip: string; lat: number; lng: number; radiusMi: number } | null;
};
export type Parsed<T> = { ok: true; value: T } | { ok: false; error: SameDayErrorCode };

// The server's check of the posting form: the SAME field checks the browser runs (checkJobForm, in
// same-day-rules.ts), so the two can never disagree, plus the one thing a browser can't check without
// the ZIP table: that an on-site ZIP is a real one, turned here into its point. Times are typed as
// Eastern wall-clock time (the site's calendar zone). `nowMs` is passed in so the tests can fix the clock.
export function parseSameDayJobForm(get: FormGetter, nowMs: number): Parsed<SameDayJobInput> {
  const checked = checkJobForm(get, nowMs);
  if (!checked.ok) return { ok: false, error: checked.error };
  const { site, ...rest } = checked.value;
  if (!site) return { ok: true, value: { ...rest, site: null } };
  const point = lookupZip(site.zip);
  if (!point) return { ok: false, error: "site_zip" };
  return { ok: true, value: { ...rest, site: { zip: site.zip, lat: point.lat, lng: point.lng, radiusMi: site.radiusMi } } };
}

export type SettingsInput = {
  available: boolean;
  minRateCents: number | null;
  // A new location from a typed ZIP, or null to keep the saved one (the box was left blank).
  point: { lat: number; lng: number } | null;
  clearLocation: boolean;
};

// The worker's settings form: the "available" checkbox, the minimum rate, an optional ZIP and a
// "remove my location" checkbox. The rate may be left blank only while not available. A typed ZIP
// must be one we know; a blank one keeps whatever is saved.
export function parseSettingsForm(get: FormGetter): Parsed<SettingsInput> {
  const available = get("available") === "on";
  const rawRate = String(get("min_rate") ?? "").trim();
  let minRateCents: number | null = null;
  if (rawRate === "") {
    if (available) return { ok: false, error: "min_rate" };
  } else {
    minRateCents = parseRate(rawRate);
    if (minRateCents === null) return { ok: false, error: "rate" };
  }
  const clearLocation = get("clear_location") === "on";
  const rawZip = String(get("zip") ?? "").trim();
  let point: SettingsInput["point"] = null;
  // Removing the location wins over a ZIP typed in the same save (the database does the same).
  if (rawZip !== "" && !clearLocation) {
    point = lookupZip(rawZip);
    if (!point) return { ok: false, error: "zip" };
  }
  return { ok: true, value: { available, minRateCents, point, clearLocation } };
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
  work_mode: WorkMode;
  site_zip: string | null;
  radius_mi: number | null;
};
export type JobDetail = Omit<MyJobRow, "pending_bids"> & { description: string };
export type JobWorker = { handle: string; display_name: string; avatar_url: string | null; rate_cents: number; accepted_at: string };
export type Candidate = {
  handle: string;
  display_name: string;
  avatar_url: string | null;
  headline: string | null;
  skills: string[];
  band: number | null; // how far away, as a band 1..5 (on-site jobs); null for remote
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
  work_mode: WorkMode;
  site_zip: string | null;
  band: number | null; // how far the site is from my saved location (on-site only)
};
