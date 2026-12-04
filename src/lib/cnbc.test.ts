// Tests for the CNBC quote-page parser (src/lib/cnbc.ts).
//
// Run them with:  npm test
// These never touch the network: they feed parseCnbcQuotePage() a small HTML
// string written by hand to look like the structure of a real CNBC quote page
// (we don't copy CNBC's actual page into our repo). To check the REAL page, run
// the live script instead:  npm run scrape:cnbc -- XEL
import test from "node:test";
import assert from "node:assert/strict";
import {
  cnbcAlternateSpelling,
  dedupeNews,
  extractEmbeddedJson,
  normalizeTicker,
  parseCnbcQuotePage,
  MAX_NEWS_ITEMS,
} from "./cnbc.ts";

// Builds a fake quote page around whatever data object a test wants. The extra
// scripts before/after are there on purpose: the parser must ignore them.
function page(data: unknown): string {
  return `<html><head><script>window.other={"a":1};</script></head><body>
<script>window.__s_data=${JSON.stringify(data)};window.__next="x";</script>
<script>var tail = {"b": "};"};</script></body></html>`;
}

// A typical, complete page's data (values are made up).
const sample = {
  routing: { note: "a string with braces } and }; inside it" },
  quote: {
    data: [
      {
        symbol: "ACME",
        name: "Acme Corp",
        exchange: "NYSE",
        currencyCode: "USD",
        last: "10.50",
        change: "-0.25",
        change_pct: "-2.33%",
        changetype: "DOWN",
        last_time: "2026-12-04T10:45:08.777-0500",
        volume: "1,000",
        mktcapView: "1.2B",
        pe: "", // empty values should become null
      },
    ],
    companyData: { industryClassification: "Widgets" },
    news: {
      latestNews: [
        { headline: "Acme beats estimates", title: "ignored", url: "https://www.cnbc.com/a.html", datePublished: "2026-11-09T19:54:56+0000", premium: false },
        { headline: "Pro analysis", url: "https://www.cnbc.com/pro.html", premium: true },
        { headline: "Sneaky", url: "javascript:alert(1)" }, // must be dropped
      ],
      latestPartnerNews: [
        // Partner items have no `headline`, only `title`.
        { headline: null, title: "Analyst raises Acme target", url: "https://www.tipranks.com/news/acme" },
        { title: "Duplicate of CNBC story", url: "https://www.cnbc.com/a.html" }, // same URL: dropped
      ],
    },
  },
};

test("reads the quote fields into our own shape", () => {
  const snap = parseCnbcQuotePage(page(sample));
  assert.ok(snap);
  assert.equal(snap.quote.symbol, "ACME");
  assert.equal(snap.quote.name, "Acme Corp");
  assert.equal(snap.quote.last, "10.50");
  assert.equal(snap.quote.changePct, "-2.33%");
  assert.equal(snap.quote.direction, "DOWN");
  assert.equal(snap.quote.marketCap, "1.2B");
  assert.equal(snap.quote.industry, "Widgets");
  assert.equal(snap.quote.peRatio, null); // "" -> null
  assert.equal(snap.quote.dividendYield, null); // missing -> null
  assert.equal(snap.quote.lastTime, "2026-12-04T15:45:08.777Z"); // normalized to UTC ISO
});

test("news: CNBC first, partner titles used, unsafe links and duplicates dropped", () => {
  const snap = parseCnbcQuotePage(page(sample));
  assert.ok(snap);
  assert.deepEqual(
    snap.news.map((n) => [n.title, n.source, n.premium]),
    [
      ["Acme beats estimates", "CNBC", false],
      ["Pro analysis", "CNBC", true],
      ["Analyst raises Acme target", "tipranks.com", false],
    ],
  );
  assert.equal(snap.news[0].publishedAt, "2026-11-09T19:54:56.000Z");
  assert.ok(snap.news.every((n) => n.url.startsWith("https://")));
});

test("keeps at most MAX_NEWS_ITEMS headlines", () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ title: `Story ${i}`, url: `https://example.com/${i}` }));
  const data = { quote: { ...sample.quote, news: { latestPartnerNews: many } } };
  const snap = parseCnbcQuotePage(page(data));
  assert.equal(snap?.news.length, MAX_NEWS_ITEMS);
});

test("returns null when the page has no quote data", () => {
  assert.equal(parseCnbcQuotePage("<html>Not found</html>"), null);
  assert.equal(parseCnbcQuotePage(page({ quote: { data: [] } })), null);
  assert.equal(parseCnbcQuotePage(page({ quote: { data: [{ symbol: "X" }] } })), null); // no name
});

test("extractEmbeddedJson finds the real end of the object, not a '};' inside a string", () => {
  const html = `<script>window.x={"s":"};{\\"}","n":{"k":[1,2]}};</script>`;
  assert.deepEqual(extractEmbeddedJson(html, "window.x="), { s: '};{"}', n: { k: [1, 2] } });
  assert.equal(extractEmbeddedJson(html, "window.missing="), null);
  // CNBC sometimes writes JavaScript's `undefined` (not valid JSON); it becomes null,
  // but the word inside a string is left alone.
  const js = `window.x={"latestVideo":undefined,"list":[undefined,1],"s":"undefined"};`;
  assert.deepEqual(extractEmbeddedJson(js, "window.x="), { latestVideo: null, list: [null, 1], s: "undefined" });
  assert.equal(extractEmbeddedJson("window.x={\"never\":\"closed\"", "window.x="), null);
});

test("normalizeTicker cleans up input and rejects anything that isn't a ticker", () => {
  assert.equal(normalizeTicker(" xel "), "XEL");
  assert.equal(normalizeTicker("brk.a"), "BRK.A");
  assert.equal(normalizeTicker(""), null);
  assert.equal(normalizeTicker("XEL/../admin"), null); // can't change the URL path
  assert.equal(normalizeTicker("XEL?x=1"), null);
  assert.equal(normalizeTicker(".SPX"), null); // must start with a letter or digit
  assert.equal(normalizeTicker("ABCDEFGHIJKLM"), null); // 13 chars: too long
});

test("cnbcAlternateSpelling: dash share classes get a dot, foreign markets don't", () => {
  // Share class: one letter after the dash -> CNBC's dot spelling.
  assert.equal(cnbcAlternateSpelling("BRK-B"), "BRK.B");
  assert.equal(cnbcAlternateSpelling("BF-B"), "BF.B");
  // Two letters after the dash is a CNBC market code (London), which already works.
  assert.equal(cnbcAlternateSpelling("VOD-GB"), null);
  // Already dotted, or no separator at all: nothing to retry.
  assert.equal(cnbcAlternateSpelling("BRK.B"), null);
  assert.equal(cnbcAlternateSpelling("NVDA"), null);
});

test("same title at different links: keep only the most recent version", () => {
  // Shorthand for a CNBC headline.
  const item = (title: string, url: string, publishedAt: string | null) => ({
    title, url: `https://www.cnbc.com/${url}`, publishedAt, source: "CNBC", premium: false,
  });
  const result = dedupeNews([
    item("TechCheck Evening Edition", "older", "2026-09-11T18:26:22.000Z"),
    item("Another story", "other", "2026-09-10T00:00:00.000Z"),
    // Same title (different case/spacing), newer: replaces the first, in its spot.
    item("TechCheck  evening edition", "newer", "2026-09-11T18:27:27.000Z"),
    // Same title but OLDER than what we kept: ignored.
    item("TechCheck Evening Edition", "oldest", "2026-09-01T00:00:00.000Z"),
    // An undated copy never beats a dated one.
    item("Another story", "undated", null),
    null, // unusable items are skipped
  ]);
  assert.deepEqual(result.map((n) => n.url.replace("https://www.cnbc.com/", "")), ["newer", "other"]);
});

test("removed duplicates make room: still up to MAX_NEWS_ITEMS distinct headlines", () => {
  // 2 copies of one story followed by 15 distinct ones.
  const latestNews = [
    { headline: "Repeated", url: "https://www.cnbc.com/r1", datePublished: "2026-01-01T00:00:00+0000" },
    { headline: "Repeated", url: "https://www.cnbc.com/r2", datePublished: "2026-01-02T00:00:00+0000" },
    ...Array.from({ length: 15 }, (_, i) => ({ headline: `Story ${i}`, url: `https://www.cnbc.com/${i}` })),
  ];
  const snap = parseCnbcQuotePage(page({ quote: { ...sample.quote, news: { latestNews } } }));
  assert.equal(snap?.news.length, MAX_NEWS_ITEMS);
  assert.equal(snap?.news[0].url, "https://www.cnbc.com/r2"); // the newer copy
  assert.equal(snap?.news.filter((n) => n.title === "Repeated").length, 1);
});
