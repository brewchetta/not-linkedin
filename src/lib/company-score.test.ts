// Tests for the aggregate company score (src/lib/company-score.ts). Run with `npm test`.
//
// EVERY expected number below is worked out by hand and written down, with the arithmetic in a
// comment. The test never calls `reviewsToScore` or `sentimentToScore` to build its own expectation:
// if it did, a mistake in those functions would produce the same mistake in the expectation and
// the test would still pass. (Stock trend and headline sentiment have their own test files.)
//
// The review part works like this: the average rating is "shrunk" towards a neutral 3 out of 5 by
// REVIEW_PRIOR_COUNT (3) imaginary 3-star reviews, so one enthusiastic review can't mean 100:
//   shrunk = (count * average + 3 * 3) / (count + 3)        score = (shrunk - 1) / 4 * 100
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  REVIEW_PRIOR_COUNT,
  REVIEW_PRIOR_RATING,
  STOCK_PROXY_WEIGHT,
  WEIGHTS,
  computeCompanyScore,
  reviewsToScore,
  sentimentToScore,
  type ScoreInputs,
} from "./company-score.ts";
import { assertClose } from "./test-helpers.ts";

// 10 reviews averaging 4 stars  -> shrunk = (40 + 9) / 13 = 3.7692 -> score 900/13 = 69.2308
// a stock trend of 80           -> 80
// sentiment +0.5                -> (0.5 + 1) / 2 * 100 = 75
const base: ScoreInputs = {
  reviews: { count: 10, average: 4 },
  stock: { score: 80, detail: "up", basis: "history" },
  sentiment: { score: 0.5, count: 8, method: "claude" },
  stockMissingReason: "Not publicly traded.",
  sentimentMissingReason: "No headlines.",
};
const REVIEWS_PART = 900 / 13; // 69.2307...

describe("the settings", () => {
  it("weigh reviews 50%, sentiment 30% and stock 20%, and a proxy-only stock trend 10%", () => {
    assert.equal(WEIGHTS.reviews, 0.5);
    assert.equal(WEIGHTS.sentiment, 0.3);
    assert.equal(WEIGHTS.stock, 0.2);
    assert.equal(STOCK_PROXY_WEIGHT, 0.1);
    assertClose(WEIGHTS.reviews + WEIGHTS.stock + WEIGHTS.sentiment, 1, "the three weights add up to 1");
  });

  it("pull reviews towards a neutral 3 out of 5, as if 3 extra 3-star reviews existed", () => {
    assert.equal(REVIEW_PRIOR_COUNT, 3);
    assert.equal(REVIEW_PRIOR_RATING, 3);
  });
});

describe("reviewsToScore", () => {
  it("gives exact values worked out by hand", () => {
    assert.equal(reviewsToScore(0, 0), 50); // nothing but the neutral prior: shrunk 3 -> 50
    assert.equal(reviewsToScore(1, 5), 62.5); // (5 + 9) / 4 = 3.5 -> 62.5
    assert.equal(reviewsToScore(1, 1), 37.5); // (1 + 9) / 4 = 2.5 -> 37.5
    assert.equal(reviewsToScore(3, 5), 75); // (15 + 9) / 6 = 4 -> 75
    assertClose(reviewsToScore(10, 4), 900 / 13, "10 reviews of 4 stars"); // 49 / 13 = 3.7692
    assertClose(reviewsToScore(100, 5), 98.5437, "100 reviews of 5 stars", 1e-4); // 509 / 103 = 4.9417
  });

  it("rises with the number of reviews when the average is high (one review proves little)", () => {
    const scores = [1, 3, 10, 100].map((count) => reviewsToScore(count, 5));
    assert.deepEqual([...scores].sort((a, b) => a - b), scores);
    assert.equal(new Set(scores).size, 4);
  });

  it("falls with the number of reviews when the average is low", () => {
    const scores = [1, 3, 10, 100].map((count) => reviewsToScore(count, 1));
    assert.deepEqual([...scores].sort((a, b) => b - a), scores);
  });

  it("can never leave 0..100, even for an average outside 1-5 (bad data)", () => {
    assert.equal(reviewsToScore(10, 6), 100); // (60 + 9) / 13 = 5.31 -> 107.7 before clamping, capped at 100
    assert.equal(reviewsToScore(10, 0), 0); // 9 / 13 = 0.69 -> -7.7 before clamping, floored at 0
  });

  it("gets as close to 100 as the data allows (the top clamp must not cut real scores short)", () => {
    // With an enormous number of 5-star reviews the shrunk average is 4.999999994, so the score is
    // 99.9999998. A clamp set a little too low (say 99) would flatten it.
    assertClose(reviewsToScore(1_000_000_000, 5), 100, "a billion 5-star reviews", 1e-4);
  });
});

describe("sentimentToScore", () => {
  it("maps -1..1 onto 0..100", () => {
    assert.equal(sentimentToScore(-1), 0);
    assert.equal(sentimentToScore(-0.5), 25);
    assert.equal(sentimentToScore(0), 50);
    assert.equal(sentimentToScore(0.5), 75);
    assert.equal(sentimentToScore(1), 100);
  });

  it("clamps values outside -1..1", () => {
    assert.equal(sentimentToScore(5), 100);
    assert.equal(sentimentToScore(-5), 0);
  });
});

describe("computeCompanyScore: all three parts", () => {
  // 0.5 * 69.2308 + 0.2 * 80 + 0.3 * 75 = 34.6154 + 16 + 22.5 = 73.1154 -> 73
  it("combines them with the 50/20/30 weights", () => {
    const result = computeCompanyScore(base)!;
    assert.equal(result.score, 73);
    assert.deepEqual(result.parts.map((p) => p.key), ["reviews", "stock", "sentiment"]);
    assert.deepEqual(result.missing, []);
  });

  it("reports each part's own 0-100 value and its share of the weight", () => {
    const { parts } = computeCompanyScore(base)!;
    const [reviews, stock, sentiment] = parts;
    assertClose(reviews.value, REVIEWS_PART, "reviews value");
    assert.equal(stock.value, 80);
    assert.equal(sentiment.value, 75);
    assertClose(reviews.weight, 0.5, "reviews weight");
    assertClose(stock.weight, 0.2, "stock weight");
    assertClose(sentiment.weight, 0.3, "sentiment weight");
  });

  it("rounds half-way scores up", () => {
    // 0.5 * 75 + 0.2 * 100 + 0.3 * 100 = 37.5 + 20 + 30 = 87.5 -> 88 (rounding down would give 87)
    const result = computeCompanyScore({
      ...base,
      reviews: { count: 3, average: 5 },
      stock: { score: 100, detail: "", basis: "history" },
      sentiment: { score: 1, count: 1, method: "claude" },
    })!;
    assert.equal(result.score, 88);
  });

  it("stays within 0-100 even for out-of-range inputs, and clamps a stock score on its own", () => {
    const high = computeCompanyScore({
      ...base,
      reviews: { count: 500, average: 5 }, // (2500 + 9) / 503 = 4.988 -> 99.70
      stock: { score: 999, detail: "", basis: "history" }, // -> 100
      sentiment: { score: 5, count: 1, method: "claude" }, // -> 100
    })!;
    assert.equal(high.score, 100); // 0.5 * 99.70 + 0.2 * 100 + 0.3 * 100 = 99.85 -> 100
    assert.equal(high.parts[1].value, 100);

    const low = computeCompanyScore({
      ...base,
      reviews: { count: 500, average: 1 }, // (500 + 9) / 503 = 1.012 -> 0.30
      stock: { score: -50, detail: "", basis: "history" }, // -> 0
      sentiment: { score: -5, count: 1, method: "claude" }, // -> 0
    })!;
    assert.equal(low.score, 0); // 0.5 * 0.30 = 0.15 -> 0
    assert.equal(low.parts[1].value, 0);
  });
});

describe("computeCompanyScore: missing parts are left out and the weights re-normalised", () => {
  it("a private company (no stock, no headlines): the reviews alone decide, with weight 1", () => {
    const result = computeCompanyScore({ ...base, stock: null, sentiment: null })!;
    assert.equal(result.score, 69); // 69.23 rounds to 69
    assert.equal(result.parts.length, 1);
    assert.equal(result.parts[0].weight, 1);
    assert.deepEqual(result.missing, [
      { key: "stock", label: "Stock trend", reason: "Not publicly traded." },
      { key: "sentiment", label: "News sentiment", reason: "No headlines." },
    ]);
  });

  it("no stock: reviews 0.5/0.8 = 0.625 and sentiment 0.3/0.8 = 0.375", () => {
    const result = computeCompanyScore({ ...base, stock: null })!;
    assertClose(result.parts[0].weight, 0.625, "reviews weight");
    assertClose(result.parts[1].weight, 0.375, "sentiment weight");
    assert.equal(result.score, 71); // 0.625 * 69.2308 + 0.375 * 75 = 43.27 + 28.13 = 71.39
    assert.deepEqual(result.missing.map((m) => m.key), ["stock"]);
  });

  it("no headlines: reviews 0.5/0.7 and stock 0.2/0.7", () => {
    const result = computeCompanyScore({ ...base, sentiment: null })!;
    assertClose(result.parts[0].weight, 5 / 7, "reviews weight");
    assertClose(result.parts[1].weight, 2 / 7, "stock weight");
    assert.equal(result.score, 72); // 5/7 * 69.2308 + 2/7 * 80 = 49.45 + 22.86 = 72.31
    assert.deepEqual(result.missing.map((m) => m.key), ["sentiment"]);
  });

  it("a proxy-based stock trend counts for 10% instead of 20%, with the others re-normalised over 0.9", () => {
    const result = computeCompanyScore({ ...base, stock: { score: 80, detail: "proxy", basis: "proxy" } })!;
    assertClose(result.parts[0].weight, 0.5 / 0.9, "reviews weight");
    assertClose(result.parts[1].weight, 0.1 / 0.9, "stock weight");
    assertClose(result.parts[2].weight, 0.3 / 0.9, "sentiment weight");
    assert.equal(result.score, 72); // (34.6154 + 8 + 22.5) / 0.9 = 72.35
  });

  it("the weights of the parts that are present always add up to 1, whichever parts are missing", () => {
    const cases: Partial<ScoreInputs>[] = [{}, { stock: null }, { sentiment: null }, { stock: null, sentiment: null }];
    for (const [i, overrides] of cases.entries()) {
      const total = computeCompanyScore({ ...base, ...overrides })!.parts.reduce((sum, p) => sum + p.weight, 0);
      assertClose(total, 1, `case ${i}`);
    }
  });
});

describe("computeCompanyScore: no reviews, no score", () => {
  it("returns null for missing or zero reviews, even with market data", () => {
    assert.equal(computeCompanyScore({ ...base, reviews: null }), null);
    assert.equal(computeCompanyScore({ ...base, reviews: { count: 0, average: 0 } }), null);
  });

  it("returns a score from a single review (pulled towards neutral)", () => {
    // 1 review of 5 stars: 62.5. One enthusiastic review must not mean 100.
    const result = computeCompanyScore({ ...base, reviews: { count: 1, average: 5 }, stock: null, sentiment: null })!;
    assert.equal(result.score, 63); // 62.5 rounds up
  });
});

describe("computeCompanyScore: the explanation text", () => {
  const reviewsDetail = (count: number, average: number) => computeCompanyScore({ ...base, reviews: { count, average } })!.parts[0].detail;
  const sentimentDetail = (score: number, count = 3, method: "claude" | "word-list" = "claude") =>
    computeCompanyScore({ ...base, sentiment: { score, count, method } })!.parts[2].detail;

  it("states the average to one decimal and the number of reviews", () => {
    assert.match(reviewsDetail(10, 4), /^4\.0 out of 5 on average from 10 reviews\./);
    assert.match(reviewsDetail(7, 3.456), /^3\.5 out of 5 on average from 7 reviews\./);
  });

  it("says '1 review' (singular) for one review", () => {
    assert.match(reviewsDetail(1, 5), /from 1 review\b/);
    assert.doesNotMatch(reviewsDetail(1, 5), /1 reviews/);
  });

  it("warns that the score stays near neutral when there are fewer than 5 reviews, and not from 5 on", () => {
    assert.match(reviewsDetail(4, 5), /few reviews/);
    assert.doesNotMatch(reviewsDetail(5, 5), /few reviews/);
  });

  it("describes sentiment in words, with the exact cut-offs at 0.35, 0.1, -0.1 and -0.35", () => {
    const cases: [score: number, words: string][] = [
      [1, "mostly positive"],
      [0.35, "mostly positive"], // at the boundary
      [0.34, "leaning positive"],
      [0.1, "leaning positive"], // at the boundary
      [0.09, "mixed or neutral"],
      [0, "mixed or neutral"],
      [-0.09, "mixed or neutral"],
      [-0.1, "leaning negative"], // at the boundary
      [-0.34, "leaning negative"],
      [-0.35, "mostly negative"], // at the boundary
      [-1, "mostly negative"],
    ];
    for (const [score, words] of cases) assert.ok(sentimentDetail(score).includes(words), `${score} should read "${words}", got: ${sentimentDetail(score)}`);
  });

  it("counts headlines (singular for one) and says who scored them", () => {
    assert.match(sentimentDetail(0, 1), /^1 recent headline,/);
    assert.match(sentimentDetail(0, 5), /^5 recent headlines,/);
    assert.match(sentimentDetail(0, 5, "claude"), /scored by Claude\)\.$/);
    assert.match(sentimentDetail(0, 5, "word-list"), /scored with a word list\)\.$/);
  });

  it("passes the stock trend's own explanation through unchanged", () => {
    const result = computeCompanyScore({ ...base, stock: { score: 50, detail: "Share price +10.0% over the last 30 days.", basis: "history" } })!;
    assert.equal(result.parts[1].detail, "Share price +10.0% over the last 30 days.");
  });
});
