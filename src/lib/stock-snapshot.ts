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
};

// Scrape right now, without the cache. Used only when the cache isn't available
// (no service-role key configured, or migration 0008 not applied yet), so the
// feature still works on a fresh setup, just without the 24-hour limit.
async function scrapeUncached(ticker: string): Promise<CompanyStockData> {
  const result = await fetchCnbcSnapshot(ticker);
  if (!result.ok) {
    return { ticker, quote: null, news: [], scrapedAt: new Date().toISOString(), error: result.error, history: [], sentiment: null };
  }
  // No database here, so nothing is stored. We deliberately score with the word list
  // only (no API key passed): otherwise every page view would call Claude.
  const sentiment = await scoreHeadlines(result.snapshot.quote.name, result.snapshot.news, undefined);
  return { ticker, ...result.snapshot, scrapedAt: new Date().toISOString(), error: null, history: [], sentiment };
}

// The market day a quote belongs to, "YYYY-MM-DD". We use the date CNBC says the price
// is from (so a weekend scrape records Friday), falling back to today's date.
function quoteDay(quote: StockQuote): string {
  return (quote.lastTime ?? new Date().toISOString()).slice(0, 10);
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
  // An error here almost always means the migration isn't applied yet. Fall back to a
  // live scrape so the page still works (same idea as the JobYap cache).
  if (claimError) return scrapeUncached(ticker);

  // Step 2: we won the claim, so we're the one caller allowed to scrape today.
  if (claimed === true) {
    const result = await fetchCnbcSnapshot(ticker);
    // On failure we only record the error and leave the old quote/news in place, so a
    // temporary CNBC hiccup doesn't wipe out yesterday's (still useful) data.
    if (!result.ok) {
      await admin.from("company_stock_snapshots").update({ error: result.error }).eq("ticker", ticker);
    } else {
      const { quote, news } = result.snapshot;
      // Score the new headlines now, as part of this refresh.
      const sentiment = await scoreHeadlines(quote.name, news, process.env.ANTHROPIC_API_KEY);
      // If the sentiment column doesn't exist yet (migration 0010 not applied) this
      // update fails; so we save quote + news first, then sentiment separately, and an
      // old database keeps working exactly as before.
      await admin.from("company_stock_snapshots").update({ quote, news, error: null }).eq("ticker", ticker);
      await admin.from("company_stock_snapshots").update({ sentiment }).eq("ticker", ticker);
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
  if (!row) return { ticker, quote: null, news: [], scrapedAt: null, error: null, history: [], sentiment: null };

  const quote = (row.quote as StockQuote | null) ?? null;
  const news = Array.isArray(row.news) ? (row.news as NewsItem[]) : [];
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
    sentiment = await scoreHeadlines(quote.name, news, process.env.ANTHROPIC_API_KEY);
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
  };
}

// React's cache() remembers the result for the rest of the current page request. The
// company page asks for stock data from TWO components (the stock card and the score
// card); without this they would race: one wins the "scrape now" claim and the other
// would read the row before the scrape finished. With it, both share one call.
export const getCompanyStockSnapshot = cache(loadCompanyStockSnapshot);
