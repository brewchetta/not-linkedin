// Tests for the Colorado TRACER reader (src/lib/tracer.ts).
//
// Run them with:  npm test
// These never touch the network or a real TRACER file. The CSV below is hand-written to follow
// the column names on the state's help page, with made-up people, companies and amounts.
// To look at a REAL file, download it in a browser and run:
//   npm run ingest:tracer -- data/tracer/2026_ContributionData.csv --dry-run
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildStateGiving,
  committeeBucket,
  countValues,
  dropSupersededRecords,
  headerKey,
  isIndividual,
  normalizeName,
  parseAmount,
  parseCsv,
  readContributions,
  summarizeForAliases,
  TOP_COUNT,
  yearFromFileName,
  type Contribution,
  type RecipientAmount,
} from "./tracer.ts";

// ---------- CSV ----------

test("parseCsv handles quoted commas, doubled quotes, line breaks inside quotes and CRLF", () => {
  const csv = 'a,b,c\r\n1,"x, y","say ""hi"""\r\n2,"line\nbreak",\r\n';
  assert.deepEqual(parseCsv(csv), [
    ["a", "b", "c"],
    ["1", "x, y", 'say "hi"'],
    ["2", "line\nbreak", ""],
  ]);
});

test("parseCsv tolerates a stray quote inside a quoted field, as in the state's real files", () => {
  assert.deepEqual(parseCsv('"a","12" PIPE","c"\n"d","e","f"\n'), [["a", '12" PIPE', "c"], ["d", "e", "f"]]);
});

test("parseCsv skips a byte-order mark and blank lines, and needs no final line break", () => {
  assert.deepEqual(parseCsv("﻿a,b\n\n1,2"), [["a", "b"], ["1", "2"]]);
  assert.deepEqual(parseCsv(""), []);
});

test("headerKey makes differently spelled headers comparable", () => {
  assert.equal(headerKey("CO_ID"), "COID");
  assert.equal(headerKey(" Co  Id "), "COID");
  assert.equal(headerKey("Contribution Amount"), "CONTRIBUTIONAMOUNT");
  assert.equal(headerKey("ContributionAmount"), "CONTRIBUTIONAMOUNT"); // the real files
});

test("parseAmount reads dollars, commas and accounting negatives, and rejects junk", () => {
  assert.equal(parseAmount("$1,234.50"), 1234.5);
  assert.equal(parseAmount("(50.00)"), -50);
  assert.equal(parseAmount("-20"), -20);
  assert.equal(parseAmount(""), null);
  assert.equal(parseAmount("n/a"), null);
});

// ---------- Reading contributions ----------

const HEADER =
  "CO_ID,CONTRIBUTION AMOUNT,CONTRIBUTION DATE,LAST NAME,FIRST NAME,MI,SUFFIX,CITY,STATE,ZIP,EXPLANATION,RECORD ID," +
  "FILED DATE,CONTRIBUTION TYPE,RECEIPT TYPE,CONTRIBUTOR TYPE,ELECTIONEERING,COMMITTEE TYPE,COMMITTEE NAME,CANDIDATE NAME," +
  "EMPLOYER,OCCUPATION,AMENDED,AMENDMENT,AMENDED RECORD ID,JURISDICTION,OCCUPATION COMMENTS";

// Builds one CSV line in the order above from just the fields a test cares about.
function line(f: {
  co?: string; amount?: string; last?: string; first?: string; id?: string; ctype?: string; committeeType?: string;
  committee?: string; employer?: string; amended?: string; amendment?: string; amendedId?: string;
}): string {
  const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
  return [
    f.co ?? "C1", f.amount ?? "100", "2026-01-05", q(f.last ?? ""), q(f.first ?? ""), "", "", "Denver", "CO", "80202", "",
    f.id ?? "1", "2026-01-10", "Monetary", "Contribution", f.ctype ?? "Individual", "", q(f.committeeType ?? "Candidate Committee"),
    q(f.committee ?? "Friends of Pat"), "", q(f.employer ?? ""), "Engineer", f.amended ?? "N", f.amendment ?? "N",
    f.amendedId ?? "", "STATEWIDE", "",
  ].join(",");
}

test("readContributions reads by header name, even when columns are reordered", () => {
  // Same data, but with the columns in a different order than the state's documents.
  const csv = "EMPLOYER,RECORD ID,CO_ID,CONTRIBUTION AMOUNT,LAST NAME,FIRST NAME,CONTRIBUTOR TYPE,COMMITTEE TYPE,COMMITTEE NAME,AMENDED,AMENDMENT,AMENDED RECORD ID\n" +
    'Acme Inc,7,C9,"1,250.00",Smith,Pat,Individual,Political Committee,Rocky PAC,N,N,\n';
  const r = readContributions(csv);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].amount, 1250);
  assert.equal(r.rows[0].employer, "Acme Inc");
  assert.equal(r.rows[0].committeeId, "C9");
});

test("readContributions names the missing columns instead of guessing", () => {
  const r = readContributions("CO_ID,CONTRIBUTION AMOUNT\nC1,5\n");
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.match(r.error, /missing column/);
  assert.match(r.error, /EMPLOYER/);
  assert.deepEqual(readContributions(""), { ok: false, error: "the file is empty" });
});

test("readContributions counts unreadable amounts as skipped, and drops individuals' names", () => {
  // Distinctive donor names (not words that appear elsewhere in the row, like the committee name).
  const csv = [
    HEADER,
    line({ amount: "oops", last: "Zyxwvuts", first: "Qwertyuiop" }),
    line({ last: "Zyxwvuts", first: "Qwertyuiop", employer: "Acme" }),
  ].join("\n");
  const r = readContributions(csv);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.skipped, 1);
  assert.equal(r.rows.length, 1);
  // Privacy: nothing in the parsed row contains the person's name.
  const json = JSON.stringify(r.rows[0]);
  assert.ok(!json.includes("Zyxwvuts"));
  assert.ok(!json.includes("Qwertyuiop"));
});

test("isIndividual: a type saying individual, or any first name, means a person", () => {
  assert.equal(isIndividual("Individual", ""), true);
  assert.equal(isIndividual("", "Pat"), true);
  assert.equal(isIndividual("Business", ""), false);
  assert.equal(isIndividual("", ""), false);
});

// ---------- Amendments ----------

function contribution(over: Partial<Contribution>): Contribution {
  return {
    recordId: "1", amended: false, amendment: false, amendedRecordId: "", committeeId: "C1", committeeName: "Friends of Pat",
    committeeType: "Candidate Committee", amount: 100, contributorType: "Individual", isIndividual: true, entityName: "",
    employer: "Acme", ...over,
  };
}

test("dropSupersededRecords removes the replaced original and keeps the amendment", () => {
  const rows = [
    contribution({ recordId: "10", amended: true, amount: 100 }), // original, flagged as amended
    contribution({ recordId: "11", amendment: true, amendedRecordId: "10", amount: 150 }), // the correction
    contribution({ recordId: "12", amount: 40 }), // untouched
    contribution({ recordId: "20", amount: 70 }), // original NOT flagged, but named by an amendment
    contribution({ recordId: "21", amendment: true, amendedRecordId: "20", amount: 80 }),
  ];
  assert.deepEqual(dropSupersededRecords(rows).map((r) => r.recordId), ["11", "12", "21"]);
});

// ---------- Names and committee types ----------

test("normalizeName ignores case and punctuation but not real differences", () => {
  assert.equal(normalizeName("Adobe, Inc."), "ADOBE INC");
  assert.equal(normalizeName("  adobe   inc "), "ADOBE INC");
  assert.notEqual(normalizeName("Adobe Landscaping"), normalizeName("Adobe"));
});

test("committeeBucket groups the state's committee types", () => {
  assert.equal(committeeBucket("Candidate Committee"), "candidate");
  assert.equal(committeeBucket("Political Party Committee"), "party");
  assert.equal(committeeBucket("Small Donor Committee"), "small_donor");
  assert.equal(committeeBucket("Issue Committee"), "issue");
  assert.equal(committeeBucket("Political Committee"), "political");
  assert.equal(committeeBucket("Something New"), "other");
});

// ---------- Adding up for a company ----------

test("summarizeForAliases separates employee gifts from the company's own, per recipient", () => {
  const rows = [
    contribution({ amount: 100, employer: "Acme Inc." }), // employee, matches "ACME INC" after cleaning
    contribution({ recordId: "2", amount: 50, employer: "ACME INC" }), // same committee: adds up
    contribution({ recordId: "3", amount: 500, employer: "Acme", committeeId: "C2", committeeName: "Rocky PAC", committeeType: "Political Committee" }), // alias "Acme" too
    contribution({ recordId: "4", amount: 999, employer: "Acme Landscaping" }), // different employer: ignored
    contribution({ recordId: "5", amount: 5000, isIndividual: false, entityName: "Acme, Inc.", employer: "", contributorType: "Business", committeeId: "C3", committeeName: "Yes on 1", committeeType: "Issue Committee" }),
    contribution({ recordId: "6", amount: 25, isIndividual: false, entityName: "Someone Else LLC", employer: "Acme" }), // a business whose "employer" text says Acme is NOT an employee gift
  ];
  const out = summarizeForAliases(rows, ["Acme Inc", "Acme"]);
  assert.deepEqual(
    out.employee.map((r) => [r.id, r.total, r.count, r.bucket]),
    [["C2", 500, 1, "political"], ["C1", 150, 2, "candidate"]], // largest first
  );
  assert.deepEqual(out.company.map((r) => [r.id, r.total, r.bucket]), [["C3", 5000, "issue"]]);
});

test("summarizeForAliases drops recipients whose refunds outweigh their gifts, and handles no aliases", () => {
  const rows = [contribution({ amount: 100 }), contribution({ recordId: "2", amount: -150 })];
  assert.deepEqual(summarizeForAliases(rows, ["Acme"]), { employee: [], company: [] });
  assert.deepEqual(summarizeForAliases(rows, []), { employee: [], company: [] });
});

// ---------- The card's numbers ----------

test("buildStateGiving adds up by committee type and lists the biggest recipients", () => {
  const rec = (id: string, bucket: RecipientAmount["bucket"], total: number, count = 1): RecipientAmount => ({ id, name: `Name ${id}`, bucket, total, count });
  const recipients = [rec("a", "candidate", 100, 2), rec("b", "party", 300), rec("c", "candidate", 50), rec("d", "issue", 0), rec("e", "other", -5)];
  const g = buildStateGiving(2026, "employee", recipients);
  assert.ok(g);
  if (!g) return;
  assert.equal(g.total, 450);
  assert.equal(g.count, 4);
  assert.equal(g.byBucket.candidate, 150);
  assert.equal(g.byBucket.party, 300);
  assert.equal(Object.values(g.byBucket).reduce((a, b) => a + b, 0), g.total); // always adds up
  assert.deepEqual(g.top.map((t) => t.id), ["b", "a", "c"]);
  assert.equal(buildStateGiving(2026, "company", []), null);
});

test("buildStateGiving caps the top list", () => {
  const many: RecipientAmount[] = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, name: `C${i}`, bucket: "other", total: i + 1, count: 1 }));
  assert.equal(buildStateGiving(2026, "employee", many)?.top.length, TOP_COUNT);
});

// ---------- Script helpers ----------

test("yearFromFileName finds the reporting year in a TRACER file name", () => {
  assert.equal(yearFromFileName("2026_ContributionData.csv"), 2026);
  assert.equal(yearFromFileName("data/tracer/2024_ContributionData.csv"), 2024);
  assert.equal(yearFromFileName("contributions.csv"), null);
});

test("countValues counts distinct values, most common first", () => {
  assert.deepEqual(countValues(["a", "b", "a", "a", "b", "c"]), [["a", 3], ["b", 2], ["c", 1]]);
});
