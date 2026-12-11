// The database writes that follow a CNBC scrape: save the quote and headlines, the headline
// sentiment, the stories comments hang on, and today's closing price.
//
// WHY THIS IS ITS OWN FILE
//   Two programs record a scrape: the website (src/lib/stock-snapshot.ts, when a visitor opens a
//   company page and the cached copy is over 24 hours old) and the re-scrape script
//   (scripts/rescrape-stock.ts, run by a person). They must write exactly the same things in the
//   same order, or a company scraped by the script would look different from one scraped by the
//   site (for example, no price history, so no real stock trend). So the writes live here once.
//
// No `server-only` and no `@/` imports, so a plain Node script can import it. It takes the Supabase
// client as an argument and expects the SERVICE-ROLE one (these tables have no user grants).
import type { SupabaseClient } from "@supabase/supabase-js";
import type { NewsItem, StockQuote } from "./cnbc.ts";
import type { SentimentData } from "./sentiment.ts";
import { parseNumber } from "./stock-trend.ts";

// The market day a quote belongs to, "YYYY-MM-DD". We use the date CNBC says the price is from
// (so a weekend scrape records Friday), falling back to today's date.
export function quoteDay(quote: StockQuote): string {
  return (quote.lastTime ?? new Date().toISOString()).slice(0, 10);
}

// Records a SUCCESSFUL scrape. Errors from the individual writes are ignored on purpose, as they
// always were: an older database may lack a table (migration 0010 for sentiment and history, 0022
// for stories), and the page must keep working without it.
export async function saveScrape(
  admin: SupabaseClient,
  ticker: string,
  quote: StockQuote,
  news: NewsItem[],
  sentiment: SentimentData,
): Promise<void> {
  // If the sentiment column doesn't exist yet (migration 0010 not applied) the second update
  // fails; so we save quote + news first and sentiment separately, and an old database keeps
  // working exactly as before.
  await admin.from("company_stock_snapshots").update({ quote, news, error: null }).eq("ticker", ticker);
  await admin.from("company_stock_snapshots").update({ sentiment }).eq("ticker", ticker);
  // Keep the stored stories (the things comments hang on) in step with this new list: new
  // headlines get a story row, headlines that dropped off get ARCHIVED, never deleted (0022).
  await admin.rpc("sync_news_stories", { p_ticker: ticker, p_items: news });
  // Record today's price for the trend. upsert = insert, or update the row if we already recorded
  // this ticker for this market day.
  const last = parseNumber(quote.last);
  if (last !== null && last > 0) {
    await admin.from("company_stock_history").upsert({ ticker, day: quoteDay(quote), last }, { onConflict: "ticker,day" });
  }
}

// Records a FAILED scrape: only the reason is saved, and the old quote/news stay in place, so a
// temporary CNBC hiccup doesn't wipe out yesterday's (still useful) data.
export async function saveScrapeFailure(admin: SupabaseClient, ticker: string, error: string): Promise<void> {
  await admin.from("company_stock_snapshots").update({ error }).eq("ticker", ticker);
}
