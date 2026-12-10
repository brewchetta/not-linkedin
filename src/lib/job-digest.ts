// The rules of the "recommended job matches" email, with no framework imports (no `server-only`,
// no `@/`), so `npm test` can test them: who may receive it, who may trigger it, and which jobs
// go in it. The code that talks to the database, JobYap and Resend is in job-digest-run.ts.
//
// WHY A SEPARATE FILE FOR THE RULES
// Rules are what we most want to get right (a wrong allowlist emails a stranger, a wrong secret
// check lets anyone trigger the run), and plain functions are easy to test exhaustively.
import { createHash, timingSafeEqual } from "node:crypto";

// ---------- Who may receive the email ----------

// PRIVATE TESTING PHASE: every other address in this project is fake seed data, so for now the
// email is only ever sent to these addresses (compared exactly, ignoring capitals and spaces).
// To open it up later, replace this check with a real per-user setting (an opt-in column) rather
// than growing this list.
export const DIGEST_RECIPIENT_ALLOWLIST: readonly string[] = ["chett@nobledesktop.com"];

export function isAllowedDigestRecipient(email: string | null | undefined): boolean {
  if (typeof email !== "string") return false;
  const wanted = email.trim().toLowerCase();
  // `some` with an exact comparison, never `includes` on the text: "xchett@nobledesktop.com" and
  // "chett@nobledesktop.com.evil.test" must not slip through.
  return DIGEST_RECIPIENT_ALLOWLIST.some((allowed) => allowed === wanted);
}

// ---------- Who may start the run ----------

// A secret shorter than this is treated as "not configured": an empty or tiny CRON_SECRET must
// never become a password anyone can guess.
export const MIN_CRON_SECRET_LENGTH = 16;

// Checks the `Authorization: Bearer <secret>` header of the request that starts the run (GitHub
// Actions sends it, see .github/workflows/job-match-digest.yml). The route is on the public
// internet, so this check is the only thing stopping a stranger from making us send emails.
export function isCronAuthorized(authorizationHeader: string | null, secret: string | undefined): boolean {
  if (typeof secret !== "string" || secret.length < MIN_CRON_SECRET_LENGTH) return false;
  if (authorizationHeader === null) return false;
  const prefix = "Bearer ";
  if (!authorizationHeader.startsWith(prefix)) return false;
  const given = authorizationHeader.slice(prefix.length);
  // Compare in constant time: an ordinary `===` stops at the first wrong character, so the time
  // it takes could leak how much of a guess was right. Hashing both sides first gives
  // timingSafeEqual two buffers of the same length (it throws on different lengths).
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}

// ---------- Which jobs go in the email ----------

// An email is a short list, not a search page.
export const MAX_DIGEST_JOBS = 5;

// The best `max` jobs by score, highest first. Ties keep their original order (the sort is
// stable), and the input array is not changed.
export function pickDigestJobs<T extends { score: number }>(scored: readonly T[], max: number = MAX_DIGEST_JOBS): T[] {
  return [...scored].sort((a, b) => b.score - a.score).slice(0, Math.max(0, max));
}
