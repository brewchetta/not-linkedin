// The database side of the once-a-day outside-info cache (table `company_external_info`, function
// `claim_company_info`, migration 0036). Like src/lib/stock-store.ts it takes the Supabase client as
// an argument and expects the SERVICE-ROLE one: the table has no user grants at all.
//
// No `server-only` and no `@/` imports, so Node's test runner can drive it with a fake client.
import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingFunctionError } from "./api-limits.ts";

// Sources the table accepts (a CHECK in the migration repeats this list; a drift test compares them).
export const INFO_SOURCES = ["wikipedia"] as const;
export type InfoSource = (typeof INFO_SOURCES)[number];

// When a claim is given back (we won it but may not fetch right now), the row is dated so the next
// visitor may try again in this many minutes instead of waiting a day. Only a timestamp moves.
export const RELEASED_CLAIM_RETRY_MINUTES = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

// The answer to "may I fetch now?".
//   claimed          - yes, and the 24-hour clock restarted
//   not_due          - someone fetched in the last 24 hours: just read the row
//   missing_function - migration 0036 isn't applied: the caller may fall back to a limited live fetch
//   error            - ANY other problem: the caller must NOT fetch (fail closed)
export type ClaimResult = "claimed" | "not_due" | "missing_function" | "error";

export async function claimCompanyInfo(admin: SupabaseClient, companyId: string, source: InfoSource): Promise<ClaimResult> {
  const { data, error } = await admin.rpc("claim_company_info", { p_company_id: companyId, p_source: source });
  if (error) return isMissingFunctionError(error) ? "missing_function" : "error";
  return data === true ? "claimed" : "not_due";
}

// A successful lookup: `data` is the match, or null for "looked, nothing confident" (status 'none').
// A 'none' replaces older data on purpose: if the article no longer matches we should not keep showing it.
export async function saveInfoResult(admin: SupabaseClient, companyId: string, source: InfoSource, data: unknown | null) {
  return admin
    .from("company_external_info")
    .update({ status: data ? "found" : "none", data: data ?? null, error: null })
    .eq("company_id", companyId)
    .eq("source", source);
}

// A failed attempt: only the status and a fixed reason word change, so yesterday's data survives a hiccup.
export async function saveInfoFailure(admin: SupabaseClient, companyId: string, source: InfoSource, reason: string) {
  return admin
    .from("company_external_info")
    .update({ status: "error", error: reason.slice(0, 100) })
    .eq("company_id", companyId)
    .eq("source", source);
}

// Gives a won claim back (see RELEASED_CLAIM_RETRY_MINUTES). Stored data is untouched; the status
// only says 'error' / 'busy' when the row had no data yet, so the card can show "couldn't load".
export async function releaseInfoClaim(admin: SupabaseClient, companyId: string, source: InfoSource, now = Date.now()) {
  const fetchedAt = new Date(now - DAY_MS + RELEASED_CLAIM_RETRY_MINUTES * 60_000).toISOString();
  return admin
    .from("company_external_info")
    .update({ fetched_at: fetchedAt, status: "error", error: "busy" })
    .eq("company_id", companyId)
    .eq("source", source);
}

export type StoredInfo = { status: string; data: unknown; error: string | null; fetchedAt: string };

// Reads the row (null if there is none or it can't be read).
export async function readCompanyInfo(admin: SupabaseClient, companyId: string, source: InfoSource): Promise<StoredInfo | null> {
  const { data, error } = await admin
    .from("company_external_info")
    .select("status, data, error, fetched_at")
    .eq("company_id", companyId)
    .eq("source", source)
    .maybeSingle();
  if (error || !data) return null;
  return { status: data.status as string, data: data.data, error: (data.error as string | null) ?? null, fetchedAt: data.fetched_at as string };
}
