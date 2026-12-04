// Loads a Colorado TRACER "Contributions" file into our database as per-company summaries.
//
// This script NEVER touches the network except to talk to OUR OWN Supabase database. It does
// not download anything from tracer.sos.colorado.gov: the state's terms of use prohibit
// "robots" and "data mining" without its permission, so a PERSON downloads the file in a
// browser and points this script at the saved copy:
//
//   1. Open https://tracer.sos.colorado.gov/PublicSite/DataDownload.aspx in your browser and
//      click the "Contributions" link for a year (e.g. 2026_ContributionData.csv.zip).
//   2. Unzip it into data/tracer/ (that folder is git-ignored: raw files stay on your machine):
//        unzip ~/Downloads/2026_ContributionData.csv.zip -d data/tracer/
//   3. Look before you load (prints what's in the file, writes nothing):
//        npm run ingest:tracer -- data/tracer/2026_ContributionData.csv --dry-run
//   4. Load it for real:
//        npm run ingest:tracer -- data/tracer/2026_ContributionData.csv
//
// Options:
//   --dry-run            print the summary, write nothing
//   --year 2026          the reporting year (default: read from the file name, "2026_...")
//   --as-of 2026-12-04   how current the file is (default: the file's last-modified date).
//                        The download page prints a snapshot time; use that date if you like.
//   --alias "NAME"       check a name without the database (repeatable), e.g. in a dry run
//
// Which companies? Every company that listed employer names on /profile/edit
// (companies.donation_employer_names). Run this again after companies change their names.
// Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (from .env.local) unless you
// pass --dry-run with --alias.
//
// Privacy: only totals per recipient committee are printed or stored. Individual donors' names
// are dropped as each row is read (see src/lib/tracer.ts).
import { readFileSync, statSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import {
  countValues,
  dropSupersededRecords,
  readContributions,
  summarizeForAliases,
  yearFromFileName,
  type GivingKind,
  type RecipientAmount,
} from "../src/lib/tracer.ts";

const STATE = "CO";

// ---------- Command-line arguments ----------
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
// The value after a flag, e.g. `--year 2026`. Repeatable flags use valuesOf.
const valueOf = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const valuesOf = (name: string) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
const FLAGS_WITH_VALUES = new Set(["--year", "--as-of", "--alias"]);
// The file path is the first argument that isn't a flag or a flag's value.
const file = args.find((a, i) => !a.startsWith("--") && !FLAGS_WITH_VALUES.has(args[i - 1] ?? ""));

if (!file) {
  console.error("Usage: npm run ingest:tracer -- <path to a TRACER ContributionData .csv> [--dry-run] [--year N] [--as-of YYYY-MM-DD] [--alias NAME]");
  process.exit(1);
}
const dryRun = flag("--dry-run");
const year = valueOf("--year") ? Number(valueOf("--year")) : yearFromFileName(file);
if (!year || !Number.isInteger(year)) {
  console.error("Couldn't tell the reporting year from the file name. Pass --year 2026.");
  process.exit(1);
}
const asOf = valueOf("--as-of") ?? statSync(file).mtime.toISOString().slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
  console.error("--as-of must look like 2026-12-04.");
  process.exit(1);
}

// ---------- Read and describe the file ----------
const result = readContributions(readFileSync(file, "utf8"));
if (!result.ok) {
  console.error(`Couldn't read ${file}: ${result.error}`);
  process.exit(1);
}
const kept = dropSupersededRecords(result.rows);
console.log(`${file}: ${result.rows.length} rows read (${result.skipped} skipped: unreadable amount).`);
console.log(`Columns: ${result.headers.join(" | ")}`);
console.log(`Replaced by amendments and left out: ${result.rows.length - kept.length}. Counting ${kept.length}.`);
console.log("\nCONTRIBUTOR TYPE values (check that people vs. entities is read correctly):");
for (const [v, n] of countValues(result.rows.map((r) => r.contributorType)).slice(0, 12)) console.log(`  ${String(n).padStart(8)}  ${v || "(blank)"}`);
console.log("\nCOMMITTEE TYPE values (check the buckets in committeeBucket()):");
for (const [v, n] of countValues(result.rows.map((r) => r.committeeType)).slice(0, 12)) console.log(`  ${String(n).padStart(8)}  ${v || "(blank)"}`);

// ---------- Which companies to add up for ----------
type Target = { id: string | null; name: string; aliases: string[] };
let targets: Target[] = [];
const cliAliases = valuesOf("--alias");
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
// The service-role key bypasses Row Level Security, so keep it server/script-side only.
const db = url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null;

if (cliAliases.length > 0) {
  targets = [{ id: null, name: "(from --alias)", aliases: cliAliases }];
} else {
  if (!db) {
    console.error("\nNo database credentials (NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in .env.local). Pass --alias NAME to check a name without the database.");
    process.exit(1);
  }
  const { data, error } = await db.from("companies").select("account_id, name, donation_employer_names");
  if (error) {
    console.error(`\nCouldn't read companies: ${error.message} (is migration 0011 applied?)`);
    process.exit(1);
  }
  targets = (data ?? [])
    .filter((c) => Array.isArray(c.donation_employer_names) && c.donation_employer_names.length > 0)
    .map((c) => ({ id: c.account_id as string, name: c.name as string, aliases: c.donation_employer_names as string[] }));
}
console.log(`\nAdding up for ${targets.length} company name list(s).`);

// ---------- Add up ----------
const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const rowsToWrite: { company_id: string; kind: GivingKind; r: RecipientAmount }[] = [];
for (const t of targets) {
  const sums = summarizeForAliases(kept, t.aliases);
  for (const kind of ["employee", "company"] as const) {
    const list = sums[kind];
    const total = list.reduce((a, r) => a + r.total, 0);
    console.log(`  ${t.name} [${kind}]: ${money(total)} to ${list.length} committee(s)` + (list[0] ? `; biggest: ${list[0].name} (${money(list[0].total)})` : ""));
    if (t.id) for (const r of list) rowsToWrite.push({ company_id: t.id, kind, r });
  }
}

if (dryRun) {
  console.log("\nDry run: nothing was written.");
  process.exit(0);
}
if (!db) {
  console.error("No database credentials, so nothing can be written.");
  process.exit(1);
}

// ---------- Write ----------
// For each company: delete this year's old rows, then insert the new ones, so a re-run (or an
// edit to a company's names) replaces the numbers instead of piling up. (Not one atomic
// transaction: if it stops halfway, just run it again.)
for (const t of targets) {
  if (!t.id) continue;
  const del = await db.from("state_giving_summaries").delete().eq("company_id", t.id).eq("state", STATE).eq("year", year);
  if (del.error) {
    console.error(`Couldn't clear old rows for ${t.name}: ${del.error.message} (is migration 0012 applied?)`);
    process.exit(1);
  }
}
const insertRows = rowsToWrite.map(({ company_id, kind, r }) => ({
  company_id,
  state: STATE,
  year,
  kind,
  recipient_id: r.id,
  recipient_name: r.name,
  recipient_type: r.bucket,
  amount: Math.round(r.total * 100) / 100,
  donation_count: r.count,
}));
for (let i = 0; i < insertRows.length; i += 500) {
  const ins = await db.from("state_giving_summaries").insert(insertRows.slice(i, i + 500));
  if (ins.error) {
    console.error(`Insert failed: ${ins.error.message}`);
    process.exit(1);
  }
}
const log = await db
  .from("state_data_loads")
  .upsert({ state: STATE, year, source_file: file.split(/[\\/]/).pop(), as_of: asOf, row_count: kept.length, loaded_at: new Date().toISOString() }, { onConflict: "state,year" });
if (log.error) {
  console.error(`Saved the numbers but couldn't log the load: ${log.error.message}`);
  process.exit(1);
}
console.log(`\nWrote ${insertRows.length} summary row(s) for ${year} (data as of ${asOf}).`);
