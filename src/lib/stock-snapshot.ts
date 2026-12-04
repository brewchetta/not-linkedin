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
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchCnbcSnapshot, normalizeTicker, type NewsItem, type StockQuote } from "@/lib/cnbc";

// What pages get back. `quote` is null until the first successful scrape;
// `error` explains the most recent failed attempt (old data is kept when that happens).
export type CompanyStockData = {
  ticker: string;
  quote: StockQuote | null;
  news: NewsItem[];
  scrapedAt: string | null; // when we last tried CNBC
  error: string | null;
};

// Scrape right now, without the cache. Used only when the cache isn't available
// (no service-role key configured, or migration 0008 not applied yet), so the
// feature still works on a fresh setup, just without the 24-hour limit.
async function scrapeUncached(ticker: string): Promise<CompanyStockData> {
  const result = await fetchCnbcSnapshot(ticker);
  return result.ok
    ? { ticker, ...result.snapshot, scrapedAt: new Date().toISOString(), error: null }
    : { ticker, quote: null, news: [], scrapedAt: new Date().toISOString(), error: result.error };
}

// Returns the stock data for a ticker, scraping CNBC only if the cached copy is more
// than 24 hours old. Returns null when the ticker itself is invalid.
export async function getCompanyStockSnapshot(tickerInput: string): Promise<CompanyStockData | null> {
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
    await admin
      .from("company_stock_snapshots")
      .update(result.ok ? { quote: result.snapshot.quote, news: result.snapshot.news, error: null } : { error: result.error })
      .eq("ticker", ticker);
  }

  // Step 3: return whatever the row holds now. (If someone else's scrape is still in
  // progress for a brand-new ticker, `quote` is simply null for this one view.)
  const { data: row } = await admin
    .from("company_stock_snapshots")
    .select("ticker, quote, news, scraped_at, error")
    .eq("ticker", ticker)
    .maybeSingle();
  if (!row) return { ticker, quote: null, news: [], scrapedAt: null, error: null };

  return {
    ticker: row.ticker,
    // jsonb comes back as plain JS values; we wrote them ourselves from the shapes in
    // cnbc.ts, and nobody else can write this table, so we can trust the shape.
    quote: (row.quote as StockQuote | null) ?? null,
    news: Array.isArray(row.news) ? (row.news as NewsItem[]) : [],
    scrapedAt: row.scraped_at,
    error: row.error,
  };
}
