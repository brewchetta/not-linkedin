// Pure helpers that turn raw GDELT news data into a small, honest summary.
//
// Why a separate file from src/lib/gdelt.ts? gdelt.ts talks to the network and
// our database (and is marked "server-only"). This file does neither: it only
// takes plain data in and returns plain data out. That makes it:
//   - easy to unit test (see news-tone.test.ts: no network, no database), and
//   - easy to read: all the "what does this number MEAN?" decisions live here,
//     as named constants at the top that you can tune.
//
// A word on what "tone" is. GDELT scores the language of every news article it
// reads, from negative (about -10: "crisis, lawsuit, layoffs") to positive
// (about +10: "record growth, award, expansion"). Typical coverage of a big
// company sits between -3 and +3. It is a blunt measure of *wording*, not a
// verdict on how the company is really doing, so the UI labels it "tone of news
// coverage" and never calls it a score of the company itself.

// ---------- Tunable numbers (change these, not the code below) ----------

// A company needs coverage on at least this many different days (out of ~180)
// before we show a tone at all. Below it, one or two odd articles would swing
// the average, so we say "not enough coverage" instead of a misleading number.
export const MIN_DAYS_COVERED = 15;

// "Recent" = the last 60 days. We compare it with everything before it to see
// whether coverage is getting better or worse.
export const RECENT_DAYS = 60;

// To call a trend we need at least this many covered days on EACH side.
export const MIN_TREND_DAYS = 5;

// The recent average must differ from the earlier one by more than this many
// tone points before we call it "improving" or "declining". Smaller changes
// are noise, so they are reported as "steady".
export const TREND_THRESHOLD = 0.5;

// An average at or above this reads as positive, at or below the negative
// version as negative, and anything between as mixed.
export const LABEL_THRESHOLD = 1;

// How many headlines we keep, and which URL schemes we allow in links.
export const MAX_ARTICLES = 8;

// ---------- Types ----------

// One day's average tone, as GDELT's TimelineTone mode returns it.
export type TonePoint = { date: string; value: number };

export type ToneLabel = "positive" | "mixed" | "negative";
export type Trend = "improving" | "declining" | "steady";

export type ToneSummary = {
  // Mean of the daily tone values over the whole window (about 6 months).
  avgTone: number;
  // Same, for the last RECENT_DAYS days and for the days before that.
  // null when there are too few covered days on that side to say anything.
  recentTone: number | null;
  earlierTone: number | null;
  trend: Trend | null;
  label: ToneLabel;
  // On how many days GDELT saw at least one matching article. Doubles as our
  // "how much coverage is there?" measure (it is not an article count).
  daysCovered: number;
};

export type NewsArticle = {
  title: string;
  url: string;
  // The site it came from, e.g. "reuters.com".
  domain: string;
  // ISO date like "2026-12-01", or null if GDELT's date couldn't be read.
  date: string | null;
};

// ---------- Reading GDELT's JSON ----------

// GDELT writes dates as "20261203T000000Z" (no dashes or colons). Turn that
// into milliseconds since 1970, or null if it doesn't look like that.
export function parseGdeltDate(s: unknown): number | null {
  if (typeof s !== "string") return null;
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(s);
  if (!m) return null;
  const [, y, mo, d, h, mi, sec] = m.map(Number);
  const ms = Date.UTC(y, mo - 1, d, h, mi, sec);
  return Number.isNaN(ms) ? null : ms;
}

// Pulls the daily tone points out of a TimelineTone response, which looks like
//   { "timeline": [ { "series": "Average Tone", "data": [ {"date": "...", "value": 0.35}, ... ] } ] }
// The response comes from a third party, so we never assume the shape: anything
// unexpected is skipped rather than allowed to crash the page.
export function parseTimeline(json: unknown): TonePoint[] {
  const data = (json as { timeline?: { data?: unknown }[] } | null)?.timeline?.[0]?.data;
  if (!Array.isArray(data)) return [];
  const points: TonePoint[] = [];
  for (const p of data) {
    const { date, value } = (p ?? {}) as { date?: unknown; value?: unknown };
    // Keep only points with a readable date and a real, finite number.
    if (typeof date === "string" && parseGdeltDate(date) !== null && typeof value === "number" && Number.isFinite(value)) {
      points.push({ date, value });
    }
  }
  return points;
}

// Pulls headlines out of an ArtList response:
//   { "articles": [ { "url", "title", "seendate", "domain", ... }, ... ] }
// Extra care here because these titles and links are shown to our users:
//   - only http(s) links are kept (a "javascript:" link would be an XSS hole),
//   - empty titles are dropped, and
//   - repeats are removed (the same wire story is often syndicated many times).
export function parseArticles(json: unknown): NewsArticle[] {
  const list = (json as { articles?: unknown } | null)?.articles;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: NewsArticle[] = [];
  for (const a of list) {
    const { url, title, domain, seendate } = (a ?? {}) as Record<string, unknown>;
    if (typeof url !== "string" || typeof title !== "string") continue;
    if (!/^https?:\/\//i.test(url)) continue;
    const cleanTitle = title.replace(/\s+/g, " ").trim();
    if (!cleanTitle) continue;
    const dedupeKey = cleanTitle.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const ms = parseGdeltDate(seendate);
    out.push({
      title: cleanTitle,
      url,
      domain: typeof domain === "string" ? domain : "",
      date: ms === null ? null : new Date(ms).toISOString().slice(0, 10),
    });
    if (out.length >= MAX_ARTICLES) break;
  }
  return out;
}

// ---------- Summarising ----------

function mean(values: number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

// Turns the daily points into one ToneSummary. `now` is a parameter (instead of
// calling Date.now() inside) so tests can pin "today" and get repeatable results.
// Returns null when there are no points at all.
export function summarizeTone(points: TonePoint[], now: number = Date.now()): ToneSummary | null {
  if (points.length === 0) return null;

  // Split into "recent" and "earlier" by date.
  const cutoff = now - RECENT_DAYS * 24 * 60 * 60 * 1000;
  const recent: number[] = [];
  const earlier: number[] = [];
  for (const p of points) {
    // parseTimeline already checked the date, so the `?? 0` is only for the type checker.
    const ms = parseGdeltDate(p.date) ?? 0;
    (ms >= cutoff ? recent : earlier).push(p.value);
  }

  // Each covered day counts once, whether it had 1 article or 500. Simple and
  // explainable, at the cost of not weighting busy news days more heavily.
  const avgTone = mean(points.map((p) => p.value));
  const recentTone = recent.length >= MIN_TREND_DAYS ? mean(recent) : null;
  const earlierTone = earlier.length >= MIN_TREND_DAYS ? mean(earlier) : null;

  let trend: Trend | null = null;
  if (recentTone !== null && earlierTone !== null) {
    const change = recentTone - earlierTone;
    trend = change > TREND_THRESHOLD ? "improving" : change < -TREND_THRESHOLD ? "declining" : "steady";
  }

  const label: ToneLabel = avgTone >= LABEL_THRESHOLD ? "positive" : avgTone <= -LABEL_THRESHOLD ? "negative" : "mixed";

  return { avgTone, recentTone, earlierTone, trend, label, daysCovered: points.length };
}

// Is there enough coverage to show a tone at all?
export function hasEnoughCoverage(summary: ToneSummary | null): summary is ToneSummary {
  return summary !== null && summary.daysCovered >= MIN_DAYS_COVERED;
}
