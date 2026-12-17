// Turns the raw numbers we have about a company into the `ScoreInputs` that
// computeCompanyScore() (company-score.ts) expects.
//
// WHY THIS FILE EXISTS
//   Two places show a company's score: the "Company score" card on its profile
//   (CompanyScore.tsx) and the front-page scoreboard (Scoreboard.tsx). They MUST show the
//   same number for the same data. Before the scoreboard, this "gather the inputs" code lived
//   inline in CompanyScore.tsx; copying it into a second place would let the two drift apart
//   (someone changes one, forgets the other, and the chart disagrees with the profile). So it
//   lives here once and both call it.
//
// Pure TypeScript with no framework imports, so Node can run its tests (company-score-inputs.test.ts).
import type { ScoreInputs } from "./company-score.ts";
import { summarizeSentiment, type Headline, type SentimentData } from "./sentiment.ts";
import { stockTrend, type HistoryPoint, type TrendQuote } from "./stock-trend.ts";

// The six rating averages a review summary holds (overall + the five categories). They are the
// same columns for get_company_review_summary() and get_scoreboard_inputs().
export const AVERAGE_KEYS = [
  "avg_overall",
  "avg_culture",
  "avg_compensation",
  "avg_work_life_balance",
  "avg_management",
  "avg_career_growth",
] as const;

// A row from either function. Postgres `numeric` can arrive as a string, and an average is null
// when there are no reviews, so every value may be a number, a numeric string or null.
export type SummaryRow = Partial<Record<(typeof AVERAGE_KEYS)[number], number | string | null>>;

// The six averages -> one average on the 1-5 scale (the plain mean of whichever are present).
// Returns 0 when none are present; callers pair it with a review count of 0 in that case.
export function reviewAverage(summary: SummaryRow | null | undefined): number {
  if (!summary) return 0;
  const present = AVERAGE_KEYS.map((k) => summary[k])
    .filter((v): v is number | string => v !== null && v !== undefined)
    .map(Number);
  return present.length ? present.reduce((a, b) => a + b, 0) / present.length : 0;
}

// Everything we know about one company's market side. All of it is optional: a private company
// has none of it, and a listed one may not have been scraped yet.
export type MarketData = {
  quote: (TrendQuote & { name?: string }) | null;
  news: Headline[];
  sentiment: SentimentData | null;
  history: HistoryPoint[];
};

export function buildScoreInputs(args: {
  reviewCount: number;
  reviewAverage: number; // 1-5
  ticker: string | null;
  market: MarketData | null; // null = no stored market data for this company
  now?: Date;
}): ScoreInputs {
  const { reviewCount, ticker, market } = args;
  // The trend needs a quote; sentiment needs the headlines and their stored scores.
  const trend = market?.quote ? stockTrend(market.quote, market.history) : null;
  const sentiment = market ? summarizeSentiment(market.news, market.sentiment, args.now) : null;
  return {
    reviews: reviewCount > 0 ? { count: reviewCount, average: args.reviewAverage } : null,
    // The trend carries its basis ("history" or the weaker "proxy"), which decides its weight.
    stock: trend,
    sentiment,
    // The reasons the card shows when a part is missing.
    stockMissingReason: ticker ? "Stock data isn't available right now." : "Not publicly traded.",
    sentimentMissingReason: ticker ? "No scored headlines right now." : "Not publicly traded, so no market news.",
  };
}

// The band of a 0-100 number: good (65+), middling (45+), poor (below 45).
//   burst: a class for a block that CARRIES the printed number (the score sticker, the scoreboard
//          square). The `band-*` classes in globals.css set both the fill and a readable text colour
//          for each side; since Dec 16 2026 on the worker side all three bands draw the same red block with black text and a dark grey shadow (corporate keeps ink / sky / white with a slate ring; the BAR differs by band on both).
//   bar:   the fill of a progress bar (a mark, not text): darker = better; poor is red on the worker side and a lighter slate on the corporate side (`bg-bar-low`, never red there).
// Class names are written out in full so Tailwind can find them. The number is always printed too,
// so colour is never the only signal.
export function scoreBand(n: number): { burst: string; bar: string } {
  if (n >= 65) return { burst: "band-high", bar: "bg-fg" };
  if (n >= 45) return { burst: "band-mid", bar: "bg-fg-soft" };
  return { burst: "band-low", bar: "bg-bar-low" };
}
