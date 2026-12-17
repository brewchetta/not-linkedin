// Tests for src/lib/company-score-inputs.ts. Run with `npm test`.
//
// This file turns raw numbers into the inputs of the company score, and is shared by the profile's
// score card and the front-page scoreboard. Every expected value is worked out by hand, with the
// arithmetic in a comment: the tests never call the code under test to build their own expectation.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AVERAGE_KEYS, buildScoreInputs, reviewAverage, scoreBand } from "./company-score-inputs.ts";

describe("reviewAverage", () => {
  it("is 0 when there is no summary at all", () => {
    assert.equal(reviewAverage(null), 0);
    assert.equal(reviewAverage(undefined), 0);
  });

  it("is 0 when every average is missing (a company with no reviews has null averages)", () => {
    assert.equal(reviewAverage({}), 0);
    assert.equal(reviewAverage({ avg_overall: null, avg_culture: null }), 0);
  });

  it("is the plain mean of the six averages", () => {
    // (5 + 4 + 3 + 2 + 4 + 4) / 6 = 22 / 6
    const row = {
      avg_overall: 5,
      avg_culture: 4,
      avg_compensation: 3,
      avg_work_life_balance: 2,
      avg_management: 4,
      avg_career_growth: 4,
    };
    assert.ok(Math.abs(reviewAverage(row) - 22 / 6) < 1e-9);
  });

  it("accepts numeric strings (Postgres numeric arrives as text) and skips nulls", () => {
    // Only two averages are present: ("4.50" + 3) / 2 = 3.75. The nulls must not count as zeros.
    assert.equal(reviewAverage({ avg_overall: "4.50", avg_culture: 3, avg_management: null }), 3.75);
  });

  it("treats a genuine 0 as a value, not as missing", () => {
    // (0 + 4) / 2 = 2. If 0 were dropped as "falsy" the answer would be 4.
    assert.equal(reviewAverage({ avg_overall: 0, avg_culture: 4 }), 2);
  });

  it("lists exactly the six columns the database functions return", () => {
    assert.deepEqual([...AVERAGE_KEYS], [
      "avg_overall",
      "avg_culture",
      "avg_compensation",
      "avg_work_life_balance",
      "avg_management",
      "avg_career_growth",
    ]);
  });
});

describe("buildScoreInputs", () => {
  const NOW = new Date("2026-12-01T12:00:00Z");
  const noQuote = { last: null, changePct: null, yearHigh: null, yearLow: null };

  it("gives no reviews part when the count is 0 (no reviews = no score downstream)", () => {
    const inputs = buildScoreInputs({ reviewCount: 0, reviewAverage: 0, ticker: null, market: null, now: NOW });
    assert.equal(inputs.reviews, null);
  });

  it("passes the count and average through when there are reviews", () => {
    const inputs = buildScoreInputs({ reviewCount: 3, reviewAverage: 4, ticker: null, market: null, now: NOW });
    assert.deepEqual(inputs.reviews, { count: 3, average: 4 });
  });

  it("has no stock or sentiment part without market data", () => {
    const inputs = buildScoreInputs({ reviewCount: 3, reviewAverage: 4, ticker: "ABC", market: null, now: NOW });
    assert.equal(inputs.stock, null);
    assert.equal(inputs.sentiment, null);
  });

  it("explains a missing market part differently for private and listed companies", () => {
    const priv = buildScoreInputs({ reviewCount: 3, reviewAverage: 4, ticker: null, market: null, now: NOW });
    assert.equal(priv.stockMissingReason, "Not publicly traded.");
    assert.equal(priv.sentimentMissingReason, "Not publicly traded, so no market news.");
    const listed = buildScoreInputs({ reviewCount: 3, reviewAverage: 4, ticker: "ABC", market: null, now: NOW });
    assert.equal(listed.stockMissingReason, "Stock data isn't available right now.");
    assert.equal(listed.sentimentMissingReason, "No scored headlines right now.");
  });

  it("has no stock part when the snapshot has no quote (never scraped), but keeps the sentiment", () => {
    const inputs = buildScoreInputs({
      reviewCount: 3,
      reviewAverage: 4,
      ticker: "ABC",
      market: {
        quote: null,
        news: [{ title: "t", url: "u1", publishedAt: NOW.toISOString() }],
        sentiment: { method: "word-list", scoredAt: NOW.toISOString(), scores: { u1: 0.5 } },
        history: [],
      },
      now: NOW,
    });
    assert.equal(inputs.stock, null);
    assert.deepEqual(inputs.sentiment, { score: 0.5, count: 1, method: "word-list" });
  });

  it("builds a real 30-day stock trend from recorded prices", () => {
    // 100 on 1 Nov -> 110 on 1 Dec is +10% over 30 days (>= the 14 days needed), and +20% would be
    // the full scale, so the part is 50 + 10 / 20 * 50 = 75, and it is the "history" kind.
    const inputs = buildScoreInputs({
      reviewCount: 3,
      reviewAverage: 4,
      ticker: "ABC",
      market: {
        quote: { ...noQuote, last: "110" },
        news: [],
        sentiment: null,
        history: [
          { day: "2026-11-01", last: 100 },
          { day: "2026-12-01", last: 110 },
        ],
      },
      now: NOW,
    });
    assert.equal(inputs.stock?.score, 75);
    assert.equal(inputs.stock?.basis, "history");
  });

  it("scores sentiment only from headlines that have a stored score", () => {
    // Two headlines, only u1 scored (0.5, published right now so its recency weight is 1): the mean is 0.5 over 1.
    const inputs = buildScoreInputs({
      reviewCount: 3,
      reviewAverage: 4,
      ticker: "ABC",
      market: {
        quote: null,
        news: [
          { title: "a", url: "u1", publishedAt: NOW.toISOString() },
          { title: "b", url: "u2", publishedAt: NOW.toISOString() },
        ],
        sentiment: { method: "claude", scoredAt: NOW.toISOString(), scores: { u1: 0.5 } },
        history: [],
      },
      now: NOW,
    });
    assert.deepEqual(inputs.sentiment, { score: 0.5, count: 1, method: "claude" });
  });
});

describe("scoreBand", () => {
  // Both sides of both boundaries: 65 and 45.
  it("is yellow from 65 up", () => {
    assert.equal(scoreBand(65).burst, "band-high");
    assert.equal(scoreBand(100).bar, "bg-fg");
  });
  it("is bone from 45 to 64", () => {
    assert.equal(scoreBand(64).burst, "band-mid");
    assert.equal(scoreBand(45).bar, "bg-fg-soft");
  });
  it("is the low band below 45", () => {
    assert.equal(scoreBand(44).burst, "band-low");
    assert.equal(scoreBand(0).bar, "bg-bar-low");
  });
});

describe("matches the database", () => {
  // The two database functions the six averages come from must return exactly these columns.
  const sql0009 = readFileSync(new URL("../../supabase/migrations/0009_company_reviews.sql", import.meta.url), "utf8");
  const sql0024 = readFileSync(new URL("../../supabase/migrations/0024_company_scoreboard.sql", import.meta.url), "utf8");
  for (const key of AVERAGE_KEYS) {
    it(`${key} is returned by get_company_review_summary and get_scoreboard_inputs`, () => {
      assert.ok(sql0009.includes(key), `${key} missing from migration 0009`);
      assert.ok(sql0024.includes(key), `${key} missing from migration 0024`);
    });
  }
});
