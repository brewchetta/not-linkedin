// The database side of the AI review summary (table `company_review_syntheses` and the functions
// `claim_review_synthesis`, `get_review_synthesis_state`, `get_review_synthesis_inputs`, migration
// 0039). Like company-info-store.ts it takes the Supabase client as an argument and expects the
// SERVICE-ROLE one: nothing here is granted to users.
//
// No `server-only` and no `@/` imports, so Node's test runner can drive it with a fake client
// (review-synthesis-store.test.ts).
import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingFunctionError } from "./api-limits.ts";
import { CLAIM_COOLDOWN_SECONDS, MAX_REVIEWS_IN_PROMPT, type StoredSynthesisMeta } from "./review-synthesis.ts";

// When a won claim is given back (a budget was used up, so we did not call Claude), the row is dated
// so the next visitor may try again after this many minutes instead of waiting out the full cooldown.
export const RELEASED_CLAIM_RETRY_MINUTES = 2;

// The answer to "may I generate now?".
//   claimed          - yes, and the cooldown clock restarted
//   not_due          - another request claimed it recently: just read the row
//   missing_function - migration 0039 isn't applied: the caller must NOT call Claude (no cache = no calls)
//   error            - any other problem: the caller must NOT call Claude (fail closed)
export type ClaimResult = "claimed" | "not_due" | "missing_function" | "error";

export async function claimSynthesis(admin: SupabaseClient, companyId: string): Promise<ClaimResult> {
  const { data, error } = await admin.rpc("claim_review_synthesis", {
    p_company_id: companyId,
    p_cooldown_seconds: CLAIM_COOLDOWN_SECONDS,
  });
  if (error) return isMissingFunctionError(error) ? "missing_function" : "error";
  return data === true ? "claimed" : "not_due";
}

// Review count and newest change time, or null when they can't be read.
export async function readReviewState(
  admin: SupabaseClient,
  companyId: string,
): Promise<{ reviewCount: number; lastChange: string | null } | null> {
  const { data, error } = await admin.rpc("get_review_synthesis_state", { p_company_id: companyId });
  const row = Array.isArray(data) ? data[0] : null;
  if (error || !row) return null;
  const reviewCount = Number(row.review_count);
  if (!Number.isFinite(reviewCount)) return null;
  return { reviewCount, lastChange: typeof row.last_change === "string" ? row.last_change : null };
}

// The anonymised review rows for the model (the function itself returns nothing below 10 reviews).
// `null` = the call failed; an empty list = there was nothing to hand over.
export async function readReviewInputs(admin: SupabaseClient, companyId: string): Promise<unknown[] | null> {
  const { data, error } = await admin.rpc("get_review_synthesis_inputs", {
    p_company_id: companyId,
    p_limit: MAX_REVIEWS_IN_PROMPT,
  });
  if (error || !Array.isArray(data)) return null;
  return data;
}

export type StoredSynthesis = {
  status: string;
  report: unknown;
  reviewCount: number | null;
  model: string | null;
  generatedAt: string | null;
  basedOnChangedAt: string | null;
  attemptedAt: string;
};

export async function readStoredSynthesis(admin: SupabaseClient, companyId: string): Promise<StoredSynthesis | null> {
  const { data, error } = await admin
    .from("company_review_syntheses")
    .select("status, report, review_count, model, generated_at, based_on_changed_at, attempted_at")
    .eq("company_id", companyId)
    .maybeSingle();
  if (error || !data) return null;
  return {
    status: data.status as string,
    report: data.report,
    reviewCount: (data.review_count as number | null) ?? null,
    model: (data.model as string | null) ?? null,
    generatedAt: (data.generated_at as string | null) ?? null,
    basedOnChangedAt: (data.based_on_changed_at as string | null) ?? null,
    attemptedAt: data.attempted_at as string,
  };
}

// What the regeneration rule needs from a stored row; null when there is no usable report yet.
export function storedMeta(row: StoredSynthesis | null): StoredSynthesisMeta | null {
  if (!row || row.report === null || row.reviewCount === null || row.generatedAt === null) return null;
  return { reviewCount: row.reviewCount, basedOnChangedAt: row.basedOnChangedAt, generatedAt: row.generatedAt };
}

// A good report: replaces the old one and clears any earlier error.
export async function saveSynthesis(
  admin: SupabaseClient,
  companyId: string,
  v: { report: unknown; reviewCount: number; basedOnChangedAt: string | null; model: string; now?: Date },
) {
  return admin
    .from("company_review_syntheses")
    .update({
      status: "ready",
      report: v.report,
      review_count: v.reviewCount,
      based_on_changed_at: v.basedOnChangedAt,
      model: v.model,
      generated_at: (v.now ?? new Date()).toISOString(),
      error: null,
    })
    .eq("company_id", companyId);
}

// A failed attempt: only the status and a fixed reason word change, so the previous report survives.
export async function saveSynthesisFailure(admin: SupabaseClient, companyId: string, reason: string) {
  return admin
    .from("company_review_syntheses")
    .update({ status: "error", error: reason.slice(0, 100) })
    .eq("company_id", companyId);
}

// Gives a won claim back without calling Claude: attempted_at moves to "cooldown minus a couple of
// minutes ago", so the next visitor can claim again in RELEASED_CLAIM_RETRY_MINUTES.
export async function releaseSynthesisClaim(admin: SupabaseClient, companyId: string, now = Date.now()) {
  const attemptedAt = new Date(now - CLAIM_COOLDOWN_SECONDS * 1000 + RELEASED_CLAIM_RETRY_MINUTES * 60_000).toISOString();
  return admin
    .from("company_review_syntheses")
    .update({ attempted_at: attemptedAt, status: "error", error: "busy" })
    .eq("company_id", companyId);
}
