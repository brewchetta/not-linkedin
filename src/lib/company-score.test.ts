// Tests for the aggregate score (company-score.ts), stock trend (stock-trend.ts) and
// headline sentiment (sentiment.ts). Run with `npm test`.
import test from "node:test";
import assert from "node:assert/strict";
import { computeCompanyScore, reviewsToScore, sentimentToScore, STOCK_PROXY_WEIGHT, WEIGHTS, type ScoreInputs } from "./company-score.ts";
import { parseNumber, stockTrend } from "./stock-trend.ts";
import { parseSentimentReply, scoreHeadlines, scoreWithWordList, summarizeSentiment } from "./sentiment.ts";

// ---------- company-score ----------

const base: ScoreInputs = {
  reviews: { count: 10, average: 4 },
  stock: { score: 80, detail: "up", basis: "history" },
  sentiment: { score: 0.5, count: 8, method: "claude" },
  stockMissingReason: "Not publicly traded.",
  sentimentMissingReason: "No headlines.",
};

test("weights add up to 1", () => {
  assert.equal(WEIGHTS.reviews + WEIGHTS.stock + WEIGHTS.sentiment, 1);
});

test("combines all three parts with the 50/20/30 weights", () => {
  const s = computeCompanyScore(base)!;
  const reviews = reviewsToScore(10, 4);
  const expected = Math.round(reviews * 0.5 + 80 * 0.2 + sentimentToScore(0.5) * 0.3);
  assert.equal(s.score, expected);
  assert.equal(s.parts.length, 3);
  assert.equal(s.missing.length, 0);
});

test("re-normalises when stock and sentiment are missing (private company)", () => {
  const s = computeCompanyScore({ ...base, stock: null, sentiment: null })!;
  assert.equal(s.score, Math.round(reviewsToScore(10, 4)));
  assert.equal(s.parts.length, 1);
  assert.equal(s.parts[0].weight, 1);
  assert.deepEqual(s.missing.map((m) => m.key), ["stock", "sentiment"]);
});

test("a proxy-based stock trend counts for only 10%, with the others re-normalised", () => {
  const s = computeCompanyScore({ ...base, stock: { score: 80, detail: "proxy", basis: "proxy" } })!;
  const stock = s.parts.find((p) => p.key === "stock")!;
  const total = 0.5 + STOCK_PROXY_WEIGHT + 0.3;
  assert.ok(Math.abs(stock.weight - STOCK_PROXY_WEIGHT / total) < 1e-9);
  assert.ok(Math.abs(s.parts.reduce((sum, p) => sum + p.weight, 0) - 1) < 1e-9);
  // Less stock influence than with a real trend.
  const real = computeCompanyScore(base)!.parts.find((p) => p.key === "stock")!;
  assert.ok(stock.weight < real.weight);
});

test("re-normalised weights always sum to 1", () => {
  const s = computeCompanyScore({ ...base, sentiment: null })!;
  assert.ok(Math.abs(s.parts.reduce((sum, p) => sum + p.weight, 0) - 1) < 1e-9);
});

test("no reviews means no score, even with market data", () => {
  assert.equal(computeCompanyScore({ ...base, reviews: null }), null);
  assert.equal(computeCompanyScore({ ...base, reviews: { count: 0, average: 0 } }), null);
});

test("a single 5-star review is pulled toward neutral", () => {
  assert.ok(reviewsToScore(1, 5) < 70);
  assert.ok(reviewsToScore(1, 5) > 50);
  assert.ok(reviewsToScore(100, 5) > 95);
});

test("scores stay within 0-100", () => {
  const hi = computeCompanyScore({ ...base, reviews: { count: 500, average: 5 }, stock: { score: 999, detail: "", basis: "history" }, sentiment: { score: 5, count: 1, method: "claude" } })!;
  const lo = computeCompanyScore({ ...base, reviews: { count: 500, average: 1 }, stock: { score: -50, detail: "", basis: "history" }, sentiment: { score: -5, count: 1, method: "claude" } })!;
  assert.ok(hi.score <= 100 && lo.score >= 0);
});

// ---------- stock-trend ----------

test("parseNumber reads CNBC display strings", () => {
  assert.equal(parseNumber("1,234.50"), 1234.5);
  assert.equal(parseNumber("-0.19%"), -0.19);
  assert.equal(parseNumber("$82.25"), 82.25);
  assert.equal(parseNumber("52.794B"), null);
  assert.equal(parseNumber(""), null);
  assert.equal(parseNumber(null), null);
});

const quote = { last: "150", changePct: "1.0%", yearHigh: "200", yearLow: "100" };

test("proxy: near the top of the 52-week range scores higher than near the bottom", () => {
  const high = stockTrend({ ...quote, last: "195" }, [])!;
  const low = stockTrend({ ...quote, last: "105" }, [])!;
  assert.equal(high.basis, "proxy");
  assert.ok(high.score > low.score);
});

test("proxy falls back to whatever part exists, and to null with no price", () => {
  assert.ok(stockTrend({ last: "10", changePct: "5%", yearHigh: null, yearLow: null }, [])!.score > 50);
  assert.equal(stockTrend({ last: null, changePct: "5%", yearHigh: "2", yearLow: "1" }, []), null);
  assert.equal(stockTrend({ last: "10", changePct: null, yearHigh: null, yearLow: null }, []), null);
});

test("uses real history once the span is long enough", () => {
  const rising = [
    { day: "2026-05-01", last: 100 },
    { day: "2026-05-31", last: 110 },
  ];
  const r = stockTrend(quote, rising)!;
  assert.equal(r.basis, "history");
  assert.equal(r.score, 75); // +10% on a +/-20% scale
  const falling = [
    { day: "2026-05-31", last: 80 }, // unsorted on purpose
    { day: "2026-05-01", last: 100 },
  ];
  assert.equal(stockTrend(quote, falling)!.score, 0);
});

test("ignores history that is too short, and prices older than the window", () => {
  assert.equal(stockTrend(quote, [{ day: "2026-05-30", last: 1 }, { day: "2026-05-31", last: 2 }])!.basis, "proxy");
  const r = stockTrend(quote, [
    { day: "2026-01-01", last: 10 }, // far outside the 30-day window
    { day: "2026-05-10", last: 100 },
    { day: "2026-05-31", last: 100 },
  ])!;
  assert.equal(r.basis, "history");
  assert.equal(r.score, 50);
});

// ---------- sentiment ----------

test("word list scores good, bad and neutral headlines", () => {
  assert.ok(scoreWithWordList("Shares surge after company beats estimates") > 0);
  assert.ok(scoreWithWordList("Stock plunges as regulators open probe") < 0);
  assert.equal(scoreWithWordList("Company announces annual meeting date"), 0);
});

test("word list handles simple negation", () => {
  assert.ok(scoreWithWordList("Firm is not profitable") < 0);
  assert.ok(scoreWithWordList("No layoffs planned") > 0);
});

test("parses the model's reply and rejects bad ones", () => {
  assert.deepEqual(parseSentimentReply("[0.5, -1, 0]", 3), [0.5, -1, 0]);
  assert.deepEqual(parseSentimentReply('```json\n[2, -3]\n```', 2), [1, -1]); // clamped, fence ignored
  assert.equal(parseSentimentReply("[0.5]", 2), null); // wrong length
  assert.equal(parseSentimentReply('["a"]', 1), null); // not numbers
  assert.equal(parseSentimentReply("no json here", 1), null);
});

const headlines = [
  { title: "Stock surges on record profit", url: "https://a.test/1", publishedAt: "2026-06-01T00:00:00Z" },
  { title: "Company faces lawsuit and probe", url: "https://a.test/2", publishedAt: "2026-06-01T00:00:00Z" },
];

test("scoreHeadlines uses the word list without an API key", async () => {
  const data = await scoreHeadlines("Acme", headlines, undefined, new Date("2026-06-02T00:00:00Z"));
  assert.equal(data.method, "word-list");
  assert.ok(data.scores["https://a.test/1"] > 0);
  assert.ok(data.scores["https://a.test/2"] < 0);
});

test("summary weights newer headlines more and skips unscored ones", () => {
  const now = new Date("2026-06-15T00:00:00Z");
  const hs = [
    { title: "a", url: "u1", publishedAt: "2026-06-15T00:00:00Z" }, // today: weight 1
    { title: "b", url: "u2", publishedAt: "2026-06-01T00:00:00Z" }, // 14 days: weight 0.25
    { title: "c", url: "u3", publishedAt: null }, // not scored
  ];
  const s = summarizeSentiment(hs, { method: "claude", scoredAt: "", scores: { u1: 1, u2: -1 } }, now)!;
  assert.equal(s.count, 2);
  assert.ok(Math.abs(s.score - (1 - 0.25) / 1.25) < 1e-9);
  assert.equal(summarizeSentiment(hs, null, now), null);
  assert.equal(summarizeSentiment(hs, { method: "claude", scoredAt: "", scores: {} }, now), null);
});
