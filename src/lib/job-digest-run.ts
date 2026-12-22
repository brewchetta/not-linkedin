// One run of the job-match email: find the people who may get it, work out their best job matches
// (the same way the /matches page does), and email them. Called by the two cron routes
// (src/app/api/cron/job-match-digest/route.ts for the real daily run and .../job-match-digest-test/
// route.ts for the test run), which Vercel Schedules trigger (see vercel.json).
//
// ONCE A DAY, EVEN IF THE SCHEDULER MISBEHAVES
// Vercel can deliver the same run twice or run two copies at once. Before doing any work for a
// person, the run "claims" (person, New York day, kind) in the `job_digest_sends` table
// (job-digest-claim.ts, migration 0030). A person already claimed is skipped and counted as a
// duplicate. The claim is kept only when the email was really accepted by Resend; otherwise it
// is given back so a manual run can try again.
//
// ONLY THE ALLOWLIST GETS EMAIL
// The allowlist (job-digest.ts) is checked twice: when the recipients are collected, and again
// right before the claim and the send, so a future change to the first step can't quietly
// widen who gets mailed.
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
import { digestDay, digestSubject, isAllowedDigestRecipient, pickDigestJobs, type DigestKind } from "@/lib/job-digest";
import { claimDigest, releaseDigest, type DigestClaim, type DigestClaimStore } from "@/lib/job-digest-claim";
import { buildJobDigestEmail, type DigestJob } from "@/lib/job-digest-email";
import { sendResendEmail } from "@/lib/email-send";
import { buildUnsubscribeLinks, cleanPostalAddress, unsubscribeHeaders } from "@/lib/unsubscribe";
import {
  PENDING_SECTION_SOURCES,
  discussedStoriesSection,
  watchedListingsSection,
  watchedHeadlinesSection,
  type WatchedHeadline,
  NEW_WINDOW_HOURS,
  type DigestSection,
  type DiscussedStory,
  type WatchedListing,
} from "@/lib/job-digest-sections";

type Admin = NonNullable<ReturnType<typeof createAdminClient>>;

// What a run reports back: counts only, so the cron response and the logs can never leak who
// got what. `duplicates` = people whose email for today was already claimed (a repeat delivery
// of the same run, an overlapping run, or an email already sent today).
export type DigestRunResult =
  | { status: "not_configured" }
  | { status: "done"; considered: number; sent: number; skipped: number; failed: number; duplicates: number };

// The real claim store: rows in `job_digest_sends`, written with the admin client (service role,
// the only role with access to that table). The decision logic is in job-digest-claim.ts; this
// only translates Supabase's `{ error }` answers into the shape that file expects.
function claimStore(admin: Admin): DigestClaimStore {
  const row = (c: DigestClaim) => ({ person_id: c.personId, digest_day: c.day, kind: c.kind });
  return {
    async insert(claim) {
      const { error } = await admin.from("job_digest_sends").insert(row(claim));
      return error ? { ok: false, code: error.code ?? null } : { ok: true };
    },
    async remove(claim) {
      const { error } = await admin
        .from("job_digest_sends")
        .delete()
        .eq("person_id", claim.personId)
        .eq("digest_day", claim.day)
        .eq("kind", claim.kind);
      return !error;
    },
  };
}

// How many pages of users to scan when looking for the allowlisted addresses (200 per page).
// A hard cap so a huge user table can't make one run take forever.
const MAX_USER_PAGES = 25;
const USERS_PER_PAGE = 200;

// Finds the auth users whose (confirmed) email is on the allowlist. Supabase has no "find user
// by email" admin call, so we page through the list and filter ourselves. Exported for the collab
// reminder run (collab-reminders-run.ts), which mails the SAME allowlist during the test phase.
export async function findRecipients(admin: Admin): Promise<{ id: string; email: string }[]> {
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

// ---------- Extra sections (see job-digest-sections.ts for the design) ----------

// Everything a section source may need. `admin` bypasses RLS, so each source must filter by
// `personId` itself and read only what that person is allowed to see.
type SectionContext = { admin: Admin; personId: string; now: Date; site: string | undefined };

// A source loads the data for ONE person and returns a finished section, or null for "nothing to
// say". To add a section: write a pure function in job-digest-sections.ts and add a source here.
type SectionSource = { id: string; load: (ctx: SectionContext) => Promise<DigestSection | null> };

// New listings at companies the person watches. The watchlist is PRIVATE (migration 0031: only its
// owner may read it), so it is read here with the person's own id and the result goes only to
// that person's own inbox. Never logged (the log only gets counts).
async function loadWatchedListings({ admin, personId, now, site }: SectionContext): Promise<DigestSection | null> {
  const { data: entries } = await admin.from("watchlist_entries").select("company_id").eq("account_id", personId).limit(100);
  const companyIds = (entries ?? []).map((e) => e.company_id as string);
  if (companyIds.length === 0) return null;

  const since = new Date(now.getTime() - NEW_WINDOW_HOURS * 60 * 60 * 1000).toISOString();
  const [{ data: listingRows }, { data: names }] = await Promise.all([
    admin
      .from("job_listings")
      .select("id, title, company_id, created_at")
      .in("company_id", companyIds)
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(200),
    admin.from("accounts").select("id, display_name").in("id", companyIds),
  ]);
  const nameOf = new Map((names ?? []).map((n) => [n.id as string, n.display_name as string]));
  const listings: WatchedListing[] = (listingRows ?? []).map((l) => ({
    jobId: l.id as string,
    title: l.title as string,
    companyName: nameOf.get(l.company_id as string) ?? "A company you watch",
    createdAt: l.created_at as string,
  }));
  return watchedListingsSection(listings, now, site);
}

// Fresh headlines about watched companies that are listed on a stock exchange (only those have
// stored CNBC stories). Reads only the STORED stories (news_stories), never CNBC or Claude, so it
// costs no outside budget. Same private watchlist rule as above.
async function loadWatchedHeadlines({ admin, personId, now, site }: SectionContext): Promise<DigestSection | null> {
  const { data: entries } = await admin.from("watchlist_entries").select("company_id").eq("account_id", personId).limit(100);
  const companyIds = (entries ?? []).map((e) => e.company_id as string);
  if (companyIds.length === 0) return null;
  const [{ data: companies }, { data: names }] = await Promise.all([
    admin.from("companies").select("account_id, stock_ticker").in("account_id", companyIds).not("stock_ticker", "is", null),
    admin.from("accounts").select("id, display_name").in("id", companyIds),
  ]);
  const nameOf = new Map((names ?? []).map((n) => [n.id as string, n.display_name as string]));
  // Stories belong to a ticker; two companies can share one.
  const companiesOfTicker = new Map<string, string[]>();
  for (const c of companies ?? []) {
    const list = companiesOfTicker.get(c.stock_ticker as string) ?? [];
    list.push(nameOf.get(c.account_id as string) ?? "A company you watch");
    companiesOfTicker.set(c.stock_ticker as string, list);
  }
  if (companiesOfTicker.size === 0) return null;

  const since = new Date(now.getTime() - NEW_WINDOW_HOURS * 60 * 60 * 1000).toISOString();
  const { data: stories } = await admin
    .from("news_stories")
    .select("id, title, ticker, first_seen_at")
    .in("ticker", [...companiesOfTicker.keys()])
    .is("archived_at", null)
    .gte("first_seen_at", since)
    .order("first_seen_at", { ascending: false })
    .limit(200);
  const headlines: WatchedHeadline[] = [];
  for (const st of stories ?? []) {
    for (const companyName of companiesOfTicker.get(st.ticker as string) ?? []) {
      headlines.push({ storyId: st.id as string, title: st.title as string, companyName, firstSeenAt: st.first_seen_at as string });
    }
  }
  return watchedHeadlinesSection(headlines, now, site);
}

// The stories people talked about most on the Happy Hour board. All of it is already visible to
// every signed-in user, and only counts and story titles are read: never post text, authors or
// aliases (board_posts.author_id is not even selected).
async function loadDiscussedStories({ admin, now, site }: SectionContext): Promise<DigestSection | null> {
  const since = new Date(now.getTime() - NEW_WINDOW_HOURS * 60 * 60 * 1000).toISOString();
  const { data: posts } = await admin.from("board_posts").select("thread_id").is("hidden_at", null).gte("created_at", since).limit(5000);
  const perThread = new Map<string, number>();
  for (const p of posts ?? []) perThread.set(p.thread_id as string, (perThread.get(p.thread_id as string) ?? 0) + 1);
  if (perThread.size === 0) return null;

  // Only story threads that are still visible (a user thread has story_id null and is skipped).
  const { data: threads } = await admin
    .from("board_threads")
    .select("id, story_id")
    .in("id", [...perThread.keys()])
    .not("story_id", "is", null)
    .is("hidden_at", null);
  const storyOfThread = new Map((threads ?? []).map((t) => [t.id as string, t.story_id as string]));
  if (storyOfThread.size === 0) return null;
  const { data: stories } = await admin.from("news_stories").select("id, title").in("id", [...storyOfThread.values()]);
  const titleOf = new Map((stories ?? []).map((s) => [s.id as string, s.title as string]));

  const found: DiscussedStory[] = [];
  for (const [threadId, storyId] of storyOfThread) {
    const title = titleOf.get(storyId);
    if (title) found.push({ storyId, title, postCount: perThread.get(threadId) ?? 0 });
  }
  return discussedStoriesSection(found, site);
}

// STUBS for sections whose data does not exist yet (see PENDING_SECTION_SOURCES). They return
// nothing on purpose: no fake data, and no database call to a table that is not there. When the
// feature lands, replace the body with a real, per-person query, and remove the pending entry.
//   calendar_reminders: events the person opted in to remind them about (session "calendar")
//   signup_confirmations: the person's own workshop / volunteer sign-ups (session "signup")
const pendingSource = (id: string): SectionSource => ({ id, load: async () => null });

const SECTION_SOURCES: SectionSource[] = [
  { id: "watched_listings", load: loadWatchedListings },
  { id: "watched_headlines", load: loadWatchedHeadlines },
  { id: "discussed_stories", load: loadDiscussedStories },
  ...PENDING_SECTION_SOURCES.map((p) => pendingSource(p.id)),
];

// Runs every source for one person. A source that throws is logged (fixed reason, never its
// message) and left out: one broken section must not stop the email or the other sections.
async function loadSections(ctx: SectionContext): Promise<DigestSection[]> {
  const sections: DigestSection[] = [];
  for (const source of SECTION_SOURCES) {
    try {
      const section = await source.load(ctx);
      if (section && section.items.length > 0) sections.push(section);
    } catch {
      await logSecurityEvent({ type: "external.failed", subject: "job_digest_section", actorId: ctx.personId, details: { reason: "exception", section: source.id } });
    }
  }
  return sections;
}

// `kind` says which schedule started this run: "daily" (the default, the real one) or "test" (the
// extra test schedule, whose emails say [TEST] in the subject and have their own once-a-day claim).
export async function runJobMatchDigest(kind: DigestKind = "daily"): Promise<DigestRunResult> {
  const admin = createAdminClient();
  const apiKey = process.env.RESEND_API_KEY;
  // No unsubscribe secret = no way to put a working unsubscribe link in the email, and we never
  // send these emails without one, so the whole run is "not configured".
  const unsubscribeSecret = process.env.DIGEST_UNSUBSCRIBE_SECRET;
  if (!admin || !apiKey || !unsubscribeSecret || unsubscribeSecret.length < 16) return { status: "not_configured" };

  const result = { considered: 0, sent: 0, skipped: 0, failed: 0, duplicates: 0 };
  const store = claimStore(admin);
  // One day for the whole run, so a run that straddles midnight can't claim two different days.
  const day = digestDay(new Date());

  let recipients: { id: string; email: string }[] = [];
  try {
    recipients = await findRecipients(admin);
  } catch {
    await logSecurityEvent({ type: "external.failed", subject: "supabase.digest_recipients", details: { reason: "exception" } });
    return { status: "done", ...result, failed: 1 };
  }

  for (const person of recipients) {
    result.considered++;
    // Set to true only once Resend has accepted the email; the claim is given back otherwise.
    let keepClaim = false;
    let claimed = false;
    const claim: DigestClaim = { personId: person.id, day, kind };
    try {
      // Second allowlist check (the first is in findRecipients): the claim and the send must
      // never happen for an address that isn't on the list, whatever the step before did.
      if (!isAllowedDigestRecipient(person.email)) {
        result.skipped++;
        continue;
      }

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

      // OPT-IN: send only to people who turned the daily email on (a row in email_preferences
      // with subscribed = true; no row = not subscribed). This is checked before the claim, so
      // an unsubscribed person never gets one. If we can't READ the preference we send nothing
      // (fail closed): emailing someone who opted out is worse than skipping a day.
      const { data: pref, error: prefError } = await admin
        .from("email_preferences")
        .select("subscribed")
        .eq("account_id", person.id)
        .eq("topic", "daily_digest")
        .maybeSingle();
      if (prefError) {
        result.failed++;
        await logSecurityEvent({ type: "external.failed", subject: "supabase.digest_preferences", actorId: person.id, details: { reason: "read_failed" } });
        continue;
      }
      if (pref?.subscribed !== true) {
        result.skipped++;
        continue;
      }

      // Claim today's email BEFORE the expensive work. "already" = a duplicate or overlapping
      // run has it (or it was sent today). "error" = we can't tell, so we send nothing: the
      // claim is the only protection against a double email.
      const claimResult = await claimDigest(store, claim);
      if (claimResult === "already") {
        result.duplicates++;
        continue;
      }
      if (claimResult === "error") {
        result.failed++;
        await logSecurityEvent({ type: "external.failed", subject: "supabase.digest_claim", actorId: person.id, details: { reason: "claim_failed" } });
        continue;
      }
      claimed = true;

      const jobs = await bestMatchesFor(admin, person.id);
      // The extra sections can carry an email on a day with no job matches.
      const now = new Date();
      const sections = await loadSections({ admin, personId: person.id, now, site: process.env.SITE_URL });
      if (jobs.length === 0 && sections.length === 0) {
        result.skipped++;
        continue;
      }

      // Resend's quota and our sender reputation are shared by the whole app (see
      // SHARED_BUDGETS.emailsSent); takeBudget logs the refusal itself.
      if (!(await takeBudget(SHARED_BUDGETS.emailsSent))) {
        result.skipped++;
        continue;
      }

      // The person's own unsubscribe links (signed, see unsubscribe.ts). Without a valid https
      // SITE_URL we can't build one, and then we send nothing rather than an email with no way out.
      const links = buildUnsubscribeLinks(process.env.SITE_URL, unsubscribeSecret, person.id, "daily_digest");
      if (!links) {
        result.skipped++;
        continue;
      }
      const email = buildJobDigestEmail({
        displayName: account.display_name as string | null,
        jobs,
        // Optional, server-only: the website's public address, for the "See all" button.
        siteUrl: process.env.SITE_URL,
        sections,
        unsubscribeUrl: links.page,
        // Set DIGEST_POSTAL_ADDRESS to the real mailing address before opening the email to
        // anyone beyond the allowlist (US law). Missing -> the line is left out.
        postalAddress: cleanPostalAddress(process.env.DIGEST_POSTAL_ADDRESS),
      });
      const sent = await sendResendEmail({
        apiKey,
        from: process.env.RESEND_FROM_EMAIL,
        // The test run's subject starts with [TEST] so it can't be mistaken for the real one.
        email: { to: person.email, ...email, subject: digestSubject(kind, email.subject), headers: unsubscribeHeaders(links.oneClick) },
      });
      if (sent.ok) {
        keepClaim = true;
        result.sent++;
        await logSecurityEvent({ type: "digest.sent", actorId: person.id, details: { jobs: jobs.length, sections: sections.length, kind } });
      } else {
        result.failed++;
        await logSecurityEvent({ type: "external.failed", subject: "resend", details: { reason: sent.reason, feature: "job_digest" } });
      }
    } catch {
      // One person's problem must not stop the rest of the run.
      result.failed++;
      await logSecurityEvent({ type: "external.failed", subject: "job_digest", actorId: person.id, details: { reason: "exception" } });
    } finally {
      // Give the claim back unless the email went out (skipped, refused, failed or crashed), so a
      // manual run later today can try again. If even that fails, the worst case is one skipped
      // email, never a double one; note it in the log.
      if (claimed && !keepClaim && !(await releaseDigest(store, claim))) {
        await logSecurityEvent({ type: "external.failed", subject: "supabase.digest_claim", actorId: person.id, details: { reason: "release_failed" } });
      }
    }
  }
  return { status: "done", ...result };
}
