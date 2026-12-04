// Talks to the FEC's OpenFEC API (https://api.open.fec.gov) and turns what it says into
// a small, stable summary of a company's political giving.
//
// Background for learners
// -----------------------
// Companies can't give money to federal candidates directly (US law), so there is no
// "company donations" record to look up. Political money linked to a company shows up
// in two different ways, and this file fetches both:
//
//   1. The company's PAC. A Political Action Committee is a separate fund, run by the
//      company, that collects voluntary donations (mostly from employees) and passes
//      them on to candidates and parties. The company tells us its committee id
//      (e.g. C00227546) and we read the PAC's totals and who it gave to.
//
//   2. Employees' own donations. Anyone donating over $200 to a federal committee must
//      give their employer. The FEC stores that as FREE TEXT ("MICROSOFT", "GOOGLE
//      INC", ...), so we sum donations for the spellings the company lists. This is
//      money from individuals who work there, NOT money from the company, and the UI
//      says so.
//
// Why the official API instead of scraping a website? It's free, public-domain data
// with a documented JSON format, so there is no HTML to break and no terms to dodge
// (the OpenSecrets API we first looked at was shut down in 2025, and its data is licensed
// for non-commercial use only). Everything about the FEC's format is kept in THIS file:
// if the API changes, only this file changes.
//
// Privacy / legal: federal law (52 U.S.C. 30111(a)(4)) forbids using individual
// donors' names and addresses for commercial purposes or solicitation. We therefore
// only ever keep AGGREGATES: totals, a party split, and the top recipient COMMITTEES.
// We never request or store an individual donor's name or address (the endpoints used
// here, `by_employer` and `by_recipient_id`, don't contain them).
//
// This file deliberately does NOT import "server-only" or use "@/..." paths, so Node
// can run it directly in tests (src/lib/fec.test.ts) and in the live check script
// (scripts/fetch-fec.ts), the same as src/lib/cnbc.ts. It takes the API key as an
// argument rather than reading process.env, so the key never gets used by accident.

// ---------- The shape the rest of our app uses ----------

// Which side of politics a recipient is on. The FEC gives each committee a party code
// (DEM, REP, LIB, ...); we boil that down to four buckets for a simple bar chart.
// "unclassified" means the FEC has no party for the recipient (many PACs and
// fundraising platforms), or it was outside the top recipients we looked up.
export type PartyBucket = "democratic" | "republican" | "other" | "unclassified";

// Dollars per bucket. For a given breakdown, the four values add up to `total`.
export type PartySplit = Record<PartyBucket, number>;

// One recipient committee and how much it received.
export type RecipientTotal = { id: string; name: string; total: number; party: PartyBucket };

// "Who got the money" for one two-year election cycle.
export type GivingBreakdown = {
  cycle: number; // FEC cycles are named for their even election year: 2024 = Jan 2023 - Dec 2024
  total: number; // dollars, summed over the recipients we fetched (refunds/negative rows left out)
  count: number; // number of itemized donations behind `total`
  partySplit: PartySplit;
  top: RecipientTotal[]; // the biggest recipients, largest first (at most TOP_COUNT)
  // True when the FEC had more rows than we're willing to download (MAX_PAGES), so
  // `total` is a slight undercount. The UI says "at least".
  truncated: boolean;
};

// The PAC's own books for one cycle (from the FEC's "totals" report).
export type PacCycleTotals = {
  cycle: number;
  receipts: number; // money the PAC raised
  disbursements: number; // money it spent or gave away
  toCandidates: number; // of which given straight to candidates' committees
  coverageEnd: string | null; // "YYYY-MM-DD": filings are up to date through this day
};

export type PacSummary = {
  committeeId: string;
  name: string; // the committee's registered name (falls back to the id if the FEC has none)
  // One entry per cycle that has filings, newest first. Empty means "no filings found",
  // which usually means a mistyped committee id.
  cycles: { totals: PacCycleTotals; giving: GivingBreakdown }[];
};

// Donations by people who listed the company as their employer.
export type EmployeeSummary = {
  employerNames: string[]; // the spellings we counted
  cycles: GivingBreakdown[]; // newest first
};

// Everything we show on the company profile. Stored whole as jsonb in
// `company_political_snapshots.data` (migration 0011).
export type PoliticalSnapshot = {
  cycles: number[]; // the cycles we looked at, newest first
  pacs: PacSummary[];
  employees: EmployeeSummary | null; // null when the company listed no employer names
  fetchedAt: string; // ISO time
};

// What the company tells us (stored on the `companies` row).
export type PoliticalMapping = { committeeIds: string[]; employerNames: string[] };

export type FetchResult = { ok: true; snapshot: PoliticalSnapshot } | { ok: false; error: string };

// ---------- Limits (all tunable) ----------

export const MAX_COMMITTEES = 5; // keep in sync with the CHECK in migration 0011
export const MAX_EMPLOYER_NAMES = 5; // ditto
export const CYCLES_SHOWN = 2; // the current cycle plus the one before it
export const TOP_COUNT = 5; // recipients listed under each bar
const PAGE_SIZE = 100; // the largest page the FEC allows
const MAX_PAGES = 10; // never download more than 1,000 rows for one question
const PARTY_LOOKUP_LIMIT = 100; // look up parties for the 100 biggest recipients only
// A hard ceiling on requests for ONE snapshot. The FEC key allows 1,000 requests per
// hour in total, so one company must never be able to use a big share of it.
const MAX_REQUESTS = 150;
const FETCH_TIMEOUT_MS = 15_000;
export const FEC_API_BASE = "https://api.open.fec.gov/v1";

// ---------- Reading what the company typed ----------

// FEC committee ids: the letter C and eight digits. Same rule as the database CHECK.
const COMMITTEE_ID = /^C[0-9]{8}$/;

export function normalizeCommitteeId(input: string): string | null {
  const id = input.trim().toUpperCase();
  return COMMITTEE_ID.test(id) ? id : null;
}

export type ParseResult = { ok: true; values: string[] } | { ok: false; error: string };

// "C00227546, c00960070" -> ["C00227546", "C00960070"]. Accepts commas, semicolons and
// whitespace as separators, ignores duplicates, and returns a readable error for
// anything else (so the form can show it before the database ever refuses the value).
export function parseCommitteeIds(text: string): ParseResult {
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  const ids: string[] = [];
  for (const part of parts) {
    const id = normalizeCommitteeId(part);
    if (!id) {
      return { ok: false, error: `"${part.slice(0, 20)}" isn't an FEC committee id. They look like C00227546.` };
    }
    if (!ids.includes(id)) ids.push(id);
  }
  if (ids.length > MAX_COMMITTEES) {
    return { ok: false, error: `Please list at most ${MAX_COMMITTEES} committees.` };
  }
  return { ok: true, values: ids };
}

// One employer spelling per line. Commas are NOT separators here because real names
// contain them ("Google, Inc."). Whitespace is tidied, duplicates (ignoring case) are
// dropped. `|` and control characters are refused because the database check uses `|`
// as its separator and control characters have no business in a name.
export function parseEmployerNames(text: string): ParseResult {
  const names: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const name = line.replace(/\s+/g, " ").trim();
    if (!name) continue;
    if (name.length < 2 || name.length > 80) {
      return { ok: false, error: `Employer names must be 2-80 characters ("${name.slice(0, 20)}…").` };
    }
    if (/[|\u0000-\u001f\u007f]/.test(name)) {
      return { ok: false, error: "Employer names can't contain the | character." };
    }
    if (!names.some((n) => n.toUpperCase() === name.toUpperCase())) names.push(name);
  }
  if (names.length > MAX_EMPLOYER_NAMES) {
    return { ok: false, error: `Please list at most ${MAX_EMPLOYER_NAMES} employer names.` };
  }
  return { ok: true, values: names };
}

// True when there is anything to look up at all.
export function hasMapping(m: PoliticalMapping): boolean {
  return m.committeeIds.length > 0 || m.employerNames.length > 0;
}

// A stable fingerprint of the mapping, saved next to the cached data. If the company
// edits its mapping the fingerprint changes, so we know the cache no longer applies.
// Sorted and upper-cased so merely reordering the lists doesn't count as a change.
export function mappingKey(m: PoliticalMapping): string {
  const ids = [...m.committeeIds].map((s) => s.toUpperCase()).sort().join(",");
  const names = [...m.employerNames].map((s) => s.toUpperCase()).sort().join("|");
  return `${ids};${names}`;
}

// The link to a committee's page on fec.gov (for the credit line). Only ever built from
// an id that passed normalizeCommitteeId, so it can't be bent into another URL.
export function fecCommitteeUrl(committeeId: string): string {
  return `https://www.fec.gov/data/committee/${encodeURIComponent(committeeId)}/`;
}

// ---------- Cycles ----------

// FEC "cycles" are two-year blocks named after their even year (the 2026 cycle covers
// 2025-2026). From today's date, return the current cycle and the ones before it,
// newest first. In an odd year the current cycle is the NEXT even year.
export function currentCycles(now: Date, count: number = CYCLES_SHOWN): number[] {
  const year = now.getUTCFullYear();
  const current = year % 2 === 0 ? year : year + 1;
  return Array.from({ length: count }, (_, i) => current - 2 * i);
}

// ---------- Parties ----------

// ActBlue and WinRed are online donation platforms: they pass individual donations on
// to many candidates, so the FEC records NO party for them. But in practice each only
// serves one side (ActBlue: Democratic-aligned candidates and groups; WinRed:
// Republican-aligned), so without this, a huge share of individual donations would show
// as "unclassified". The UI footnote says that donations through these platforms are
// counted that way.
const CONDUIT_PARTIES: Record<string, PartyBucket> = {
  C00401224: "democratic", // ActBlue
  C00694323: "republican", // WinRed
};

// FEC party codes that mean "no real party information".
const NO_PARTY = new Set(["", "NNE", "UNK", "NON"]);

export function partyBucket(party: string | null | undefined, committeeId: string): PartyBucket {
  const conduit = CONDUIT_PARTIES[committeeId];
  if (conduit) return conduit;
  const code = (party ?? "").trim().toUpperCase();
  if (NO_PARTY.has(code)) return "unclassified";
  if (code === "DEM") return "democratic";
  if (code === "REP") return "republican";
  return "other"; // Libertarian, Green, Independent, ...
}

export function emptySplit(): PartySplit {
  return { democratic: 0, republican: 0, other: 0, unclassified: 0 };
}

// ---------- Reading the API's JSON ----------
//
// The FEC wraps every answer as { pagination: {...}, results: [...] }. These parsers
// treat the JSON as untrusted: anything missing or oddly typed becomes a harmless
// default instead of an exception, because a surprise in someone else's data must never
// crash a page.

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

// Dollars: a finite number or 0.
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

function resultsOf(json: unknown): Json[] {
  if (!isObject(json) || !Array.isArray(json.results)) return [];
  return json.results.filter(isObject);
}

// How many rows exist in total / how many pages, for paging through long lists.
function paginationOf(json: unknown): { count: number; pages: number } {
  const p = isObject(json) && isObject(json.pagination) ? json.pagination : {};
  return { count: num(p.count), pages: num(p.pages) };
}

// One cycle of a PAC's books, or null if the committee has no report for that cycle.
// Also returns the committee's name, which the totals report happens to include.
export function parsePacTotals(json: unknown, cycle: number): { name: string | null; totals: PacCycleTotals } | null {
  const row = resultsOf(json)[0];
  if (!row) return null;
  const end = str(row.coverage_end_date);
  return {
    name: str(row.committee_name),
    totals: {
      cycle,
      receipts: num(row.receipts),
      disbursements: num(row.disbursements),
      toCandidates: num(row.fed_candidate_committee_contributions),
      coverageEnd: end ? end.slice(0, 10) : null,
    },
  };
}

// A row of money going to one committee: either "the PAC gave this recipient X"
// (Schedule B by recipient) or "employees gave this committee X" (Schedule A by employer).
export type CommitteeAmount = { id: string; name: string | null; total: number; count: number };

// "Who did this PAC give to?" Every row is one recipient committee.
export function parseRecipientRows(json: unknown): CommitteeAmount[] {
  const rows: CommitteeAmount[] = [];
  for (const r of resultsOf(json)) {
    const id = str(r.recipient_id);
    if (!id) continue; // a recipient with no committee id (e.g. a vendor) can't be looked up
    rows.push({ id, name: str(r.recipient_name), total: num(r.total), count: num(r.count) });
  }
  return rows;
}

// "Which committees got money from people who work at <employer>?" Every row is one
// (committee, employer spelling) pair. The `employer` filter in the API matches PARTS
// of a name ("AMAZON" also finds "AMAZON WEB SERVICES"), so we keep only rows whose
// employer text is exactly one of the spellings the company listed.
export function parseEmployerRows(json: unknown, employerNames: string[], excludeCommitteeIds: string[]): CommitteeAmount[] {
  const wanted = new Set(employerNames.map((n) => n.trim().toUpperCase()));
  const exclude = new Set(excludeCommitteeIds);
  const rows: CommitteeAmount[] = [];
  for (const r of resultsOf(json)) {
    const id = str(r.committee_id);
    const employer = str(r.employer);
    if (!id || !employer || !wanted.has(employer.toUpperCase())) continue;
    // Gifts to the company's OWN PAC are already counted in the PAC's receipts, so
    // leaving them out here avoids showing the same dollars twice.
    if (exclude.has(id)) continue;
    rows.push({ id, name: null, total: num(r.total), count: num(r.count) });
  }
  return rows;
}

// What we learn about a committee from the committee search: its name and party, plus
// (for "leadership PACs", which a politician runs to raise money for other candidates)
// the ids of the candidate who sponsors it. Leadership PACs have no party of their own
// in the FEC data, but their sponsor does, which we use below.
export type CommitteeInfo = { name: string | null; party: string | null; sponsorIds: string[] };

export function parseCommitteeInfo(json: unknown): Map<string, CommitteeInfo> {
  const map = new Map<string, CommitteeInfo>();
  for (const r of resultsOf(json)) {
    const id = str(r.committee_id);
    if (!id) continue;
    const sponsors = Array.isArray(r.sponsor_candidate_ids) ? r.sponsor_candidate_ids.filter((x): x is string => typeof x === "string") : [];
    map.set(id, { name: str(r.name), party: str(r.party), sponsorIds: sponsors });
  }
  return map;
}

// candidate id -> party code (e.g. "S0AR00150" -> "REP"), from the candidate search.
export function parseCandidateParties(json: unknown): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const r of resultsOf(json)) {
    const id = str(r.candidate_id);
    if (id) map.set(id, str(r.party));
  }
  return map;
}

// The ids of sponsoring candidates worth looking up: only for committees whose own party
// is missing, since a committee with a party already has what we need.
export function sponsorIdsToLookUp(info: Map<string, CommitteeInfo>): string[] {
  const ids = new Set<string>();
  for (const [committeeId, c] of info) {
    if (partyBucket(c.party, committeeId) === "unclassified") c.sponsorIds.forEach((id) => ids.add(id));
  }
  return [...ids];
}

// Gives party-less committees their sponsor's party, when every sponsor we found agrees
// (a committee sponsored by one Democrat and one Republican stays unclassified). Returns
// a new map; the input is left alone.
export function applySponsorParties(
  info: Map<string, CommitteeInfo>,
  candidateParties: Map<string, string | null>,
): Map<string, CommitteeInfo> {
  const out = new Map<string, CommitteeInfo>();
  for (const [id, c] of info) {
    if (partyBucket(c.party, id) !== "unclassified" || c.sponsorIds.length === 0) {
      out.set(id, c);
      continue;
    }
    const sponsorParties = c.sponsorIds.map((sid) => candidateParties.get(sid) ?? null);
    const buckets = new Set(sponsorParties.map((p) => partyBucket(p, "")));
    // Only when all sponsors fall in ONE real bucket (not "unclassified") do we adopt it.
    // We copy the sponsor's own party code so partyBucket() classifies it as usual.
    const agreed = buckets.size === 1 && !buckets.has("unclassified");
    out.set(id, agreed ? { ...c, party: sponsorParties.find((p) => partyBucket(p, "") !== "unclassified") ?? null } : c);
  }
  return out;
}

// ---------- Building a breakdown ----------

// Adds up rows that name the same committee (the same committee can appear once per
// employer spelling). Largest total first.
export function mergeCommitteeAmounts(rows: CommitteeAmount[]): CommitteeAmount[] {
  const byId = new Map<string, CommitteeAmount>();
  for (const r of rows) {
    const existing = byId.get(r.id);
    if (existing) {
      existing.total += r.total;
      existing.count += r.count;
      existing.name = existing.name ?? r.name;
    } else {
      byId.set(r.id, { ...r });
    }
  }
  return [...byId.values()].sort((a, b) => b.total - a.total);
}

// Turns committee amounts + what we know about each committee into one cycle's
// breakdown. Pure: all the network work happens before this is called.
//
// Rows with zero or negative totals (refunds that outweigh gifts) are dropped so that
// the party bar can't contain negative slices. Committees we have no party for, which
// includes everything past the PARTY_LOOKUP_LIMIT biggest, count as "unclassified".
export function buildGiving(
  cycle: number,
  amounts: CommitteeAmount[],
  info: Map<string, CommitteeInfo>,
  truncated: boolean,
): GivingBreakdown {
  const rows = mergeCommitteeAmounts(amounts).filter((r) => r.total > 0);
  const split = emptySplit();
  let total = 0;
  let count = 0;
  for (const r of rows) {
    const bucket = partyBucket(info.get(r.id)?.party, r.id);
    split[bucket] += r.total;
    total += r.total;
    count += r.count;
  }
  const top = rows.slice(0, TOP_COUNT).map((r) => ({
    id: r.id,
    name: info.get(r.id)?.name ?? r.name ?? r.id,
    total: r.total,
    party: partyBucket(info.get(r.id)?.party, r.id),
  }));
  return { cycle, total, count, partySplit: split, top, truncated };
}

// ---------- Talking to the API ----------

// A tiny client that remembers how many requests it has made (see MAX_REQUESTS) and
// turns every failure into an Error with a short, display-safe message.
class FecClient {
  private used = 0;
  private apiKey: string;
  private fetchImpl: typeof fetch;
  // Fields are declared and assigned by hand (rather than the `constructor(private x)`
  // shortcut) because Node's built-in TypeScript support, which runs our tests, only
  // understands "erasable" syntax: types it can delete, not ones that generate code.
  constructor(apiKey: string, fetchImpl: typeof fetch) {
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
  }

  // `params` is a list of pairs (not an object) because some questions repeat a name
  // (committee_id=A&committee_id=B).
  //
  // `notFoundIsEmpty`: for the per-cycle PAC totals the FEC answers HTTP 404 (not an empty
  // list) when the committee didn't exist yet in that cycle, e.g. a PAC registered in 2026
  // asked about 2024. That is a normal answer meaning "no report", not a failure, so
  // we hand back an empty result instead of throwing.
  async get(path: string, params: [string, string][], opts: { notFoundIsEmpty?: boolean } = {}): Promise<unknown> {
    if (++this.used > MAX_REQUESTS) throw new Error("too many requests for one company");
    const url = new URL(FEC_API_BASE + path);
    for (const [k, v] of params) url.searchParams.append(k, v);
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        // The key goes in a header, not the URL, so it can't leak into logs or error
        // messages that print URLs. api.data.gov accepts either form.
        headers: { "X-Api-Key": this.apiKey, Accept: "application/json" },
        // We cache in OUR database (7 days), so don't add Next.js's own cache layer.
        cache: "no-store",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      throw new Error("could not reach the FEC"); // network error or timeout
    }
    if (res.status === 404 && opts.notFoundIsEmpty) return { results: [] };
    if (res.status === 429) throw new Error("the FEC rate limit was reached");
    if (res.status === 403) throw new Error("the FEC rejected our API key");
    if (!res.ok) throw new Error(`the FEC responded ${res.status}`);
    try {
      return await res.json();
    } catch {
      throw new Error("could not read the FEC response");
    }
  }

  // Downloads a long list page by page (up to MAX_PAGES) and hands back all its rows'
  // pages' JSON. `truncated` says whether the FEC had more than we were willing to read.
  async getAllPages(path: string, params: [string, string][]): Promise<{ pages: unknown[]; truncated: boolean }> {
    const pages: unknown[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const json = await this.get(path, [...params, ["per_page", String(PAGE_SIZE)], ["page", String(page)]]);
      pages.push(json);
      if (page >= paginationOf(json).pages) return { pages, truncated: false };
    }
    return { pages, truncated: true };
  }

  // Names and parties for up to PARTY_LOOKUP_LIMIT committees, in ONE request, plus (when
  // some of them are leadership PACs with no party) one more request for their sponsors'
  // parties, so those PACs count for the politician who runs them.
  async lookupCommittees(ids: string[]): Promise<Map<string, CommitteeInfo>> {
    const wanted = ids.slice(0, PARTY_LOOKUP_LIMIT);
    if (wanted.length === 0) return new Map();
    const params: [string, string][] = wanted.map((id) => ["committee_id", id]);
    params.push(["per_page", String(PAGE_SIZE)]);
    const info = parseCommitteeInfo(await this.get("/committees/", params));

    const sponsors = sponsorIdsToLookUp(info).slice(0, PARTY_LOOKUP_LIMIT);
    if (sponsors.length === 0) return info;
    const candidateParams: [string, string][] = sponsors.map((id) => ["candidate_id", id]);
    candidateParams.push(["per_page", String(PAGE_SIZE)]);
    return applySponsorParties(info, parseCandidateParties(await this.get("/candidates/", candidateParams)));
  }
}

// Fetches one cycle's "who got the money" breakdown from a list of committee amounts.
async function summarize(client: FecClient, cycle: number, amounts: CommitteeAmount[], truncated: boolean): Promise<GivingBreakdown> {
  // Look up names/parties only for the biggest recipients: that's where the money is,
  // and it keeps this to a single extra request.
  const biggest = mergeCommitteeAmounts(amounts)
    .filter((r) => r.total > 0)
    .slice(0, PARTY_LOOKUP_LIMIT)
    .map((r) => r.id);
  const info = await client.lookupCommittees(biggest);
  return buildGiving(cycle, amounts, info, truncated);
}

// Downloads everything for one company. Never throws: every failure becomes
// { ok: false, error } with a short reason.
//
// Requests made (sequentially, to stay polite):
//   per PAC, per cycle:      1 totals + (1-10) recipient pages + 1-2 committee lookups
//   per employer name, per cycle: (1-10) pages
//   per cycle with employer data: 1-2 committee lookups
// `opts` exists so tests can pass a fake `fetch` and a fixed date.
export async function fetchPoliticalSnapshot(
  mapping: PoliticalMapping,
  apiKey: string,
  opts: { now?: Date; fetchImpl?: typeof fetch } = {},
): Promise<FetchResult> {
  if (!apiKey) return { ok: false, error: "no FEC API key is configured" };
  const client = new FecClient(apiKey, opts.fetchImpl ?? fetch);
  const now = opts.now ?? new Date();
  const cycles = currentCycles(now);

  try {
    // ----- 1. The company's PAC(s) -----
    const pacs: PacSummary[] = [];
    for (const committeeId of mapping.committeeIds) {
      let name: string | null = null;
      const perCycle: PacSummary["cycles"] = [];
      for (const cycle of cycles) {
        const totalsJson = await client.get(`/committee/${encodeURIComponent(committeeId)}/totals/`, [["cycle", String(cycle)]], {
          notFoundIsEmpty: true,
        });
        const parsed = parsePacTotals(totalsJson, cycle);
        if (!parsed) continue; // no report for this cycle (empty answer, or 404 for a committee that didn't exist yet)
        name = name ?? parsed.name;
        // Who the PAC gave to: one row per recipient committee, biggest first.
        const { pages, truncated } = await client.getAllPages("/schedules/schedule_b/by_recipient_id/", [
          ["committee_id", committeeId],
          ["cycle", String(cycle)],
          ["sort", "-total"],
        ]);
        const amounts = pages.flatMap(parseRecipientRows);
        perCycle.push({ totals: parsed.totals, giving: await summarize(client, cycle, amounts, truncated) });
      }
      pacs.push({ committeeId, name: name ?? committeeId, cycles: perCycle });
    }

    // ----- 2. Employees' donations -----
    let employees: EmployeeSummary | null = null;
    if (mapping.employerNames.length > 0) {
      const breakdowns: GivingBreakdown[] = [];
      for (const cycle of cycles) {
        const amounts: CommitteeAmount[] = [];
        let truncated = false;
        for (const employer of mapping.employerNames) {
          const result = await client.getAllPages("/schedules/schedule_a/by_employer/", [
            ["employer", employer.toUpperCase()],
            ["cycle", String(cycle)],
            ["sort", "-total"],
          ]);
          truncated ||= result.truncated;
          amounts.push(...result.pages.flatMap((p) => parseEmployerRows(p, mapping.employerNames, mapping.committeeIds)));
        }
        breakdowns.push(await summarize(client, cycle, amounts, truncated));
      }
      employees = { employerNames: mapping.employerNames, cycles: breakdowns };
    }

    return { ok: true, snapshot: { cycles, pacs, employees, fetchedAt: now.toISOString() } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "unknown error" };
  }
}
