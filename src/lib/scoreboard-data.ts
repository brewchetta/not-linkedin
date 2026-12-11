// Loads the front-page scoreboard: reads stored data from the database, ranks it
// (src/lib/scoreboard.ts) and caches the answer for an hour.
//
// THE ONE RULE: THIS FILE NEVER TALKS TO CNBC (or any other outside service).
//   Prices and headlines are scraped at most once per company per day, by
//   getCompanyStockSnapshot() when someone views a company page. The scoreboard only READS
//   what that has already stored (company_stock_snapshots + company_stock_history). If we
//   called getCompanyStockSnapshot() for every company here, one visit to the front page could
//   trigger dozens of scrapes. A company whose data was never stored simply has no stock or
//   news part in its score yet; its reviews still count (see company-score.ts).
//
// WHY THE SERVICE-ROLE KEY
//   /login is seen by signed-out visitors, who can read nothing through the normal API. The
//   database function get_scoreboard_inputs() (migration 0024) is callable only by the service
//   role and returns aggregates only (count + averages for companies with 3+ reviews, plus
//   public profile fields). Nothing that could point at a reviewer is ever read here.
//
// WHY CACHE
//   The front page is public, so every visitor (and every bot) would otherwise cost several
//   database queries. The inputs change slowly: reviews arrive rarely and prices change once a
//   day. One hour of caching is plenty fresh and makes the page cheap.
import "server-only"; // uses the service-role key, so never allow it in browser code
import { unstable_cache } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { rankScoreboard, type ScoreboardEntry, type ScoreboardInputRow } from "@/lib/scoreboard";
import { TREND_WINDOW_DAYS, type HistoryPoint } from "@/lib/stock-trend";
import type { MarketData } from "@/lib/company-score-inputs";

// How long a computed board is reused before it is rebuilt, in seconds.
export const SCOREBOARD_CACHE_SECONDS = 60 * 60;

// Reads the stored market data for these tickers (one query per table, however many tickers).
async function loadMarketData(
  admin: NonNullable<ReturnType<typeof createAdminClient>>,
  tickers: string[],
): Promise<Record<string, MarketData>> {
  const market: Record<string, MarketData> = {};
  if (tickers.length === 0) return market;

  // Same window the profile page uses for the trend (a few days more than the trend needs).
  const since = new Date(Date.now() - (TREND_WINDOW_DAYS + 5) * 86_400_000).toISOString().slice(0, 10);
  const [snapshots, history] = await Promise.all([
    admin.from("company_stock_snapshots").select("ticker, quote, news, sentiment").in("ticker", tickers),
    admin
      .from("company_stock_history")
      .select("ticker, day, last")
      .in("ticker", tickers)
      .gte("day", since)
      .order("day", { ascending: true }),
  ]);
  // If a table can't be read (an old database without migration 0010), carry on without it:
  // the affected companies just lose that part of their score, as on their profile.

  const historyByTicker: Record<string, HistoryPoint[]> = {};
  for (const r of history.data ?? []) {
    (historyByTicker[r.ticker as string] ??= []).push({ day: r.day as string, last: Number(r.last) });
  }
  for (const r of snapshots.data ?? []) {
    const ticker = r.ticker as string;
    market[ticker] = {
      quote: (r.quote as MarketData["quote"]) ?? null,
      news: Array.isArray(r.news) ? (r.news as MarketData["news"]) : [],
      sentiment: (r.sentiment as MarketData["sentiment"]) ?? null,
      history: historyByTicker[ticker] ?? [],
    };
  }
  return market;
}

// Builds the board from the database. THROWS when it can't (no service key, migration 0024 not
// applied, a database error): unstable_cache does not store a result when the function throws,
// so one bad moment isn't remembered for an hour, and getScoreboard() below turns the error into
// "no board". It never falls back to anything riskier (not the user's client, never a scrape).
async function buildScoreboard(): Promise<ScoreboardEntry[]> {
  const admin = createAdminClient();
  if (!admin) throw new Error("scoreboard: no service-role key");

  const { data, error } = await admin.rpc("get_scoreboard_inputs");
  if (error || !Array.isArray(data)) throw new Error("scoreboard: could not read the review totals");
  const rows = data as ScoreboardInputRow[];

  const tickers = [...new Set(rows.map((r) => r.stock_ticker).filter((t): t is string => Boolean(t)))];
  return rankScoreboard(rows, await loadMarketData(admin, tickers));
}

// `unstable_cache` stores the result and reuses it for SCOREBOARD_CACHE_SECONDS; the function
// inside may not read cookies or headers (it doesn't). An empty board (no company qualifies yet)
// is a normal result and is cached like any other.
const cachedScoreboard = unstable_cache(buildScoreboard, ["company-scoreboard"], {
  revalidate: SCOREBOARD_CACHE_SECONDS,
  tags: ["scoreboard"],
});

// What the page calls: the board, or null when it can't be built (the page then draws nothing).
export async function getScoreboard(): Promise<ScoreboardEntry[] | null> {
  try {
    return await cachedScoreboard();
  } catch {
    return null;
  }
}
