// POST /api/cron/collab-event-reminders: Vercel Schedules calls it once a day at 7:00 AM Eastern (the
// "collab-event-reminders" entry in vercel.json) to email collab calendar reminders (migration 0056).
//
// The route is on the public internet, so the CRON_SECRET check (the same one the job digest uses,
// isCronAuthorized in src/lib/job-digest.ts) is the only thing stopping a stranger from making us send
// email. Same answer whether the secret is missing, wrong or not configured: callers learn nothing.
// The work itself, and its rules (allowlist, opt-in, once per event), are in collab-reminders-run.ts.
import { isCronAuthorized } from "@/lib/job-digest";
import { runCollabReminders } from "@/lib/collab-reminders-run";
import { logSecurityEvent } from "@/lib/security-events";

// Next.js needs this as a literal in this file: the run may send a handful of emails one by one.
export const maxDuration = 60;

export async function POST(request: Request) {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    await logSecurityEvent({ type: "access.denied", subject: "cron.collab_event_reminders" });
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const result = await runCollabReminders();
  // 503 = "not set up on this server", so the scheduler's run shows red instead of a quiet success.
  return Response.json(result, { status: result.status === "not_configured" ? 503 : 200 });
}
