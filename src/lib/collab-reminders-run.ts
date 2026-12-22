// One run of the collab reminder email (migration 0056): for each person who may get it, find the
// events in their collabs that start within the next REMINDER_LEAD_HOURS and that they haven't been
// reminded about, and send ONE email listing them. Called once a day (7:00 AM Eastern) by the cron
// route src/app/api/cron/collab-event-reminders/route.ts (Vercel Schedules, see vercel.json).
//
// ONLY THE ALLOWLIST GETS EMAIL (PRIVATE TEST PHASE)
// Almost every account here is a test account, so the recipients come from the SAME allowlist as the
// job digest (DIGEST_RECIPIENT_ALLOWLIST in job-digest.ts), checked when they are collected
// (findRecipients) and again right before each send. On top of that the person must have switched
// the 'collab_reminders' email topic ON themselves (no row = no email), be a person, and not be
// disabled. To open it up later, drop the allowlist step; the opt-in stays.
//
// NEVER TWICE ABOUT THE SAME EVENT
// Before sending, the run CLAIMS each (event, person) pair in `collab_reminder_sends` (primary key, so
// a second, overlapping run gets a conflict and skips it). If the email isn't accepted by Resend, the
// claims are given back so the next run tries again.
//
// WHY THE SERVICE-ROLE KEY
// A scheduled job has no signed-in user. The admin client bypasses RLS, so WE filter every query by
// the one person's id, and the due events come from `collab_reminders_due`, a function only the
// service role may call, which returns only that person's events in OPEN projects they belong to.
//
// WHAT IT NEVER DOES
// Throw (one person's problem must not stop the others), log an address, a title or a place. The
// result is counts only.
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { takeBudget } from "@/lib/api-budget";
import { SHARED_BUDGETS } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { isAllowedDigestRecipient } from "@/lib/job-digest";
import { findRecipients } from "@/lib/job-digest-run";
import { sendResendEmail } from "@/lib/email-send";
import { buildUnsubscribeLinks, cleanPostalAddress, unsubscribeHeaders } from "@/lib/unsubscribe";
import { buildCollabReminderEmail, reminderWindow, type UpcomingCollabEvent } from "@/lib/collab-calendar";

export type ReminderRunResult =
  | { status: "not_configured" }
  | { status: "done"; considered: number; sent: number; skipped: number; failed: number; duplicates: number };

export async function runCollabReminders(now: Date = new Date()): Promise<ReminderRunResult> {
  const admin = createAdminClient();
  const apiKey = process.env.RESEND_API_KEY;
  // Never an email without a working unsubscribe link: no secret = not configured.
  const unsubscribeSecret = process.env.DIGEST_UNSUBSCRIBE_SECRET;
  if (!admin || !apiKey || !unsubscribeSecret || unsubscribeSecret.length < 16) return { status: "not_configured" };

  const result = { considered: 0, sent: 0, skipped: 0, failed: 0, duplicates: 0 };
  const { from, to } = reminderWindow(now);

  let recipients: { id: string; email: string }[] = [];
  try {
    recipients = await findRecipients(admin);
  } catch {
    await logSecurityEvent({ type: "external.failed", subject: "supabase.collab_reminder_recipients", details: { reason: "exception" } });
    return { status: "done", ...result, failed: 1 };
  }

  for (const person of recipients) {
    result.considered++;
    // The (event, person) pairs this run claimed for this person; given back unless the email went out.
    const claimed: string[] = [];
    let sentOk = false;
    try {
      // Second allowlist check, right before anything is claimed or sent.
      if (!isAllowedDigestRecipient(person.email)) {
        result.skipped++;
        continue;
      }
      const { data: account } = await admin.from("accounts").select("account_type, display_name").eq("id", person.id).maybeSingle();
      if (account?.account_type !== "person") {
        result.skipped++;
        continue;
      }
      // A disabled account gets nothing.
      const { data: disabled } = await admin.from("account_disables").select("account_id").eq("account_id", person.id).is("enabled_at", null).limit(1);
      if ((disabled ?? []).length > 0) {
        result.skipped++;
        continue;
      }
      // OPT-IN: only people who switched the topic on. If we can't READ the setting, send nothing.
      const { data: pref, error: prefError } = await admin
        .from("email_preferences")
        .select("subscribed")
        .eq("account_id", person.id)
        .eq("topic", "collab_reminders")
        .maybeSingle();
      if (prefError) {
        result.failed++;
        await logSecurityEvent({ type: "external.failed", subject: "supabase.collab_reminder_preferences", actorId: person.id, details: { reason: "read_failed" } });
        continue;
      }
      if (pref?.subscribed !== true) {
        result.skipped++;
        continue;
      }

      const { data: dueRows, error: dueError } = await admin.rpc("collab_reminders_due", { p_person: person.id, p_from: from, p_to: to });
      if (dueError) {
        result.failed++;
        await logSecurityEvent({ type: "external.failed", subject: "supabase.collab_reminders_due", actorId: person.id, details: { reason: "read_failed" } });
        continue;
      }
      const due = (dueRows ?? []) as UpcomingCollabEvent[];
      if (due.length === 0) {
        result.skipped++;
        continue;
      }

      // Claim each event for this person. A conflict (23505) = another run has it: leave it out.
      const events: UpcomingCollabEvent[] = [];
      for (const e of due) {
        const { error } = await admin.from("collab_reminder_sends").insert({ event_id: e.event_id, person_id: person.id });
        if (!error) {
          claimed.push(e.event_id);
          events.push(e);
        } else if (error.code !== "23505") {
          await logSecurityEvent({ type: "external.failed", subject: "supabase.collab_reminder_claim", actorId: person.id, details: { reason: "claim_failed" } });
        }
      }
      if (events.length === 0) {
        result.duplicates++;
        continue;
      }

      // The app-wide email budget (Resend quota and sender reputation); takeBudget logs a refusal.
      if (!(await takeBudget(SHARED_BUDGETS.emailsSent))) {
        result.skipped++;
        continue;
      }
      // The person's own signed unsubscribe link; without a valid https SITE_URL there is none, so no email.
      const links = buildUnsubscribeLinks(process.env.SITE_URL, unsubscribeSecret, person.id, "collab_reminders");
      if (!links) {
        result.skipped++;
        continue;
      }
      const email = buildCollabReminderEmail({
        displayName: account.display_name as string | null,
        events,
        siteUrl: process.env.SITE_URL,
        unsubscribeUrl: links.page,
        postalAddress: cleanPostalAddress(process.env.DIGEST_POSTAL_ADDRESS),
      });
      const sent = await sendResendEmail({
        apiKey,
        from: process.env.RESEND_FROM_EMAIL,
        email: { to: person.email, ...email, headers: unsubscribeHeaders(links.oneClick) },
      });
      if (sent.ok) {
        sentOk = true;
        result.sent++;
        await logSecurityEvent({ type: "collab.reminder_sent", actorId: person.id, details: { events: events.length } });
      } else {
        result.failed++;
        await logSecurityEvent({ type: "external.failed", subject: "resend", details: { reason: sent.reason, feature: "collab_reminders" } });
      }
    } catch {
      result.failed++;
      await logSecurityEvent({ type: "external.failed", subject: "collab_reminders", actorId: person.id, details: { reason: "exception" } });
    } finally {
      // Give the claims back unless the email went out, so the next run can try again.
      if (!sentOk && claimed.length > 0) {
        const { error } = await admin.from("collab_reminder_sends").delete().eq("person_id", person.id).in("event_id", claimed);
        if (error) await logSecurityEvent({ type: "external.failed", subject: "supabase.collab_reminder_claim", actorId: person.id, details: { reason: "release_failed" } });
      }
    }
  }
  return { status: "done", ...result };
}
