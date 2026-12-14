// What both cron routes do when a scheduler calls them: check the secret, run the email job, answer
// with counts. The two routes (src/app/api/cron/job-match-digest/route.ts and
// .../job-match-digest-test/route.ts) differ only in WHICH kind of run they start, so the shared
// steps live here and neither route can drift from the other (for example, one forgetting the
// secret check).
//
// WHY THE SECRET CHECK IS STILL NEEDED ON VERCEL
// A Vercel Schedule with a `path` target is an ordinary HTTP request to a public address. Vercel
// sends `Authorization: Bearer <CRON_SECRET>` when the CRON_SECRET environment variable is set, and
// the check below is the only thing stopping a stranger from making us send emails.
import "server-only";
import { isCronAuthorized, type DigestKind } from "@/lib/job-digest";
import { runJobMatchDigest } from "@/lib/job-digest-run";
import { logSecurityEvent } from "@/lib/security-events";

export async function handleDigestRequest(request: Request, kind: DigestKind): Promise<Response> {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    // Same answer whether the secret is missing, wrong or not configured: callers learn nothing.
    // The subject stays "cron.job_match_digest" for both kinds, so the alert rules and the
    // pen-test brief that name it keep working.
    await logSecurityEvent({ type: "access.denied", subject: "cron.job_match_digest" });
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const result = await runJobMatchDigest(kind);
  // 503 = "not set up on this server" so the scheduler's run shows red instead of a quiet success.
  return Response.json(result, { status: result.status === "not_configured" ? 503 : 200 });
}
