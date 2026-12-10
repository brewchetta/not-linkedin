// The web address a scheduler calls to send the job-match emails: POST /api/cron/job-match-digest.
// A GitHub Actions schedule calls it (.github/workflows/job-match-digest.yml).
//
// WHY A ROUTE HANDLER (and not a Server Action)
// Server Actions are for forms in our own pages. A scheduler is an outside caller with no page and
// no session, so it needs a plain HTTP endpoint. Keeping the work behind a URL also means the
// scheduler is swappable: GitHub Actions, Vercel Cron or a database job can all call the same
// address with the same secret.
//
// WHY THE SECRET
// This URL is on the public internet. The only thing that stops a stranger from triggering email
// runs is the `Authorization: Bearer <CRON_SECRET>` check below. The proxy (src/proxy.ts) skips
// /api/cron so it isn't redirected to /login (a scheduler has no login).
import { isCronAuthorized } from "@/lib/job-digest";
import { runJobMatchDigest } from "@/lib/job-digest-run";
import { logSecurityEvent } from "@/lib/security-events";

// A run calls JobYap and Resend, so allow it a little longer than the default on hosts that cap it.
export const maxDuration = 60;

export async function POST(request: Request) {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    // Same answer whether the secret is missing, wrong or not configured: callers learn nothing.
    await logSecurityEvent({ type: "access.denied", subject: "cron.job_match_digest" });
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const result = await runJobMatchDigest();
  // 503 = "not set up on this server" so the scheduler's run shows red instead of a quiet success.
  return Response.json(result, { status: result.status === "not_configured" ? 503 : 200 });
}
