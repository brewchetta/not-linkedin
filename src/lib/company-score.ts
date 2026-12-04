// The aggregate company score: one number from 0 to 100 built from three parts.
//
//   - Reviews   (50%): the average rating from people who worked there.
//   - Sentiment (30%): how positive the current news headlines are (see sentiment.ts).
//   - Stock     (20%): the share price trend (see stock-trend.ts). Only 10% while we
//                      don't have enough recorded history for a real trend (see below).
//
// Not every company has all three. A private company has no stock or headlines; a new
// company may have no reviews. So the weights are RE-NORMALISED across the parts that
// exist (a reviews-only score counts reviews at 100%). We never invent a missing part.
// One exception: with no reviews at all there is NO score, because a score made only
// of market signals would say nothing about the company as a place to work.
//
// Pure TypeScript with no framework imports, so it's unit-tested in company-score.test.ts.

// ---------- Tunable numbers ----------

export const WEIGHTS = { reviews: 0.5, stock: 0.2, sentiment: 0.3 } as const;

// The stock part is weaker when it only comes from the "proxy" (52-week position +
// today's move, see stock-trend.ts) because we haven't recorded a month of prices yet.
// A weaker signal should count for less, so its weight drops to this. Like all weights
// it is then re-normalised against the other parts, so the shares shown on the card
// always add up to 100%.
export const STOCK_PROXY_WEIGHT = 0.1;

// "Shrinkage" toward a neutral rating, so a single glowing review can't mean a perfect
// score. The average is computed as if every company also had this many extra reviews
// all rating a neutral 3 out of 5. With 10 real reviews they count 10-to-3; with 1,
// the neutral prior dominates.
export const REVIEW_PRIOR_COUNT = 3;
export const REVIEW_PRIOR_RATING = 3;

export type PartKey = keyof typeof WEIGHTS;

// One component of the score, for display.
export type ScorePart = {
  key: PartKey;
  label: string;
  value: number; // 0-100
  weight: number; // 0-1, the share it actually has after re-normalising
  detail: string; // plain-language explanation
};

export type CompanyScore = {
  score: number; // 0-100
  parts: ScorePart[]; // the parts that were available
  // Parts we couldn't compute, with a reason, so the UI can say so instead of hiding it.
  missing: { key: PartKey; label: string; reason: string }[];
};

export type ScoreInputs = {
  // `average` is the mean of the six rating averages on a 1-5 scale; null if no reviews.
  reviews: { count: number; average: number } | null;
  // From stockTrend(): score 0-100 plus its explanation. null = no usable price data.
  // `basis` ("history" = real trend, "proxy" = weaker stand-in) decides its weight.
  stock: { score: number; detail: string; basis: "history" | "proxy" } | null;
  // From summarizeSentiment(): -1..1. null = no scored headlines.
  sentiment: { score: number; count: number; method: "claude" | "word-list" } | null;
  // Why stock/sentiment are missing, e.g. "Not publicly traded." (shown to the visitor)
  stockMissingReason: string;
  sentimentMissingReason: string;
};

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

// 1-5 stars -> 0-100, after shrinking toward the neutral rating.
export function reviewsToScore(count: number, average: number): number {
  const shrunk = (count * average + REVIEW_PRIOR_COUNT * REVIEW_PRIOR_RATING) / (count + REVIEW_PRIOR_COUNT);
  return clamp(((shrunk - 1) / 4) * 100, 0, 100);
}

// -1..1 -> 0-100.
export function sentimentToScore(sentiment: number): number {
  return clamp(((sentiment + 1) / 2) * 100, 0, 100);
}

// Words for the headline sentiment, for the explanation text.
function describeSentiment(score: number): string {
  if (score >= 0.35) return "mostly positive";
  if (score >= 0.1) return "leaning positive";
  if (score > -0.1) return "mixed or neutral";
  if (score > -0.35) return "leaning negative";
  return "mostly negative";
}

export function computeCompanyScore(input: ScoreInputs): CompanyScore | null {
  // No reviews, no score (see the top of the file).
  if (!input.reviews || input.reviews.count < 1) return null;

  const raw: (Omit<ScorePart, "weight"> & { baseWeight: number })[] = [
    {
      key: "reviews",
      baseWeight: WEIGHTS.reviews,
      label: "Employee reviews",
      value: reviewsToScore(input.reviews.count, input.reviews.average),
      detail: `${input.reviews.average.toFixed(1)} out of 5 on average from ${input.reviews.count} ${
        input.reviews.count === 1 ? "review" : "reviews"
      }${input.reviews.count < 5 ? " (few reviews, so the score stays close to neutral)" : ""}.`,
    },
  ];
  const missing: CompanyScore["missing"] = [];

  if (input.stock) {
    raw.push({
      key: "stock",
      baseWeight: input.stock.basis === "proxy" ? STOCK_PROXY_WEIGHT : WEIGHTS.stock,
      label: "Stock trend",
      value: clamp(input.stock.score, 0, 100),
      detail: input.stock.detail,
    });
  } else {
    missing.push({ key: "stock", label: "Stock trend", reason: input.stockMissingReason });
  }

  if (input.sentiment) {
    raw.push({
      key: "sentiment",
      baseWeight: WEIGHTS.sentiment,
      label: "News sentiment",
      value: sentimentToScore(input.sentiment.score),
      detail: `${input.sentiment.count} recent ${input.sentiment.count === 1 ? "headline" : "headlines"}, ${describeSentiment(
        input.sentiment.score,
      )} (scored ${input.sentiment.method === "claude" ? "by Claude" : "with a word list"}).`,
    });
  } else {
    missing.push({ key: "sentiment", label: "News sentiment", reason: input.sentimentMissingReason });
  }

  // Re-normalise: each present part gets its weight divided by the total of the weights
  // that are present, so the weights always add up to 1.
  const totalWeight = raw.reduce((sum, p) => sum + p.baseWeight, 0);
  const parts: ScorePart[] = raw.map(({ baseWeight, ...p }) => ({ ...p, weight: baseWeight / totalWeight }));
  const score = Math.round(parts.reduce((sum, p) => sum + p.value * p.weight, 0));
  return { score, parts, missing };
}
