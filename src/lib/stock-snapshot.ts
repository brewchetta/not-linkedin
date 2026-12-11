// A company's stock data (price + news headlines), with a 24-hour cache.
//
// src/lib/cnbc.ts knows HOW to scrape CNBC. This file decides WHEN: at most once
// every 24 hours per ticker. Everything in between is served from the
// `company_stock_snapshots` table (migration 0008).
//
// Why cache at all?
//   - Politeness: we don't want to hit CNBC every time someone views a profile.
//   - Speed: reading one database row is much faster than downloading ~2 MB of HTML.
//   - It's what the feature asks for: "at most once in 24 hours".
//
// The flow on every call:
//   1. Ask the database "may I scrape this ticker now?" (claim_stock_scrape). The
//      database answers yes to only ONE caller per 24 hours, even if two page views
//      happen at the same instant, because the check-and-update is a single atomic
//      statement (see the migration for details).
//   2. If yes: scrape CNBC and save the result (or the error) in the row.
//   3. Either way: return what's in the row.
//
// This follows the same shape as getJobWithDescription() in src/lib/jobyap.ts.
import "server-only"; // uses the service-role key, so never allow it in browser code
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchCnbcSnapshot, normalizeTicker, type NewsItem, type StockQuote } from "@/lib/cnbc";
import { scoreHeadlines, type SentimentData } from "@/lib/sentiment";
import { parseNumber, TREND_WINDOW_DAYS, type HistoryPoint } from "@/lib/stock-trend";
import { takeBudget } from "@/lib/api-budget";
import { SHARED_BUDGETS, TtlCache, isMissingFunctionError } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { matchStories } from "@/lib/news-comments";

// Records a failed CNBC scrape in the security log (audit F8), so repeated failures raise the
// `outside_api_failures` alert (migration 0015): CNBC may be blocking us or have changed its
// page. "unknown ticker" is skipped: that's a company typo, not a problem with CNBC.
async function logScrapeFailure(ticker: string, error: string): Promise<void> {
  if (error === "unknown ticker") return;
  await logSecurityEvent({ type: "external.failed", subject: "cnbc", details: { reason: error, ticker } });
}

// Limits on outside calls (security audit finding F6). The 24-hour claim below stops us
// scraping the SAME ticker twice in a day, but not scraping many DIFFERENT tickers (a
// company can keep changing its ticker). So every scrape and every Claude call also has
// to fit the shared hourly budgets in src/lib/api-limits.ts.

// Besides the price and headlines, each refresh also (a) records today's closing price
// in `company_stock_history` so a real trend can be measured, and (b) scores how
// positive the headlines are, using Claude when ANTHROPIC_API_KEY is set and a simple
// word list otherwise (src/lib/sentiment.ts). Both happen only when we actually scrape,
// never on an ordinary page view. Both tables come from migration 0010; without it
// the page still works, it just has no history or sentiment.

// What pages get back. `quote` is null until the first successful scrape;
// `error` explains the most recent failed attempt (old data is kept when that happens).
export type CompanyStockData = {
  ticker: string;
  quote: StockQuote | null;
  news: NewsItem[];
  scrapedAt: string | null; // when we last tried CNBC
  error: string | null;
  // Recorded closing prices, oldest first (for the trend). Empty until we've recorded some.
  history: HistoryPoint[];
  // How positive/negative each headline is; null until scored.
  sentiment: SentimentData | null;
  // The id of the stored story (migration 0022) behind each headline, keyed by the headline's
  // link. Comments hang on these ids. A headline missing from here (no database, or migration
  // 0022 not applied) simply has no comments section.
  storyIds: Record<string, string>;
};

// What a page gets when we can't or may not scrape right now (budget used up, or the
// database is in an unexpected state). The card shows its normal "couldn't load, try
// again later" message, and nothing outside is called.
function busyResult(ticker: string): CompanyStockData {
  return { ticker, quote: null, news: [], scrapedAt: null, error: "busy", history: [], sentiment: null, storyIds: {} };
}

// With no database to remember scrapes in, remember them in memory for a few minutes, so
// a busy page doesn't download the same CNBC page on every view. Failed attempts are
// remembered too, so a failing ticker isn't retried on every view either.
const UNCACHED_TTL_MS = 10 * 60 * 1000;
const uncachedResults = new TtlCache<CompanyStockData>(UNCACHED_TTL_MS, 100);

// Scrape right now, without the database cache. Used only when the cache isn't available
// (no service-role key configured, or migration 0008 not applied yet), so the feature
// still works on a fresh setup. It has no 24-hour limit, so it has its own, weaker ones:
// the in-memory copy above (one scrape per ticker per 10 minutes per server process) and
// the shared hourly CNBC budget (kept in memory here, since there's no database).
async function scrapeUncached(ticker: string): Promise<CompanyStockData> {
  const recent = uncachedResults.get(ticker);
  if (recent) return recent;
  if (!(await takeBudget(SHARED_BUDGETS.cnbcScrapes))) return busyResult(ticker);

  const result = await fetchCnbcSnapshot(ticker);
  let data: CompanyStockData;
  if (!result.ok) {
    await logScrapeFailure(ticker, result.error);
    data = { ticker, quote: null, news: [], scrapedAt: new Date().toISOString(), error: result.error, history: [], sentiment: null, storyIds: {} };
  } else {
    // No database here, so nothing is stored. We deliberately score with the word list
    // only (no API key passed): otherwise every page view would call Claude.
    const sentiment = await scoreHeadlines(result.snapshot.quote.name, result.snapshot.news, undefined);
    data = { ticker, ...result.snapshot, scrapedAt: new Date().toISOString(), error: null, history: [], sentiment, storyIds: {} };
  }
  uncachedResults.set(ticker, data);
  return data;
}

// The Anthropic key, but only if the shared hourly Claude budget has room. Without it
// the caller passes `undefined` to scoreHeadlines(), which then uses the free word list.
async function claudeKeyIfBudget(): Promise<string | undefined> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return undefined;
  return (await takeBudget(SHARED_BUDGETS.anthropicCalls)) ? key : undefined;
}

// We won the 24-hour claim but the shared CNBC budget is used up, so we are NOT going to
// scrape. Don't make the ticker wait a whole day: back-date the claim so another visitor
// may try again in a few minutes. (This only moves a database timestamp; nothing outside
// is called, so retrying often is cheap.) The stored quote/news, if any, stay as they were.
const RELEASED_CLAIM_RETRY_MS = 5 * 60 * 1000;
async function releaseClaim(admin: NonNullable<ReturnType<typeof createAdminClient>>, ticker: string) {
  const scrapedAt = new Date(Date.now() - 24 * 60 * 60 * 1000 + RELEASED_CLAIM_RETRY_MS).toISOString();
  await admin.from("company_stock_snapshots").update({ scraped_at: scrapedAt, error: "busy" }).eq("ticker", ticker);
}

// The market day a quote belongs to, "YYYY-MM-DD". We use the date CNBC says the price
// is from (so a weekend scrape records Friday), falling back to today's date.
function quoteDay(quote: StockQuote): string {
  return (quote.lastTime ?? new Date().toISOString()).slice(0, 10);
}

// Finds the stored story (id) behind each current headline. Normally the scrape has already
// stored them (sync_news_stories, above); this also covers headlines scraped BEFORE migration
// 0022 existed: the first page view after it finds a headline with no story row and syncs.
// If the table can't be read (migration 0022 not applied) comments are simply off: {}.
async function loadStoryIds(
  admin: NonNullable<ReturnType<typeof createAdminClient>>,
  ticker: string,
  news: NewsItem[],
): Promise<Record<string, string>> {
  if (news.length === 0) return {};
  const read = () => admin.from("news_stories").select("id, url").eq("ticker", ticker).is("archived_at", null);
  const first = await read();
  if (first.error) return {};
  let matched = matchStories(news, first.data ?? []);
  if (matched.missing) {
    // sync_news_stories returns the listed stories itself. (Do NOT read the table a second time
    // here: inside one page render Next.js reuses the answer to an identical GET request, so a
    // repeat read would return the stale first answer. An RPC is a POST and is never reused.)
    const synced = await admin.rpc("sync_news_stories", { p_ticker: ticker, p_items: news });
    if (!synced.error) {
      matched = matchStories(news, (synced.data ?? []).map((r: { story_id: string; story_url: string }) => ({ id: r.story_id, url: r.story_url })));
    }
  }
  return matched.ids;
}

// Returns the stock data for a ticker, scraping CNBC only if the cached copy is more
// than 24 hours old. Returns null when the ticker itself is invalid.
async function loadCompanyStockSnapshot(tickerInput: string): Promise<CompanyStockData | null> {
  const ticker = normalizeTicker(tickerInput);
  if (!ticker) return null;

  // The cache table has no user grants (only the service role can touch it), so we
  // need the admin client. Safe here: this runs on the server, and the only input is
  // a ticker we've already validated.
  const admin = createAdminClient();
  if (!admin) return scrapeUncached(ticker);

  // Step 1: "may I scrape?" true = yes (and the 24-hour clock restarts now).
  const { data: claimed, error: claimError } = await admin.rpc("claim_stock_scrape", { p_ticker: ticker });
  if (claimError) {
    // The function doesn't exist: migration 0008 isn't applied yet. Fall back to a live
    // scrape (with its own weaker limits) so the page still works on a fresh setup.
    if (isMissingFunctionError(claimError)) return scrapeUncached(ticker);
    // Any OTHER error (a database hiccup, a timeout...) means we can't tell whether a
    // scrape is allowed. Don't scrape: falling back to "scrape on every page view" would
    // remove the 24-hour limit exactly when something is wrong (security audit F6).
    return busyResult(ticker);
  }

  // Step 2: we won the claim, so we're the one caller allowed to scrape today, provided
  // the shared hourly CNBC budget has room (many different tickers add up too).
  if (claimed === true && !(await takeBudget(SHARED_BUDGETS.cnbcScrapes))) {
    await releaseClaim(admin, ticker);
  } else if (claimed === true) {
    const result = await fetchCnbcSnapshot(ticker);
    // On failure we only record the error and leave the old quote/news in place, so a
    // temporary CNBC hiccup doesn't wipe out yesterday's (still useful) data.
    if (!result.ok) {
      await logScrapeFailure(ticker, result.error);
      await admin.from("company_stock_snapshots").update({ error: result.error }).eq("ticker", ticker);
    } else {
      const { quote, news } = result.snapshot;
      // Score the new headlines now, as part of this refresh (with Claude if its budget
      // has room, otherwise with the word list).
      const sentiment = await scoreHeadlines(quote.name, news, await claudeKeyIfBudget());
      // If the sentiment column doesn't exist yet (migration 0010 not applied) this
      // update fails; so we save quote + news first, then sentiment separately, and an
      // old database keeps working exactly as before.
      await admin.from("company_stock_snapshots").update({ quote, news, error: null }).eq("ticker", ticker);
      await admin.from("company_stock_snapshots").update({ sentiment }).eq("ticker", ticker);
      // Keep the stored stories (the things comments hang on) in step with this new list:
      // new headlines get a story row, headlines that dropped off get ARCHIVED, never deleted
      // (see migration 0022). Errors are ignored: before migration 0022 this simply doesn't exist.
      await admin.rpc("sync_news_stories", { p_ticker: ticker, p_items: news });
      // Record today's price for the trend. upsert = insert, or update the row if we
      // already recorded this ticker for this market day.
      const last = parseNumber(quote.last);
      if (last !== null && last > 0) {
        await admin.from("company_stock_history").upsert({ ticker, day: quoteDay(quote), last }, { onConflict: "ticker,day" });
      }
    }
  }

  // Step 3: return whatever the row holds now. (If someone else's scrape is still in
  // progress for a brand-new ticker, `quote` is simply null for this one view.)
  const { data: row } = await admin
    .from("company_stock_snapshots")
    .select("ticker, quote, news, scraped_at, error")
    .eq("ticker", ticker)
    .maybeSingle();
  if (!row) return { ticker, quote: null, news: [], scrapedAt: null, error: null, history: [], sentiment: null, storyIds: {} };

  const quote = (row.quote as StockQuote | null) ?? null;
  // Rows saved before pictures and summaries existed have neither field; give them null so
  // the rest of the code can rely on both being present until the next refresh fills them in.
  const news = Array.isArray(row.news)
    ? (row.news as Partial<NewsItem>[]).map((n) => ({ ...n, image: n.image ?? null, summary: n.summary ?? null }) as NewsItem)
    : [];
  // Read separately from the columns above: if migration 0010 isn't applied, this query
  // errors (data = null) and only the sentiment is lost, not the whole stock card.
  const { data: sentimentRow, error: sentimentError } = await admin
    .from("company_stock_snapshots")
    .select("sentiment")
    .eq("ticker", ticker)
    .maybeSingle();
  let sentiment = (sentimentRow?.sentiment as SentimentData | null) ?? null;

  // Rows scraped before sentiment existed have headlines but no scores. Score them
  // once now (and save), instead of making visitors wait up to a day for the next
  // refresh. After this, `sentiment` is set and this branch never runs again.
  // (Skipped when the column is missing: the save would fail and we'd re-score, and
  // possibly call Claude, on every page view.)
  if (!sentiment && !sentimentError && quote && news.length > 0) {
    sentiment = await scoreHeadlines(quote.name, news, await claudeKeyIfBudget());
    await admin.from("company_stock_snapshots").update({ sentiment }).eq("ticker", ticker);
  }

  // Recorded prices from the trend window, oldest first. (If the table doesn't exist
  // yet, `data` is null and we just have no history.)
  const since = new Date(Date.now() - (TREND_WINDOW_DAYS + 5) * 86_400_000).toISOString().slice(0, 10);
  const { data: historyRows } = await admin
    .from("company_stock_history")
    .select("day, last")
    .eq("ticker", ticker)
    .gte("day", since)
    .order("day", { ascending: true });
  const history: HistoryPoint[] = (historyRows ?? []).map((r) => ({ day: r.day as string, last: Number(r.last) }));

  const storyIds = await loadStoryIds(admin, ticker, news);

  return {
    ticker: row.ticker,
    // jsonb comes back as plain JS values; we wrote them ourselves from the shapes in
    // cnbc.ts, and nobody else can write this table, so we can trust the shape.
    quote,
    news,
    scrapedAt: row.scraped_at,
    error: row.error,
    history,
    sentiment,
    storyIds,
  };
}

// React's cache() remembers the result for the rest of the current page request. The
// company page asks for stock data from TWO components (the stock card and the score
// card); without this they would race: one wins the "scrape now" claim and the other
// would read the row before the scrape finished. With it, both share one call.
export const getCompanyStockSnapshot = cache(loadCompanyStockSnapshot);
