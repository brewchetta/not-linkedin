// Tests for src/lib/api-limits.ts: the budget numbers, the in-memory fallback counter,
// the cache that forgets, and the "is this a missing-function error?" check.
// Run with `npm test`.
import test from "node:test";
import assert from "node:assert/strict";
import {
  MemoryBudget,
  SHARED_BUDGETS,
  TtlCache,
  isMissingFunctionError,
  perAccountBudget,
  type BudgetSpec,
} from "./api-limits.ts";

const SPEC: BudgetSpec = { key: "test", limit: 3, windowSeconds: 60 };

test("a budget allows its limit and then says no", () => {
  const b = new MemoryBudget();
  assert.equal(b.take(SPEC, 1, 0), true);
  assert.equal(b.take(SPEC, 1, 1000), true);
  assert.equal(b.take(SPEC, 1, 2000), true);
  assert.equal(b.take(SPEC, 1, 3000), false); // the 4th use in the same window
});

test("a budget starts over when its window ends", () => {
  const b = new MemoryBudget();
  for (let i = 0; i < 3; i++) assert.equal(b.take(SPEC, 1, 0), true);
  assert.equal(b.take(SPEC, 1, 59_999), false); // still inside the 60 s window
  assert.equal(b.take(SPEC, 1, 60_000), true); // a new window
});

test("a cost counts for more than one use, and a cost that can never fit is refused", () => {
  const b = new MemoryBudget();
  assert.equal(b.take(SPEC, 2, 0), true);
  assert.equal(b.take(SPEC, 2, 0), false); // 2 + 2 > 3
  assert.equal(b.take(SPEC, 1, 0), true); // exactly the last unit
  assert.equal(b.take(SPEC, 4, 0), false); // bigger than the whole limit
  assert.equal(b.take(SPEC, 0, 0), false); // zero or negative costs are never allowed
  assert.equal(b.take(SPEC, -1, 0), false);
});

test("different keys have separate budgets", () => {
  const b = new MemoryBudget();
  const a = perAccountBudget.jobSearch("user-a");
  const other = perAccountBudget.jobSearch("user-b");
  for (let i = 0; i < a.limit; i++) assert.equal(b.take(a, 1, 0), true);
  assert.equal(b.take(a, 1, 0), false); // user A is used up...
  assert.equal(b.take(other, 1, 0), true); // ...user B is not affected
});

test("the memory budget does not grow without bound", () => {
  const b = new MemoryBudget();
  // 3,000 different keys in one window: more than the cap, so the oldest are dropped.
  for (let i = 0; i < 3000; i++) b.take({ key: `k${i}`, limit: 1, windowSeconds: 3600 }, 1, i);
  // The newest key is still remembered (used up), the oldest was forgotten (allowed again).
  assert.equal(b.take({ key: "k2999", limit: 1, windowSeconds: 3600 }, 1, 3000), false);
  assert.equal(b.take({ key: "k0", limit: 1, windowSeconds: 3600 }, 1, 3000), true);
});

test("the shared budgets stay under each service's real limit", () => {
  // The FEC key allows 1,000 requests an hour in total; Unsplash's demo tier 50 an hour.
  assert.ok(SHARED_BUDGETS.fecRequests.limit < 1000);
  assert.ok(SHARED_BUDGETS.unsplashRequests.limit < 50);
  for (const spec of Object.values(SHARED_BUDGETS)) {
    assert.ok(spec.limit > 0 && spec.windowSeconds > 0, spec.key);
  }
});

test("per-account budgets are keyed by account, so accounts can't share or reset each other's", () => {
  assert.notEqual(perAccountBudget.unsplash("a").key, perAccountBudget.unsplash("b").key);
  assert.notEqual(perAccountBudget.unsplash("a").key, perAccountBudget.jobSearch("a").key);
  // Screening has its own counters, separate from the headline-scoring Claude budget.
  assert.notEqual(perAccountBudget.screening("a").key, perAccountBudget.screening("b").key);
  assert.notEqual(SHARED_BUDGETS.screeningCalls.key, SHARED_BUDGETS.anthropicCalls.key);
  // A company may change its outside-call settings only a few times per day.
  const spec = perAccountBudget.companySettings("c");
  assert.equal(spec.windowSeconds, 86_400);
  assert.ok(spec.limit <= 10);
});

test("only a missing function counts as 'migration not applied'", () => {
  assert.equal(isMissingFunctionError({ code: "PGRST202" }), true);
  assert.equal(isMissingFunctionError({ code: "42883" }), true);
  // Anything else (a timeout, a permission error...) is NOT "missing": we must fail closed.
  assert.equal(isMissingFunctionError({ code: "57014" }), false);
  assert.equal(isMissingFunctionError({ code: "42501" }), false);
  assert.equal(isMissingFunctionError({}), false);
  assert.equal(isMissingFunctionError(null), false);
});

test("the cache forgets entries after their time is up and caps its size", () => {
  const c = new TtlCache<string>(1000, 2);
  c.set("a", "A", 0);
  assert.equal(c.get("a", 999), "A");
  assert.equal(c.get("a", 1000), undefined); // expired
  c.set("x", "X", 0);
  c.set("y", "Y", 0);
  c.set("z", "Z", 0); // over the cap of 2: the oldest ("x") is dropped
  assert.equal(c.get("x", 1), undefined);
  assert.equal(c.get("y", 1), "Y");
  assert.equal(c.get("z", 1), "Z");
});
