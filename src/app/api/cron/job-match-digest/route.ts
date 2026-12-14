// The web address a scheduler calls to send the REAL job-match emails: POST /api/cron/job-match-digest.
// Vercel Schedules calls it once a day (the "job-match-digest" entry in vercel.json, 1:00 PM New
// York time). A second, separate address (.../job-match-digest-test) is called by the test
// schedule a little later.
//
// WHY A ROUTE HANDLER (and not a Server Action)
// Server Actions are for forms in our own pages. A scheduler is an outside caller with no page and
// no session, so it needs a plain HTTP endpoint. Keeping the work behind a URL also means the
// scheduler is swappable (we moved from GitHub Actions to Vercel Schedules without touching the
// work itself): anything that can send a POST with the secret can start it.
//
// WHY THE SECRET
// This URL is on the public internet. The only thing that stops a stranger from triggering email
// runs is the `Authorization: Bearer <CRON_SECRET>` check, done in handleDigestRequest. The proxy
// (src/proxy.ts) skips /api/cron so it isn't redirected to /login (a scheduler has no login).
import { handleDigestRequest } from "@/lib/job-digest-request";

// A run calls JobYap and Resend, so allow it longer than a quick request. (Vercel's Hobby plan
// allows up to 300 seconds; this must be a plain number written here, Next.js reads it from the
// file, so it can't be imported from a shared constant.)
export const maxDuration = 60;

export async function POST(request: Request) {
  return handleDigestRequest(request, "daily");
}
