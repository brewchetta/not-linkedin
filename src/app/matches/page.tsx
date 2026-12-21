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
import { LiveResults, LiveSearch, LiveSearchForm } from "../_components/LiveSearch";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Job matches" };

// A job together with its match details. `score` is copied out as a plain number
// (MatchResult.score can be null, but we only keep jobs that have a real score here).
type Scored = { job: JobWithDescription; match: MatchResult; score: number };

// The face of a match card, by how good the match is (the "poster card" of the worker design
// system: ink, red or paper). 70%+ = the dark inverse card, 40%+ = the accent card, lower = a plain
// raised card with an outline. Every pairing passes contrast (paper on ink 16:1, paper on red-ink
// 5.1:1, ink on paper 17:1). The percentage is printed on every card, so nothing is lost if someone
// can't tell the colours apart. Class names are written out in full because Tailwind only generates
// classes it can find as complete strings in the source.
function scoreBlock(score: number): string {
  if (score >= 70) return "on-inverse";
  if (score >= 40) return "bg-accent text-on-accent";
  return "bg-raised text-fg ring-2 ring-line ring-inset";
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
      {/* The page header is a full-width poster block (the accent colour: red-ink on the worker side)
          with a giant headline. The negative margins pull it out to the edges of the page, cancelling
          the padding the layout adds around <main>; the matching px puts the text back in line.
          On phones (owner, Dec 18 2026) the block is compact so it AND the search box fit on one screen: less padding
          (`py-8`), a smaller headline (it starts at 3rem instead of 4rem), a tighter intro paragraph and a smaller gap
          under the block. The unprefixed classes are the phone sizes; the `sm:` ones are the original poster sizes. */}
      <section className="-mx-4 -mt-8 mb-6 bg-accent px-6 py-8 text-on-accent sm:-mx-12 sm:mb-12 sm:px-12 sm:py-14">
        <p className="eyebrow mb-3 sm:mb-4">Ranked by how much of the job you already cover</p>
        <h1 className="m-0 font-display text-[clamp(3rem,13vw,10rem)] leading-[0.85]">
          Job
          <br />
          matches
        </h1>
        <p className="mb-0 mt-4 max-w-[52ch] text-base leading-6 sm:mt-8 sm:text-[19px] sm:leading-[30px]">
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
          {/* A live-search form: submitting puts the text in the URL as ?q=..., which this page reads back
              above, and the new postings load in place without a page reload (see LiveSearch.tsx). It
              searches on submit only, NOT per keystroke, because every search spends one of the person's
              hourly job-search budget (perAccountBudget.jobSearch). Still a plain GET form without JavaScript. */}
          <LiveSearch>
          <LiveSearchForm action="/matches" className="flex flex-wrap items-center gap-4">
            <label htmlFor="job-search" className="sr-only">
              Job title
            </label>
            <input id="job-search" name="q" defaultValue={q} placeholder="Job title, e.g. designer" className="search-field min-w-64 flex-1" />
            <button type="submit" className="btn">
              Search jobs
            </button>
          </LiveSearchForm>

          {/* `summary` is read out by screen readers when the postings change in place (see LiveResults). */}
          <LiveResults summary={jobs ? (scored.length + unscored.length === 0 ? "No postings found" : `${scored.length + unscored.length} postings`) : undefined}>
          {searchedTooOften && (
            <p role="alert">You&apos;ve searched a lot in the last hour. Please wait a little and try again.</p>
          )}
          {jobs === null && !searchedTooOften && (
            <p role="alert">Couldn&apos;t reach the job board just now. Try again in a minute.</p>
          )}
          {jobs && scored.length + unscored.length === 0 && <p>No postings found. Try a different search.</p>}

          {/* The poster wall: one card per job, best match first, in a grid that wraps (one column on
              phones). Each card is a poster: the big percentage, the job title, the company line, the
              skill chips and the apply link. The card's colour comes from scoreBlock() above. */}
          <ul className="mt-10 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,22rem),1fr))] gap-6 p-0">
            {scored.map(({ job, match, score }, i) => (
              <li key={job.id} className={`flex flex-col gap-3 p-6 ${scoreBlock(score)} ${i === 0 ? "tilt-sm" : ""}`}>
                {/* `i + 1` is the rank, because the list is already sorted best first. */}
                <span className="eyebrow">#{i + 1} match</span>
                <span className="font-display text-[4.5rem] leading-[0.85]">
                  {score}
                  <span className="text-4xl">%</span>
                </span>
                <div className="min-w-0">
                  <h2 className="m-0 text-xl leading-tight">
                    {/* `text-current` keeps the title in the card's own text colour (light on the dark
                        and accent cards); the underline on hover shows it is a link. */}
                    <a href={job.url} target="_blank" rel="noopener noreferrer" className="text-current no-underline hover:text-current hover:underline">
                      {job.title}
                    </a>
                  </h2>
                  <p className="mb-0 mt-2 font-mono text-sm">
                    {job.company}
                    {job.locations.length > 0 && ` / ${job.locations.join(", ")}`}
                    {job.salary && ` / ${job.salary}`}
                  </p>
                  {/* The JOB's skills, most important first: ones you have are solid chips with a
                      check; ones you lack are dashed outlines. "required" is spelled out in words (not
                      only by style) so you can see which gaps matter most. */}
                  <p className="mb-5 mt-4 flex flex-wrap gap-2">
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
                      className="eyebrow text-current underline decoration-2 underline-offset-4 hover:text-current"
                    >
                      Apply <span aria-hidden="true">→</span>
                      <span className="sr-only"> for {job.title} (opens in a new tab)</span>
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
          <p className="mt-8 text-sm text-fg-soft">
            Job data from{" "}
            <a href="https://jobyap.com" target="_blank" rel="noopener noreferrer">
              JobYap
            </a>
            .
          </p>
          </LiveResults>
          </LiveSearch>
        </>
      )}
    </>
  );
}
