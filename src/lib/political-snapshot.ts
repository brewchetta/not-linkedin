// A company's political-money summary (PAC totals + employee donations), with a
// one-week cache.
//
// src/lib/fec.ts knows HOW to ask the FEC. This file decides WHEN: at most once a week
// per company (FEC filings arrive monthly or quarterly, so fresher than that adds
// nothing). Everything in between is served from `company_political_snapshots`
// (migration 0011).
//
// The flow on every call is the same as src/lib/stock-snapshot.ts (read that first):
//   1. Ask the database "may I fetch for this company now?" (claim_political_fetch).
//      It says yes to only ONE caller per week, even if two page views happen at the
//      same instant, because the check-and-update is a single atomic statement.
//   2. If yes: fetch from the FEC and save the result (or the error) in the row.
//   3. Either way: return what's in the row.
//
// One difference from the CNBC cache: with no FEC API key we do NOT fall back to calling
// the API anyway. The shared demo key allows only a few dozen requests an hour, which is
// nowhere near enough, so the card just says the feature isn't configured.
import "server-only"; // uses the service-role key and the FEC key: never allow in browser code
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchPoliticalSnapshot, hasMapping, mappingKey, type PoliticalMapping, type PoliticalSnapshot } from "@/lib/fec";

// What the card gets back.
export type CompanyPoliticalData = {
  // The summary, or null when nothing usable exists yet (first fetch still running or
  // failed, or the company changed its mapping and the new data isn't in yet).
  snapshot: PoliticalSnapshot | null;
  fetchedAt: string | null; // when we last tried the FEC
  // Why the most recent attempt failed (old data is kept when that happens), or why the
  // feature can't run at all.
  error: string | null;
  // True when `snapshot` was fetched for an older version of the company's mapping.
  // We don't show it (it could be about the wrong committees); a refresh is coming.
  outdated: boolean;
};

async function loadCompanyPoliticalData(companyId: string, mapping: PoliticalMapping): Promise<CompanyPoliticalData | null> {
  // Nothing linked yet: nothing to fetch, and the card shows its "not linked" message.
  if (!hasMapping(mapping)) return null;

  const apiKey = process.env.FEC_API_KEY;
  const none = { snapshot: null, fetchedAt: null, outdated: false };
  if (!apiKey) return { ...none, error: "not configured" };

  // The cache table has no user grants (only the service role can touch it), so we need
  // the admin client. Safe here: this runs on the server, and `companyId` comes from the
  // page's own database lookup, not from the visitor.
  const admin = createAdminClient();
  if (!admin) return { ...none, error: "not configured" };

  const key = mappingKey(mapping);

  // Step 1: "may I fetch?" true = yes (and the weekly clock restarts now).
  const { data: claimed, error: claimError } = await admin.rpc("claim_political_fetch", {
    p_company: companyId,
    p_mapping_key: key,
  });
  // An error here almost always means migration 0011 isn't applied yet.
  if (claimError) return { ...none, error: "not configured" };

  // Step 2: we won the claim, so we're the one caller allowed to fetch this week.
  if (claimed === true) {
    const result = await fetchPoliticalSnapshot(mapping, apiKey);
    if (!result.ok) {
      // Keep the old data (and its mapping_key) and just record why this attempt failed,
      // so a temporary FEC hiccup doesn't wipe out last week's (still useful) numbers.
      await admin.from("company_political_snapshots").update({ error: result.error }).eq("company_id", companyId);
    } else {
      await admin
        .from("company_political_snapshots")
        .update({ data: result.snapshot, error: null, mapping_key: key })
        .eq("company_id", companyId);
    }
  }

  // Step 3: return whatever the row holds now. (If someone else's very first fetch is
  // still running, `data` is null for this one view.)
  const { data: row } = await admin
    .from("company_political_snapshots")
    .select("data, mapping_key, fetched_at, error")
    .eq("company_id", companyId)
    .maybeSingle();
  if (!row) return { ...none, error: null };

  // The claim already moved `mapping_key` to the new mapping, but `data` still belongs
  // to the old one until the fetch finishes. We can't tell those apart from the key
  // column alone, so the snapshot remembers what it was fetched for: compare that.
  const snapshot = (row.data as PoliticalSnapshot | null) ?? null;
  const outdated = snapshot !== null && snapshotKey(snapshot) !== key;
  return {
    // jsonb comes back as plain JS values; we wrote it ourselves from the shape in
    // fec.ts and nobody else can write this table, so we can trust the shape.
    snapshot: outdated ? null : snapshot,
    fetchedAt: row.fetched_at,
    error: row.error,
    outdated,
  };
}

// Rebuilds the mapping fingerprint from what the snapshot itself contains: the committee
// ids of its PACs and the employer names it counted.
function snapshotKey(s: PoliticalSnapshot): string {
  return mappingKey({
    committeeIds: s.pacs.map((p) => p.committeeId),
    employerNames: s.employees?.employerNames ?? [],
  });
}

// React's cache() remembers the result for the rest of the current page request, so if
// two components ever ask for the same company, they share one call (and can't race on
// the fetch claim). The arguments are compared by identity, which is fine: the page
// calls this once per request.
export const getCompanyPoliticalData = cache(loadCompanyPoliticalData);
