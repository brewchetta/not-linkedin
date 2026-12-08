// Edge-case tests for src/lib/stock-trend.ts. Run with `npm test`.
//
// WHY THIS FILE EXISTS
// `company-score.test.ts` already walks through the main paths of `parseNumber` and
// `stockTrend` (that is why the coverage report shows this file at 100% of lines).
// But "every line ran" is not the same as "every behaviour is checked". Those tests only
// say things like "the score is higher than the other one". This file pins down the
// exact numbers and the boundaries (is a span of exactly 14 days enough? is a price from
// exactly 30 days ago still inside the window?), because those are the places where a
// small change (`<=` becoming `<`) silently changes what every company page shows.
//
// HOW THE SCORE WORKS (so the expected numbers below make sense)
// - History branch: score = 50 + (return% / 20) * 50, clamped to 0..100. So +10% -> 75.
// - Proxy branch (not enough history yet): 70% weight on "how far up the 52-week range
//   is the price" and 30% on today's change, where today's change of +-5% is full scale.
import test from "node:test";
import assert from "node:assert/strict";
import {
  FULL_SCALE_RETURN_PCT,
  MIN_HISTORY_SPAN_DAYS,
  TREND_WINDOW_DAYS,
  parseNumber,
  stockTrend,
  type HistoryPoint,
  type TrendQuote,
} from "./stock-trend.ts";

// A quote with a full 52-week range: 150 is exactly halfway between 100 and 200.
const quote: TrendQuote = { last: "150", changePct: "1.0%", yearHigh: "200", yearLow: "100" };

// A quote with nothing in it, to make sure the HISTORY branch doesn't need a price.
const emptyQuote: TrendQuote = { last: null, changePct: null, yearHigh: null, yearLow: null };

// ---------- parseNumber ----------

test("parseNumber accepts signs, thousands separators, dollar and percent signs, and spaces", () => {
  assert.equal(parseNumber("+1.2%"), 1.2);
  assert.equal(parseNumber("-3"), -3);
  assert.equal(parseNumber("  $1,234.50 "), 1234.5);
  assert.equal(parseNumber("1 234"), 1234); // spaces are stripped like commas
  assert.equal(parseNumber("0"), 0); // zero is a real number, not "missing"
});

test("parseNumber returns null for anything that isn't a plain decimal number", () => {
  // These matter because CNBC sends display strings: "N/A" or "52.794B" must never become a number.
  for (const text of ["N/A", "1.2.3", "1e5", "abc", "12abc", "--5", ".5", "5.", "Infinity", "NaN"]) {
    assert.equal(parseNumber(text), null, `expected null for ${JSON.stringify(text)}`);
  }
  assert.equal(parseNumber(undefined), null);
});

// ---------- stockTrend: history branch ----------

test("history: a gain at or beyond the full-scale return scores 100, and a bigger loss still floors at 0", () => {
  // +FULL_SCALE_RETURN_PCT (20%) is exactly the top of the scale.
  assert.equal(stockTrend(quote, [{ day: "2026-05-01", last: 100 }, { day: "2026-05-31", last: 120 }])!.score, 100);
  // +50% must be clamped to 100, not 175.
  assert.equal(stockTrend(quote, [{ day: "2026-05-01", last: 100 }, { day: "2026-05-31", last: 150 }])!.score, 100);
  // -50% must be clamped to 0, not -75.
  assert.equal(stockTrend(quote, [{ day: "2026-05-01", last: 100 }, { day: "2026-05-31", last: 50 }])!.score, 0);
  // Sanity check on the constant the expectations above rely on.
  assert.equal(FULL_SCALE_RETURN_PCT, 20);
});

test("history: no change in price is a neutral 50", () => {
  const flat = [{ day: "2026-05-01", last: 80 }, { day: "2026-05-31", last: 80 }];
  assert.equal(stockTrend(quote, flat)!.score, 50);
});

test("history: a span of exactly MIN_HISTORY_SPAN_DAYS is enough, one day less is not", () => {
  assert.equal(MIN_HISTORY_SPAN_DAYS, 14);
  // 2026-05-17 -> 2026-05-31 is 14 days: counts as real history.
  const exactly = stockTrend(quote, [{ day: "2026-05-17", last: 100 }, { day: "2026-05-31", last: 110 }])!;
  assert.equal(exactly.basis, "history");
  // 2026-05-18 -> 2026-05-31 is 13 days: not enough, so we fall back to the proxy.
  const tooShort = stockTrend(quote, [{ day: "2026-05-18", last: 100 }, { day: "2026-05-31", last: 110 }])!;
  assert.equal(tooShort.basis, "proxy");
});

test("history: a price from exactly TREND_WINDOW_DAYS ago is inside the window, one day older is not", () => {
  assert.equal(TREND_WINDOW_DAYS, 30);
  const r = stockTrend(quote, [
    { day: "2026-04-30", last: 50 }, // 31 days before the newest point: must be ignored
    { day: "2026-05-01", last: 100 }, // exactly 30 days before: the start of the window
    { day: "2026-05-31", last: 110 },
  ])!;
  // If 04-30 had been used the return would be +120% (score 100). Using 05-01 gives +10% -> 75.
  assert.equal(r.basis, "history");
  assert.equal(r.score, 75);
  assert.equal(r.detail, "Share price +10.0% over the last 30 days.");
});

test("history: detail text shows a plus sign for gains and a real minus sign for losses", () => {
  const up = stockTrend(quote, [{ day: "2026-05-01", last: 100 }, { day: "2026-05-31", last: 110 }])!;
  assert.equal(up.detail, "Share price +10.0% over the last 30 days.");
  const down = stockTrend(quote, [{ day: "2026-05-01", last: 100 }, { day: "2026-05-31", last: 80 }])!;
  // The minus is the typographic "−" (U+2212), not a hyphen, so it lines up with the "+" in the UI.
  assert.equal(down.detail, "Share price −20.0% over the last 30 days.");
});

test("history: prices that are zero, negative or not finite are ignored", () => {
  // Bad rows are dropped first, so these leftovers are still valid history: 100 -> 110 = +10%.
  const r = stockTrend(quote, [
    { day: "2026-05-01", last: 100 },
    { day: "2026-05-10", last: 0 },
    { day: "2026-05-15", last: -5 },
    { day: "2026-05-20", last: Number.NaN },
    { day: "2026-05-25", last: Number.POSITIVE_INFINITY },
    { day: "2026-05-31", last: 110 },
  ])!;
  assert.equal(r.basis, "history");
  assert.equal(r.score, 75);
});

test("history: if bad prices leave fewer than two points, we use the proxy instead", () => {
  const r = stockTrend(quote, [
    { day: "2026-05-01", last: 0 },
    { day: "2026-05-15", last: Number.NaN },
    { day: "2026-05-31", last: 100 },
  ])!;
  assert.equal(r.basis, "proxy");
  // A single point, or no history at all, behaves the same way.
  assert.equal(stockTrend(quote, [{ day: "2026-05-31", last: 100 }])!.basis, "proxy");
  assert.equal(stockTrend(quote, [])!.basis, "proxy");
});

test("history: the real trend doesn't need today's quote at all", () => {
  const r = stockTrend(emptyQuote, [{ day: "2026-05-01", last: 100 }, { day: "2026-05-31", last: 110 }])!;
  assert.equal(r.basis, "history");
  assert.equal(r.score, 75);
});

test("history: the caller's array is not reordered or changed", () => {
  // stockTrend sorts, but it must sort a COPY. If it sorted in place, the caller's data
  // (which comes straight from the database and may be reused) would change under it.
  const input: HistoryPoint[] = [
    { day: "2026-05-31", last: 110 },
    { day: "2026-05-01", last: 100 },
  ];
  const before = JSON.parse(JSON.stringify(input));
  stockTrend(quote, input);
  assert.deepEqual(input, before);
});

// ---------- stockTrend: proxy branch ----------

test("proxy: exact blend of 52-week position (70%) and today's change (30%)", () => {
  // Position: (150 - 100) / (200 - 100) = 0.5 -> 50. Day: 50 + (1 / 5) * 50 = 60.
  // Blend: 50 * 0.7 + 60 * 0.3 = 53.
  const r = stockTrend(quote, [])!;
  assert.equal(r.basis, "proxy");
  assert.equal(r.score, 53);
  assert.equal(
    r.detail,
    "50% of the way up its 52-week range, +1.00% today. " +
      "A longer trend appears once we've recorded about a month of prices.",
  );
});

test("proxy: with only the 52-week range, the score is the position itself", () => {
  const r = stockTrend({ last: "190", changePct: null, yearHigh: "200", yearLow: "100" }, [])!;
  assert.equal(r.score, 90); // weights are re-normalised, so a single part isn't scaled down by 0.7
  assert.match(r.detail, /^90% of the way up its 52-week range\. /);
  assert.doesNotMatch(r.detail, /today/);
});

test("proxy: with only today's change, the score comes from the day and the detail omits the range", () => {
  const r = stockTrend({ last: "10", changePct: "-2.5%", yearHigh: null, yearLow: null }, [])!;
  assert.equal(r.score, 25); // 50 + (-2.5 / 5) * 50
  assert.match(r.detail, /^−2\.50% today\. /);
  assert.doesNotMatch(r.detail, /52-week/);
});

test("proxy: a price outside the 52-week range is clamped to the top or bottom of it", () => {
  const above = stockTrend({ last: "250", changePct: null, yearHigh: "200", yearLow: "100" }, [])!;
  const below = stockTrend({ last: "50", changePct: null, yearHigh: "200", yearLow: "100" }, [])!;
  assert.equal(above.score, 100);
  assert.equal(below.score, 0);
});

test("proxy: a huge one-day move is clamped to 0..100", () => {
  const surge = stockTrend({ last: "10", changePct: "50%", yearHigh: null, yearLow: null }, [])!;
  const crash = stockTrend({ last: "10", changePct: "-50%", yearHigh: null, yearLow: null }, [])!;
  assert.equal(surge.score, 100);
  assert.equal(crash.score, 0);
});

test("proxy: a 52-week range where high is not above low is ignored", () => {
  // high === low would divide by zero; high < low is nonsense data. Either way only the day counts.
  for (const [yearHigh, yearLow] of [["100", "100"], ["90", "100"]]) {
    const r = stockTrend({ last: "100", changePct: "5%", yearHigh, yearLow }, [])!;
    assert.equal(r.score, 100, `high ${yearHigh} / low ${yearLow}`);
    assert.doesNotMatch(r.detail, /52-week/);
  }
});

test("proxy: unparseable text counts as missing, so 'N/A' fields don't produce a score", () => {
  assert.equal(stockTrend({ last: "N/A", changePct: "1%", yearHigh: "2", yearLow: "1" }, []), null);
  assert.equal(stockTrend({ last: "10", changePct: "N/A", yearHigh: "N/A", yearLow: "N/A" }, []), null);
});
