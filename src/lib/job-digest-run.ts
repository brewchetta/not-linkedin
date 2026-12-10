// One run of the job-match email: find the people who may get it, work out their best job matches
// (the same way the /matches page does), and email them. Called by the cron route
// (src/app/api/cron/job-match-digest/route.ts), which a GitHub Actions schedule triggers.
//
// WHY THE SERVICE-ROLE KEY
// There is no signed-in user here: a scheduled job has no browser and no session cookie. So we
// use the admin client (service role, bypasses Row Level Security) and, because it bypasses
// the safety net, WE do the checking: only addresses on the allowlist (job-digest.ts) are
// considered, only confirmed emails, only person accounts, and every query is filtered by that
// person's own id. Like the rest of the app, we list columns explicitly and never read
// `people.is_job_seeking` or `open_to_matches`.
//
// WHAT IT NEVER DOES
// Throw (one person's failure must not stop the others, and the route must always answer), log
// an email address, or log job text or skills. The result it returns is counts only.
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { getJobWithDescription, searchJobs, type JobWithDescription } from "@/lib/jobyap";
import { matchSkills } from "@/lib/match";
import { takeBudget } from "@/lib/api-budget";
import { SHARED_BUDGETS, perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { isAllowedDigestRecipient, pickDigestJobs } from "@/lib/job-digest";
import { buildJobDigestEmail, type DigestJob } from "@/lib/job-digest-email";
import { sendResendEmail } from "@/lib/email-send";

type Admin = NonNullable<ReturnType<typeof createAdminClient>>;

// What a run reports back: counts only, so the cron response and the logs can never leak who
// got what.
export type DigestRunResult =
  | { status: "not_configured" }
  | { status: "done"; considered: number; sent: number; skipped: number; failed: number };

// How many pages of users to scan when looking for the allowlisted addresses (200 per page).
// A hard cap so a huge user table can't make one run take forever.
const MAX_USER_PAGES = 25;
const USERS_PER_PAGE = 200;

// Finds the auth users whose (confirmed) email is on the allowlist. Supabase has no "find user
// by email" admin call, so we page through the list and filter ourselves.
async function findRecipients(admin: Admin): Promise<{ id: string; email: string }[]> {
  const found: { id: string; email: string }[] = [];
  for (let page = 1; page <= MAX_USER_PAGES; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: USERS_PER_PAGE });
    if (error || !data) break;
    for (const user of data.users) {
      // Only a CONFIRMED email: otherwise someone could sign up with an allowlisted address they
      // don't own and we would mail it (harmless here, but the habit is a good one).
      if (user.email && user.email_confirmed_at && isAllowedDigestRecipient(user.email)) {
        found.push({ id: user.id, email: user.email });
      }
    }
    if (data.users.length < USERS_PER_PAGE) break; // last page
  }
  return found;
}

// The person's best matches, or [] when there is nothing to recommend. Mirrors src/app/matches
// /page.tsx: search JobYap by the person's latest job title, fetch the descriptions, score each
// against the person's skills.
async function bestMatchesFor(admin: Admin, uid: string): Promise<DigestJob[]> {
  const [{ data: skillRows }, { data: vocabRows }, { data: latestExp }] = await Promise.all([
    admin.from("person_skills").select("skills(name)").eq("person_id", uid),
    admin.from("skills").select("name").limit(1000),
    admin.from("work_experiences").select("title").eq("person_id", uid).order("start_date", { ascending: false }).limit(1),
  ]);
  const skills = (skillRows ?? [])
    .map((r) => (r.skills as unknown as { name: string } | null)?.name)
    .filter((n): n is string => Boolean(n));
  if (skills.length === 0) return []; // nothing to match against
  const vocabulary = (vocabRows ?? []).map((r) => r.name as string);

  // The same per-person search limit the /matches page uses, so this can't be used to hammer JobYap.
  if (!(await takeBudget(perAccountBudget.jobSearch(uid)))) return [];
  const jobs = await searchJobs(latestExp?.[0]?.title ?? "");
  if (!jobs) return [];

  const full = (await Promise.all(jobs.map((j) => getJobWithDescription(j)))).filter(
    (j): j is JobWithDescription => j !== null && Boolean(j.description),
  );
  const scored: DigestJob[] = [];
  for (const job of full) {
    const match = matchSkills({ mySkills: skills, vocabulary, jobTitle: job.title, description: job.description! });
    // null = the description mentions no skill we know, so a percentage would mean nothing.
    if (match.score === null) continue;
    scored.push({
      title: job.title,
      company: job.company,
      locations: job.locations,
      salary: job.salary,
      url: job.url,
      applyUrl: job.applyUrl,
      score: match.score,
      covered: match.covered.map((s) => ({ name: s.name, tier: s.tier })),
      missing: match.missing.map((s) => ({ name: s.name, tier: s.tier })),
    });
  }
  return pickDigestJobs(scored);
}

export async function runJobMatchDigest(): Promise<DigestRunResult> {
  const admin = createAdminClient();
  const apiKey = process.env.RESEND_API_KEY;
  if (!admin || !apiKey) return { status: "not_configured" };

  const result = { considered: 0, sent: 0, skipped: 0, failed: 0 };

  let recipients: { id: string; email: string }[] = [];
  try {
    recipients = await findRecipients(admin);
  } catch {
    await logSecurityEvent({ type: "external.failed", subject: "supabase.digest_recipients", details: { reason: "exception" } });
    return { status: "done", ...result, failed: 1 };
  }

  for (const person of recipients) {
    result.considered++;
    try {
      // Only people (companies have no skills to match).
      const { data: account } = await admin
        .from("accounts")
        .select("account_type, display_name")
        .eq("id", person.id)
        .maybeSingle();
      if (account?.account_type !== "person") {
        result.skipped++;
        continue;
      }

      const jobs = await bestMatchesFor(admin, person.id);
      if (jobs.length === 0) {
        result.skipped++;
        continue;
      }

      // Resend's quota and our sender reputation are shared by the whole app (see
      // SHARED_BUDGETS.emailsSent); takeBudget logs the refusal itself.
      if (!(await takeBudget(SHARED_BUDGETS.emailsSent))) {
        result.skipped++;
        continue;
      }

      const email = buildJobDigestEmail({
        displayName: account.display_name as string | null,
        jobs,
        // Optional, server-only: the website's public address, for the "See all" button.
        siteUrl: process.env.SITE_URL,
      });
      const sent = await sendResendEmail({
        apiKey,
        from: process.env.RESEND_FROM_EMAIL,
        email: { to: person.email, ...email },
      });
      if (sent.ok) {
        result.sent++;
        await logSecurityEvent({ type: "digest.sent", actorId: person.id, details: { jobs: jobs.length } });
      } else {
        result.failed++;
        await logSecurityEvent({ type: "external.failed", subject: "resend", details: { reason: sent.reason, feature: "job_digest" } });
      }
    } catch {
      // One person's problem must not stop the rest of the run.
      result.failed++;
      await logSecurityEvent({ type: "external.failed", subject: "job_digest", actorId: person.id, details: { reason: "exception" } });
    }
  }
  return { status: "done", ...result };
}
