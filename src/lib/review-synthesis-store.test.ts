// Tests for src/lib/review-synthesis-store.ts with a recording fake Supabase client (no database).
// The real behaviour (atomic claim, no user grants, no identity in the inputs) is tested in
// tests/integration/25-review-synthesis.test.ts. Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  RELEASED_CLAIM_RETRY_MINUTES,
  claimSynthesis,
  readReviewInputs,
  readReviewState,
  readStoredSynthesis,
  releaseSynthesisClaim,
  saveSynthesis,
  saveSynthesisFailure,
  storedMeta,
  type StoredSynthesis,
} from "./review-synthesis-store.ts";

type Call = { op: string; args: unknown[] };
// `rpcAnswer` is what rpc() returns, `selectAnswer` what maybeSingle() returns. Every call is recorded.
function fakeClient(opts: { rpcAnswer?: unknown; selectAnswer?: unknown } = {}) {
  const calls: Call[] = [];
  const chain = (op: string, first: unknown[]) => {
    calls.push({ op, args: first });
    const builder: Record<string, unknown> = {
      eq: (...a: unknown[]) => {
        calls.push({ op: "eq", args: a });
        return builder;
      },
      maybeSingle: async () => opts.selectAnswer ?? { data: null, error: null },
      then: (resolve: (v: unknown) => void) => resolve({ data: null, error: null }),
    };
    return builder;
  };
  const client = {
    rpc: async (...a: unknown[]) => {
      calls.push({ op: "rpc", args: a });
      return opts.rpcAnswer ?? { data: null, error: null };
    },
    from: (table: string) => ({
      update: (values: unknown) => chain("update", [table, values]),
      select: (cols: string) => chain("select", [table, cols]),
    }),
  };
  return { admin: client as unknown as SupabaseClient, calls };
}

const ID = "11111111-1111-4111-8111-111111111111";

describe("claimSynthesis", () => {
  it("asks the database function with the company and the 600-second cooldown", async () => {
    const { admin, calls } = fakeClient({ rpcAnswer: { data: true, error: null } });
    assert.equal(await claimSynthesis(admin, ID), "claimed");
    assert.deepEqual(calls[0], { op: "rpc", args: ["claim_review_synthesis", { p_company_id: ID, p_cooldown_seconds: 600 }] });
  });
  it("false means someone claimed recently; anything but exactly true is never a claim", async () => {
    for (const data of [false, null, "true", 1]) {
      assert.equal(await claimSynthesis(fakeClient({ rpcAnswer: { data, error: null } }).admin, ID), "not_due", String(data));
    }
  });
  it("a missing function (migration not applied) is reported as such, for both Postgres codes", async () => {
    for (const code of ["PGRST202", "42883"]) {
      assert.equal(await claimSynthesis(fakeClient({ rpcAnswer: { data: null, error: { code } } }).admin, ID), "missing_function", code);
    }
  });
  it("any other error is 'error' (the caller must not call Claude)", async () => {
    assert.equal(await claimSynthesis(fakeClient({ rpcAnswer: { data: null, error: { code: "XX000" } } }).admin, ID), "error");
  });
});

describe("readReviewState", () => {
  it("returns the count (a number, even from a numeric string) and the change time", async () => {
    const { admin, calls } = fakeClient({ rpcAnswer: { data: [{ review_count: "12", last_change: "2026-12-01T00:00:00Z" }], error: null } });
    assert.deepEqual(await readReviewState(admin, ID), { reviewCount: 12, lastChange: "2026-12-01T00:00:00Z" });
    assert.deepEqual(calls[0], { op: "rpc", args: ["get_review_synthesis_state", { p_company_id: ID }] });
  });
  it("a missing change time is null", async () => {
    const { admin } = fakeClient({ rpcAnswer: { data: [{ review_count: 0, last_change: null }], error: null } });
    assert.deepEqual(await readReviewState(admin, ID), { reviewCount: 0, lastChange: null });
  });
  it("an error, no row or a nonsense count is null", async () => {
    assert.equal(await readReviewState(fakeClient({ rpcAnswer: { data: [{ review_count: 3 }], error: { code: "X" } } }).admin, ID), null);
    assert.equal(await readReviewState(fakeClient({ rpcAnswer: { data: [], error: null } }).admin, ID), null);
    assert.equal(await readReviewState(fakeClient({ rpcAnswer: { data: null, error: null } }).admin, ID), null);
    assert.equal(await readReviewState(fakeClient({ rpcAnswer: { data: [{ review_count: "abc" }], error: null } }).admin, ID), null);
  });
});

describe("readReviewInputs", () => {
  it("asks for at most 40 reviews and returns the rows", async () => {
    const rows = [{ headline: "x" }];
    const { admin, calls } = fakeClient({ rpcAnswer: { data: rows, error: null } });
    assert.deepEqual(await readReviewInputs(admin, ID), rows);
    assert.deepEqual(calls[0], { op: "rpc", args: ["get_review_synthesis_inputs", { p_company_id: ID, p_limit: 40 }] });
  });
  it("an error or a non-list is null; an empty list stays an empty list", async () => {
    assert.equal(await readReviewInputs(fakeClient({ rpcAnswer: { data: null, error: { code: "X" } } }).admin, ID), null);
    assert.equal(await readReviewInputs(fakeClient({ rpcAnswer: { data: { a: 1 }, error: null } }).admin, ID), null);
    assert.deepEqual(await readReviewInputs(fakeClient({ rpcAnswer: { data: [], error: null } }).admin, ID), []);
  });
});

describe("readStoredSynthesis", () => {
  it("maps the row", async () => {
    const { admin, calls } = fakeClient({
      selectAnswer: {
        data: {
          status: "ready",
          report: { overview: "x" },
          review_count: 12,
          model: "m",
          generated_at: "2026-12-01T00:00:00Z",
          based_on_changed_at: "2026-11-30T00:00:00Z",
          attempted_at: "2026-12-01T00:00:01Z",
        },
        error: null,
      },
    });
    assert.deepEqual(await readStoredSynthesis(admin, ID), {
      status: "ready",
      report: { overview: "x" },
      reviewCount: 12,
      model: "m",
      generatedAt: "2026-12-01T00:00:00Z",
      basedOnChangedAt: "2026-11-30T00:00:00Z",
      attemptedAt: "2026-12-01T00:00:01Z",
    });
    assert.equal(calls[0].op, "select");
    assert.equal(calls[0].args[0], "company_review_syntheses");
    assert.deepEqual(calls[1], { op: "eq", args: ["company_id", ID] });
  });
  it("no row or an error is null", async () => {
    assert.equal(await readStoredSynthesis(fakeClient().admin, ID), null);
    assert.equal(await readStoredSynthesis(fakeClient({ selectAnswer: { data: {}, error: { code: "X" } } }).admin, ID), null);
  });
});

describe("storedMeta", () => {
  const row: StoredSynthesis = {
    status: "ready",
    report: { overview: "x" },
    reviewCount: 12,
    model: "m",
    generatedAt: "2026-12-01T00:00:00Z",
    basedOnChangedAt: "2026-11-30T00:00:00Z",
    attemptedAt: "2026-12-01T00:00:01Z",
  };
  it("gives what the regeneration rule needs", () => {
    assert.deepEqual(storedMeta(row), { reviewCount: 12, basedOnChangedAt: "2026-11-30T00:00:00Z", generatedAt: "2026-12-01T00:00:00Z" });
  });
  it("is null when there is no usable report yet (so the rule says 'first')", () => {
    assert.equal(storedMeta(null), null);
    assert.equal(storedMeta({ ...row, report: null }), null);
    assert.equal(storedMeta({ ...row, reviewCount: null }), null);
    assert.equal(storedMeta({ ...row, generatedAt: null }), null);
  });
});

describe("saveSynthesis / saveSynthesisFailure / releaseSynthesisClaim", () => {
  it("a good report sets every field, clears the error and targets only that company", async () => {
    const { admin, calls } = fakeClient();
    await saveSynthesis(admin, ID, {
      report: { overview: "x" },
      reviewCount: 12,
      basedOnChangedAt: "2026-11-30T00:00:00Z",
      model: "claude-haiku-5-5",
      now: new Date("2026-12-02T03:04:05.000Z"),
    });
    assert.deepEqual(calls[0], {
      op: "update",
      args: [
        "company_review_syntheses",
        {
          status: "ready",
          report: { overview: "x" },
          review_count: 12,
          based_on_changed_at: "2026-11-30T00:00:00Z",
          model: "claude-haiku-5-5",
          generated_at: "2026-12-02T03:04:05.000Z",
          error: null,
        },
      ],
    });
    assert.deepEqual(calls[1], { op: "eq", args: ["company_id", ID] });
  });

  it("a failure changes only status and a reason cut to 100 characters (the old report survives)", async () => {
    const { admin, calls } = fakeClient();
    await saveSynthesisFailure(admin, ID, "r".repeat(150));
    assert.deepEqual(calls[0], {
      op: "update",
      args: ["company_review_syntheses", { status: "error", error: "r".repeat(100) }],
    });
    assert.deepEqual(calls[1], { op: "eq", args: ["company_id", ID] });
  });

  it("a released claim moves attempted_at to (600 s - 2 min) before now, so a retry is allowed in 2 minutes", async () => {
    assert.equal(RELEASED_CLAIM_RETRY_MINUTES, 2);
    const now = Date.parse("2026-12-15T12:00:00Z");
    const { admin, calls } = fakeClient();
    await releaseSynthesisClaim(admin, ID, now);
    // 600 s cooldown, retry in 120 s: attempted 480 s ago = 11:52:00.
    assert.deepEqual(calls[0], {
      op: "update",
      args: ["company_review_syntheses", { attempted_at: "2026-12-15T11:52:00.000Z", status: "error", error: "busy" }],
    });
    assert.deepEqual(calls[1], { op: "eq", args: ["company_id", ID] });
  });
});
