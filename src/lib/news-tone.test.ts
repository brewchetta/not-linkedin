// Tests for the news tone summary (src/lib/news-tone.ts).
//
// Run them with:  npm test
// Like match.test.ts these use Node's built-in test runner, and news-tone.ts has
// no network or database code, so they run instantly.
import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_ARTICLES,
  MIN_DAYS_COVERED,
  hasEnoughCoverage,
  parseArticles,
  parseGdeltDate,
  parseTimeline,
  summarizeTone,
} from "./news-tone.ts";

// "Today" is pinned so the tests give the same answer on any day.
const NOW = Date.UTC(2026, 11, 3); // 3 December 2026
const DAY = 24 * 60 * 60 * 1000;

// Builds a GDELT-style point for `daysAgo` days before NOW.
const point = (daysAgo: number, value: number) => {
  const d = new Date(NOW - daysAgo * DAY);
  const pad = (n: number) => String(n).padStart(2, "0");
  return { date: `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T000000Z`, value };
};

// `count` points all with the same tone, starting `startDaysAgo` days back.
const run = (count: number, startDaysAgo: number, value: number) =>
  Array.from({ length: count }, (_, i) => point(startDaysAgo + i, value));

test("parseGdeltDate reads GDELT's compact dates and rejects junk", () => {
  assert.equal(parseGdeltDate("20261203T000000Z"), Date.UTC(2026, 11, 3));
  assert.equal(parseGdeltDate("2026-12-03"), null);
  assert.equal(parseGdeltDate(undefined), null);
});

test("parseTimeline keeps good points and skips malformed ones", () => {
  const json = {
    timeline: [
      {
        series: "Average Tone",
        data: [
          { date: "20260607T000000Z", value: 0.35 },
          { date: "not a date", value: 1 },
          { date: "20260608T000000Z", value: "high" },
          { date: "20260609T000000Z", value: Number.NaN },
          null,
        ],
      },
    ],
  };
  assert.deepEqual(parseTimeline(json), [{ date: "20260607T000000Z", value: 0.35 }]);
});

test("parseTimeline copes with empty or unexpected responses", () => {
  assert.deepEqual(parseTimeline({}), []);
  assert.deepEqual(parseTimeline(null), []);
  assert.deepEqual(parseTimeline({ timeline: [] }), []);
  assert.deepEqual(parseTimeline({ timeline: [{ data: "nope" }] }), []);
});

test("no points means no summary", () => {
  assert.equal(summarizeTone([], NOW), null);
});

test("the average is the mean of the daily values and picks a label", () => {
  const s = summarizeTone([...run(10, 0, 3), ...run(10, 100, 1)], NOW)!;
  assert.equal(s.avgTone, 2);
  assert.equal(s.label, "positive");
  assert.equal(summarizeTone(run(20, 0, 0.2), NOW)!.label, "mixed");
  assert.equal(summarizeTone(run(20, 0, -1.5), NOW)!.label, "negative");
});

test("a trend needs data on both sides and a big enough change", () => {
  // Recent days at -3, earlier days at +1: clearly declining.
  const declining = summarizeTone([...run(10, 0, -3), ...run(10, 100, 1)], NOW)!;
  assert.equal(declining.trend, "declining");
  assert.equal(declining.recentTone, -3);
  assert.equal(declining.earlierTone, 1);

  const improving = summarizeTone([...run(10, 0, 2), ...run(10, 100, -1)], NOW)!;
  assert.equal(improving.trend, "improving");

  // A 0.2 change is within the noise threshold.
  assert.equal(summarizeTone([...run(10, 0, 1.2), ...run(10, 100, 1)], NOW)!.trend, "steady");

  // Only recent data (nothing older than 60 days): can't compare, so no trend.
  const recentOnly = summarizeTone(run(20, 0, 2), NOW)!;
  assert.equal(recentOnly.trend, null);
  assert.equal(recentOnly.earlierTone, null);

  // Too few recent days (3 < 5) to trust a "recent" average.
  assert.equal(summarizeTone([...run(3, 0, -5), ...run(20, 100, 1)], NOW)!.trend, null);
});

test("hasEnoughCoverage requires MIN_DAYS_COVERED covered days", () => {
  assert.equal(hasEnoughCoverage(null), false);
  assert.equal(hasEnoughCoverage(summarizeTone(run(MIN_DAYS_COVERED - 1, 0, 1), NOW)), false);
  assert.equal(hasEnoughCoverage(summarizeTone(run(MIN_DAYS_COVERED, 0, 1), NOW)), true);
});

test("parseArticles keeps only safe links, dedupes titles and formats dates", () => {
  const json = {
    articles: [
      { url: "https://example.com/a", title: "  Acme   opens new plant ", domain: "example.com", seendate: "20261201T120000Z" },
      // Same headline syndicated on another site: dropped.
      { url: "https://other.com/a", title: "acme opens new plant", domain: "other.com", seendate: "20261201T130000Z" },
      // Dangerous or non-web links: dropped.
      { url: "javascript:alert(1)", title: "Click me", domain: "evil.com" },
      { url: "ftp://example.com/file", title: "FTP", domain: "example.com" },
      // Missing or empty title: dropped.
      { url: "https://example.com/b", title: "   " },
      { url: "https://example.com/c" },
      // Unreadable date: kept, but with no date.
      { url: "https://example.com/d", title: "Acme hires", domain: "example.com", seendate: "yesterday" },
      null,
    ],
  };
  assert.deepEqual(parseArticles(json), [
    { title: "Acme opens new plant", url: "https://example.com/a", domain: "example.com", date: "2026-12-01" },
    { title: "Acme hires", url: "https://example.com/d", domain: "example.com", date: null },
  ]);
});

test("parseArticles caps the list and copes with junk input", () => {
  const many = {
    articles: Array.from({ length: 30 }, (_, i) => ({ url: `https://example.com/${i}`, title: `Story ${i}`, domain: "example.com" })),
  };
  assert.equal(parseArticles(many).length, MAX_ARTICLES);
  assert.deepEqual(parseArticles({}), []);
  assert.deepEqual(parseArticles(null), []);
  assert.deepEqual(parseArticles({ articles: "nope" }), []);
});
