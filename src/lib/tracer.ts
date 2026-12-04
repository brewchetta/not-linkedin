// Reads a Colorado TRACER "Contributions" bulk file and turns it into small summaries of
// what a company's employees, and the company itself, gave to Colorado committees.
//
// Background for learners
// -----------------------
// TRACER is the Colorado Secretary of State's campaign-finance website
// (https://tracer.sos.colorado.gov). It has NO API. What it publishes is one downloadable
// file per year and per kind of record ("2026_ContributionData.csv.zip"): a plain CSV
// spreadsheet with one row per donation.
//
// Where this differs from the federal data in src/lib/fec.ts:
//   * We never download anything from the state's site in code. The state's terms of use
//     prohibit "robots" and "data mining" without its permission, so a person downloads the
//     file in a browser and our script (scripts/ingest-tracer.ts) reads the local copy. This
//     file therefore contains NO network code at all, just parsing and adding up.
//   * Colorado has no API-side search, so we load the whole file once and add up only what we
//     need: donations by people who list a company as their employer, and donations where the
//     company itself is the contributor (Colorado lets corporations give to political and
//     issue committees, but not to candidate committees).
//   * The file has no party column, so there is no Democratic/Republican split. We group
//     recipients by the TYPE of committee instead (candidate, party, ...).
//
// Privacy / legal: we only ever keep AGGREGATES (totals per recipient committee). Individual
// donors' names are dropped the moment a row is read (see `isIndividual` below) and are never
// stored or shown. This mirrors the federal rule noted in src/lib/fec.ts.
//
// This file deliberately does NOT import "server-only" or use "@/..." paths, so Node can run
// it directly in tests (src/lib/tracer.test.ts) and in the ingest script, the same as
// src/lib/cnbc.ts and src/lib/fec.ts.

// ---------- Reading CSV ----------

// Splits CSV text into rows of fields. CSV looks simple but has three traps this handles:
//   1. A field wrapped in "double quotes" may contain commas ("Smith, Jones & Co") or even
//      line breaks.
//   2. Inside quotes, two quote marks in a row ("") mean one literal quote mark.
//   3. Lines may end with \n (Linux/Mac) or \r\n (Windows).
// A byte-order mark (an invisible marker some Windows programs put at the start of a file)
// is skipped. This is the standard format described in RFC 4180.
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'; // "" inside quotes = one quote mark
          i++;
        } else if (i + 1 >= text.length || text[i + 1] === "," || text[i + 1] === "\n" || text[i + 1] === "\r") {
          inQuotes = false; // the closing quote: only ever followed by a comma or the end of the line
        } else {
          // A lone quote in the MIDDLE of a quoted field (e.g. 12" PIPE) that the state's export
          // forgot to double. Real files have a few hundred of these; treating it as ordinary
          // text keeps the rest of the row (and every row after it) in the right columns.
          field += c;
        }
      } else {
        field += c; // commas and line breaks are ordinary text inside quotes
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++; // treat \r\n as one line break
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  // The last line may have no line break after it.
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // A completely blank line parses as [""]; drop those.
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ""));
}

// Makes header names comparable: "CO_ID", "co id", " Co  Id " and "CoId" all become "COID".
// The state's own documents spell the columns differently from each other AND from the real
// files (the help page says "CONTRIBUTION AMOUNT", the downloaded file says
// "ContributionAmount"), so we ignore case, spaces and underscores and always find columns
// BY NAME, never by position.
export function headerKey(header: string): string {
  return header.toUpperCase().replace(/[^A-Z0-9]+/g, "");
}

// ---------- Reading contributions ----------

// One donation, reduced to the fields we use. Note what is NOT here: no donor name, no
// address. For individuals we keep nothing but their employer text (see isIndividual).
export type Contribution = {
  recordId: string; // the state's id for this record
  amended: boolean; // AMENDED = Y: this record was later replaced by an amendment
  amendment: boolean; // AMENDMENT = Y: this record replaces an earlier one
  amendedRecordId: string; // for an amendment: the RECORD ID it replaces ("" otherwise)
  committeeId: string; // CO_ID: the RECIPIENT committee
  committeeName: string;
  committeeType: string;
  amount: number; // dollars (negative = refund)
  contributorType: string; // the state's category for the giver ("Individual", ...); a label, not a name
  isIndividual: boolean;
  entityName: string; // the contributor's name when it is NOT an individual (a company, union, ...); "" for people
  employer: string; // as the donor typed it; only meaningful for individuals
};

// The columns we need. If the file is missing any of them we refuse to guess.
const REQUIRED_COLUMNS = [
  "CO ID",
  "CONTRIBUTION AMOUNT",
  "LAST NAME",
  "FIRST NAME",
  "RECORD ID",
  "CONTRIBUTOR TYPE",
  "COMMITTEE TYPE",
  "COMMITTEE NAME",
  "EMPLOYER",
  "AMENDED",
  "AMENDMENT",
  "AMENDED RECORD ID",
] as const;

export type ReadResult =
  | { ok: true; rows: Contribution[]; headers: string[]; skipped: number }
  | { ok: false; error: string };

// Is this contributor a person (as opposed to a company, union, committee, ...)? The state's
// file key says the last-name column holds "full name of an entity" for non-individuals and
// that only people have a first name. So: a contributor type that says "individual", or any
// first name at all, means a person. (The exact list of contributor types is undocumented;
// `npm run ingest:tracer -- <file> --dry-run` prints the real ones so this can be checked.)
export function isIndividual(contributorType: string, firstName: string): boolean {
  if (/individual|person/i.test(contributorType)) return true;
  return firstName.trim() !== "";
}

// "$1,234.50" -> 1234.5. Returns null for anything that isn't a number.
export function parseAmount(raw: string): number | null {
  const cleaned = raw.replace(/[$,\s]/g, "");
  // Accounting-style negatives: (50.00) means -50.
  const negative = /^\(.*\)$/.test(cleaned);
  const n = Number(negative ? cleaned.slice(1, -1) : cleaned);
  if (cleaned === "" || !Number.isFinite(n)) return null;
  return negative ? -n : n;
}

// Reads the text of a contributions CSV. Never throws: problems become { ok: false, error }.
// Rows whose amount can't be read are counted in `skipped` rather than failing the whole file.
export function readContributions(csvText: string): ReadResult {
  const table = parseCsv(csvText);
  if (table.length === 0) return { ok: false, error: "the file is empty" };

  const headers = table[0].map(headerKey);
  const index = new Map<string, number>();
  headers.forEach((h, i) => {
    if (!index.has(h)) index.set(h, i);
  });
  const missing = REQUIRED_COLUMNS.filter((c) => !index.has(headerKey(c)));
  if (missing.length > 0) {
    return { ok: false, error: `missing column(s): ${missing.join(", ")}. Found: ${headers.join(", ")}` };
  }

  // A tiny helper to read one named cell of one row.
  const cell = (row: string[], column: string): string => (row[index.get(headerKey(column))!] ?? "").trim();
  const yes = (v: string) => v.toUpperCase().startsWith("Y");

  const rows: Contribution[] = [];
  let skipped = 0;
  for (let r = 1; r < table.length; r++) {
    const row = table[r];
    const amount = parseAmount(cell(row, "CONTRIBUTION AMOUNT"));
    if (amount === null) {
      skipped++;
      continue;
    }
    const individual = isIndividual(cell(row, "CONTRIBUTOR TYPE"), cell(row, "FIRST NAME"));
    rows.push({
      recordId: cell(row, "RECORD ID"),
      amended: yes(cell(row, "AMENDED")),
      amendment: yes(cell(row, "AMENDMENT")),
      amendedRecordId: cell(row, "AMENDED RECORD ID"),
      committeeId: cell(row, "CO ID"),
      committeeName: cell(row, "COMMITTEE NAME"),
      committeeType: cell(row, "COMMITTEE TYPE"),
      amount,
      contributorType: cell(row, "CONTRIBUTOR TYPE"),
      isIndividual: individual,
      // Individuals' names are dropped here, on purpose: nothing downstream can leak them.
      entityName: individual ? "" : cell(row, "LAST NAME"),
      employer: cell(row, "EMPLOYER"),
    });
  }
  return { ok: true, rows, headers, skipped };
}

// When a filer corrects a donation, the file holds BOTH the old record (AMENDED = Y) and the
// new one (AMENDMENT = Y, pointing at the old record's id). Counting both would double the
// money, so we drop every record that has been replaced: either flagged AMENDED, or named by
// another record's AMENDED RECORD ID. (We believe this is the right reading of the state's
// flags; the dry run on a real file is where to confirm it.)
export function dropSupersededRecords(rows: Contribution[]): Contribution[] {
  const replaced = new Set<string>();
  for (const r of rows) if (r.amendment && r.amendedRecordId) replaced.add(r.amendedRecordId);
  return rows.filter((r) => !r.amended && !(r.recordId && replaced.has(r.recordId)));
}

// ---------- Matching names ----------

// Makes two spellings of a name comparable: upper-case, punctuation turned into spaces, spaces
// collapsed. "Adobe, Inc." and "ADOBE INC" both become "ADOBE INC". (Both the company's
// listed names and the file's text go through this, so punctuation never causes a miss.)
export function normalizeName(name: string): string {
  return name
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
}

// ---------- Committee types ----------

// Colorado has several kinds of committee. We group the state's free-text COMMITTEE TYPE into
// a few buckets for the chart. (Anything we don't recognise lands in "other"; the dry run
// lists the real values so this can be tuned.)
export type CommitteeBucket = "candidate" | "party" | "political" | "small_donor" | "issue" | "other";

export const BUCKET_LABELS: Record<CommitteeBucket, string> = {
  candidate: "Candidate committees",
  party: "Political parties",
  political: "Political committees",
  small_donor: "Small donor committees",
  issue: "Issue committees",
  other: "Other",
};

export function committeeBucket(committeeType: string): CommitteeBucket {
  const t = committeeType.toLowerCase();
  // Order matters: "small donor committee" must be tested before the generic "committee" words.
  if (t.includes("small donor")) return "small_donor";
  if (t.includes("candidate")) return "candidate";
  if (t.includes("party")) return "party";
  if (t.includes("issue")) return "issue";
  if (t.includes("political") || t.includes("pac") || t.includes("independent")) return "political";
  return "other";
}

// ---------- Adding up ----------

// How much one recipient committee received, from one kind of giver, in one year.
export type RecipientAmount = {
  id: string;
  name: string;
  bucket: CommitteeBucket;
  total: number;
  count: number;
};

// "employee" = people who listed the company as their employer.
// "company"  = the company itself was the contributor.
export type GivingKind = "employee" | "company";

// Adds up, for one company, what its employees gave and what the company itself gave, per
// recipient committee. `aliases` are the spellings the company listed on /profile/edit; they
// are matched exactly after normalizeName() (so "Adobe Inc." matches "ADOBE INC", but
// "Adobe Landscaping" does not match "ADOBE"). Recipients with a net total of zero or less
// (refunds outweighing gifts) are left out. Largest first.
export function summarizeForAliases(rows: Contribution[], aliases: string[]): Record<GivingKind, RecipientAmount[]> {
  const wanted = new Set(aliases.map(normalizeName).filter(Boolean));
  const byKind: Record<GivingKind, Map<string, RecipientAmount>> = { employee: new Map(), company: new Map() };

  for (const r of rows) {
    // People count via their employer; non-people count via their own name. A row is never both.
    const kind: GivingKind | null = r.isIndividual
      ? wanted.has(normalizeName(r.employer))
        ? "employee"
        : null
      : wanted.has(normalizeName(r.entityName))
        ? "company"
        : null;
    if (!kind || !r.committeeId) continue;

    const map = byKind[kind];
    const existing = map.get(r.committeeId);
    if (existing) {
      existing.total += r.amount;
      existing.count += 1;
    } else {
      map.set(r.committeeId, {
        id: r.committeeId,
        name: r.committeeName || r.committeeId,
        bucket: committeeBucket(r.committeeType),
        total: r.amount,
        count: 1,
      });
    }
  }

  const finish = (map: Map<string, RecipientAmount>) =>
    [...map.values()].filter((x) => x.total > 0).sort((a, b) => b.total - a.total);
  return { employee: finish(byKind.employee), company: finish(byKind.company) };
}

// ---------- What the profile card shows ----------

export const TOP_COUNT = 5; // recipients listed under each total

export type StateGivingBreakdown = {
  year: number;
  kind: GivingKind;
  total: number;
  count: number;
  byBucket: Record<CommitteeBucket, number>; // dollars per committee type; adds up to `total`
  top: RecipientAmount[]; // biggest recipients, largest first
};

// Turns one year's per-recipient amounts into the numbers the card shows. Pure, so it is
// tested without a database. Returns null when there is nothing to show.
export function buildStateGiving(year: number, kind: GivingKind, recipients: RecipientAmount[]): StateGivingBreakdown | null {
  const positive = recipients.filter((r) => r.total > 0).sort((a, b) => b.total - a.total);
  if (positive.length === 0) return null;
  const byBucket: Record<CommitteeBucket, number> = {
    candidate: 0,
    party: 0,
    political: 0,
    small_donor: 0,
    issue: 0,
    other: 0,
  };
  let total = 0;
  let count = 0;
  for (const r of positive) {
    byBucket[r.bucket] += r.total;
    total += r.total;
    count += r.count;
  }
  return { year, kind, total, count, byBucket, top: positive.slice(0, TOP_COUNT) };
}

// ---------- Helpers for the ingest script ----------

// The reporting year from a TRACER file name: "2026_ContributionData.csv" -> 2026.
export function yearFromFileName(fileName: string): number | null {
  const m = /(?:^|[\\/])(\d{4})_[^\\/]*$/.exec(fileName);
  return m ? Number(m[1]) : null;
}

// How often each distinct value of a text column appears, biggest first. The dry run uses it
// to show the real CONTRIBUTOR TYPE and COMMITTEE TYPE values, which the state doesn't document.
export function countValues(values: string[]): [value: string, count: number][] {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}
