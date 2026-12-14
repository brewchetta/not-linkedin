// Tests for src/lib/job-digest-claim.ts: the "claim today's email" rules that stop a duplicate or
// overlapping scheduler run from emailing the same person twice. Run with `npm test`.
// The real store talks to Supabase; here a tiny fake store records what it was asked to do.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { UNIQUE_VIOLATION, claimDigest, releaseDigest, type DigestClaim, type DigestClaimStore } from "./job-digest-claim.ts";

const CLAIM: DigestClaim = { personId: "5eed0000-0000-4000-9000-000000000001", day: "2026-12-14", kind: "daily" };

// A store whose insert / remove answers are set per test; `calls` records every request.
function fakeStore(opts: {
  insert?: () => Promise<{ ok: true } | { ok: false; code: string | null }>;
  remove?: () => Promise<boolean>;
}) {
  const calls: { op: "insert" | "remove"; claim: DigestClaim }[] = [];
  const store: DigestClaimStore = {
    async insert(claim) {
      calls.push({ op: "insert", claim });
      return opts.insert ? opts.insert() : { ok: true };
    },
    async remove(claim) {
      calls.push({ op: "remove", claim });
      return opts.remove ? opts.remove() : true;
    },
  };
  return { store, calls };
}

describe("UNIQUE_VIOLATION", () => {
  it("is Postgres's unique_violation code (pinned: the whole 'already claimed' rule depends on this literal)", () => {
    assert.equal(UNIQUE_VIOLATION, "23505");
  });
});

describe("claimDigest", () => {
  it("returns 'claimed' when the insert works, and sends exactly the claim it was given", async () => {
    const { store, calls } = fakeStore({});
    assert.equal(await claimDigest(store, CLAIM), "claimed");
    assert.deepEqual(calls, [{ op: "insert", claim: CLAIM }], "one insert, no delete");
  });

  it("returns 'already' on the unique-violation code: someone else holds today's email", async () => {
    const { store } = fakeStore({ insert: async () => ({ ok: false, code: "23505" }) });
    assert.equal(await claimDigest(store, CLAIM), "already");
  });

  it("returns 'error' for every other database failure, so we send nothing when we can't tell", async () => {
    const codes: (string | null)[] = [
      "42P01", // table missing: migration 0030 not applied
      "42501", // permission denied
      "23503", // foreign-key violation (account gone)
      "23514", // CHECK violation (bad kind)
      "PGRST301",
      "",
      null, // an error with no code at all (network)
    ];
    for (const code of codes) {
      const { store } = fakeStore({ insert: async () => ({ ok: false, code }) });
      assert.equal(await claimDigest(store, CLAIM), "error", `code ${JSON.stringify(code)} must not count as a claim`);
    }
  });

  it("returns 'error' instead of throwing when the store throws", async () => {
    const { store } = fakeStore({ insert: async () => { throw new Error("connection reset"); } });
    assert.equal(await claimDigest(store, CLAIM), "error");
  });

  it("never deletes anything", async () => {
    const { store, calls } = fakeStore({ insert: async () => ({ ok: false, code: "23505" }) });
    await claimDigest(store, CLAIM);
    assert.equal(calls.filter((c) => c.op === "remove").length, 0);
  });
});

describe("releaseDigest", () => {
  it("asks the store to remove exactly that claim and reports success", async () => {
    const { store, calls } = fakeStore({});
    assert.equal(await releaseDigest(store, CLAIM), true);
    assert.deepEqual(calls, [{ op: "remove", claim: CLAIM }], "one delete, no insert");
  });

  it("reports false when the store says it could not remove it", async () => {
    const { store } = fakeStore({ remove: async () => false });
    assert.equal(await releaseDigest(store, CLAIM), false);
  });

  it("reports false instead of throwing when the store throws", async () => {
    const { store } = fakeStore({ remove: async () => { throw new Error("boom"); } });
    assert.equal(await releaseDigest(store, CLAIM), false);
  });
});
