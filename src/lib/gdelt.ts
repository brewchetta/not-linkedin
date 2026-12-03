// Everything that talks to the GDELT API lives in this one file.
//
// GDELT (https://www.gdeltproject.org) monitors news around the world in 65
// languages and offers search over it through a free, public API. It needs NO
// API key, which is why we chose it over Akta Pro (paid). We use its "DOC 2.0"
// API for two things per company:
//   - mode=TimelineTone: the average tone of coverage for each day over the last
//     6 months (how positive or negative the wording of the news has been), and
//   - mode=ArtList: the most recent headlines (GDELT only lists articles from
//     roughly the last 3 months, however far back the tone timeline goes).
//
// Like src/lib/jobyap.ts this file has: one small request helper (timeout, back-off
// when rate limited), one public function, and a cache table for the slow part.
// The twist here is GDELT's strict limit of ONE request per 5 seconds, so the
// request helper also queues requests and spaces them out.
//
// The math (turning raw data into a summary) is in src/lib/news-tone.ts, which
// has no network code so it can be unit tested.
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasEnoughCoverage, parseArticles, parseTimeline, summarizeTone } from "@/lib/news-tone";
import type { NewsArticle, ToneSummary } from "@/lib/news-tone";

const API = "https://api.gdeltproject.org/api/v2/doc/doc";

// What the rest of the app receives for one company.
export type CompanyNews = {
  // null = GDELT has no coverage of this name at all.
  summary: ToneSummary | null;
  // Recent headlines (empty when there is too little coverage to bother).
  articles: NewsArticle[];
};

// ---------- The request helper ----------

// GDELT answers "Please limit requests to one every 5 seconds" (HTTP 429) when
// called faster than that. Two defences:
//   1. `queue` makes our requests wait in line, with at least MIN_GAP_MS between
//      the start of one and the next.
//   2. If we still get a 429, stop calling GDELT for a while (`pausedUntil`), so
//      a block doesn't make every page view fire more doomed requests.
// Module-level variables live as long as the server process. On a serverless
// host each instance has its own copy, so this is a best effort, not a
// guarantee: the 429 back-off and the database cache are the real safety net.
const MIN_GAP_MS = 5500; // a little over 5 s, to be safe
const PAUSE_ON_429_MS = 10 * 60 * 1000;
let pausedUntil = 0;
let lastRequestAt = 0;
let queue: Promise<unknown> = Promise.resolve();

// Makes one GET request and returns parsed JSON, or null on ANY failure
// (rate limited, network error, timeout, an error message instead of JSON).
// `{}` means "GDELT answered, but found nothing".
function gdeltGet(params: Record<string, string>): Promise<unknown | null> {
  const run = async (): Promise<unknown | null> => {
    if (Date.now() < pausedUntil) return null;

    // Wait our turn so we stay under one request per 5 seconds.
    const wait = lastRequestAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastRequestAt = Date.now();

    try {
      const res = await fetch(`${API}?${new URLSearchParams({ ...params, format: "json" })}`, {
        // We cache in OUR database, so don't let Next.js add its own cache layer.
        cache: "no-store",
        // Never let a slow third-party API hang our page.
        signal: AbortSignal.timeout(20000),
      });
      if (res.status === 429) {
        pausedUntil = Date.now() + PAUSE_ON_429_MS;
        console.warn("GDELT rate limit reached; pausing requests for 10 minutes.");
        return null;
      }
      if (!res.ok) return null;
      // GDELT sends an empty body when nothing matches, and plain-text messages
      // (not JSON) for a bad query. Read as text first so we can tell them apart.
      const text = (await res.text()).trim();
      if (text === "") return {};
      return JSON.parse(text);
    } catch {
      return null; // network error, timeout, or the body wasn't JSON
    }
  };

  // Chain onto the queue. `run` never throws (it has its own try/catch), so
  // the chain can't get stuck on a rejected promise.
  const result = queue.then(run);
  queue = result;
  return result;
}

// ---------- Public function ----------

// How long a cached answer is trusted before we ask GDELT again.
const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// The company name goes inside a GDELT search expression, so clean it first.
// This text came from a form a company typed into (never trust it): remove
// quote characters (they would end our phrase early and let someone inject
// extra search operators), squash whitespace, and cap the length.
function cleanName(name: string): string {
  return name.replace(/["\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

// Returns the news summary for a company name, or null when we couldn't get
// one (GDELT rate limited or down). null means "show nothing and retry later";
// a result whose `summary` is null means "GDELT answered: no coverage".
export async function getCompanyNews(companyName: string): Promise<CompanyNews | null> {
  const name = cleanName(companyName);
  // One-letter names would match nearly everything. Not worth searching.
  if (name.length < 2) return null;
  const key = name.toLowerCase();

  // The cache is written with the service-role key (see migration 0007). Without
  // that key we skip caching and fetch live.
  const admin = createAdminClient();
  if (admin) {
    const { data: cached } = await admin
      .from("company_news_cache")
      .select("data, fetched_at")
      .eq("name_key", key)
      .maybeSingle();
    if (cached && Date.now() - new Date(cached.fetched_at).getTime() < CACHE_MAX_AGE_MS) {
      return cached.data as CompanyNews;
    }
  }

  // An exact-phrase search ("Acme Corp"), English-language sources only (tone
  // is only comparable within one language).
  const query = `"${name}" sourcelang:english`;

  // Request 1: the daily tone over the last 6 months.
  const timeline = await gdeltGet({ query, mode: "TimelineTone", timespan: "6m" });
  if (timeline === null) return null; // failed: don't cache, try again next visit
  const summary = summarizeTone(parseTimeline(timeline));

  // Request 2: recent headlines, but only when there is enough coverage to show.
  // A second request costs 5+ seconds, so don't spend it on companies with none.
  let articles: NewsArticle[] | null = [];
  if (hasEnoughCoverage(summary)) {
    const list = await gdeltGet({ query, mode: "ArtList", maxrecords: "20", sort: "DateDesc", timespan: "3m" });
    articles = list === null ? null : parseArticles(list);
  }

  const result: CompanyNews = { summary, articles: articles ?? [] };

  // Only cache COMPLETE answers. If the headline request failed we still show
  // the tone this time, but leave the cache alone so the next visit retries.
  if (admin && articles !== null) {
    // If the table doesn't exist yet (migration not applied) this just returns
    // an error object, which we ignore: the page still works, only uncached.
    await admin.from("company_news_cache").upsert({
      name_key: key,
      data: result,
      fetched_at: new Date().toISOString(),
    });
  }
  return result;
}
