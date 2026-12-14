// "Claiming" a person's job-match email for today, so it is never sent twice.
//
// WHY THIS EXISTS
// The scheduler can deliver the same run twice, can run two copies at once, and never retries
// (Vercel Schedules docs). So before the run does ANY work for a person it inserts a row into
// `job_digest_sends` (migration 0030). That table's PRIMARY KEY is (person, day, kind), so of two
// racing inserts exactly one succeeds; the other gets Postgres's unique-violation error (code
// 23505) and knows someone else already has this person's email today.
//
// WHY A "STORE" ARGUMENT INSTEAD OF THE SUPABASE CLIENT
// This file has no `server-only` or `@/` imports, so `npm test` can run it with a tiny fake store
// (see job-digest-claim.test.ts). The real store, which talks to Supabase with the admin client,
// is built in job-digest-run.ts. The decision logic (what counts as "already claimed" and what
// counts as an error) lives here, where it is testable.
//
// It NEVER throws: a store that throws is reported as an error result, never as a crash, so one
// person's database problem cannot stop the rest of the run.
import type { DigestKind } from "./job-digest.ts";

// One claim: whose email, which New York day (YYYY-MM-DD) and which schedule.
export type DigestClaim = { personId: string; day: string; kind: DigestKind };

// What the real store (Supabase) has to offer. `code` is the database error code, if any.
export type DigestClaimStore = {
  insert(claim: DigestClaim): Promise<{ ok: true } | { ok: false; code: string | null }>;
  remove(claim: DigestClaim): Promise<boolean>;
};

// "claimed"  we own today's email for this person: go ahead.
// "already"  someone else claimed it (a duplicate delivery or an overlapping run, or it was
//            already sent today): do nothing for this person.
// "error"    we could not tell (database down, migration missing): do NOTHING either. The claim is
//            the only protection against a double email, so when it is unavailable we fail closed.
export type ClaimResult = "claimed" | "already" | "error";

// Postgres's code for "this key already exists" (unique_violation).
export const UNIQUE_VIOLATION = "23505";

export async function claimDigest(store: DigestClaimStore, claim: DigestClaim): Promise<ClaimResult> {
  try {
    const result = await store.insert(claim);
    if (result.ok) return "claimed";
    return result.code === UNIQUE_VIOLATION ? "already" : "error";
  } catch {
    return "error";
  }
}

// Gives a claim back (the email was not sent), so a manual run later the same day can try again.
// Returns false when it could not; the caller only logs that, because the worst outcome of a
// stale claim is one skipped email, never a double one.
export async function releaseDigest(store: DigestClaimStore, claim: DigestClaim): Promise<boolean> {
  try {
    return await store.remove(claim);
  } catch {
    return false;
  }
}
