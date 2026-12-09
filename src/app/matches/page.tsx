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

// The colours of a card's percentage block, by how good the match is: 70%+ yellow, 40%+ bone,
// anything lower a black block with a bone outline. Ink text on yellow/bone and bone text on
// black all pass contrast. (Pure decoration of a number the page also prints, so nothing is
// lost if someone can't tell the colours apart.) The class names are written out in full
// because Tailwind only generates classes it can find as complete strings in the source.
function scoreBlock(score: number): string {
  if (score >= 70) return "bg-acid text-ink";
  if (score >= 40) return "bg-bone text-ink";
  return "border-4 border-bone bg-ink text-bone";
}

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
      {/* The page header is a full-width red poster block with a giant headline. The negative
          margins (-mx-6 -mt-8) pull it out to the edges of the page column, cancelling the
          padding the layout adds around <main>; the same px-6 puts the text back in line. */}
      <section className="on-light -mx-6 -mt-8 mb-12 border-b-[6px] border-ink bg-signal px-6 py-14 text-ink">
        <p className="label-mono mb-4">Ranked by how much of the job you already cover</p>
        <h1 className="m-0 text-[clamp(4rem,13vw,10rem)] leading-[0.85]">
          Job
          <br />
          matches
        </h1>
        <p className="mb-0 mt-8 max-w-xl text-xl font-semibold leading-snug">
          No vibes. Postings are ranked by how much of what the job asks for you already have. Skills a posting calls
          &ldquo;required&rdquo; count more than &ldquo;nice to have&rdquo; ones.
        </p>
      </section>

      {skills.length === 0 ? (
        // Nothing to match against yet: point the person at the profile editor.
        <p className="max-w-xl text-lg">
          You haven&apos;t added any skills yet. <Link href="/profile/edit">Add some on your profile</Link> and we&apos;ll
          match them to open jobs.
        </p>
      ) : (
        <>
          {/* A plain GET form: submitting puts the text in the URL as ?q=..., which
              this page reads back above. No JavaScript needed. */}
          <form className="flex flex-wrap items-center gap-4">
            <label htmlFor="job-search" className="sr-only">
              Job title
            </label>
            <input id="job-search" name="q" defaultValue={q} placeholder="Job title, e.g. designer" className="min-w-64 flex-1" />
            <button type="submit" className="btn-punk [--shadow:var(--color-signal)]">
              Search jobs
            </button>
          </form>

          {searchedTooOften && (
            <p role="alert">You&apos;ve searched a lot in the last hour. Please wait a little and try again.</p>
          )}
          {jobs === null && !searchedTooOften && (
            <p role="alert">Couldn&apos;t reach the job board just now. Try again in a minute.</p>
          )}
          {jobs && scored.length + unscored.length === 0 && <p>No postings found. Try a different search.</p>}

          {/* One card per job, best match first. Each card is a row: a big percentage "block" on
              the left (yellow for strong matches, bone for middling, outlined for weak ones) and the
              job details on the right. On hover the card lifts and a yellow hard shadow appears. */}
          <ul className="mt-10 space-y-10 p-0">
            {scored.map(({ job, match, score }, i) => (
              <li
                key={job.id}
                className="flex list-none flex-wrap gap-x-9 gap-y-6 border-4 border-bone bg-ink p-6 transition hover:-translate-x-1 hover:-translate-y-1 hover:shadow-[12px_12px_0_var(--color-acid)] sm:p-8"
              >
                <div className={`flex w-full flex-col justify-between gap-3 p-4 sm:w-48 ${scoreBlock(score)}`}>
                  {/* `i + 1` is the rank, because the list is already sorted best first. */}
                  <span className="label-mono">#{i + 1} match</span>
                  <span className="font-display text-[6.5rem] leading-[0.9]">
                    {score}
                    <span className="text-5xl">%</span>
                  </span>
                </div>
                <div className="min-w-0 flex-1 basis-80">
                  <h2 className="m-0 text-[clamp(2.25rem,4.6vw,3.75rem)] leading-none">
                    <a href={job.url} target="_blank" rel="noopener noreferrer" className="text-bone no-underline hover:text-acid">
                      {job.title}
                    </a>
                  </h2>
                  <p className="label-mono mb-0 mt-3 text-muted">
                    {job.company}
                    {job.locations.length > 0 && ` / ${job.locations.join(", ")}`}
                    {job.salary && ` / ${job.salary}`}
                  </p>
                  {/* The JOB's skills, most important first: ones you have are solid yellow with a
                      check; ones you lack are dashed outlines. "required" is spelled out in words (not
                      only by style) so you can see which gaps matter most. */}
                  <p className="mb-6 mt-5 flex flex-wrap gap-2.5">
                    {match.covered.map((s) => (
                      <span key={s.name} className="chip chip-on">
                        ✓ {s.name}
                        {s.tier === "required" && " (required)"}
                      </span>
                    ))}
                    {match.missing.map((s) => (
                      <span key={s.name} className="chip chip-off">
                        {s.name}
                        {s.tier === "required" && " (required)"}
                        {s.tier === "preferred" && " (nice to have)"}
                      </span>
                    ))}
                  </p>
                  {job.applyUrl && (
                    <a
                      href={job.applyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn-punk [--shadow:var(--color-signal)]"
                    >
                      Apply →
                    </a>
                  )}
                </div>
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
