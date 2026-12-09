// Asks for budget before an expensive outside call (see src/lib/api-limits.ts for the
// idea and the numbers).
//
// The counters live in the database (table `api_budgets`, migration 0014) so that ALL
// server instances share them, and so one atomic statement decides "yes" or "no" even when
// many requests arrive at the same instant (the same trick as claim_stock_scrape in 0008).
//
// `server-only`: this uses the service-role key. The database function is callable only
// with that key, so a signed-in user can't call it directly to burn or reset a budget.
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { MemoryBudget, isMissingFunctionError, takeAll, type BudgetSpec } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { AUTH_BUDGET_FAMILIES, describeBudgetKey } from "@/lib/security-log";

// Used when the database version isn't available (see MemoryBudget for the trade-offs).
const memory = new MemoryBudget();

// Tries to use `cost` units of a budget. Returns true if the call may go ahead.
//
// It FAILS CLOSED: if the database gives us any error other than "that function doesn't
// exist yet", we answer no. Waving requests through whenever something is broken would
// switch the limit off exactly when we can't see what is going on.
export async function takeBudget(spec: BudgetSpec, cost = 1): Promise<boolean> {
  const answer = await askBudget(spec, cost);
  if (answer !== "yes") await logRefusal(spec, answer);
  return answer === "yes";
}

// The actual question to the database (or the in-memory fallback). Answers "yes", "no"
// (over budget) or "error" (the database failed, so we refuse: see "fails closed" above).
async function askBudget(spec: BudgetSpec, cost: number): Promise<"yes" | "no" | "error"> {
  const admin = createAdminClient();
  // No service-role key (a fresh local setup): count in memory instead.
  if (!admin) return memory.take(spec, cost) ? "yes" : "no";

  const { data, error } = await admin.rpc("take_api_budget", {
    p_key: spec.key,
    p_cost: cost,
    p_limit: spec.limit,
    p_window_seconds: spec.windowSeconds,
  });
  if (!error) return data === true ? "yes" : "no";
  // Migration 0014 not applied yet: fall back to the in-memory counter.
  if (isMissingFunctionError(error)) return memory.take(spec, cost) ? "yes" : "no";
  return "error";
}

// Every refusal is recorded in the security log (audit F8), so the alert rules in migration
// 0015 can notice someone draining a shared quota (`budget_exhausted`) or a company cycling
// its settings (`company_mapping_churn`). This is the ONE place all refusals pass through,
// so no feature can forget to log them.
//
// Privacy: budget keys can contain an IP address or an email fingerprint (the sign-in
// limits), so we log only the key's first part ("family"), see describeBudgetKey. Sign-in,
// sign-up and text-code (OTP) refusals are skipped here (AUTH_BUDGET_FAMILIES): src/app/actions.ts
// logs those itself as `auth.signin_rate_limited`, `auth.signup_rate_limited` or
// `auth.otp_rate_limited`, with proper fingerprints.
async function logRefusal(spec: BudgetSpec, answer: "no" | "error"): Promise<void> {
  const { family, shared, accountId } = describeBudgetKey(spec.key);
  if (AUTH_BUDGET_FAMILIES.has(family)) return;
  await logSecurityEvent({
    type: shared ? "budget.shared_exhausted" : "budget.account_limited",
    actorId: accountId,
    subject: family,
    // "error" = the database couldn't be asked (we refused to be safe), not a real overrun.
    details: { reason: answer === "error" ? "database_error" : "over_limit", limit: spec.limit },
  });
}

// For things that must fit SEVERAL budgets at once (a sign-in attempt, see
// src/lib/login-limits.ts). Stops at the first budget that says no. An attempt that is
// refused may already have used up a unit of an earlier budget in the list; that slight
// over-counting only ever makes the limits a little stricter, never weaker.
// (The loop itself is `takeAll` in api-limits.ts, which the unit tests run too.)
export async function takeAllBudgets(specs: BudgetSpec[]): Promise<boolean> {
  return takeAll(specs, (spec) => takeBudget(spec));
}
