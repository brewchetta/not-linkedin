// The Match program page: shows current job postings (from the JobYap API)
// ranked by how much of what the job asks for you already cover. Skills the job
// treats as "required" count more than "nice to have" ones (see src/lib/match.ts).
//
// Why a Server Component? Everything here happens on the server: we read the
// signed-in person's skills from Supabase, call JobYap, and score the jobs. The
// browser only receives finished HTML, so no API calls or skill data are exposed.
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getJobWithDescription, searchJobs, type JobWithDescription } from "@/lib/jobyap";
import { matchSkills, type MatchResult } from "@/lib/match";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";

// A job together with its match details. `score` is copied out as a plain number
// (MatchResult.score can be null, but we only keep jobs that have a real score here).
type Scored = { job: JobWithDescription; match: MatchResult; score: number };

export default async function MatchesPage({ searchParams }: PageProps<"/matches">) {
  // In Next.js 16, searchParams is a Promise, so we `await` it.
  const sp = await searchParams;

  const supabase = await createClient();
  // The proxy already sends signed-out visitors to /login; this check is a second
  // lock (and gives TypeScript a real user id).
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const uid = auth.user.id;

  // Only people have skills. Companies get a short explanation instead.
  const { data: account } = await supabase.from("accounts").select("account_type").eq("id", uid).single();
  if (account?.account_type !== "person") {
    return (
      <>
        <h1>Job matches</h1>
        <p>Matching is for people: it compares a person&apos;s skills with job postings.</p>
      </>
    );
  }

  // Load, in parallel: the person's own skills, every skill name we know about
  // (the "vocabulary" used to spot which skills a job asks for), and their most
  // recent job title. We list columns explicitly and never touch
  // `people.is_job_seeking` (private).
  const [{ data: skillRows }, { data: vocabRows }, { data: latestExp }] = await Promise.all([
    supabase.from("person_skills").select("skills(name)").eq("person_id", uid),
    supabase.from("skills").select("name").limit(1000),
    supabase
      .from("work_experiences")
      .select("title")
      .eq("person_id", uid)
      .order("start_date", { ascending: false })
      .limit(1),
  ]);
  const skills = (skillRows ?? [])
    .map((r) => (r.skills as unknown as { name: string } | null)?.name)
    .filter((n): n is string => Boolean(n));
  const vocabulary = (vocabRows ?? []).map((r) => r.name as string);

  // What to search for: whatever was typed in the box; on the first visit (no
  // `q` in the URL at all) we start from the person's latest job title.
  const q = typeof sp.q === "string" ? sp.q.trim() : (latestExp?.[0]?.title ?? "");

  let jobs: Awaited<ReturnType<typeof searchJobs>> = null;
  let scored: Scored[] = [];
  const unscored: { job: JobWithDescription; reason: string }[] = [];

  // Each search calls JobYap, and every posting we haven't cached yet costs one more call
  // (up to a dozen). One person's searches are limited per hour (see perAccountBudget), so a
  // single account can't use up our traffic allowance or hammer JobYap.
  let searchedTooOften = false;

  // Don't call the API at all if there is nothing to match yet.
  if (skills.length > 0) {
    searchedTooOften = !(await takeBudget(perAccountBudget.jobSearch(uid)));
    jobs = searchedTooOften ? null : await searchJobs(q);
    if (jobs) {
      // Fetch all descriptions at the same time (Promise.all) instead of one after
      // another. Cached ones come from our database, so this is usually fast.
      const full = await Promise.all(jobs.map((j) => getJobWithDescription(j)));
      for (const job of full) {
        if (!job) continue;
        if (!job.description) {
          unscored.push({ job, reason: "no description available" });
          continue;
        }
        const match = matchSkills({ mySkills: skills, vocabulary, jobTitle: job.title, description: job.description });
        // score === null: the description mentions none of the skills we know, so
        // a score would be meaningless. List it separately instead of showing 0%.
        if (match.score === null) unscored.push({ job, reason: "no known skills mentioned" });
        else scored.push({ job, match, score: match.score });
      }
      // Best match first.
      scored = scored.sort((a, b) => b.score - a.score);
    }
  }

  return (
    <>
      <h1>Job matches</h1>
      <p>
        Postings ranked by how much of what the job asks for you already have. Skills a posting calls
        &ldquo;required&rdquo; count more than &ldquo;nice to have&rdquo; ones.
      </p>

      {skills.length === 0 ? (
        // Nothing to match against yet: point the person at the profile editor.
        <p>
          You haven&apos;t added any skills yet. <Link href="/profile/edit">Add some on your profile</Link> and we&apos;ll
          match them to open jobs.
        </p>
      ) : (
        <>
          {/* A plain GET form: submitting puts the text in the URL as ?q=..., which
              this page reads back above. No JavaScript needed. */}
          <form>
            <input name="q" defaultValue={q} placeholder="Job title, e.g. designer" />{" "}
            <button type="submit">Search jobs</button>
          </form>

          {searchedTooOften && (
            <p role="alert">You&apos;ve searched a lot in the last hour. Please wait a little and try again.</p>
          )}
          {jobs === null && !searchedTooOften && (
            <p role="alert">Couldn&apos;t reach the job board just now. Try again in a minute.</p>
          )}
          {jobs && scored.length + unscored.length === 0 && <p>No postings found. Try a different search.</p>}

          <ul className="mt-6 space-y-4">
            {scored.map(({ job, match, score }) => (
              <li key={job.id} className="list-none rounded-2xl border border-white/15 bg-ink-soft p-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <a href={job.url} target="_blank" rel="noopener noreferrer" className="text-lg font-bold">
                      {job.title}
                    </a>
                    <p className="m-0 text-sm text-white/70">
                      {job.company}
                      {job.locations.length > 0 && ` · ${job.locations.join(", ")}`}
                      {job.salary && ` · ${job.salary}`}
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full bg-lime-pop px-3 py-1 text-sm font-bold text-ink">
                    {score}% match
                  </span>
                </div>
                {/* The JOB's skills, most important first: ones you have are green with a
                    check; ones you lack are grey. "required" is spelled out so you can see
                    which gaps matter most. */}
                <p className="mt-3 flex flex-wrap gap-2">
                  {match.covered.map((s) => (
                    <span key={s.name} className="rounded-full bg-lime-pop/20 px-3 py-1 text-sm text-lime-pop">
                      ✓ {s.name}
                      {s.tier === "required" && " (required)"}
                    </span>
                  ))}
                  {match.missing.map((s) => (
                    <span key={s.name} className="rounded-full bg-white/10 px-3 py-1 text-sm text-white/60">
                      {s.name}
                      {s.tier === "required" && " (required)"}
                      {s.tier === "preferred" && " (nice to have)"}
                    </span>
                  ))}
                </p>
                {job.applyUrl && (
                  <p className="m-0 mt-2 text-sm">
                    <a href={job.applyUrl} target="_blank" rel="noopener noreferrer">
                      Apply →
                    </a>
                  </p>
                )}
              </li>
            ))}
          </ul>

          {unscored.length > 0 && (
            <>
              <h2 className="mt-8">Couldn&apos;t score these</h2>
              <ul>
                {unscored.map(({ job, reason }) => (
                  <li key={job.id}>
                    <a href={job.url} target="_blank" rel="noopener noreferrer">
                      {job.title}
                    </a>{" "}
                    at {job.company} ({reason})
                  </li>
                ))}
              </ul>
            </>
          )}

          {/* Credit the data source and link back to it. */}
          <p className="mt-8 text-sm text-white/50">
            Job data from{" "}
            <a href="https://jobyap.com" target="_blank" rel="noopener noreferrer">
              JobYap
            </a>
            .
          </p>
        </>
      )}
    </>
  );
}
