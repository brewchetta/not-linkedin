// Tests for src/lib/wikipedia.ts: the company-to-article matching rules, the strict parsers for
// Wikipedia/Wikidata answers, and the outside calls (with a stubbed `fetch`: nothing here touches
// the network). Run with `npm test`. Expected values are worked out by hand in comments.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_CANDIDATES,
  MAX_DESCRIPTION_LENGTH,
  MAX_EXTRACT_LENGTH,
  WIKI_MAX_REQUESTS,
  WIKI_TIMEOUT_MS,
  decideMatch,
  fetchWikipedia,
  hostOf,
  normalizeCompanyName,
  parseSearchTitles,
  parseSummary,
  parseWikidataFacts,
  readStoredWikipedia,
  searchWikipediaTitles,
  sameSite,
  sameTicker,
  userAgent,
  wikipediaUrl,
  type WikiCompany,
} from "./wikipedia.ts";
import { fetchCall, fetchedUrls, jsonResponse, stubFetch } from "./test-helpers.ts";

// ---------- helpers: realistic answers ----------

const summaryJson = (over: Record<string, unknown> = {}) => ({
  type: "standard",
  title: "Nvidia",
  description: "American technology company",
  extract: "Nvidia Corporation is an American multinational technology company.",
  wikibase_item: "Q182477",
  timestamp: "2026-12-12T23:02:39Z",
  ...over,
});
const searchJson = (...titles: string[]) => ({ query: { search: titles.map((title) => ({ title })) } });
const wikidataJson = (id: string, claims: Record<string, unknown>) => ({ entities: { [id]: { claims } } });
const websiteClaim = (url: string) => ({ mainsnak: { datavalue: { value: url } } });
const nvidiaClaims = {
  P856: [websiteClaim("https://www.nvidia.com/")],
  P414: [{ qualifiers: { P249: [{ datavalue: { value: "NVDA" } }] } }],
  P571: [{ mainsnak: { datavalue: { value: { time: "+1993-04-05T00:00:00Z", precision: 11 } } } }],
};
const NVIDIA: WikiCompany = { name: "NVIDIA Corporation", website: "nvidia.com", ticker: "NVDA" };

describe("settings", () => {
  it("pins the numbers (policy: change them on purpose)", () => {
    assert.equal(MAX_CANDIDATES, 3);
    assert.equal(WIKI_MAX_REQUESTS, 7); // 1 search + 3 x (summary + Wikidata)
    assert.equal(WIKI_TIMEOUT_MS, 8000);
    assert.equal(MAX_EXTRACT_LENGTH, 700);
    assert.equal(MAX_DESCRIPTION_LENGTH, 200);
  });
});

describe("userAgent", () => {
  it("is descriptive and honest without a contact", () => {
    assert.equal(userAgent(), "NotLinkedIn/1.0 (educational project) bot");
    assert.equal(userAgent(null), "NotLinkedIn/1.0 (educational project) bot");
    assert.equal(userAgent("   "), "NotLinkedIn/1.0 (educational project) bot");
    assert.ok(!userAgent().includes("@"), "never ships a personal address by default");
  });
  it("includes a contact, with no line breaks and no parentheses to break the format", () => {
    assert.equal(userAgent("https://example.org/about"), "NotLinkedIn/1.0 (https://example.org/about) bot");
    const evil = userAgent("a(b)c\r\nX-Evil: 1");
    assert.ok(!/[\r\n]/.test(evil), "no header injection");
    assert.equal(evil, "NotLinkedIn/1.0 (abc X-Evil: 1) bot");
  });
  it("cuts a very long contact to 100 characters", () => {
    assert.equal(userAgent("x".repeat(100)).length, "NotLinkedIn/1.0 () bot".length + 100);
    assert.equal(userAgent("x".repeat(101)).length, "NotLinkedIn/1.0 () bot".length + 100);
  });
});

describe("normalizeCompanyName", () => {
  const cases: [string, string][] = [
    ["The Home Depot, Inc.", "home depot"], // leading "the" and "inc" dropped
    ["AT&T Inc.", "at and t"], // & read as "and"
    ["Nestlé", "nestle"], // accent folded
    ["Acme Corp Ltd", "acme"], // two suffixes dropped, one after the other
    ["Co", "co"], // a name that IS a suffix is kept
    ["The", "the"], // a lone "the" is kept
    ["  NIKE,   inc  ", "nike"],
    ["", ""],
    ["!!!", ""],
  ];
  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} -> ${JSON.stringify(expected)}`, () => assert.equal(normalizeCompanyName(input), expected));
  }
  it("keeps different names different", () => assert.notEqual(normalizeCompanyName("Nike Inc"), normalizeCompanyName("Nikon")));
  it("does not drop a suffix word from the middle", () => assert.equal(normalizeCompanyName("Co Op Bank"), "co op bank"));
});

describe("hostOf / sameSite / sameTicker", () => {
  it("hostOf reads full addresses and bare domains, without www", () => {
    assert.equal(hostOf("https://www.NVIDIA.com/en-us/"), "nvidia.com");
    assert.equal(hostOf("nvidia.com"), "nvidia.com");
    assert.equal(hostOf("http://investor.nvidia.com"), "investor.nvidia.com");
  });
  it("hostOf refuses anything that isn't a domain", () => {
    for (const bad of ["", "   ", null, undefined, "localhost", "https://exa mple.com"]) {
      assert.equal(hostOf(bad as string | null), null, `input ${JSON.stringify(bad)}`);
    }
  });
  it("sameSite: equal or a sub-domain either way, but not a look-alike", () => {
    assert.equal(sameSite("nvidia.com", "nvidia.com"), true);
    assert.equal(sameSite("investor.nvidia.com", "nvidia.com"), true);
    assert.equal(sameSite("nvidia.com", "investor.nvidia.com"), true);
    assert.equal(sameSite("notnvidia.com", "nvidia.com"), false);
    assert.equal(sameSite(null, "nvidia.com"), false);
    assert.equal(sameSite("nvidia.com", null), false);
    assert.equal(sameSite(null, null), false);
  });
  it("sameTicker ignores case and punctuation but not exchange codes", () => {
    assert.equal(sameTicker("BRK-B", "BRK.B"), true);
    assert.equal(sameTicker("brk b", "BRK.B"), true);
    assert.equal(sameTicker("VOD-GB", "VOD"), false);
    assert.equal(sameTicker("", ""), false);
    assert.equal(sameTicker(null, null), false);
    assert.equal(sameTicker("NVDA", null), false);
  });
});

describe("decideMatch", () => {
  const summary = (over: Record<string, unknown> = {}) => {
    const s = parseSummary(summaryJson(over));
    assert.ok(s, "test summary parses");
    return s;
  };
  const none = { websites: [], tickers: [], inceptionYear: null };

  it("refuses a disambiguation page or anything that isn't a standard article", () => {
    for (const type of ["disambiguation", "no-extract", "mainpage"]) {
      assert.deepEqual(decideMatch(NVIDIA, { summary: summary({ type }), facts: none }), { accept: false, reason: "not_an_article" }, type);
    }
  });
  it("confirms by website even if the title looks nothing like our name", () => {
    const facts = { ...none, websites: ["https://www.nvidia.com/"] };
    assert.deepEqual(decideMatch({ name: "Totally Different", website: "https://nvidia.com", ticker: null }, { summary: summary(), facts }), {
      accept: true,
      confidence: "confirmed",
    });
  });
  it("confirms by ticker (BRK-B is BRK.B)", () => {
    const facts = { ...none, tickers: ["BRK.B"] };
    assert.deepEqual(decideMatch({ name: "Something", website: null, ticker: "BRK-B" }, { summary: summary({ title: "Other" }), facts }), {
      accept: true,
      confidence: "confirmed",
    });
  });
  it("rejects when both sides name a website and they differ, even if the name matches", () => {
    const facts = { ...none, websites: ["https://acme.com"] };
    const decision = decideMatch({ name: "Nvidia", website: "acme.example", ticker: null }, { summary: summary(), facts });
    assert.deepEqual(decision, { accept: false, reason: "website_mismatch" });
  });
  it("ignores a Wikidata website that isn't a usable domain (falls back to the name rule)", () => {
    const facts = { ...none, websites: ["localhost"] };
    assert.deepEqual(decideMatch({ name: "Nvidia", website: "nvidia.example", ticker: null }, { summary: summary(), facts }), {
      accept: true,
      confidence: "name",
    });
  });
  it("accepts a name match that reads like a business, ignoring Inc/Corp", () => {
    assert.deepEqual(decideMatch({ name: "NVIDIA Corp.", website: null, ticker: null }, { summary: summary(), facts: null }), {
      accept: true,
      confidence: "name",
    });
  });
  it("accepts 'Mercury (company)' for 'Mercury, Inc.' (one trailing parenthesis is dropped)", () => {
    const s = summary({ title: "Mercury (company)", description: "American company", extract: "Mercury is a firm." });
    assert.equal(decideMatch({ name: "Mercury, Inc.", website: null, ticker: null }, { summary: s, facts: null }).accept, true);
  });
  it("rejects a different name, and a name that normalises to nothing", () => {
    assert.deepEqual(decideMatch({ name: "Nvidiax", website: null, ticker: null }, { summary: summary(), facts: null }), {
      accept: false,
      reason: "name_mismatch",
    });
    assert.deepEqual(decideMatch({ name: "!!!", website: null, ticker: null }, { summary: summary({ title: "!!!" }), facts: null }), {
      accept: false,
      reason: "name_mismatch",
    });
  });
  it("rejects a name match that isn't about a business (the planet Mercury)", () => {
    const s = summary({ title: "Mercury", description: "First planet", extract: "Mercury is the first planet from the Sun." });
    assert.deepEqual(decideMatch({ name: "Mercury", website: null, ticker: null }, { summary: s, facts: null }), {
      accept: false,
      reason: "not_a_company",
    });
  });
  it("only looks for business words in the first 300 characters of the extract (both sides of the edge)", () => {
    const company: WikiCompany = { name: "Nvidia", website: null, ticker: null };
    // " company" starting at index 292 ends exactly at index 299: the 300th character -> inside.
    const inside = summary({ description: "x", extract: `${"x".repeat(292)} company` });
    assert.equal(decideMatch(company, { summary: inside, facts: null }).accept, true);
    // One character later the word is cut ("compan" within 300) -> outside.
    const outside = summary({ description: "x", extract: `${"x".repeat(293)} company` });
    assert.equal(decideMatch(company, { summary: outside, facts: null }).accept, false);
  });
  it("matches business words as whole words only", () => {
    const s = summary({ description: "x", extract: "Nvidiacompany and subcompanies" });
    assert.equal(decideMatch({ name: "Nvidia", website: null, ticker: null }, { summary: s, facts: null }).accept, false);
  });
});

describe("wikipediaUrl", () => {
  it("builds an en.wikipedia.org link with underscores and escaping", () => {
    assert.equal(wikipediaUrl("Home Depot"), "https://en.wikipedia.org/wiki/Home_Depot");
    assert.equal(wikipediaUrl("AT&T"), "https://en.wikipedia.org/wiki/AT%26T");
    assert.equal(wikipediaUrl("Mercury (company)"), "https://en.wikipedia.org/wiki/Mercury_(company)");
    assert.equal(wikipediaUrl("a/b?c#d"), "https://en.wikipedia.org/wiki/a%2Fb%3Fc%23d");
  });
});

describe("parseSearchTitles", () => {
  it("returns the first titles, no repeats, at most MAX_CANDIDATES", () => {
    assert.deepEqual(parseSearchTitles(searchJson("A", "B", "A", "C", "D")), ["A", "B", "C"]);
  });
  it("skips odd entries", () => {
    const json = { query: { search: [null, 5, {}, { title: 7 }, { title: "  " }, { title: "x".repeat(301) }, { title: "Good" }] } };
    assert.deepEqual(parseSearchTitles(json), ["Good"]);
    assert.deepEqual(parseSearchTitles({ query: { search: [{ title: "x".repeat(300) }] } }), ["x".repeat(300)]);
  });
  it("returns nothing for the wrong shape", () => {
    for (const bad of [null, "x", [], {}, { query: {} }, { query: { search: "no" } }]) assert.deepEqual(parseSearchTitles(bad), []);
  });
});

describe("parseSummary", () => {
  it("reads a good summary", () => {
    assert.deepEqual(parseSummary(summaryJson()), {
      type: "standard",
      title: "Nvidia",
      description: "American technology company",
      extract: "Nvidia Corporation is an American multinational technology company.",
      wikidataId: "Q182477",
      timestamp: "2026-12-12T23:02:39.000Z",
    });
  });
  it("needs a type, a title and an extract", () => {
    for (const over of [{ type: undefined }, { title: "" }, { title: undefined }, { extract: "" }, { extract: 5 }]) {
      assert.equal(parseSummary(summaryJson(over)), null, JSON.stringify(over));
    }
    for (const bad of [null, "x", [], 3]) assert.equal(parseSummary(bad), null);
  });
  it("title length: 300 fine, 301 refused", () => {
    assert.ok(parseSummary(summaryJson({ title: "t".repeat(300) })));
    assert.equal(parseSummary(summaryJson({ title: "t".repeat(301) })), null);
  });
  it("accepts only well-formed Wikidata ids (Q + 1 to 12 digits, no leading zero)", () => {
    assert.equal(parseSummary(summaryJson({ wikibase_item: "Q12" }))?.wikidataId, "Q12");
    assert.equal(parseSummary(summaryJson({ wikibase_item: "Q123456789012" }))?.wikidataId, "Q123456789012"); // 12 digits
    for (const bad of ["Q0", "Q012", "Q1234567890123", "q12", "Q12/../x", 12, undefined]) {
      assert.equal(parseSummary(summaryJson({ wikibase_item: bad }))?.wikidataId, null, String(bad));
    }
  });
  it("ignores a bad timestamp and a missing description", () => {
    const s = parseSummary(summaryJson({ timestamp: "yesterday", description: undefined }));
    assert.equal(s?.timestamp, null);
    assert.equal(s?.description, null);
    assert.equal(parseSummary(summaryJson({ timestamp: 5 }))?.timestamp, null);
  });
  it("cuts the description to 200 characters (200 stays, 201 is cut with an ellipsis)", () => {
    assert.equal(parseSummary(summaryJson({ description: "d".repeat(200) }))?.description, "d".repeat(200));
    assert.equal(parseSummary(summaryJson({ description: "d".repeat(201) }))?.description, `${"d".repeat(199)}…`);
  });
  it("cleans control characters out of the text", () => {
    assert.equal(parseSummary(summaryJson({ extract: "a\u0000b‮c\n\nd" }))?.extract, "abc d");
  });
});

describe("parseWikidataFacts", () => {
  it("reads website, ticker and founding year", () => {
    assert.deepEqual(parseWikidataFacts(wikidataJson("Q1", nvidiaClaims), "Q1"), {
      websites: ["https://www.nvidia.com/"],
      tickers: ["NVDA"],
      inceptionYear: 1993,
    });
  });
  it("reads every website and ticker when there are several", () => {
    const claims = {
      P856: [websiteClaim("https://a.com"), websiteClaim("https://b.com")],
      P414: [
        { qualifiers: { P249: [{ datavalue: { value: "X" } }, { datavalue: { value: "Y" } }] } },
        { qualifiers: { P249: [{ datavalue: { value: "Z" } }] } },
      ],
    };
    const facts = parseWikidataFacts(wikidataJson("Q1", claims), "Q1");
    assert.deepEqual(facts.websites, ["https://a.com", "https://b.com"]);
    assert.deepEqual(facts.tickers, ["X", "Y", "Z"]);
  });
  const time = (t: string, precision: number) => ({ P571: [{ mainsnak: { datavalue: { value: { time: t, precision } } } }] });
  it("founding year needs precision 9 (a year) or finer; 8 (a decade) is refused", () => {
    assert.equal(parseWikidataFacts(wikidataJson("Q1", time("+1993-00-00T00:00:00Z", 9)), "Q1").inceptionYear, 1993);
    assert.equal(parseWikidataFacts(wikidataJson("Q1", time("+1990-00-00T00:00:00Z", 8)), "Q1").inceptionYear, null);
  });
  it("founding year must be 1000..2100", () => {
    for (const [t, expected] of [["+1000-01-01T00:00:00Z", 1000], ["+2100-01-01T00:00:00Z", 2100], ["+0999-01-01T00:00:00Z", null], ["+2101-01-01T00:00:00Z", null], ["-0500-01-01T00:00:00Z", null]] as const) {
      assert.equal(parseWikidataFacts(wikidataJson("Q1", time(t, 11)), "Q1").inceptionYear, expected, t);
    }
  });
  it("skips an unusable founding date and takes the next good one", () => {
    const claims = {
      P571: [
        { mainsnak: { datavalue: { value: { time: "garbage", precision: 11 } } } },
        { mainsnak: { datavalue: { value: { time: "+1980-01-01T00:00:00Z", precision: 11 } } } },
      ],
    };
    assert.equal(parseWikidataFacts(wikidataJson("Q1", claims), "Q1").inceptionYear, 1980);
  });
  it("ignores non-string values and over-long ones", () => {
    const claims = { P856: [websiteClaim("x".repeat(301)), { mainsnak: { datavalue: { value: 5 } } }, null, websiteClaim("https://ok.com")] };
    assert.deepEqual(parseWikidataFacts(wikidataJson("Q1", claims), "Q1").websites, ["https://ok.com"]);
    assert.deepEqual(parseWikidataFacts(wikidataJson("Q1", { P856: [websiteClaim("x".repeat(300))] }), "Q1").websites, ["x".repeat(300)]);
  });
  it("gives empty facts for the wrong shape or another entity", () => {
    const empty = { websites: [], tickers: [], inceptionYear: null };
    for (const bad of [null, {}, { entities: {} }, { entities: { Q1: {} } }, { entities: { Q1: { claims: [] } } }]) {
      assert.deepEqual(parseWikidataFacts(bad, "Q1"), empty);
    }
    assert.deepEqual(parseWikidataFacts(wikidataJson("Q2", nvidiaClaims), "Q1"), empty);
  });
});

describe("fetchWikipedia", () => {
  // A stub that answers by URL: search / REST summary (by title) / Wikidata.
  function wikiStub(
    t: import("node:test").TestContext,
    answers: { search?: unknown; summaries?: Record<string, Response | unknown>; wikidata?: Response | unknown },
  ) {
    return stubFetch(t, async (url) => {
      const pick = (v: Response | unknown) => (v instanceof Response ? v : jsonResponse(v));
      if (url.includes("list=search")) return pick(answers.search ?? searchJson());
      if (url.includes("/page/summary/")) {
        const title = decodeURIComponent(url.split("/page/summary/")[1]);
        const found = answers.summaries?.[title];
        return found === undefined ? new Response("", { status: 404 }) : pick(found);
      }
      if (url.includes("wbgetentities")) return pick(answers.wikidata ?? wikidataJson("Q182477", nvidiaClaims));
      throw new Error(`unexpected request ${url}`);
    });
  }

  it("finds, confirms and shapes a match (and sends the right requests)", async (t) => {
    const stub = wikiStub(t, { search: searchJson("Nvidia"), summaries: { Nvidia: summaryJson() }, wikidata: wikidataJson("Q182477", nvidiaClaims) });
    const result = await fetchWikipedia(NVIDIA, "https://example.org/about");
    assert.deepEqual(result, {
      ok: true,
      data: {
        title: "Nvidia",
        description: "American technology company",
        extract: "Nvidia Corporation is an American multinational technology company.",
        truncated: false,
        url: "https://en.wikipedia.org/wiki/Nvidia",
        wikidataId: "Q182477",
        inceptionYear: 1993,
        confidence: "confirmed",
        articleUpdated: "2026-12-12T23:02:39.000Z",
      },
    });
    const urls = fetchedUrls(stub);
    assert.equal(urls.length, 3);
    assert.ok(urls[0].startsWith("https://en.wikipedia.org/w/api.php?action=query&list=search"), urls[0]);
    assert.ok(urls[0].includes("srsearch=NVIDIA%20Corporation%20company"), "only the company name is sent");
    assert.ok(urls[0].includes("srlimit=3") && urls[0].includes("srnamespace=0"), urls[0]);
    assert.equal(urls[1], "https://en.wikipedia.org/api/rest_v1/page/summary/Nvidia");
    assert.equal(urls[2], "https://www.wikidata.org/w/api.php?action=wbgetentities&props=claims&format=json&ids=Q182477");
    for (let i = 0; i < 3; i++) {
      const { init } = fetchCall(stub, i);
      const headers = init.headers as Record<string, string>;
      assert.equal(headers["User-Agent"], "NotLinkedIn/1.0 (https://example.org/about) bot");
      assert.equal(init.cache, "no-store");
      assert.ok(init.signal, "a timeout signal is set");
    }
  });
  it("sends nothing but the name: no website or ticker in any request", async (t) => {
    const stub = wikiStub(t, { search: searchJson("Nvidia"), summaries: { Nvidia: summaryJson() } });
    await fetchWikipedia({ name: "NVIDIA", website: "secret-site.example", ticker: "SECRETTICK" });
    for (const url of fetchedUrls(stub)) assert.ok(!/secret/i.test(url), url);
  });
  it("returns 'no match' (not an error) when nothing is found, after one request", async (t) => {
    const stub = wikiStub(t, { search: searchJson() });
    assert.deepEqual(await fetchWikipedia(NVIDIA), { ok: true, data: null });
    assert.equal(fetchedUrls(stub).length, 1);
  });
  it("does not even ask for an empty name", async (t) => {
    const stub = wikiStub(t, {});
    assert.deepEqual(await fetchWikipedia({ name: " \n ", website: null, ticker: null }), { ok: true, data: null });
    assert.equal(fetchedUrls(stub).length, 0);
  });
  it("skips a disambiguation page (no Wikidata call for it) and uses the next candidate", async (t) => {
    const stub = wikiStub(t, {
      search: searchJson("Nvidia (disambiguation)", "Nvidia"),
      summaries: { "Nvidia (disambiguation)": summaryJson({ type: "disambiguation", title: "Nvidia (disambiguation)" }), Nvidia: summaryJson() },
    });
    const result = await fetchWikipedia(NVIDIA);
    assert.ok(result.ok && result.data?.title === "Nvidia");
    assert.equal(fetchedUrls(stub).length, 4); // search + 2 summaries + ONE Wikidata
  });
  it("skips a title that 404s and a summary that doesn't parse", async (t) => {
    wikiStub(t, { search: searchJson("Gone", "Broken", "Nvidia"), summaries: { Broken: { nothing: true }, Nvidia: summaryJson() } });
    const result = await fetchWikipedia(NVIDIA);
    assert.ok(result.ok && result.data?.title === "Nvidia");
  });
  it("accepts a name match when the article has no Wikidata id (no Wikidata call)", async (t) => {
    const stub = wikiStub(t, { search: searchJson("Nvidia"), summaries: { Nvidia: summaryJson({ wikibase_item: undefined }) } });
    const result = await fetchWikipedia({ name: "Nvidia", website: null, ticker: null });
    assert.ok(result.ok && result.data?.confidence === "name" && result.data.wikidataId === null && result.data.inceptionYear === null);
    assert.equal(fetchedUrls(stub).length, 2);
  });
  it("makes at most WIKI_MAX_REQUESTS requests even when no candidate matches", async (t) => {
    const names = ["One", "Two", "Three", "Four"];
    const stub = wikiStub(t, {
      search: searchJson(...names),
      summaries: Object.fromEntries(names.map((n) => [n, summaryJson({ title: n })])),
      wikidata: wikidataJson("Q182477", {}),
    });
    assert.deepEqual(await fetchWikipedia({ name: "Unrelated", website: null, ticker: null }), { ok: true, data: null });
    assert.equal(fetchedUrls(stub).length, WIKI_MAX_REQUESTS);
  });
  it("cuts the extract to 700 characters and says so (700 untouched, 701 cut)", async (t) => {
    const run = async (len: number) => {
      wikiStub(t, { search: searchJson("Nvidia"), summaries: { Nvidia: summaryJson({ extract: `company ${"a".repeat(len - 8)}` }) } });
      const r = await fetchWikipedia({ name: "Nvidia", website: null, ticker: null });
      assert.ok(r.ok && r.data);
      return r.data;
    };
    const exact = await run(700);
    assert.equal(exact.extract.length, 700);
    assert.equal(exact.truncated, false);
    const over = await run(701);
    assert.equal(over.extract.length, 700);
    assert.equal(over.truncated, true);
    assert.ok(over.extract.endsWith("…"));
  });

  describe("failures come back as fixed reasons", () => {
    it("HTTP 429 -> rate_limited, stops at once, never reads the body", async (t) => {
      const limited = new Response("secret body", { status: 429 });
      const stub = wikiStub(t, { search: limited });
      assert.deepEqual(await fetchWikipedia(NVIDIA), { ok: false, error: "rate_limited" });
      assert.equal(limited.bodyUsed, false);
      assert.equal(fetchedUrls(stub).length, 1);
    });
    it("another HTTP status on the search", async (t) => {
      wikiStub(t, { search: new Response("", { status: 503 }) });
      assert.deepEqual(await fetchWikipedia(NVIDIA), { ok: false, error: "status_503" });
    });
    it("a server error on a summary stops the attempt (does not try the next candidate)", async (t) => {
      const stub = wikiStub(t, { search: searchJson("A", "B"), summaries: { A: new Response("", { status: 500 }), B: summaryJson() } });
      assert.deepEqual(await fetchWikipedia(NVIDIA), { ok: false, error: "status_500" });
      assert.equal(fetchedUrls(stub).length, 2);
    });
    it("a Wikidata failure fails the attempt", async (t) => {
      wikiStub(t, { search: searchJson("Nvidia"), summaries: { Nvidia: summaryJson() }, wikidata: new Response("", { status: 500 }) });
      assert.deepEqual(await fetchWikipedia(NVIDIA), { ok: false, error: "status_500" });
    });
    it("an answer that isn't JSON -> bad_json", async (t) => {
      wikiStub(t, { search: new Response("<html>", { status: 200 }) });
      assert.deepEqual(await fetchWikipedia(NVIDIA), { ok: false, error: "bad_json" });
    });
    it("a network error -> network, a timeout -> timeout", async (t) => {
      stubFetch(t, async () => {
        throw new TypeError("fetch failed");
      });
      assert.deepEqual(await fetchWikipedia(NVIDIA), { ok: false, error: "network" });
      stubFetch(t, async () => {
        throw new DOMException("timed out", "TimeoutError");
      });
      assert.deepEqual(await fetchWikipedia(NVIDIA), { ok: false, error: "timeout" });
    });
  });
});

describe("readStoredWikipedia", () => {
  const stored = {
    title: "Home Depot",
    description: "American retailer",
    extract: "The Home Depot is a retailer.",
    truncated: true,
    url: "https://en.wikipedia.org/wiki/Home_Depot",
    wikidataId: "Q864407",
    inceptionYear: 1978,
    confidence: "confirmed",
    articleUpdated: "2026-12-01T00:00:00.000Z",
  };
  it("returns a value we wrote", () => assert.deepEqual(readStoredWikipedia(stored), stored));
  it("fills defaults for missing optional fields", () => {
    const min = readStoredWikipedia({ title: "Home Depot", extract: "x", url: wikipediaUrl("Home Depot") });
    assert.deepEqual(min, {
      title: "Home Depot", extract: "x", url: wikipediaUrl("Home Depot"),
      description: null, truncated: false, wikidataId: null, inceptionYear: null, confidence: "name", articleUpdated: null,
    });
  });
  it("refuses a link that is not the one we'd build from the title", () => {
    assert.equal(readStoredWikipedia({ ...stored, url: "https://evil.example/wiki/Home_Depot" }), null);
    assert.equal(readStoredWikipedia({ ...stored, url: "javascript:alert(1)" }), null);
  });
  it("refuses the wrong shape", () => {
    for (const bad of [null, "x", [], 5, { ...stored, title: 5 }, { ...stored, extract: undefined }, { ...stored, url: undefined }]) {
      assert.equal(readStoredWikipedia(bad), null);
    }
  });
});

// "Check this name" asks Wikipedia for titles only: ONE request, no summaries, no Wikidata.
describe("searchWikipediaTitles", () => {
  it("makes exactly one search request for the bare name (no 'company' added) and returns the titles", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(searchJson("Blue Heron", "Great blue heron", "Heron (company)", "A fourth")));
    const result = await searchWikipediaTitles("Blue Heron");
    // At most MAX_CANDIDATES (3) titles are kept, however many come back.
    assert.deepEqual(result, { ok: true, titles: ["Blue Heron", "Great blue heron", "Heron (company)"] });
    assert.equal(stub.mock.calls.length, 1);
    const { url, init } = fetchCall(stub);
    const parsed = new URL(url);
    assert.equal(parsed.origin + parsed.pathname, "https://en.wikipedia.org/w/api.php");
    assert.equal(parsed.searchParams.get("srsearch"), "Blue Heron");
    assert.equal(parsed.searchParams.get("list"), "search");
    assert.equal(parsed.searchParams.get("srlimit"), String(MAX_CANDIDATES));
    // The required descriptive User-Agent is sent, with the contact when one is given.
    assert.equal((init.headers as Record<string, string>)["User-Agent"], userAgent());
  });

  it("puts the contact into the User-Agent when given", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(searchJson()));
    await searchWikipediaTitles("Acme", "ops@example.org");
    assert.equal((fetchCall(stub).init.headers as Record<string, string>)["User-Agent"], userAgent("ops@example.org"));
  });

  it("encodes the name, so a name with & or # cannot add parameters", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(searchJson()));
    await searchWikipediaTitles("A&B #1");
    const parsed = new URL(fetchCall(stub).url);
    assert.equal(parsed.searchParams.get("srsearch"), "A&B #1");
    assert.equal(parsed.searchParams.has("B #1"), false);
  });

  it("an empty name makes no request at all", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(searchJson("x")));
    assert.deepEqual(await searchWikipediaTitles("  \n "), { ok: true, titles: [] });
    assert.equal(stub.mock.calls.length, 0);
  });

  it("HTTP 429 is the fixed reason rate_limited, never the body", async (t) => {
    stubFetch(t, async () => new Response("secret details", { status: 429 }));
    assert.deepEqual(await searchWikipediaTitles("Acme"), { ok: false, error: "rate_limited" });
  });

  it("any other HTTP error is status_<code>", async (t) => {
    stubFetch(t, async () => new Response("x", { status: 503 }));
    assert.deepEqual(await searchWikipediaTitles("Acme"), { ok: false, error: "status_503" });
  });
});
