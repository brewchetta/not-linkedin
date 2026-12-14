// Tests for src/lib/company-info-store.ts with a recording fake Supabase client (no database).
// The real database behaviour (atomic claim, no user grants) is tested in
// tests/integration/36-company-external-info.test.ts. Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  INFO_SOURCES,
  RELEASED_CLAIM_RETRY_MINUTES,
  claimCompanyInfo,
  readCompanyInfo,
  releaseInfoClaim,
  saveInfoFailure,
  saveInfoResult,
} from "./company-info-store.ts";

// A fake client. `rpcAnswer` is what rpc() returns; `selectAnswer` what a select returns. Every
// call is recorded so the tests can check exactly what was sent.
type Call = { op: string; args: unknown[] };
function fakeClient(opts: { rpcAnswer?: unknown; selectAnswer?: unknown } = {}) {
  const calls: Call[] = [];
  const chain = (op: string, first: unknown[]) => {
    const record: Call = { op, args: first };
    calls.push(record);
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

describe("claimCompanyInfo", () => {
  it("asks the database function with the company and the source", async () => {
    const { admin, calls } = fakeClient({ rpcAnswer: { data: true, error: null } });
    assert.equal(await claimCompanyInfo(admin, ID, "wikipedia"), "claimed");
    assert.deepEqual(calls[0], { op: "rpc", args: ["claim_company_info", { p_company_id: ID, p_source: "wikipedia" }] });
  });
  it("false means someone already fetched in the last day", async () => {
    assert.equal(await claimCompanyInfo(fakeClient({ rpcAnswer: { data: false, error: null } }).admin, ID, "wikipedia"), "not_due");
  });
  it("anything but exactly true is 'not due' (never a claim by accident)", async () => {
    for (const data of [null, undefined, 1, "true"]) {
      assert.equal(await claimCompanyInfo(fakeClient({ rpcAnswer: { data, error: null } }).admin, ID, "wikipedia"), "not_due", String(data));
    }
  });
  it("a missing function (migration not applied) is reported as such, for both Postgres codes", async () => {
    for (const code of ["PGRST202", "42883"]) {
      assert.equal(await claimCompanyInfo(fakeClient({ rpcAnswer: { data: null, error: { code } } }).admin, ID, "wikipedia"), "missing_function", code);
    }
  });
  it("any other error FAILS CLOSED (the caller must not fetch)", async () => {
    for (const code of ["23503", "57014", "XX000", undefined]) {
      assert.equal(await claimCompanyInfo(fakeClient({ rpcAnswer: { data: null, error: { code } } }).admin, ID, "wikipedia"), "error", String(code));
    }
  });
});

describe("saving", () => {
  it("a found result stores the data with status 'found' and clears the error", async () => {
    const { admin, calls } = fakeClient();
    await saveInfoResult(admin, ID, "wikipedia", { title: "X" });
    assert.deepEqual(calls[0], { op: "update", args: ["company_external_info", { status: "found", data: { title: "X" }, error: null }] });
    assert.deepEqual(calls.slice(1).map((c) => c.args), [["company_id", ID], ["source", "wikipedia"]]);
  });
  it("'no match' stores status 'none' and REPLACES old data with null", async () => {
    const { admin, calls } = fakeClient();
    await saveInfoResult(admin, ID, "wikipedia", null);
    assert.deepEqual(calls[0].args[1], { status: "none", data: null, error: null });
  });
  it("a failure changes only status and error, never the data", async () => {
    const { admin, calls } = fakeClient();
    await saveInfoFailure(admin, ID, "wikipedia", "rate_limited");
    assert.deepEqual(calls[0].args[1], { status: "error", error: "rate_limited" });
  });
  it("a failure reason is cut to 100 characters", async () => {
    const { admin, calls } = fakeClient();
    await saveInfoFailure(admin, ID, "wikipedia", "r".repeat(150));
    assert.equal((calls[0].args[1] as { error: string }).error, "r".repeat(100));
  });
});

describe("releaseInfoClaim", () => {
  it("back-dates the claim so the next try is RELEASED_CLAIM_RETRY_MINUTES away", async () => {
    assert.equal(RELEASED_CLAIM_RETRY_MINUTES, 5);
    const { admin, calls } = fakeClient();
    const now = Date.UTC(2026, 11, 14, 12, 0, 0);
    await releaseInfoClaim(admin, ID, "wikipedia", now);
    // 24 h - 5 min before now = 2026-12-13 12:05:00 UTC: the claim then looks 23 h 55 min old... 5 min from due.
    assert.deepEqual(calls[0].args[1], { fetched_at: "2026-12-13T12:05:00.000Z", status: "error", error: "busy" });
  });
});

describe("readCompanyInfo", () => {
  it("returns the stored row in camelCase", async () => {
    const { admin, calls } = fakeClient({
      selectAnswer: { data: { status: "found", data: { a: 1 }, error: null, fetched_at: "2026-12-14T00:00:00Z" }, error: null },
    });
    assert.deepEqual(await readCompanyInfo(admin, ID, "wikipedia"), { status: "found", data: { a: 1 }, error: null, fetchedAt: "2026-12-14T00:00:00Z" });
    assert.deepEqual(calls[0].args, ["company_external_info", "status, data, error, fetched_at"]);
  });
  it("returns null for no row or a read error", async () => {
    assert.equal(await readCompanyInfo(fakeClient({ selectAnswer: { data: null, error: null } }).admin, ID, "wikipedia"), null);
    assert.equal(await readCompanyInfo(fakeClient({ selectAnswer: { data: { status: "found" }, error: { code: "x" } } }).admin, ID, "wikipedia"), null);
  });
});

// Drift tests: the numbers and names in code must equal the ones in the migration.
describe("migration 0036 drift", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0036_company_wiki_ap.sql", import.meta.url), "utf8");
  const code = sql.replace(/--.*$/gm, "");
  it("allows exactly the sources in INFO_SOURCES", () => {
    const m = /source in \(([^)]*)\)/.exec(code);
    assert.ok(m, "the source CHECK exists");
    assert.deepEqual(m[1].split(",").map((s) => s.trim().replace(/'/g, "")), [...INFO_SOURCES]);
  });
  it("the claim is once per 24 hours, service role only, and the table has no user access", () => {
    assert.match(code, /interval '24 hours'/);
    assert.match(code, /revoke all on company_external_info from anon, authenticated/);
    assert.match(code, /enable row level security/);
    assert.match(code, /revoke execute on function claim_company_info\(uuid, text\) from public, anon, authenticated/);
    assert.match(code, /grant execute on function claim_company_info\(uuid, text\) to service_role/);
    assert.ok(!/grant (select|insert|update|delete|all)/i.test(code), "no table privileges are granted to anyone");
  });
  it("the error column limit matches the code's cut (100)", () => assert.match(code, /char_length\(error\) <= 100/));
});
