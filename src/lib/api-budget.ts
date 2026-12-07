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
import { MemoryBudget, isMissingFunctionError, type BudgetSpec } from "@/lib/api-limits";

// Used when the database version isn't available (see MemoryBudget for the trade-offs).
const memory = new MemoryBudget();

// Tries to use `cost` units of a budget. Returns true if the call may go ahead.
//
// It FAILS CLOSED: if the database gives us any error other than "that function doesn't
// exist yet", we answer no. Waving requests through whenever something is broken would
// switch the limit off exactly when we can't see what is going on.
export async function takeBudget(spec: BudgetSpec, cost = 1): Promise<boolean> {
  const admin = createAdminClient();
  // No service-role key (a fresh local setup): count in memory instead.
  if (!admin) return memory.take(spec, cost);

  const { data, error } = await admin.rpc("take_api_budget", {
    p_key: spec.key,
    p_cost: cost,
    p_limit: spec.limit,
    p_window_seconds: spec.windowSeconds,
  });
  if (!error) return data === true;
  // Migration 0014 not applied yet: fall back to the in-memory counter.
  if (isMissingFunctionError(error)) return memory.take(spec, cost);
  return false;
}

// For things that must fit SEVERAL budgets at once (a sign-in attempt, see
// src/lib/login-limits.ts). Stops at the first budget that says no. An attempt that is
// refused may already have used up a unit of an earlier budget in the list; that slight
// over-counting only ever makes the limits a little stricter, never weaker.
export async function takeAllBudgets(specs: BudgetSpec[]): Promise<boolean> {
  for (const spec of specs) {
    if (!(await takeBudget(spec))) return false;
  }
  return true;
}
