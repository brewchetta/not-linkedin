// A company's state-level giving (so far Colorado only), read from our own database.
//
// Unlike src/lib/political-snapshot.ts (which asks the FEC's API, at most weekly), there is no
// outside service to call here: the numbers were added up earlier by `npm run ingest:tracer`
// (scripts/ingest-tracer.ts, from a Colorado file a person downloaded) and saved in
// `state_giving_summaries` (migration 0012). So this is just a fast database read: no rate
// limit, no "claim" function, no waiting.
//
// Those tables have no user grants (only the service role can read them), so we use the admin
// client. That is safe here: this runs on the server, and `companyId` comes from the page's own
// database lookup, not from the visitor.
import "server-only"; // uses the service-role key: never allow in browser code
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { buildStateGiving, type CommitteeBucket, type GivingKind, type RecipientAmount, type StateGivingBreakdown } from "@/lib/tracer";

// One reporting year's numbers. Either part is null when there is nothing for it.
export type StateGivingYear = {
  year: number;
  employee: StateGivingBreakdown | null; // people who list the company as employer
  company: StateGivingBreakdown | null; // the company itself as the contributor
};

export type CompanyStateGiving = {
  state: "CO";
  years: StateGivingYear[]; // newest first
  asOf: string | null; // "YYYY-MM-DD": how current the newest file was
};

// How many reporting years we show (the latest ones that have any data).
const YEARS_SHOWN = 2;

const BUCKETS = new Set<CommitteeBucket>(["candidate", "party", "political", "small_donor", "issue", "other"]);

async function loadCompanyStateGiving(companyId: string): Promise<CompanyStateGiving | null> {
  const admin = createAdminClient();
  if (!admin) return null;

  const { data: rows, error } = await admin
    .from("state_giving_summaries")
    .select("year, kind, recipient_id, recipient_name, recipient_type, amount, donation_count")
    .eq("company_id", companyId)
    .eq("state", "CO");
  // An error almost always means migration 0012 isn't applied yet: just show nothing.
  if (error || !rows || rows.length === 0) return null;

  // Group the flat rows by year and by kind of giver.
  const byYear = new Map<number, Record<GivingKind, RecipientAmount[]>>();
  for (const r of rows) {
    const year = Number(r.year);
    const kind: GivingKind = r.kind === "company" ? "company" : "employee";
    const bucket = BUCKETS.has(r.recipient_type as CommitteeBucket) ? (r.recipient_type as CommitteeBucket) : "other";
    const group = byYear.get(year) ?? { employee: [], company: [] };
    group[kind].push({
      id: r.recipient_id as string,
      name: r.recipient_name as string,
      bucket,
      total: Number(r.amount), // numeric columns can arrive as strings; make sure it's a number
      count: Number(r.donation_count),
    });
    byYear.set(year, group);
  }

  const years = [...byYear.keys()]
    .sort((a, b) => b - a)
    .slice(0, YEARS_SHOWN)
    .map((year) => ({
      year,
      employee: buildStateGiving(year, "employee", byYear.get(year)!.employee),
      company: buildStateGiving(year, "company", byYear.get(year)!.company),
    }))
    .filter((y) => y.employee || y.company);
  if (years.length === 0) return null;

  // How current is the data? The load log for the newest year we show. If the log table has a
  // problem we still show the numbers, just without the date.
  const { data: load } = await admin
    .from("state_data_loads")
    .select("as_of")
    .eq("state", "CO")
    .eq("year", years[0].year)
    .maybeSingle();

  return { state: "CO", years, asOf: (load?.as_of as string | null) ?? null };
}

// React's cache() shares the result within one page request.
export const getCompanyStateGiving = cache(loadCompanyStateGiving);
