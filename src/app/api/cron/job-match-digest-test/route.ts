// The TEST twin of /api/cron/job-match-digest: POST /api/cron/job-match-digest-test.
// Vercel Schedules calls it once a day at 1:30 PM New York time (the "job-match-digest-test" entry
// in vercel.json), after the real run, so the email path can be exercised a second time.
//
// HOW IT DIFFERS FROM THE REAL ROUTE
//   - It runs the same job with kind "test": the email's subject starts with "[TEST]" and its
//     once-a-day claim is separate from the real run's (job_digest_sends.kind, migration 0030),
//     so the real run's claim never makes this one skip, and this one never blocks the real one.
//   - It is still at most one email per person per day, and still only goes to the allowlist
//     (src/lib/job-digest.ts), so a test run can never email anyone else.
// Delete this file and its entry in vercel.json when the test phase is over.
import { handleDigestRequest } from "@/lib/job-digest-request";

// Next.js needs this as a literal in this file (see the real route for why).
export const maxDuration = 60;

export async function POST(request: Request) {
  return handleDigestRequest(request, "test");
}
