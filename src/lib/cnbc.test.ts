// Tests for the CNBC quote-page parser and downloader (src/lib/cnbc.ts).
//
// Run them with:  npm test
// These never touch the network. The parser tests feed parseCnbcQuotePage() a small HTML
// string written by hand to look like the structure of a real CNBC quote page
// (we don't copy CNBC's actual page into our repo). The downloader tests
// (fetchCnbcSnapshot, at the bottom of this file) replace `fetch` with a stub for the length
// of each test, so we can check which URLs we request and how every failure is reported.
// To check the REAL page, run the live script instead:  npm run scrape:cnbc -- XEL
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ALLOWED_IMAGE_HOSTS,
  MAX_IMAGE_URL_LENGTH,
  MAX_SUMMARY_LENGTH,
  cleanSummary,
  safeImageUrl,
  cnbcAlternateSpelling,
  cnbcQuoteUrl,
  dedupeNews,
  extractEmbeddedJson,
  fetchCnbcSnapshot,
  normalizeTicker,
  parseCnbcQuotePage,
  MAX_NEWS_ITEMS,
} from "./cnbc.ts";
import { fetchCall, fetchedUrls, stubFetch } from "./test-helpers.ts";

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
    title, url: `https://www.cnbc.com/${url}`, publishedAt, source: "CNBC", premium: false, image: null, summary: null,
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

// ---------- parser: more bad-input cases ----------

test("extractEmbeddedJson: braces that balance but aren't valid JSON give null, not an exception", () => {
  // Unquoted keys are valid JavaScript but not valid JSON. The page parser must treat this as
  // "couldn't read it" instead of crashing the company page.
  assert.equal(extractEmbeddedJson("window.x={a:1};", "window.x="), null);
  assert.equal(extractEmbeddedJson("window.x={'single': 'quotes'};", "window.x="), null);
  // A marker with no object after it at all.
  assert.equal(extractEmbeddedJson("window.x=42;", "window.x="), null);
});

test("news: only absolute https links survive (http, relative, malformed and non-string urls are dropped)", () => {
  // These links end up in <a href> on our pages, so anything but a full https URL is refused.
  const latestNews = [
    { headline: "Good", url: "https://www.cnbc.com/good" },
    { headline: "Plain http", url: "http://www.cnbc.com/insecure" },
    { headline: "Relative", url: "/relative/path" },
    { headline: "Not a URL", url: "not a url" },
    { headline: "Data URL", url: "data:text/html,<script>alert(1)</script>" },
    { headline: "Empty", url: "" },
    { headline: "Number", url: 42 },
    { headline: "Missing url" },
  ];
  const snap = parseCnbcQuotePage(page({ quote: { ...sample.quote, news: { latestNews } } }));
  assert.deepEqual(snap?.news.map((n) => n.title), ["Good"]);
});

// ---------- cnbcQuoteUrl ----------

test("cnbcQuoteUrl builds the quote-page address, and encodes anything odd as a second safety net", () => {
  assert.equal(cnbcQuoteUrl("XEL"), "https://www.cnbc.com/quotes/XEL");
  assert.equal(cnbcQuoteUrl("BRK.B"), "https://www.cnbc.com/quotes/BRK.B");
  // normalizeTicker() should have refused this already; the encoding is the backup.
  assert.equal(cnbcQuoteUrl("A/../B?x=1"), "https://www.cnbc.com/quotes/A%2F..%2FB%3Fx%3D1");
});

// ---------- fetchCnbcSnapshot (fetch stubbed) ----------

// A quote page that parses fine, and one that loads but has no data (CNBC changed its layout).
const goodPage = () => new Response(page(sample), { status: 200 });
const unreadablePage = () => new Response("<html>CNBC redesigned everything</html>", { status: 200 });

test("fetchCnbcSnapshot: a good page comes back as { ok: true, snapshot }", async (t) => {
  stubFetch(t, async () => goodPage());
  const result = await fetchCnbcSnapshot("ACME");
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.snapshot.quote.symbol, "ACME");
});

test("fetchCnbcSnapshot: requests the cleaned-up ticker's page, identifies itself honestly, and bypasses Next's cache", async (t) => {
  const fetchStub = stubFetch(t, async () => goodPage());

  await fetchCnbcSnapshot("  acme "); // as typed by a user

  assert.deepEqual(fetchedUrls(fetchStub), ["https://www.cnbc.com/quotes/ACME"]);
  const { init } = fetchCall(fetchStub);
  assert.deepEqual(init.headers, { "User-Agent": "NotLinkedIn/0.1 (educational project)", Accept: "text/html" });
  assert.equal(init.cache, "no-store"); // we cache in our own database; no second cache layer
  assert.ok(init.signal instanceof AbortSignal, "a timeout must be set so a slow CNBC can't hang the page");
});

test("fetchCnbcSnapshot: an invalid ticker is refused without making any request", async (t) => {
  const fetchStub = stubFetch(t, async () => goodPage());
  for (const bad of ["", "   ", "XEL/../admin", "XEL?x=1", ".SPX", "ABCDEFGHIJKLM"]) {
    assert.deepEqual(await fetchCnbcSnapshot(bad), { ok: false, error: "invalid ticker" }, JSON.stringify(bad));
  }
  assert.equal(fetchStub.mock.callCount(), 0);
});

test("fetchCnbcSnapshot: a 404 means 'unknown ticker', with no retry for an ordinary ticker", async (t) => {
  const fetchStub = stubFetch(t, async () => new Response("nope", { status: 404 }));
  assert.deepEqual(await fetchCnbcSnapshot("ZZZZ"), { ok: false, error: "unknown ticker" });
  assert.equal(fetchStub.mock.callCount(), 1);
});

test("fetchCnbcSnapshot: a share-class ticker that 404s is retried ONCE with the dot spelling, and that can succeed", async (t) => {
  const fetchStub = stubFetch(t, async (url: string) =>
    url.endsWith("/BRK-B") ? new Response("nope", { status: 404 }) : goodPage(),
  );
  const result = await fetchCnbcSnapshot("BRK-B");
  assert.equal(result.ok, true);
  assert.deepEqual(fetchedUrls(fetchStub), ["https://www.cnbc.com/quotes/BRK-B", "https://www.cnbc.com/quotes/BRK.B"]);
});

test("fetchCnbcSnapshot: if the dot spelling also 404s we give up after exactly two requests", async (t) => {
  const fetchStub = stubFetch(t, async () => new Response("nope", { status: 404 }));
  assert.deepEqual(await fetchCnbcSnapshot("XYZ-Q"), { ok: false, error: "unknown ticker" });
  assert.equal(fetchStub.mock.callCount(), 2); // the budget for a scrape is "at most one extra request"
});

test("fetchCnbcSnapshot: foreign-market tickers (two letters after the dash) are never retried", async (t) => {
  const fetchStub = stubFetch(t, async () => new Response("nope", { status: 404 }));
  assert.deepEqual(await fetchCnbcSnapshot("VOD-GB"), { ok: false, error: "unknown ticker" });
  assert.equal(fetchStub.mock.callCount(), 1);
});

test("fetchCnbcSnapshot: only a 404 triggers the retry; server errors and network failures on BRK-B do not", async (t) => {
  // Retrying a timeout or a 500 would just double the load on a site that is already struggling.
  const fetchStub = stubFetch(t, async () => new Response("oops", { status: 500 }));
  assert.deepEqual(await fetchCnbcSnapshot("BRK-B"), { ok: false, error: "CNBC responded 500" });
  assert.equal(fetchStub.mock.callCount(), 1);

  fetchStub.mock.resetCalls();
  fetchStub.mock.mockImplementation(async () => {
    throw new TypeError("fetch failed");
  });
  assert.deepEqual(await fetchCnbcSnapshot("BRK-B"), { ok: false, error: "could not reach CNBC" });
  assert.equal(fetchStub.mock.callCount(), 1);
});

test("fetchCnbcSnapshot: other HTTP errors are reported by status number only (never the page text)", async (t) => {
  let status = 0;
  stubFetch(t, async () => new Response("<html>secret internal error details</html>", { status }));
  for (status of [400, 403, 429, 500, 502, 503]) {
    assert.deepEqual(await fetchCnbcSnapshot("ACME"), { ok: false, error: `CNBC responded ${status}` });
  }
});

test("fetchCnbcSnapshot: network errors and timeouts become 'could not reach CNBC' and never throw", async (t) => {
  const failures: unknown[] = [
    new TypeError("fetch failed"),
    new DOMException("The operation was aborted due to timeout", "TimeoutError"),
    "a thrown string",
  ];
  let failure: unknown;
  stubFetch(t, async () => {
    throw failure;
  });
  for (failure of failures) {
    assert.deepEqual(await fetchCnbcSnapshot("ACME"), { ok: false, error: "could not reach CNBC" });
  }
});

test("fetchCnbcSnapshot: a connection that dies while the page is downloading is also 'could not reach CNBC'", async (t) => {
  // The headers arrive fine, then reading the body fails. That is still inside the try/catch.
  // Not a real Response on purpose: the headers "arrive" (ok, 200) but reading the text fails.
  const brokenBody = { ok: true, status: 200, text: async () => { throw new TypeError("terminated"); } } as unknown as Response;
  stubFetch(t, async () => brokenBody);
  assert.deepEqual(await fetchCnbcSnapshot("ACME"), { ok: false, error: "could not reach CNBC" });
});

test("fetchCnbcSnapshot: a page that loads but has no readable data says CNBC's format may have changed", async (t) => {
  stubFetch(t, async () => unreadablePage());
  assert.deepEqual(await fetchCnbcSnapshot("ACME"), { ok: false, error: "could not read CNBC page" });
});

test("fetchCnbcSnapshot: an unreadable page after the dot-spelling retry is reported as unreadable, not 'unknown ticker'", async (t) => {
  stubFetch(t, async (url: string) =>
    url.endsWith("/BRK-B") ? new Response("nope", { status: 404 }) : unreadablePage(),
  );
  assert.deepEqual(await fetchCnbcSnapshot("BRK-B"), { ok: false, error: "could not read CNBC page" });
});

// ---------- Story pictures and summaries ----------
// Expected values are written by hand. The sample items below mimic the real page's shapes
// (a CNBC story has promoImage { url } + thumbnail + description; a partner story has no picture and a
// shorterDescription) without copying real CNBC text.
const IMG = "https://image.cnbcfm.com/api/v1/image/1-test.jpg?v=1";
const newsFrom = (cnbc: object[], partner: object[] = []) => {
  const snap = parseCnbcQuotePage(page({ quote: { ...sample.quote, news: { latestNews: cnbc, latestPartnerNews: partner } } }));
  assert.ok(snap, "the page parses");
  return snap.news;
};

test("pictures and summaries: a CNBC story keeps promoImage.url and description", () => {
  const [n] = newsFrom([{ headline: "H", url: "https://www.cnbc.com/a.html", promoImage: { url: IMG }, thumbnail: "https://image.cnbcfm.com/other.jpg", description: "  A short summary.  " }]);
  assert.equal(n.image, IMG, "promoImage.url wins over thumbnail");
  assert.equal(n.summary, "A short summary.", "trimmed");
});

test("pictures and summaries: the thumbnail is the fallback picture", () => {
  const [n] = newsFrom([{ headline: "H", url: "https://www.cnbc.com/a.html", promoImage: null, thumbnail: IMG }]);
  assert.equal(n.image, IMG);
});

test("pictures and summaries: a partner story has no picture and uses shorterDescription", () => {
  const [n] = newsFrom([], [{ title: "T", url: "https://www.tipranks.com/x", promoImage: null, shorterDescription: "Partner summary." }]);
  assert.equal(n.image, null);
  assert.equal(n.summary, "Partner summary.");
});

test("pictures and summaries: `description` wins over `shorterDescription`; both missing gives null", () => {
  const [a, b] = newsFrom([
    { headline: "A", url: "https://www.cnbc.com/a.html", description: "long one", shorterDescription: "short one" },
    { headline: "B", url: "https://www.cnbc.com/b.html" },
  ]);
  assert.equal(a.summary, "long one");
  assert.equal(b.summary, null);
  assert.equal(b.image, null);
});

test("safeImageUrl: only an https link on CNBC's image host survives", () => {
  assert.equal(safeImageUrl(IMG), IMG);
  const refused: [string, unknown][] = [
    ["http instead of https", "http://image.cnbcfm.com/a.jpg"],
    ["another host", "https://evil.example/a.jpg"],
    ["a look-alike host (suffix)", "https://image.cnbcfm.com.evil.example/a.jpg"],
    ["a look-alike host (prefix)", "https://evilimage.cnbcfm.com/a.jpg"],
    ["a sub-domain of the host", "https://x.image.cnbcfm.com/a.jpg"],
    ["the host inside the user-name part", "https://image.cnbcfm.com@evil.example/a.jpg"],
    ["a user name and password", "https://user:pw@image.cnbcfm.com/a.jpg"],
    ["javascript:", "javascript:alert(1)"],
    ["data:", "data:image/png;base64,AAAA"],
    ["a relative path", "/api/v1/image/a.jpg"],
    ["not a string", 5],
    ["null", null],
    ["empty", ""],
  ];
  for (const [why, value] of refused) assert.equal(safeImageUrl(value), null, why);
});

test("safeImageUrl: the length limit is exact (1000 allowed, 1001 refused)", () => {
  const prefix = "https://image.cnbcfm.com/";
  const atLimit = prefix + "a".repeat(1000 - prefix.length);
  assert.equal(atLimit.length, 1000);
  assert.equal(safeImageUrl(atLimit), atLimit);
  assert.equal(safeImageUrl(atLimit + "a"), null);
});

test("cleanSummary: strips tags, collapses whitespace, and is null when nothing is left", () => {
  assert.equal(cleanSummary("One <b>bold</b>   claim\n\n and  more"), "One bold claim and more");
  assert.equal(cleanSummary("<script>x</script>"), "x", "tags are removed (never kept), the text between them is plain text");
  assert.equal(cleanSummary("   "), null);
  assert.equal(cleanSummary("<br><p></p>"), null);
  assert.equal(cleanSummary(undefined), null);
  assert.equal(cleanSummary(null), null);
});

test("cleanSummary: allows exactly 300 characters and cuts 301 down to 300", () => {
  assert.equal(MAX_SUMMARY_LENGTH, 300);
  assert.equal(cleanSummary("a".repeat(300))!.length, 300);
  assert.equal(cleanSummary("a".repeat(301))!.length, 300);
});

test("cleanSummary: counts whole characters, so an emoji is never cut in half", () => {
  // 299 letters + one emoji (2 UTF-16 units, 1 character) = 300 characters: kept whole.
  const kept = cleanSummary("a".repeat(299) + "\u{1F600}");
  assert.equal(Array.from(kept!).length, 300);
  assert.ok(kept!.endsWith("\u{1F600}"));
  // 300 letters + an emoji: the emoji is the 301st character, so it is cut off completely.
  assert.equal(cleanSummary("a".repeat(300) + "\u{1F600}"), "a".repeat(300));
});

test("pictures and summaries: the limits match migration 0023", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0023_news_story_image_summary.sql", import.meta.url), "utf8");
  assert.deepEqual([...ALLOWED_IMAGE_HOSTS], ["image.cnbcfm.com"], "pinned");
  assert.match(sql, /image_url ~ '\^https:\/\/image\\\.cnbcfm\\\.com\/'/, "the same host in the CHECK");
  assert.match(sql, new RegExp(`char_length\\(image_url\\) <= ${MAX_IMAGE_URL_LENGTH}\\)`));
  assert.match(sql, new RegExp(`char_length\\(summary\\) between 1 and ${MAX_SUMMARY_LENGTH}\\)`));
  assert.match(sql, new RegExp(`left\\(btrim\\(i ->> 'summary'\\), ${MAX_SUMMARY_LENGTH}\\)`), "the sync function cuts at the same number");
});
