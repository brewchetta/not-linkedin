// Finds a company's English Wikipedia article and reads a short, attributed summary of it.
//
// WHY WIKIPEDIA IS DIFFERENT FROM CNBC (src/lib/cnbc.ts)
//   CNBC had to be scraped. Wikipedia has free, official, documented APIs, so this file only
//   calls those (no scraping). The caller (src/lib/company-wikipedia.ts) decides WHEN: at most
//   once per company per 24 hours, with the same "claim in the database" trick as the stock card.
//
// THE FOUR OUTSIDE CALLS (at most WIKI_MAX_REQUESTS per company, made one after another):
//   1. Action API search     en.wikipedia.org/w/api.php?action=query&list=search   -> candidate titles
//   2. REST page summary     en.wikipedia.org/api/rest_v1/page/summary/<title>     -> text of one candidate
//   3. Wikidata entity       www.wikidata.org/w/api.php?action=wbgetentities       -> website, ticker, founding year
//   (2 and 3 repeat for up to MAX_CANDIDATES candidates.)
//
// THE HARD PART IS "IS THIS REALLY THE SAME COMPANY?"
//   A search for "Delta" or "Apple" returns many things. A wrong article shown on a company's
//   profile would be worse than none, so `decideMatch` only accepts a candidate when
//     (a) Wikidata says it has the same website or the same stock ticker as OUR company (the best
//         evidence: "confirmed"), or
//     (b) its title equals our company name (ignoring "Inc", "Corp"...) AND its first sentences
//         describe a business ("name" confidence), and Wikidata does not contradict the website.
//   Anything else is "no match" and the card says so. The model never decides this: it is all code.
//
// RULES WE MUST FOLLOW (read Dec 2026; the rate limits are new in 2026 and may change)
//   - A descriptive User-Agent header is REQUIRED ("name/version (contact) ..."); generic or empty
//     agents get HTTP 403. See userAgent().
//   - Unauthenticated clients with such a header get about 200 requests a minute across all
//     Wikimedia sites; ask for at most 3 at a time (we make them one by one) and stop on HTTP 429.
//   - Text is CC BY-SA 4.0: the card must link to the article, name the licence, and say the text
//     was shortened. Images have their own per-file licences (English Wikipedia also hosts
//     "fair use" images), so we do not use thumbnails at all.
//
// Only a company NAME goes out in a request (and a Wikidata id read from Wikipedia): never a user
// id, an email, or anything from a person's profile. Like cnbc.ts this file has no `server-only`
// and no `@/` imports so Node can run it in tests.
import { cleanLine, truncateText } from "./clean-text.ts";

// ---------- Settings (pinned by tests) ----------

// How many candidate articles we look at, and the most requests one company can cost:
// 1 search + up to 3 x (1 summary + 1 Wikidata) = 7. The shared hourly budget is charged this much
// up front (api-limits.ts), so we never go over what we paid for.
export const MAX_CANDIDATES = 3;
export const WIKI_MAX_REQUESTS = 1 + 2 * MAX_CANDIDATES;
// A request that takes longer than this is given up on (the page must not wait on Wikipedia).
export const WIKI_TIMEOUT_MS = 8000;
// How much of the article's introduction we keep, in characters. Short on purpose: a summary
// with a link back, not a copy of the article.
export const MAX_EXTRACT_LENGTH = 700;
export const MAX_DESCRIPTION_LENGTH = 200;
const MAX_TITLE_LENGTH = 300;
const MAX_NAME_QUERY_LENGTH = 100;

const WIKI_ORIGIN = "https://en.wikipedia.org";
const WIKIDATA_ORIGIN = "https://www.wikidata.org";

// ---------- Types ----------

// What we know about OUR company (read from the `companies` table).
export type WikiCompany = { name: string; website: string | null; ticker: string | null };

// What we store and show. Every field is plain text or a number we cleaned ourselves.
export type WikipediaData = {
  title: string;
  description: string | null; // Wikipedia's one-line tagline, "American technology company"
  extract: string; // the start of the article, cut to MAX_EXTRACT_LENGTH
  truncated: boolean; // true when the extract is shorter than Wikipedia's (the licence wants modified text flagged)
  url: string; // the article, on en.wikipedia.org
  wikidataId: string | null; // "Q182477"
  inceptionYear: number | null; // from Wikidata "inception"
  confidence: "confirmed" | "name"; // how sure the match is (see the top of this file)
  articleUpdated: string | null; // ISO time of the article revision we read
};

export type WikipediaResult = { ok: true; data: WikipediaData | null } | { ok: false; error: string };

type Summary = {
  type: string;
  title: string;
  description: string | null;
  extract: string;
  wikidataId: string | null;
  timestamp: string | null;
};
type WikidataFacts = { websites: string[]; tickers: string[]; inceptionYear: number | null };
export type Decision = { accept: true; confidence: "confirmed" | "name" } | { accept: false; reason: string };

// ---------- User-Agent ----------

// The header Wikimedia asks every automated client to send. `contact` should be a website or
// email where they can reach the operator (env var WIKIMEDIA_CONTACT). Without one we still send an
// honest, descriptive agent that says what we are. The contact is cleaned so it can't hold a line
// break (a header-injection trick) and is kept short.
export function userAgent(contact?: string | null): string {
  const cleaned = cleanLine(contact ?? "").replace(/[()]/g, "").slice(0, 100);
  const who = cleaned || "educational project";
  return `NotLinkedIn/1.0 (${who}) bot`;
}

// ---------- Matching helpers (pure) ----------

// Words that end a company name without being part of what people call it.
const LEGAL_SUFFIXES = new Set([
  "inc", "incorporated", "corp", "corporation", "co", "company", "ltd", "limited", "llc", "plc", "llp", "lp", "sa", "ag", "nv", "gmbh",
]);

// "The Home Depot, Inc." -> "home depot". Lower case, accents folded, "&" read as "and", punctuation
// removed, a leading "the" and trailing legal suffixes dropped. Used to compare OUR name with a
// Wikipedia title, so "Nike, Inc." and "Nike" are the same and "Nike Inc" is not "Nikon".
export function normalizeCompanyName(name: string): string {
  const words = cleanLine(name)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  if (words[0] === "the" && words.length > 1) words.shift();
  while (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1])) words.pop();
  return words.join(" ");
}

// A title like "Mercury (company)" is the company named "Mercury": drop one trailing "(...)".
function titleWithoutParenthesis(title: string): string {
  return title.replace(/\s*\([^()]*\)\s*$/, "");
}

// The host of a web address, lower case, without "www.", or null if it isn't a usable address.
// Accepts a bare "nvidia.com" too, because people type websites without "https://".
export function hostOf(address: string | null | undefined): string | null {
  const text = cleanLine(address ?? "");
  if (!text) return null;
  try {
    const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`).hostname.toLowerCase();
    const bare = host.replace(/^www\./, "");
    return bare.includes(".") ? bare : null;
  } catch {
    return null;
  }
}

// Two hosts are "the same site" when equal, or one is a sub-domain of the other
// ("investor.nvidia.com" is nvidia.com). The dot in the test stops "notnvidia.com" matching "nvidia.com".
export function sameSite(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

// "BRK-B", "BRK.B" and "brk b" are one ticker. Exchange codes are left in ("VOD-GB" != "VOD"):
// a wrong "confirmed" is worse than falling back to the name rule.
export function sameTicker(a: string | null, b: string | null): boolean {
  const clean = (t: string | null) => (t ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return clean(a) !== "" && clean(a) === clean(b);
}

// Words that show an article is about a business. Required for the weaker "name" match so that a
// company called "Mercury" is not matched to the planet.
const BUSINESS_WORDS =
  /\b(company|corporation|conglomerate|multinational|manufacturer|retailer|bank|airline|firm|business|enterprise|brand|chain|automaker|carmaker|supplier|provider|operator|developer|producer|holding|startup)\b/i;

// The decision, in one place so it can be tested with plain objects. See the top of the file.
export function decideMatch(
  company: WikiCompany,
  candidate: { summary: Summary; facts: WikidataFacts | null },
): Decision {
  const { summary, facts } = candidate;
  if (summary.type !== "standard") return { accept: false, reason: "not_an_article" }; // "disambiguation" etc.

  const ourSite = hostOf(company.website);
  const theirSites = (facts?.websites ?? []).map(hostOf);
  // Same website or same ticker on Wikidata = confirmed, whatever the title looks like.
  if (ourSite && theirSites.some((h) => sameSite(ourSite, h))) return { accept: true, confidence: "confirmed" };
  if (company.ticker && (facts?.tickers ?? []).some((t) => sameTicker(company.ticker, t))) {
    return { accept: true, confidence: "confirmed" };
  }
  // Both sides state a website and they differ: a different company with a similar name.
  if (ourSite && theirSites.some((h) => h !== null)) return { accept: false, reason: "website_mismatch" };

  const ours = normalizeCompanyName(company.name);
  if (ours === "" || normalizeCompanyName(titleWithoutParenthesis(summary.title)) !== ours) {
    return { accept: false, reason: "name_mismatch" };
  }
  const intro = `${summary.description ?? ""} ${summary.extract.slice(0, 300)}`;
  if (!BUSINESS_WORDS.test(intro)) return { accept: false, reason: "not_a_company" };
  return { accept: true, confidence: "name" };
}

// The article's address, built by US from the title (never taken from the response), so it can
// only ever point at en.wikipedia.org. Spaces become underscores as on Wikipedia.
export function wikipediaUrl(title: string): string {
  return `${WIKI_ORIGIN}/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;
}

// ---------- Strict parsers for what Wikipedia/Wikidata send back ----------
// The responses are outside data: check every field we use instead of trusting the shape.

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// The titles of the first search results, at most MAX_CANDIDATES, no repeats, no odd ones.
export function parseSearchTitles(json: unknown): string[] {
  const list = isRecord(json) && isRecord(json.query) ? json.query.search : null;
  if (!Array.isArray(list)) return [];
  const titles: string[] = [];
  for (const item of list) {
    const title = isRecord(item) && typeof item.title === "string" ? cleanLine(item.title) : "";
    if (title && title.length <= MAX_TITLE_LENGTH && !titles.includes(title)) titles.push(title);
    if (titles.length === MAX_CANDIDATES) break;
  }
  return titles;
}

// The REST page summary. null when it doesn't look like one (no title or no text).
export function parseSummary(json: unknown): Summary | null {
  if (!isRecord(json)) return null;
  const title = typeof json.title === "string" ? cleanLine(json.title) : "";
  if (!title || title.length > MAX_TITLE_LENGTH) return null;
  const type = typeof json.type === "string" ? json.type : "";
  const extract = typeof json.extract === "string" ? cleanLine(json.extract) : "";
  if (!type || !extract) return null;
  const description = typeof json.description === "string" ? cleanLine(json.description) : "";
  const id = typeof json.wikibase_item === "string" && /^Q[1-9]\d{0,11}$/.test(json.wikibase_item) ? json.wikibase_item : null;
  const timestamp =
    typeof json.timestamp === "string" && !Number.isNaN(Date.parse(json.timestamp)) ? new Date(json.timestamp).toISOString() : null;
  return {
    type,
    title,
    description: description ? truncateText(description, MAX_DESCRIPTION_LENGTH) : null,
    extract,
    wikidataId: id,
    timestamp,
  };
}

// The values of one Wikidata "claim" list that hold plain strings (websites, tickers).
function stringValues(claims: unknown, pick: (claim: Record<string, unknown>) => unknown): string[] {
  if (!Array.isArray(claims)) return [];
  const out: string[] = [];
  for (const claim of claims) {
    if (!isRecord(claim)) continue;
    for (const raw of Array.isArray(pick(claim)) ? (pick(claim) as unknown[]) : [pick(claim)]) {
      const value = isRecord(raw) && isRecord(raw.datavalue) ? raw.datavalue.value : undefined;
      if (typeof value === "string" && value.length <= 300) out.push(value);
    }
  }
  return out;
}

// Website (P856), stock ticker (P414's qualifier P249: the ticker is stored on the exchange
// statement) and founding year (P571) of one Wikidata item. Empty facts if the item isn't there.
export function parseWikidataFacts(json: unknown, id: string): WikidataFacts {
  const empty: WikidataFacts = { websites: [], tickers: [], inceptionYear: null };
  const entity = isRecord(json) && isRecord(json.entities) ? json.entities[id] : null;
  const claims = isRecord(entity) && isRecord(entity.claims) ? entity.claims : null;
  if (!claims) return empty;
  const websites = stringValues(claims.P856, (c) => c.mainsnak);
  const tickers = stringValues(claims.P414, (c) => (isRecord(c.qualifiers) ? c.qualifiers.P249 : undefined));
  let inceptionYear: number | null = null;
  if (Array.isArray(claims.P571)) {
    for (const claim of claims.P571) {
      const value = isRecord(claim) && isRecord(claim.mainsnak) && isRecord(claim.mainsnak.datavalue) ? claim.mainsnak.datavalue.value : null;
      // time looks like "+1993-04-05T00:00:00Z"; precision 9 or finer means the YEAR is known
      // (precision 7 = a century, 8 = a decade: not usable).
      if (isRecord(value) && typeof value.time === "string" && typeof value.precision === "number" && value.precision >= 9) {
        const year = Number(/^\+(\d{4})-/.exec(value.time)?.[1]);
        if (year >= 1000 && year <= 2100) {
          inceptionYear = year;
          break;
        }
      }
    }
  }
  return { websites, tickers, inceptionYear };
}

// ---------- The outside calls ----------

type GetResult = { ok: true; json: unknown } | { ok: false; status: number | null; error: string };

// One GET with our header and a timeout. Never throws. A failed response's BODY is never read
// (it could repeat what we sent), only its status. Failure reasons are fixed words.
async function wikiGet(url: string, agent: string): Promise<GetResult> {
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { "User-Agent": agent, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(WIKI_TIMEOUT_MS),
    });
  } catch (e) {
    return { ok: false, status: null, error: e instanceof Error && e.name === "TimeoutError" ? "timeout" : "network" };
  }
  if (res.status === 429) return { ok: false, status: 429, error: "rate_limited" };
  if (!res.ok) return { ok: false, status: res.status, error: `status_${res.status}` };
  try {
    return { ok: true, json: await res.json() };
  } catch {
    return { ok: false, status: res.status, error: "bad_json" };
  }
}

// Article titles that match a NAME, for "Check this name" on the brand kit (src/lib/name-check.ts). ONE request (the
// search), no summaries and no Wikidata: the caller only needs to know whether an article with this (or a very close)
// name exists, so it charges the budgets 1 request, not WIKI_MAX_REQUESTS. The name is searched on its own (no
// "company" added, unlike fetchWikipedia) so an article titled exactly like it ranks first. At most MAX_CANDIDATES
// titles come back. Never throws; a failed request is { ok: false } with a fixed reason word.
export async function searchWikipediaTitles(
  name: string,
  contact?: string | null,
): Promise<{ ok: true; titles: string[] } | { ok: false; error: string }> {
  const query = cleanLine(name).slice(0, MAX_NAME_QUERY_LENGTH);
  if (!query) return { ok: true, titles: [] };
  const url =
    `${WIKI_ORIGIN}/w/api.php?action=query&list=search&format=json&formatversion=2&srnamespace=0` +
    `&srlimit=${MAX_CANDIDATES}&srprop=&srsearch=${encodeURIComponent(query)}`;
  const search = await wikiGet(url, userAgent(contact));
  return search.ok ? { ok: true, titles: parseSearchTitles(search.json) } : { ok: false, error: search.error };
}

// Looks up one company. Returns { ok: true, data: null } for "looked, no confident match" and
// { ok: false, error } when Wikipedia could not be asked or answered badly (the caller keeps any
// older data and tries again tomorrow). One request at a time, never more than WIKI_MAX_REQUESTS.
export async function fetchWikipedia(company: WikiCompany, contact?: string | null): Promise<WikipediaResult> {
  const name = cleanLine(company.name).slice(0, MAX_NAME_QUERY_LENGTH);
  if (!name) return { ok: true, data: null };
  const agent = userAgent(contact);

  // 1. Candidate titles. "company" in the query nudges Wikipedia's ranking towards businesses.
  const searchUrl =
    `${WIKI_ORIGIN}/w/api.php?action=query&list=search&format=json&formatversion=2&srnamespace=0` +
    `&srlimit=${MAX_CANDIDATES}&srprop=&srsearch=${encodeURIComponent(`${name} company`)}`;
  const search = await wikiGet(searchUrl, agent);
  if (!search.ok) return { ok: false, error: search.error };

  for (const title of parseSearchTitles(search.json)) {
    // 2. The article's opening text.
    const summaryResponse = await wikiGet(`${WIKI_ORIGIN}/api/rest_v1/page/summary/${encodeURIComponent(title)}`, agent);
    if (!summaryResponse.ok) {
      if (summaryResponse.status === 404) continue; // a title that vanished between the two calls
      return { ok: false, error: summaryResponse.error };
    }
    const summary = parseSummary(summaryResponse.json);
    if (!summary) continue;

    // 3. Wikidata's facts about it (only for real articles that have a Wikidata id).
    let facts: WikidataFacts | null = null;
    if (summary.type === "standard" && summary.wikidataId) {
      const id = summary.wikidataId;
      const wd = await wikiGet(`${WIKIDATA_ORIGIN}/w/api.php?action=wbgetentities&props=claims&format=json&ids=${id}`, agent);
      if (!wd.ok) return { ok: false, error: wd.error };
      facts = parseWikidataFacts(wd.json, id);
    }

    const decision = decideMatch(company, { summary, facts });
    if (!decision.accept) continue;
    const extract = truncateText(summary.extract, MAX_EXTRACT_LENGTH);
    return {
      ok: true,
      data: {
        title: summary.title,
        description: summary.description,
        extract,
        truncated: extract !== summary.extract,
        url: wikipediaUrl(summary.title),
        wikidataId: summary.wikidataId,
        inceptionYear: facts?.inceptionYear ?? null,
        confidence: decision.confidence,
        articleUpdated: summary.timestamp,
      },
    };
  }
  return { ok: true, data: null };
}

// Re-checks a value read back from the database before the page shows it. The table can only be
// written by our server, but a stored value from an older version must never crash the page or
// put an odd link on it. Anything not exactly the shape we write returns null (shown as "no data").
export function readStoredWikipedia(value: unknown): WikipediaData | null {
  if (!isRecord(value)) return null;
  const { title, extract, url } = value;
  if (typeof title !== "string" || typeof extract !== "string" || typeof url !== "string") return null;
  // The link must be exactly the one we would build ourselves.
  if (url !== wikipediaUrl(title)) return null;
  const optionalText = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    title,
    extract,
    url,
    description: optionalText(value.description),
    truncated: value.truncated === true,
    wikidataId: optionalText(value.wikidataId),
    inceptionYear: typeof value.inceptionYear === "number" ? value.inceptionYear : null,
    confidence: value.confidence === "confirmed" ? "confirmed" : "name",
    articleUpdated: optionalText(value.articleUpdated),
  };
}
