// Tests for the OpenFEC reader (src/lib/fec.ts).
//
// Run them with:  npm test
// None of these touch the network. The sample JSON below copies the SHAPE of real
// OpenFEC answers (field names checked against the live API in December 2026) with
// made-up numbers, and fetchPoliticalSnapshot() is given a fake `fetch`. To check the
// REAL API with your own key, run:  npm run fetch:fec -- C00227546
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildGiving,
  currentCycles,
  emptySplit,
  fetchPoliticalSnapshot,
  mappingKey,
  mergeCommitteeAmounts,
  normalizeCommitteeId,
  applySponsorParties,
  parseCandidateParties,
  parseCommitteeIds,
  parseCommitteeInfo,
  sponsorIdsToLookUp,
  parseEmployerNames,
  parseEmployerRows,
  parsePacTotals,
  parseRecipientRows,
  partyBucket,
  TOP_COUNT,
} from "./fec.ts";

// ---------- What the company types ----------

test("normalizeCommitteeId accepts C + 8 digits in any case and rejects the rest", () => {
  assert.equal(normalizeCommitteeId(" c00227546 "), "C00227546");
  assert.equal(normalizeCommitteeId("C0022754"), null); // too short
  assert.equal(normalizeCommitteeId("C002275466"), null); // too long
  assert.equal(normalizeCommitteeId("00227546"), null); // missing the C
  assert.equal(normalizeCommitteeId("C00227546/../x"), null); // can't change the URL path
});

test("parseCommitteeIds splits on commas/spaces, drops duplicates and reports bad ids", () => {
  assert.deepEqual(parseCommitteeIds("C00227546, c00960070  C00227546"), { ok: true, values: ["C00227546", "C00960070"] });
  assert.deepEqual(parseCommitteeIds("   "), { ok: true, values: [] }); // blank = none
  const bad = parseCommitteeIds("C00227546, nvidia");
  assert.equal(bad.ok, false);
  const tooMany = parseCommitteeIds("C00000001 C00000002 C00000003 C00000004 C00000005 C00000006");
  assert.equal(tooMany.ok, false);
});

test("parseEmployerNames takes one name per line and keeps commas inside names", () => {
  const r = parseEmployerNames("Google, Inc.\r\n  GOOGLE   LLC \n\ngoogle, inc.\n");
  assert.deepEqual(r, { ok: true, values: ["Google, Inc.", "GOOGLE LLC"] }); // tidied, case-insensitive dedupe
  assert.equal(parseEmployerNames("A").ok, false); // 1 character: too short
  assert.equal(parseEmployerNames("x".repeat(81)).ok, false); // too long
  assert.equal(parseEmployerNames("bad|name").ok, false); // | is reserved
  assert.equal(parseEmployerNames("a1\na2\na3\na4\na5\na6").ok, false); // more than 5
});

test("mappingKey ignores order and case but notices real changes", () => {
  const a = mappingKey({ committeeIds: ["C00000002", "C00000001"], employerNames: ["Acme", "Acme Corp"] });
  const b = mappingKey({ committeeIds: ["C00000001", "C00000002"], employerNames: ["ACME CORP", "acme"] });
  assert.equal(a, b);
  assert.notEqual(a, mappingKey({ committeeIds: ["C00000001"], employerNames: ["Acme", "Acme Corp"] }));
});

// ---------- Cycles and parties ----------

test("currentCycles returns the current two-year cycle first, newest to oldest", () => {
  assert.deepEqual(currentCycles(new Date("2026-12-04T00:00:00Z")), [2026, 2024]); // even year = this year
  assert.deepEqual(currentCycles(new Date("2027-03-01T00:00:00Z")), [2028, 2026]); // odd year = next even year
  assert.deepEqual(currentCycles(new Date("2026-01-01T00:00:00Z"), 3), [2026, 2024, 2022]);
});

test("partyBucket maps FEC codes to four buckets and treats ActBlue/WinRed as their side", () => {
  assert.equal(partyBucket("DEM", "C00042366"), "democratic");
  assert.equal(partyBucket("rep", "C00027466"), "republican");
  assert.equal(partyBucket("LIB", "C00000001"), "other");
  assert.equal(partyBucket("IND", "C00000001"), "other");
  assert.equal(partyBucket(null, "C00000001"), "unclassified");
  assert.equal(partyBucket("NNE", "C00000001"), "unclassified");
  // The FEC has no party for these platforms, but each serves one side.
  assert.equal(partyBucket(null, "C00401224"), "democratic");
  assert.equal(partyBucket(null, "C00694323"), "republican");
});

// ---------- Parsing API answers ----------

test("parsePacTotals reads the fields we use, and returns null when there is no report", () => {
  const json = {
    pagination: { count: 1, pages: 1 },
    results: [
      {
        committee_name: "ACME PAC",
        receipts: 2061316.8,
        disbursements: 2072360.72,
        fed_candidate_committee_contributions: 1665500,
        coverage_end_date: "2024-12-31T00:00:00",
        some_other_field: "ignored",
      },
    ],
  };
  assert.deepEqual(parsePacTotals(json, 2024), {
    name: "ACME PAC",
    totals: { cycle: 2024, receipts: 2061316.8, disbursements: 2072360.72, toCandidates: 1665500, coverageEnd: "2024-12-31" },
  });
  assert.equal(parsePacTotals({ results: [] }, 2024), null);
  assert.equal(parsePacTotals("not an object", 2024), null); // never throws on junk
});

test("parseRecipientRows keeps rows with a recipient id and defaults odd values", () => {
  const rows = parseRecipientRows({
    results: [
      { recipient_id: "C00027466", recipient_name: "NRSC", total: 30000, count: 2 },
      { recipient_id: null, recipient_name: "A vendor", total: 5 }, // no committee: skipped
      { recipient_id: "C00042366", recipient_name: "DSCC", total: "lots" }, // bad number: 0
    ],
  });
  assert.deepEqual(rows, [
    { id: "C00027466", name: "NRSC", total: 30000, count: 2 },
    { id: "C00042366", name: "DSCC", total: 0, count: 0 },
  ]);
});

test("parseEmployerRows keeps only exact employer spellings and skips the company's own PAC", () => {
  const json = {
    results: [
      { committee_id: "C00744946", employer: "MICROSOFT", total: 2864000.81, count: 3414 },
      { committee_id: "C00401224", employer: "microsoft ", total: 100, count: 1 }, // case/space differences are fine
      { committee_id: "C00703975", employer: "MICROSOFT RESEARCH", total: 999, count: 9 }, // partial match: dropped
      { committee_id: "C00227546", employer: "MICROSOFT", total: 1194355.72, count: 29834 }, // the company's own PAC: dropped
    ],
  };
  const rows = parseEmployerRows(json, ["Microsoft"], ["C00227546"]);
  assert.deepEqual(
    rows.map((r) => r.id),
    ["C00744946", "C00401224"],
  );
});

test("parseCommitteeInfo maps ids to name and party", () => {
  const map = parseCommitteeInfo({
    results: [
      { committee_id: "C00042366", name: "DSCC", party: "DEM" },
      { committee_id: "C00401224", name: "ACTBLUE", party: null },
      { name: "no id" },
    ],
  });
  assert.equal(map.size, 2);
  assert.deepEqual(map.get("C00042366"), { name: "DSCC", party: "DEM", sponsorIds: [] });
  assert.deepEqual(map.get("C00401224"), { name: "ACTBLUE", party: null, sponsorIds: [] });
});

// ---------- Leadership PACs: borrowing the sponsor's party ----------

test("committee info keeps sponsor ids, and only party-less committees need a sponsor lookup", () => {
  const info = parseCommitteeInfo({
    results: [
      { committee_id: "CL1", name: "LEADERSHIP PAC", party: null, sponsor_candidate_ids: ["S1"] },
      { committee_id: "CL2", name: "HAS PARTY", party: "REP", sponsor_candidate_ids: ["S2"] }, // already has one
      { committee_id: "CL3", name: "TRADE PAC", party: null, sponsor_candidate_ids: null },
    ],
  });
  assert.deepEqual(info.get("CL1")?.sponsorIds, ["S1"]);
  assert.deepEqual(info.get("CL3")?.sponsorIds, []);
  assert.deepEqual(sponsorIdsToLookUp(info), ["S1"]);
});

test("applySponsorParties gives leadership PACs their sponsor's party only when sponsors agree", () => {
  const info = new Map([
    ["CL1", { name: "ONE DEM", party: null, sponsorIds: ["S1"] }],
    ["CL2", { name: "SPLIT", party: null, sponsorIds: ["S1", "S2"] }], // a Democrat and a Republican
    ["CL3", { name: "NO SPONSOR FOUND", party: null, sponsorIds: ["S9"] }],
    ["CL4", { name: "OWN PARTY", party: "REP", sponsorIds: ["S1"] }], // keeps its own party
  ]);
  const parties = parseCandidateParties({
    results: [
      { candidate_id: "S1", party: "DEM" },
      { candidate_id: "S2", party: "REP" },
    ],
  });
  const out = applySponsorParties(info, parties);
  assert.equal(out.get("CL1")?.party, "DEM");
  assert.equal(out.get("CL2")?.party, null);
  assert.equal(out.get("CL3")?.party, null);
  assert.equal(out.get("CL4")?.party, "REP");
  assert.equal(info.get("CL1")?.party, null); // the input map is untouched
});

// ---------- Building a breakdown ----------

test("mergeCommitteeAmounts adds up repeated committees and sorts biggest first", () => {
  const merged = mergeCommitteeAmounts([
    { id: "A", name: null, total: 10, count: 1 },
    { id: "B", name: "Bee", total: 50, count: 2 },
    { id: "A", name: "Ay", total: 100, count: 3 },
  ]);
  assert.deepEqual(merged, [
    { id: "A", name: "Ay", total: 110, count: 4 },
    { id: "B", name: "Bee", total: 50, count: 2 },
  ]);
});

test("buildGiving splits dollars by party, drops refunds, lists the top recipients", () => {
  const info = new Map([
    ["C1", { name: "DEM COMMITTEE", party: "DEM", sponsorIds: [] }],
    ["C2", { name: "GOP COMMITTEE", party: "REP", sponsorIds: [] }],
    ["C3", { name: "LIBERTARIANS", party: "LIB", sponsorIds: [] }],
  ]);
  const amounts = [
    { id: "C1", name: null, total: 600, count: 6 },
    { id: "C2", name: null, total: 300, count: 3 },
    { id: "C3", name: null, total: 50, count: 1 },
    { id: "C4", name: "Mystery PAC", total: 50, count: 1 }, // not in `info`: unclassified
    { id: "C5", name: "Refunded", total: -20, count: 1 }, // negative: left out entirely
  ];
  const g = buildGiving(2024, amounts, info, false);
  assert.equal(g.total, 1000);
  assert.equal(g.count, 11);
  assert.deepEqual(g.partySplit, { democratic: 600, republican: 300, other: 50, unclassified: 50 });
  // The split always adds up to the total.
  assert.equal(Object.values(g.partySplit).reduce((a, b) => a + b, 0), g.total);
  assert.deepEqual(
    g.top.map((t) => [t.name, t.party]),
    [
      ["DEM COMMITTEE", "democratic"],
      ["GOP COMMITTEE", "republican"],
      ["LIBERTARIANS", "other"],
      ["Mystery PAC", "unclassified"],
    ],
  );
  assert.equal(g.truncated, false);
});

test("buildGiving caps the top list and handles no data", () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ id: `C${i}`, name: null, total: i + 1, count: 1 }));
  assert.equal(buildGiving(2024, many, new Map(), true).top.length, TOP_COUNT);
  assert.equal(buildGiving(2024, many, new Map(), true).truncated, true);
  const none = buildGiving(2024, [], new Map(), false);
  assert.equal(none.total, 0);
  assert.deepEqual(none.partySplit, emptySplit());
});

// ---------- The whole fetch, with a fake `fetch` ----------

// A fake fetch that answers by URL path and records every request it is asked for.
function fakeFetch(handlers: Record<string, (url: URL) => unknown>, calls: URL[] = []): typeof fetch {
  return (async (input: URL | string) => {
    const url = new URL(String(input));
    calls.push(url);
    const handler = Object.entries(handlers).find(([path]) => url.pathname.endsWith(path))?.[1];
    if (!handler) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(handler(url)), { status: 200 });
  }) as typeof fetch;
}

const NOW = new Date("2026-12-04T00:00:00Z"); // cycles 2026 and 2024

test("fetchPoliticalSnapshot gathers PAC totals, recipients and employee donations", async () => {
  const calls: URL[] = [];
  const fetchImpl = fakeFetch(
    {
      "/committee/C00000001/totals/": (u) =>
        u.searchParams.get("cycle") === "2026"
          ? { results: [] } // no report for the newest cycle
          : { results: [{ committee_name: "ACME PAC", receipts: 1000, disbursements: 900, fed_candidate_committee_contributions: 800, coverage_end_date: "2024-12-31T00:00:00" }] },
      "/schedules/schedule_b/by_recipient_id/": () => ({
        pagination: { count: 2, pages: 1 },
        results: [
          { recipient_id: "C00042366", recipient_name: "DSCC", total: 600, count: 2 },
          { recipient_id: "C00027466", recipient_name: "NRSC", total: 200, count: 1 },
        ],
      }),
      "/schedules/schedule_a/by_employer/": () => ({
        pagination: { count: 3, pages: 1 },
        results: [
          { committee_id: "C00401224", employer: "ACME", total: 500, count: 50 }, // ActBlue
          { committee_id: "C00000001", employer: "ACME", total: 999, count: 9 }, // the PAC itself: excluded
          { committee_id: "C00027466", employer: "ACME ROCKETS", total: 7, count: 1 }, // not a listed spelling
        ],
      }),
      "/committees/": () => ({
        results: [
          { committee_id: "C00042366", name: "DSCC", party: "DEM" },
          { committee_id: "C00027466", name: "NRSC", party: "REP" },
          { committee_id: "C00401224", name: "ACTBLUE", party: null },
        ],
      }),
    },
    calls,
  );

  const result = await fetchPoliticalSnapshot({ committeeIds: ["C00000001"], employerNames: ["Acme"] }, "KEY", { now: NOW, fetchImpl });
  assert.ok(result.ok);
  if (!result.ok) return;
  const { snapshot } = result;
  assert.deepEqual(snapshot.cycles, [2026, 2024]);

  // PAC: only 2024 had a report.
  assert.equal(snapshot.pacs.length, 1);
  assert.equal(snapshot.pacs[0].name, "ACME PAC");
  assert.equal(snapshot.pacs[0].cycles.length, 1);
  assert.equal(snapshot.pacs[0].cycles[0].totals.receipts, 1000);
  assert.deepEqual(snapshot.pacs[0].cycles[0].giving.partySplit, { democratic: 600, republican: 200, other: 0, unclassified: 0 });

  // Employees: ActBlue counts as Democratic, the PAC's own row and the wrong spelling are out.
  assert.ok(snapshot.employees);
  assert.equal(snapshot.employees.cycles.length, 2);
  assert.equal(snapshot.employees.cycles[0].total, 500);
  assert.equal(snapshot.employees.cycles[0].partySplit.democratic, 500);

  // The key travels in a header, never in the URL.
  assert.ok(calls.every((u) => !u.search.includes("KEY") && !u.search.includes("api_key")));
});

test("a PAC that didn't exist in an older cycle (FEC answers 404 for its totals) is not a failure", async () => {
  // Regression test: NVIDIA's PAC registered in 2026, and asking the FEC for its 2024
  // totals returns HTTP 404. That used to fail the whole fetch.
  const fetchImpl = (async (input: URL | string) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/totals/")) {
      return url.searchParams.get("cycle") === "2026"
        ? new Response(JSON.stringify({ results: [{ committee_name: "NEW PAC", receipts: 10, disbursements: 5, fed_candidate_committee_contributions: 0 }] }), { status: 200 })
        : new Response(JSON.stringify({ message: "The requested URL was not found" }), { status: 404 });
    }
    // No recipients yet, and no committee lookup needed.
    return new Response(JSON.stringify({ pagination: { count: 0, pages: 0 }, results: [] }), { status: 200 });
  }) as typeof fetch;

  const result = await fetchPoliticalSnapshot({ committeeIds: ["C00960070"], employerNames: [] }, "KEY", { now: NOW, fetchImpl });
  assert.ok(result.ok);
  if (!result.ok) return;
  assert.equal(result.snapshot.pacs[0].name, "NEW PAC");
  assert.deepEqual(
    result.snapshot.pacs[0].cycles.map((c) => c.totals.cycle),
    [2026], // only the cycle that has a report
  );
});

test("a 404 on any other request is still a failure", async () => {
  const notFound = (async () => new Response("nope", { status: 404 })) as typeof fetch;
  // employer-only mapping: the first request is by_employer, where 404 is NOT expected
  const r = await fetchPoliticalSnapshot({ committeeIds: [], employerNames: ["Acme"] }, "KEY", { now: NOW, fetchImpl: notFound });
  assert.deepEqual(r, { ok: false, error: "the FEC responded 404" });
});

test("fetchPoliticalSnapshot reports failures as a short error instead of throwing", async () => {
  const rateLimited = (async () => new Response("slow down", { status: 429 })) as typeof fetch;
  const r1 = await fetchPoliticalSnapshot({ committeeIds: ["C00000001"], employerNames: [] }, "KEY", { now: NOW, fetchImpl: rateLimited });
  assert.deepEqual(r1, { ok: false, error: "the FEC rate limit was reached" });

  const offline = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  const r2 = await fetchPoliticalSnapshot({ committeeIds: [], employerNames: ["Acme"] }, "KEY", { now: NOW, fetchImpl: offline });
  assert.deepEqual(r2, { ok: false, error: "could not reach the FEC" });

  const r3 = await fetchPoliticalSnapshot({ committeeIds: ["C00000001"], employerNames: [] }, "", { now: NOW });
  assert.deepEqual(r3, { ok: false, error: "no FEC API key is configured" });
});
