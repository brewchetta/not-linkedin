// The rules of the polite re-scrape (scripts/rescrape-stock.ts): which tickers, in what order, how
// long to wait between requests, and when to stop. Pure functions (no network, no clock, no
// randomness of their own: the random source is passed in), so Node can test every rule.
//
// THE GOAL
//   Refresh the stored CNBC data for every company with a ticker WITHOUT hammering CNBC. That means:
//     - one request at a time, never in parallel;
//     - a random pause of tens of seconds between requests (a steady beat of equal gaps looks like a
//       machine; a human-paced, uneven one is also just kinder to the server);
//     - a shuffled order, so a run that stops half-way doesn't always leave the same companies stale;
//     - STOP at the first sign that CNBC is unhappy (HTTP 403, 429 or 503, or three failures in a row)
//       instead of pushing on. Backing off is the point: we never try to get round a block.
//   The script also keeps our honest User-Agent (src/lib/cnbc.ts) and the database's once-a-day claim
//   (`claim_stock_scrape`), so no ticker is requested twice within 24 hours.
import { normalizeTicker } from "./cnbc.ts";

// ---------- Pacing ----------

// The default gap between two requests: uniformly random between these (so 40 s on average).
export const DEFAULT_MIN_DELAY_SECONDS = 25;
export const DEFAULT_MAX_DELAY_SECONDS = 55;
// The script refuses to be set to anything faster or slower than this, whatever the flags say.
export const FASTEST_ALLOWED_DELAY_SECONDS = 10;
export const SLOWEST_ALLOWED_DELAY_SECONDS = 600;

// A source of random numbers: a function giving 0 <= n < 1 (Math.random in the script, a fixed
// sequence in tests).
export type Rng = () => number;

export type DelayRange = { minSeconds: number; maxSeconds: number };

// Checks a requested delay range. Returns the range, or a message saying what is wrong.
export function parseDelayRange(min: number, max: number): { ok: true; range: DelayRange } | { ok: false; error: string } {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { ok: false, error: "the delays must be numbers" };
  if (min < FASTEST_ALLOWED_DELAY_SECONDS) {
    return { ok: false, error: `the shortest delay can't be under ${FASTEST_ALLOWED_DELAY_SECONDS} seconds` };
  }
  if (max < min) return { ok: false, error: "the longest delay can't be shorter than the shortest" };
  if (max > SLOWEST_ALLOWED_DELAY_SECONDS) {
    return { ok: false, error: `the longest delay can't be over ${SLOWEST_ALLOWED_DELAY_SECONDS} seconds` };
  }
  return { ok: true, range: { minSeconds: min, maxSeconds: max } };
}

// One random pause, in milliseconds, anywhere from min to max seconds.
export function delayMs(rng: Rng, range: DelayRange): number {
  return Math.round((range.minSeconds + rng() * (range.maxSeconds - range.minSeconds)) * 1000);
}

// How long a run of `requests` real requests takes on average: there is a pause between requests,
// not before the first one or after the last, so `requests - 1` pauses of the average length.
export function estimateSeconds(requests: number, range: DelayRange): number {
  if (requests <= 1) return 0;
  return (requests - 1) * ((range.minSeconds + range.maxSeconds) / 2);
}

// ---------- Which tickers, in what order ----------

// The tickers to refresh: every value cleaned the way the app cleans it (upper-case, valid shape),
// invalid or empty ones dropped, each ticker once (two companies may share a ticker and one request
// serves both), keeping the first-seen order.
export function uniqueTickers(raw: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  for (const value of raw) {
    const ticker = value ? normalizeTicker(value) : null;
    if (ticker) seen.add(ticker);
  }
  return [...seen];
}

// A fair shuffle (Fisher-Yates): returns a new array, the input is untouched.
export function shuffle<T>(items: readonly T[], rng: Rng): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1)); // 0..i
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ---------- When to stop ----------

// What happened to one ticker.
export type Outcome =
  | { kind: "ok" }
  | { kind: "skipped" } //          scraped within the last 24 hours, so no request was made
  | { kind: "unknown_ticker" } //   CNBC doesn't know it: a typo in OUR data, not a sign of trouble
  | { kind: "failed"; error: string };

// This many requests failing one after another means something is wrong; stop.
export const MAX_CONSECUTIVE_FAILURES = 3;

// "CNBC responded 403" / 429 / 503 are the answers a server gives when it is refusing us or asking
// us to slow down. One is enough to stop.
export function isBlockSignal(error: string): boolean {
  return /^CNBC responded (403|429|503)$/.test(error);
}

// Looks at everything that has happened so far and says why the run must stop, or null to carry on.
export function stopReason(outcomes: readonly Outcome[]): string | null {
  const last = outcomes[outcomes.length - 1];
  if (last?.kind === "failed" && isBlockSignal(last.error)) {
    return `${last.error}: CNBC looks to be refusing or rate-limiting us, so we stop here and do not retry`;
  }
  // Count the failures at the end of the list, ignoring tickers we never asked CNBC about (skipped)
  // and ones CNBC simply doesn't know. A success breaks the streak.
  let streak = 0;
  for (let i = outcomes.length - 1; i >= 0; i--) {
    const o = outcomes[i];
    if (o.kind === "skipped" || o.kind === "unknown_ticker") continue;
    if (o.kind === "failed") streak++;
    else break;
  }
  if (streak >= MAX_CONSECUTIVE_FAILURES) return `${streak} requests failed in a row, so we stop here`;
  return null;
}
