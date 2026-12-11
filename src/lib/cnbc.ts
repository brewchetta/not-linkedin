// Fetches and reads a company's CNBC quote page, e.g. https://www.cnbc.com/quotes/XEL
//
// How the scrape works (and why it's plain TypeScript, no Python or headless browser):
// CNBC builds the quote page on its server and puts ALL the data the page shows into
// one big JavaScript object in the HTML:
//
//     <script>window.__s_data={"quote":{"data":[{"last":"82.25",...}],"news":{...}},...};
//
// So we don't need to "click around" a real browser or pick values out of the HTML
// layout. We download the HTML with fetch(), cut out that one object, JSON.parse it,
// and copy the few fields we want into our own small, stable shape (StockSnapshot).
//
// Caveats for learners:
//   - This is an UNOFFICIAL source. CNBC can rename or move these fields at any time,
//     which would make parseCnbcQuotePage() return null. That's why everything about
//     CNBC's format is kept in this one file: if it breaks (or we switch to a paid
//     quote API), only this file changes.
//   - Be polite: we identify ourselves honestly (User-Agent below) and the caller
//     (src/lib/stock-snapshot.ts) only scrapes each ticker once every 24 hours.
//
// This file deliberately does NOT import "server-only" or use "@/..." paths, so that
// Node can run it directly in tests (src/lib/cnbc.test.ts) and in the live check
// script (scripts/scrape-cnbc.ts). It is still only ever used from server code: a
// browser couldn't call CNBC anyway (CNBC doesn't allow cross-site requests).

// ---------- The shape the rest of our app uses ----------

// Numbers stay as the strings CNBC shows ("82.25", "52.794B", "2.88%"), because CNBC
// has already formatted them nicely and we only display them. Any field can be null
// when CNBC leaves it out (e.g. no dividend).
export type StockQuote = {
  symbol: string;
  name: string; // "Xcel Energy Inc"
  exchange: string | null; // "NASDAQ"
  currency: string | null; // "USD"
  last: string | null; // latest price
  change: string | null; // "-0.16"
  changePct: string | null; // "-0.19%"
  direction: "UP" | "DOWN" | "UNCH" | null; // so the UI can colour the change
  lastTime: string | null; // when `last` was priced (ISO 8601)
  open: string | null;
  high: string | null;
  low: string | null;
  previousClose: string | null;
  volume: string | null;
  marketCap: string | null;
  peRatio: string | null;
  eps: string | null;
  dividendYield: string | null;
  yearHigh: string | null;
  yearLow: string | null;
  marketStatus: string | null; // e.g. "REG_MKT" (open), "POST_MKT", "CLOSED"...
  industry: string | null; // "Electric Utilities (NEC)"
};

export type NewsItem = {
  title: string;
  url: string; // always https:// (see safeHttpsUrl)
  publishedAt: string | null; // ISO 8601
  // "CNBC" for CNBC's own stories/videos, otherwise the partner's site (e.g. "tipranks.com").
  source: string;
  // CNBC Pro stories are behind a paywall; the UI can mark them.
  premium: boolean;
  // A picture for the story: only a LINK (we never download the file), always https on one of
  // ALLOWED_IMAGE_HOSTS. CNBC's own stories have one; partner stories don't (null).
  image: string | null;
  // CNBC's own short summary of the story (plain text, at most MAX_SUMMARY_LENGTH characters),
  // or null. It is not the article. Partner summaries are cut to a fixed length by CNBC, so
  // they may stop mid-sentence.
  summary: string | null;
};

// Where a story picture may come from. The links go into <img src> on our pages, so we only
// accept CNBC's own image host (seen on every CNBC story in the page data). Migration 0023 has
// the same rule as a CHECK; a drift test compares them.
export const ALLOWED_IMAGE_HOSTS = ["image.cnbcfm.com"] as const;
// The longest summary we keep, in characters (the real ones are 62-290). Same number as the
// CHECK in migration 0023.
export const MAX_SUMMARY_LENGTH = 300;
// The longest picture link we keep (same as the CHECK in migration 0023).
export const MAX_IMAGE_URL_LENGTH = 1000;

export type StockSnapshot = {
  quote: StockQuote;
  news: NewsItem[];
};

// What fetchCnbcSnapshot() returns: either the data, or a short reason it failed.
// (A "result" object instead of throwing, so callers can't forget to handle errors.)
export type ScrapeResult = { ok: true; snapshot: StockSnapshot } | { ok: false; error: string };

// ---------- Tunable settings ----------

// How many headlines we keep in total (CNBC's own first, then partner sites).
export const MAX_NEWS_ITEMS = 10;
// Never let a slow CNBC response hang our page.
const FETCH_TIMEOUT_MS = 8000;
// Honest identification. Some sites block scrapers by name; we still don't pretend
// to be a web browser.
const USER_AGENT = "NotLinkedIn/0.1 (educational project)";

// ---------- Tickers ----------

// Same rule as the CHECK constraint on companies.stock_ticker (migration 0008):
// 1-12 characters, uppercase letters/digits, plus `.` or `-` after the first one.
const TICKER_PATTERN = /^[A-Z0-9][A-Z0-9.\-]{0,11}$/;

// Cleans up what a user typed (" xel " -> "XEL"). Returns null if it can't be a
// ticker. Validating here matters twice: it gives a friendly error on the form, and
// it guarantees the ticker can't change which URL we request (no "/", "?", etc.).
export function normalizeTicker(input: string): string | null {
  const t = input.trim().toUpperCase();
  return TICKER_PATTERN.test(t) ? t : null;
}

export function cnbcQuoteUrl(ticker: string): string {
  // encodeURIComponent is a second safety net on top of normalizeTicker().
  return `https://www.cnbc.com/quotes/${encodeURIComponent(ticker)}`;
}

// Different websites spell share-class tickers differently. Berkshire Hathaway's
// class B shares are "BRK-B" on Yahoo Finance but "BRK.B" on CNBC. CNBC uses the
// dash for something else: a foreign market (e.g. "VOD-GB" = Vodafone in London).
// So we can't simply turn every dash into a dot.
//
// Rule of thumb: a share class is ONE letter after the separator, while CNBC's
// market codes are two letters. So for "letters, dash, one letter" this returns the
// dot spelling to try next ("BRK-B" -> "BRK.B"); for anything else it returns null.
export function cnbcAlternateSpelling(ticker: string): string | null {
  return /^[A-Z]+-[A-Z]$/.test(ticker) ? ticker.replace("-", ".") : null;
}

// ---------- Cutting the JSON object out of the HTML ----------

// Finds `marker` (e.g. "window.__s_data=") in the HTML and returns the JSON object
// that starts right after it, parsed. Returns null if it isn't there or isn't valid.
//
// Why not just search for the next "};"? Because "};" can appear INSIDE a string in
// the data (we hit exactly that while exploring the real page). Instead we walk the
// text one character at a time, counting { and } to find where the object really
// ends, and ignoring any braces that are inside "quoted strings".
//
// One more wrinkle: the object is JavaScript, not strict JSON. For some stocks CNBC
// writes `"latestVideo":undefined`, and JSON has no `undefined`, so JSON.parse
// would reject the WHOLE page. While walking, we swap each bare `undefined` (one
// that's outside a string) for `null`, which JSON does allow.
export function extractEmbeddedJson(html: string, marker: string): unknown {
  const markerAt = html.indexOf(marker);
  if (markerAt === -1) return null;
  const start = html.indexOf("{", markerAt + marker.length);
  if (start === -1) return null;

  let depth = 0; // how many { are currently open
  let inString = false; // are we inside "..."?
  let escaped = false; // was the previous character a backslash inside a string?
  // The cleaned-up text is built from pieces of the original plus "null" replacements.
  // (Joining an array once is much faster than growing one 2 MB string bit by bit.)
  const pieces: string[] = [];
  let copiedUpTo = start; // everything before this index is already in `pieces`

  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false; // this character was escaped (e.g. \"), skip it
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    // Outside a string, keys are always quoted, so a bare "u" can only be `undefined`.
    if (ch === "u" && html.startsWith("undefined", i)) {
      pieces.push(html.slice(copiedUpTo, i), "null");
      i += "undefined".length - 1; // the loop's i++ moves past the last letter
      copiedUpTo = i + 1;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        // Found the matching closing brace: everything from start to here is the object.
        pieces.push(html.slice(copiedUpTo, i + 1));
        try {
          return JSON.parse(pieces.join(""));
        } catch {
          return null;
        }
      }
    }
  }
  return null; // ran out of text before the object closed
}

// ---------- Reading CNBC's data ----------

// The parts of CNBC's JSON that we read. CNBC sends far more; we only declare what
// we use, and mark everything optional because we can't trust an outside format.
type CnbcQuoteData = Partial<
  Record<
    | "symbol" | "name" | "exchange" | "currencyCode" | "last" | "change" | "change_pct"
    | "changetype" | "last_time" | "open" | "high" | "low" | "previous_day_closing"
    | "volume" | "mktcapView" | "pe" | "eps" | "dividendyield" | "yrhiprice"
    | "yrloprice" | "curmktstatus",
    unknown
  >
>;
type CnbcNewsItem = {
  title?: unknown;
  headline?: unknown; // CNBC's own stories have this; partner items have null
  url?: unknown;
  datePublished?: unknown;
  premium?: unknown;
  // CNBC's own stories: `promoImage` is an object like { url: "https://image.cnbcfm.com/..." }
  // and `thumbnail` repeats the same link as a string; `description` is the summary.
  promoImage?: unknown;
  thumbnail?: unknown;
  description?: unknown;
  // Partner stories have no picture; their summary is `shorterDescription`.
  shorterDescription?: unknown;
};
type CnbcPageData = {
  quote?: {
    data?: CnbcQuoteData[];
    companyData?: { industryClassification?: unknown };
    news?: { latestNews?: CnbcNewsItem[]; latestPartnerNews?: CnbcNewsItem[] };
  };
};

// A non-empty string, or null. Turns CNBC's "", null, numbers etc. into something
// predictable. (Numbers are converted to strings, since we only display them.)
function text(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t : null;
}

// Converts CNBC's date strings ("2026-11-09T19:54:56+0000") to standard ISO format.
function isoDate(v: unknown): string | null {
  const s = text(v);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// Only accept real https:// links. These URLs come from another site and will be
// put into <a href> on our pages, so this blocks things like "javascript:..." links.
function safeHttpsUrl(v: unknown): URL | null {
  const s = text(v);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" ? u : null;
  } catch {
    return null; // not a valid absolute URL
  }
}

// The picture link of a story, or null. Accepts only an https link on ALLOWED_IMAGE_HOSTS (no
// user name or password in it, not longer than MAX_IMAGE_URL_LENGTH). The link is outside text
// that ends up in an <img src>, so anything else (another host, http, "javascript:") is dropped.
export function safeImageUrl(v: unknown): string | null {
  const u = safeHttpsUrl(v);
  if (!u) return null;
  if (!(ALLOWED_IMAGE_HOSTS as readonly string[]).includes(u.hostname)) return null;
  if (u.username || u.password) return null;
  const link = u.toString();
  return link.length <= MAX_IMAGE_URL_LENGTH ? link : null;
}

// A story summary as plain text, or null: any HTML tags are removed, runs of whitespace become
// one space, and it is cut to MAX_SUMMARY_LENGTH characters. The cut counts whole characters
// (Array.from), so it can never split an emoji in half, and equals Postgres' char_length.
export function cleanSummary(v: unknown): string | null {
  const t = text(v);
  if (!t) return null;
  const plain = t.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (!plain) return null;
  return Array.from(plain).slice(0, MAX_SUMMARY_LENGTH).join("").trim();
}

function toNewsItem(item: CnbcNewsItem, fromCnbc: boolean): NewsItem | null {
  const url = safeHttpsUrl(item.url);
  const title = text(item.headline) ?? text(item.title);
  if (!url || !title) return null;
  return {
    title,
    url: url.toString(),
    publishedAt: isoDate(item.datePublished),
    source: fromCnbc ? "CNBC" : url.hostname.replace(/^www\./, ""),
    premium: item.premium === true,
    // `promoImage.url` first, then `thumbnail` (the same link on every story seen so far).
    image:
      safeImageUrl((item.promoImage as { url?: unknown } | null | undefined)?.url) ?? safeImageUrl(item.thumbnail),
    // CNBC's stories say `description`, partner stories `shorterDescription`.
    summary: cleanSummary(item.description) ?? cleanSummary(item.shorterDescription),
  };
}

// The heart of the scraper: HTML in, our StockSnapshot out (or null if the page
// doesn't contain the data we expect). It does no network calls, which is what
// makes it easy to test with a small hand-written HTML string.
export function parseCnbcQuotePage(html: string): StockSnapshot | null {
  const data = extractEmbeddedJson(html, "window.__s_data=") as CnbcPageData | null;
  const q = data?.quote?.data?.[0];
  const symbol = text(q?.symbol);
  const name = text(q?.name);
  // Without at least a symbol and name this isn't a quote page we understand.
  if (!q || !symbol || !name) return null;

  const changetype = text(q.changetype);
  const quote: StockQuote = {
    symbol,
    name,
    exchange: text(q.exchange),
    currency: text(q.currencyCode),
    last: text(q.last),
    change: text(q.change),
    changePct: text(q.change_pct),
    direction: changetype === "UP" || changetype === "DOWN" || changetype === "UNCH" ? changetype : null,
    lastTime: isoDate(q.last_time),
    open: text(q.open),
    high: text(q.high),
    low: text(q.low),
    previousClose: text(q.previous_day_closing),
    volume: text(q.volume),
    marketCap: text(q.mktcapView),
    peRatio: text(q.pe),
    eps: text(q.eps),
    dividendYield: text(q.dividendyield),
    yearHigh: text(q.yrhiprice),
    yearLow: text(q.yrloprice),
    marketStatus: text(q.curmktstatus),
    industry: text(data?.quote?.companyData?.industryClassification),
  };

  // CNBC's own stories first, then partner sites' items. `?? []` and Array.isArray
  // guard against CNBC leaving a list out or sending something that isn't a list.
  const news = data?.quote?.news;
  const cnbc = Array.isArray(news?.latestNews) ? news.latestNews : [];
  const partner = Array.isArray(news?.latestPartnerNews) ? news.latestPartnerNews : [];
  const candidates = [
    ...cnbc.map((n) => toNewsItem(n, true)),
    ...partner.map((n) => toNewsItem(n, false)),
  ];

  return { quote, news: dedupeNews(candidates).slice(0, MAX_NEWS_ITEMS) };
}

// Two headlines count as "the same article" when their titles match after ignoring
// upper/lower case and extra spaces ("Adobe  lower" = "adobe lower").
function titleKey(title: string): string {
  return title.trim().replace(/\s+/g, " ").toLowerCase();
}

// Is `a` published later than `b`? An item without a date never wins against one
// that has a date. Comparing the strings works because every publishedAt is in the
// same ISO format (from toISOString), and ISO dates sort alphabetically = by time.
function isNewer(a: NewsItem, b: NewsItem): boolean {
  return a.publishedAt !== null && (b.publishedAt === null || a.publishedAt > b.publishedAt);
}

// Removes unusable items and duplicates, keeping the list's order:
//   - the same LINK twice (a story can be in both CNBC's and the partner list): keep the first;
//   - the same TITLE at different links: CNBC sometimes republishes a story or video
//     at a new URL (a reprint or an edited version), so we treat them as one article
//     and keep the MOST RECENT version, in the spot where that title first appeared.
// This runs BEFORE we cut the list down to MAX_NEWS_ITEMS, so removed duplicates
// make room for other headlines instead of leaving us with fewer than 10.
export function dedupeNews(candidates: (NewsItem | null)[]): NewsItem[] {
  const seenUrls = new Set<string>();
  const slotForTitle = new Map<string, number>(); // title key -> index in `items`
  const items: NewsItem[] = [];
  for (const n of candidates) {
    if (!n || seenUrls.has(n.url)) continue;
    seenUrls.add(n.url);
    const key = titleKey(n.title);
    const slot = slotForTitle.get(key);
    if (slot === undefined) {
      slotForTitle.set(key, items.length);
      items.push(n);
    } else if (isNewer(n, items[slot])) {
      items[slot] = n; // newer version replaces the older one
    }
  }
  return items;
}

// ---------- The network call ----------

// Downloads one quote page. Returns the HTML, or a ScrapeResult describing the
// failure. Split out from fetchCnbcSnapshot() so it can be called a second time
// with the alternate spelling of a ticker.
async function downloadQuotePage(ticker: string): Promise<string | { ok: false; error: string }> {
  try {
    const res = await fetch(cnbcQuoteUrl(ticker), {
      headers: { "User-Agent": USER_AGENT, Accept: "text/html" },
      // We cache in OUR database (24 h), so don't let Next.js add its own cache layer.
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    // CNBC answers 404 for symbols it doesn't know.
    if (res.status === 404) return { ok: false, error: "unknown ticker" };
    if (!res.ok) return { ok: false, error: `CNBC responded ${res.status}` };
    return await res.text();
  } catch {
    return { ok: false, error: "could not reach CNBC" }; // network error or timeout
  }
}

// Downloads the quote page for one ticker and parses it. Never throws: every kind
// of failure becomes { ok: false, error } with a short, display-safe reason.
export async function fetchCnbcSnapshot(ticker: string): Promise<ScrapeResult> {
  const clean = normalizeTicker(ticker);
  if (!clean) return { ok: false, error: "invalid ticker" };

  let page = await downloadQuotePage(clean);
  // "BRK-B" isn't a CNBC symbol, but "BRK.B" is. Only on a 404 (not on timeouts or
  // other errors) and only for share-class-shaped tickers, try the dot spelling
  // once. That's at most one extra request, still inside the same once-a-day scrape.
  const alternate = cnbcAlternateSpelling(clean);
  if (typeof page !== "string" && page.error === "unknown ticker" && alternate) {
    page = await downloadQuotePage(alternate);
  }
  if (typeof page !== "string") return page;
  const html = page;

  const snapshot = parseCnbcQuotePage(html);
  // Page loaded but the data wasn't where we expected: CNBC probably changed its format.
  return snapshot ? { ok: true, snapshot } : { ok: false, error: "could not read CNBC page" };
}
