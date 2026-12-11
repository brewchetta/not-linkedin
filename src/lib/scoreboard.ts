// The front-page scoreboard: which companies are listed, in what order, with which rank.
//
// This file is the PURE part (no database, no framework), so Node can test it. The server
// code that fetches the rows and caches the result is src/lib/scoreboard-data.ts.
//
// The rules, in one place:
//   - Only companies with at least MIN_SCOREBOARD_REVIEWS reviews. (The database function
//     get_scoreboard_inputs() applies the same floor, migration 0024; we check again here so
//     a change in one place can't quietly publish a company ranked on one or two opinions.)
//   - Only companies that actually have a score (no reviews = no score, see company-score.ts).
//   - Each score is computed exactly as on the company's profile card (company-score-inputs.ts),
//     but from STORED data only: this file never asks CNBC for anything.
//   - Highest score first. Ties: more reviews first, then name A-Z, so the order never jumps
//     around between page loads. Companies with exactly the same score share a rank (1, 2, 2, 4),
//     because the tie-breaks above only exist to keep the list stable, not to say one is better.
//   - At most SCOREBOARD_SIZE rows.
import { computeCompanyScore } from "./company-score.ts";
import { buildScoreInputs, reviewAverage, type MarketData, type SummaryRow } from "./company-score-inputs.ts";
import { MIN_REVIEWS_TO_SHOW } from "./reviews.ts";

// A company needs this many reviews to be on the board. It is the same floor the site uses
// before it shows any single review (get_company_reviews, 0013), on purpose.
export const MIN_SCOREBOARD_REVIEWS = MIN_REVIEWS_TO_SHOW;

// How many companies the board lists.
export const SCOREBOARD_SIZE = 10;

// One row of get_scoreboard_inputs() (migration 0024). `review_count` is a Postgres bigint,
// which the API sends as a number or a numeric string.
export type ScoreboardInputRow = SummaryRow & {
  company_id: string;
  handle: string;
  display_name: string;
  avatar_url: string | null;
  industry: string | null;
  stock_ticker: string | null;
  review_count: number | string;
};

// What the page is allowed to know about each listed company: public profile fields plus the
// score. Deliberately nothing else (no averages per category, no ticker, no company id).
export type ScoreboardEntry = {
  rank: number;
  handle: string;
  name: string;
  avatarUrl: string | null;
  industry: string | null;
  score: number; // 0-100, the same number as on the profile card
  reviewCount: number;
};

export function rankScoreboard(
  rows: ScoreboardInputRow[],
  // Stored market data per ticker (the cached CNBC snapshot + recorded prices). A ticker with
  // no entry simply has no stock or news part, exactly like a company that isn't listed.
  marketByTicker: Record<string, MarketData>,
  now: Date = new Date(),
): ScoreboardEntry[] {
  const scored: Omit<ScoreboardEntry, "rank">[] = [];
  for (const row of rows) {
    const reviewCount = Number(row.review_count);
    if (!Number.isFinite(reviewCount) || reviewCount < MIN_SCOREBOARD_REVIEWS) continue;
    const inputs = buildScoreInputs({
      reviewCount,
      reviewAverage: reviewAverage(row),
      ticker: row.stock_ticker,
      // Object.hasOwn: a ticker such as "constructor" must not find something on Object.prototype.
      market: row.stock_ticker && Object.hasOwn(marketByTicker, row.stock_ticker) ? marketByTicker[row.stock_ticker] : null,
      now,
    });
    const result = computeCompanyScore(inputs);
    if (!result) continue; // no score, no place on the board
    scored.push({
      handle: row.handle,
      name: row.display_name,
      avatarUrl: row.avatar_url,
      industry: row.industry,
      score: result.score,
      reviewCount,
    });
  }

  scored.sort((a, b) => b.score - a.score || b.reviewCount - a.reviewCount || a.name.localeCompare(b.name));

  // Cut first, then number: with ties sharing a rank, the top SCOREBOARD_SIZE rows are listed.
  return scored.slice(0, SCOREBOARD_SIZE).map((entry, i, list) => ({
    ...entry,
    // Same score as the row above -> same rank; otherwise "my position" (1-based).
    rank: i > 0 && list[i - 1].score === entry.score ? rankOf(list, i - 1) : i + 1,
  }));
}

// The rank of the row at `index`: walk back over rows with the same score to the first of them.
function rankOf(list: { score: number }[], index: number): number {
  let first = index;
  while (first > 0 && list[first - 1].score === list[index].score) first--;
  return first + 1;
}
