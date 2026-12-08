// Tests for src/lib/stock-trend.ts: `parseNumber` and `stockTrend`. Run with `npm test`.
//
// These tests pin down exact numbers and boundaries (is a span of exactly 14 days enough? is a price
// from exactly 30 days ago still inside the window?), because a small change (`<=` becoming `<`)
// there silently changes the stock score shown on every company page.
//
// HOW THE SCORE WORKS (so the expected numbers below make sense)
// - History branch: score = 50 + (return% / 20) * 50, clamped to 0..100. So +10% -> 75.
// - Proxy branch (not enough history yet): 70% weight on "how far up the 52-week range
//   is the price" and 30% on today's change, where today's change of +-5% is full scale.
import { describe, it } from "node:test";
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

// Like `stockTrend`, but a `null` answer fails the test with a clear message instead of a
// "cannot read properties of null" crash further down.
function trend(q: TrendQuote, history: HistoryPoint[]) {
  const result = stockTrend(q, history);
  assert.ok(result, "stockTrend returned null, but a score was expected");
  return result;
}

// A history of two points, `first` closing price on 1 May and `last` on 31 May (a 30-day span).
const may = (first: number, last: number): HistoryPoint[] => [
  { day: "2026-05-01", last: first },
  { day: "2026-05-31", last },
];

describe("parseNumber", () => {
  it("accepts signs, thousands separators, dollar and percent signs, and spaces", () => {
    const cases: [text: string, expected: number][] = [
      ["+1.2%", 1.2],
      ["-0.19%", -0.19],
      ["$82.25", 82.25],
      ["-3", -3],
      ["  $1,234.50 ", 1234.5],
      ["1 234", 1234], // spaces are stripped like commas
      ["0", 0], // zero is a real number, not "missing"
    ];
    for (const [text, expected] of cases) assert.equal(parseNumber(text), expected, JSON.stringify(text));
  });

  it("returns null for anything that isn't a plain decimal number", () => {
    // These matter because CNBC sends display strings: "N/A" or "52.794B" must never become a number.
    for (const text of ["N/A", "52.794B", "1.2.3", "1e5", "abc", "12abc", "--5", ".5", "5.", "Infinity", "NaN", ""]) {
      assert.equal(parseNumber(text), null, `expected null for ${JSON.stringify(text)}`);
    }
    assert.equal(parseNumber(null), null);
    assert.equal(parseNumber(undefined), null);
  });
});

describe("stockTrend: history", () => {
  it("scores a gain of FULL_SCALE_RETURN_PCT (20%) as 100, and clamps bigger gains and losses to 100 and 0", () => {
    assert.equal(FULL_SCALE_RETURN_PCT, 20);
    assert.equal(trend(quote, may(100, 120)).score, 100); // +20%: the top of the scale
    assert.equal(trend(quote, may(100, 150)).score, 100); // +50% must be clamped, not 175
    assert.equal(trend(quote, may(100, 50)).score, 0); // -50% must be clamped, not -75
  });

  it("maps returns onto the scale: +10% is 75, no change is 50, -10% is 25", () => {
    assert.equal(trend(quote, may(100, 110)).score, 75);
    assert.equal(trend(quote, may(80, 80)).score, 50);
    assert.equal(trend(quote, may(100, 90)).score, 25);
  });

  it("counts a span of exactly MIN_HISTORY_SPAN_DAYS as enough, and one day less as not enough", () => {
    assert.equal(MIN_HISTORY_SPAN_DAYS, 14);
    // 2026-05-17 -> 2026-05-31 is 14 days: counts as real history.
    const exactly = trend(quote, [{ day: "2026-05-17", last: 100 }, { day: "2026-05-31", last: 110 }]);
    assert.equal(exactly.basis, "history");
    // 2026-05-18 -> 2026-05-31 is 13 days: not enough, so we fall back to the proxy.
    const tooShort = trend(quote, [{ day: "2026-05-18", last: 100 }, { day: "2026-05-31", last: 110 }]);
    assert.equal(tooShort.basis, "proxy");
  });

  it("counts a price from exactly TREND_WINDOW_DAYS ago as inside the window, and one day older as outside", () => {
    assert.equal(TREND_WINDOW_DAYS, 30);
    const r = trend(quote, [
      { day: "2026-04-30", last: 50 }, // 31 days before the newest point: must be ignored
      { day: "2026-05-01", last: 100 }, // exactly 30 days before: the start of the window
      { day: "2026-05-31", last: 110 },
    ]);
    // If 04-30 had been used the return would be +120% (score 100). Using 05-01 gives +10% -> 75.
    assert.equal(r.basis, "history");
    assert.equal(r.score, 75);
    assert.equal(r.detail, "Share price +10.0% over the last 30 days.");
  });

  it("says '+' for gains and a real minus sign (U+2212, not a hyphen) for losses, with the span in days", () => {
    assert.equal(trend(quote, may(100, 110)).detail, "Share price +10.0% over the last 30 days.");
    assert.equal(trend(quote, may(100, 80)).detail, "Share price −20.0% over the last 30 days.");
  });

  it("ignores prices that are zero, negative or not finite", () => {
    // Bad rows are dropped first, so these leftovers are still valid history: 100 -> 110 = +10%.
    const r = trend(quote, [
      { day: "2026-05-01", last: 100 },
      { day: "2026-05-10", last: 0 },
      { day: "2026-05-15", last: -5 },
      { day: "2026-05-20", last: Number.NaN },
      { day: "2026-05-25", last: Number.POSITIVE_INFINITY },
      { day: "2026-05-31", last: 110 },
    ]);
    assert.equal(r.basis, "history");
    assert.equal(r.score, 75);
  });

  it("falls back to the proxy when bad prices leave fewer than two points (or there is no history)", () => {
    const badPrices = [
      { day: "2026-05-01", last: 0 },
      { day: "2026-05-15", last: Number.NaN },
      { day: "2026-05-31", last: 100 },
    ];
    assert.equal(trend(quote, badPrices).basis, "proxy");
    assert.equal(trend(quote, [{ day: "2026-05-31", last: 100 }]).basis, "proxy"); // a single point
    assert.equal(trend(quote, []).basis, "proxy");
  });

  it("doesn't need today's quote at all", () => {
    const r = trend(emptyQuote, may(100, 110));
    assert.equal(r.basis, "history");
    assert.equal(r.score, 75);
  });

  it("accepts points in any order (they are sorted by day first)", () => {
    // The database returns history newest-first or oldest-first depending on the query, so the
    // result must not depend on the order of the input.
    const oldestFirst = [{ day: "2026-05-01", last: 100 }, { day: "2026-05-15", last: 90 }, { day: "2026-05-31", last: 110 }];
    const newestFirst = [...oldestFirst].reverse();
    const shuffled = [oldestFirst[1], oldestFirst[2], oldestFirst[0]];
    for (const input of [oldestFirst, newestFirst, shuffled]) {
      const result = trend(quote, input);
      assert.equal(result.score, 75, JSON.stringify(input.map((p) => p.day)));
      assert.equal(result.basis, "history");
    }
    // Falling, newest first: 100 -> 80 is -20%, the very bottom of the scale (50 + (-20 / 20) * 50 = 0).
    assert.equal(trend(quote, [{ day: "2026-05-31", last: 80 }, { day: "2026-05-01", last: 100 }]).score, 0);
  });

  it("doesn't reorder or change the caller's array", () => {
    // stockTrend sorts, but it must sort a COPY. If it sorted in place, the caller's data
    // (which comes straight from the database and may be reused) would change under it.
    const input: HistoryPoint[] = [
      { day: "2026-05-31", last: 110 },
      { day: "2026-05-01", last: 100 },
    ];
    const before = JSON.parse(JSON.stringify(input));
    trend(quote, input);
    assert.deepEqual(input, before);
  });
});

describe("stockTrend: proxy (not enough history yet)", () => {
  it("blends the 52-week position (70%) and today's change (30%) exactly", () => {
    // Position: (150 - 100) / (200 - 100) = 0.5 -> 50. Day: 50 + (1 / 5) * 50 = 60.
    // Blend: 50 * 0.7 + 60 * 0.3 = 53.
    const r = trend(quote, []);
    assert.equal(r.basis, "proxy");
    assert.equal(r.score, 53);
    assert.equal(
      r.detail,
      "50% of the way up its 52-week range, +1.00% today. A longer trend appears once we've recorded about a month of prices.",
    );
  });

  it("with only the 52-week range, the score is the position itself", () => {
    const r = trend({ last: "190", changePct: null, yearHigh: "200", yearLow: "100" }, []);
    assert.equal(r.score, 90); // weights are re-normalised, so a single part isn't scaled down by 0.7
    assert.match(r.detail, /^90% of the way up its 52-week range\. /);
    assert.doesNotMatch(r.detail, /today/);
  });

  it("with only today's change, the score comes from the day and the detail omits the range", () => {
    const r = trend({ last: "10", changePct: "-2.5%", yearHigh: null, yearLow: null }, []);
    assert.equal(r.score, 25); // 50 + (-2.5 / 5) * 50
    assert.match(r.detail, /^−2\.50% today\. /);
    assert.doesNotMatch(r.detail, /52-week/);
  });

  it("clamps a price outside the 52-week range to the top or bottom of it", () => {
    const above = trend({ last: "250", changePct: null, yearHigh: "200", yearLow: "100" }, []);
    const below = trend({ last: "50", changePct: null, yearHigh: "200", yearLow: "100" }, []);
    assert.equal(above.score, 100);
    assert.equal(below.score, 0);
  });

  it("clamps a huge one-day move to 0..100", () => {
    assert.equal(trend({ last: "10", changePct: "50%", yearHigh: null, yearLow: null }, []).score, 100);
    assert.equal(trend({ last: "10", changePct: "-50%", yearHigh: null, yearLow: null }, []).score, 0);
  });

  it("ignores a 52-week range where high is not above low", () => {
    // high === low would divide by zero; high < low is nonsense data. Either way only the day counts.
    for (const [yearHigh, yearLow] of [["100", "100"], ["90", "100"]]) {
      const r = trend({ last: "100", changePct: "5%", yearHigh, yearLow }, []);
      assert.equal(r.score, 100, `high ${yearHigh} / low ${yearLow}`);
      assert.doesNotMatch(r.detail, /52-week/);
    }
  });

  it("returns null when there's no usable price, or nothing to base a score on", () => {
    assert.equal(stockTrend({ last: null, changePct: "5%", yearHigh: "2", yearLow: "1" }, []), null); // no price
    assert.equal(stockTrend({ last: "N/A", changePct: "1%", yearHigh: "2", yearLow: "1" }, []), null); // unreadable price
    assert.equal(stockTrend({ last: "10", changePct: null, yearHigh: null, yearLow: null }, []), null); // price only
    assert.equal(stockTrend({ last: "10", changePct: "N/A", yearHigh: "N/A", yearLow: "N/A" }, []), null); // all unreadable
  });
});
