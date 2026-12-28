// A job posting listed on NotLinkedIn by a company.
//
// Everyone signed in can read the posting. The company that owns it ALSO sees its
// top candidate matches: the people whose skills best fit the job description.
// Only people who switched on "Let companies find me" ever appear (their opt-in is
// enforced inside the database function get_match_candidates, see migration 0006).
//
// Why a Server Component? Ranking happens here on the server, so the browser only
// receives the finished list. It never gets the full set of candidates.
import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { analyzeJob, rankCandidates, TOP_MATCH_COUNT } from "@/lib/match";
import { toMatchingText } from "@/lib/rich-text";
import Avatar from "../../_components/Avatar";
import RichText from "../../_components/RichText";
import ShareJob from "../../_components/ShareJob";
import { headers } from "next/headers";
import { jobSharePath } from "@/lib/job-share";
import { formatPay, payFromRow } from "@/lib/job-pay";
import { requestOrigin } from "@/lib/workboard-oauth";

// What get_match_candidates() returns for each person.
type Candidate = {
  id: string;
  handle: string;
  display_name: string;
  avatar_url: string | null;
  headline: string | null;
  skills: string[];
};

// The tab title is the posting's own title (WCAG 2.4.2). It is one tiny extra query (id and title only, the same
// row the page reads), and an unknown or malformed id falls back to a generic title: the page itself still 404s.
export async function generateMetadata({ params }: PageProps<"/jobs/[id]">) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return { title: "Job posting" };
  const supabase = await createClient();
  const { data } = await supabase.from("job_listings").select("title").eq("id", id).maybeSingle();
  return { title: data?.title ?? "Job posting" };
}


export default async function JobListingPage({ params }: PageProps<"/jobs/[id]">) {
  // In Next.js 16, params is a Promise, so we `await` it.
  const { id } = await params;
  // Listing ids are UUIDs. Anything else can't exist, and passing junk to the
  // database would only produce an error, so show "not found" straight away.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();

  const { data: listing } = await supabase
    .from("job_listings")
    .select("id, company_id, title, description, created_at, pay_min, pay_max, pay_period")
    .eq("id", id)
    .maybeSingle();
  if (!listing) notFound();

  const { data: company } = await supabase
    .from("accounts")
    .select("handle, display_name, avatar_url")
    .eq("id", listing.company_id)
    .single();

  // Only the company that posted the job gets the candidate list. This is a UI
  // decision: the real protection is inside the database function, which returns
  // rows to ANY company but never to a person.
  const isOwner = auth.user?.id === listing.company_id;

  // Work out the top candidates (owner only).
  let top: ReturnType<typeof rankCandidates<Candidate>> = [];
  let candidatesFailed = false;
  let jobSkillCount = 0;
  if (isOwner) {
    const [{ data: candidates, error }, { data: vocabRows }] = await Promise.all([
      supabase.rpc("get_match_candidates"),
      supabase.from("skills").select("name").limit(1000),
    ]);
    if (error) {
      candidatesFailed = true;
    } else {
      const people = (candidates ?? []) as Candidate[];
      // Read the description ONCE to see what the job asks for, then score each
      // person against that list. The candidates' own skills join the vocabulary
      // so they're always recognised.
      const jobSkills = analyzeJob({
        vocabulary: [...(vocabRows ?? []).map((r) => r.name as string), ...people.flatMap((p) => p.skills)],
        jobTitle: listing.title,
        // Links are reduced to their visible text so an ADDRESS can't count as a skill mention.
        description: toMatchingText(listing.description),
      });
      jobSkillCount = jobSkills.length;
      top = rankCandidates(jobSkills, people, TOP_MATCH_COUNT);
    }
  }

  // The address members share: the public preview page, made absolute (Facebook and X need a full address).
  // SITE_URL first; without it, the address this request came in on (requestOrigin only accepts a plain host).
  const h = await headers();
  const origin = requestOrigin(process.env.SITE_URL, (name) => h.get(name));
  const shareUrl = origin ? `${origin}${jobSharePath(listing.id)}` : null;

  return (
    <>
      <h1>{listing.title}</h1>
      <p className="flex items-center gap-3">
        {company && <Avatar url={company.avatar_url} name={company.display_name} size="sm" />}
        {company && <Link href={`/p/${company.handle}`}>{company.display_name}</Link>}
      </p>
      {/* Pay (migration 0067). Postings from before pay was required have none, and show nothing here. */}
      {(() => {
        const pay = payFromRow(listing);
        return pay ? <p className="text-xl font-bold">{formatPay(pay)}</p> : null;
      })()}
      {/* The description is a small markdown subset (headings, lists, bold, links...). RichText draws it
          from a parsed tree, never as HTML, so nothing the company typed can inject markup. Old plain-text
          postings render as before (line breaks are kept). */}
      <RichText markdown={listing.description} className="max-w-3xl" />

      {/* Every signed-in member may share a job: the company its own, and anyone else to pass it on. */}
      {shareUrl && <ShareJob shareUrl={shareUrl} title={listing.title} />}

      {/* People can take the screening interview; the owning company can review the results.
          Both links only decide what to SHOW: the pages and the database enforce who may do what. */}
      {!isOwner && auth.user && (
        <p>
          <Link
            href={`/jobs/${listing.id}/interview`}
            className="btn"
          >
            Chat with the screening assistant
          </Link>
        </p>
      )}
      {isOwner && (
        <p>
          <Link href={`/jobs/${listing.id}/screening`}>Review screening interviews for this job &rarr;</Link>
        </p>
      )}

      {isOwner && (
        <section>
          <h2>Top {TOP_MATCH_COUNT} matches</h2>
          <p className="text-sm text-muted">
            People whose skills best fit this description. Only people who chose &ldquo;Let companies find me&rdquo;
            are included. Skills named under &ldquo;Requirements&rdquo; count the most.
          </p>

          {candidatesFailed && <p role="alert">Couldn&apos;t load candidates just now. Try again in a minute.</p>}
          {!candidatesFailed && jobSkillCount === 0 && (
            <p>
              We couldn&apos;t spot any specific skills in this description, so there&apos;s nothing to match yet. Add
              the skills you need by name (for example &ldquo;Python&rdquo; or &ldquo;Figma&rdquo;), then post it
              again.
            </p>
          )}
          {!candidatesFailed && jobSkillCount > 0 && top.length === 0 && (
            <p>No one has matched yet. People appear here when they opt in and share skills with this job.</p>
          )}

          <ol className="mt-4 space-y-4">
            {top.map(({ candidate, score, match }) => (
              <li key={candidate.id} className="list-none card p-5">
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <Avatar url={candidate.avatar_url} name={candidate.display_name} size="sm" />
                    <div>
                      <Link href={`/p/${candidate.handle}`} className="text-lg font-bold">
                        {candidate.display_name}
                      </Link>
                      {candidate.headline && <p className="m-0 text-sm text-muted">{candidate.headline}</p>}
                    </div>
                  </div>
                  <span className="tag shrink-0">
                    {score}% match
                  </span>
                </div>
                {/* The job's skills, most important first: what this person has (green, ✓)
                    and the required ones they don't (grey). */}
                <p className="mt-3 flex flex-wrap gap-2">
                  {match.covered.map((s) => (
                    <span key={s.name} className="chip chip-on">
                      ✓ {s.name}
                      {s.tier === "required" && " (required)"}
                    </span>
                  ))}
                  {match.missing
                    .filter((s) => s.tier === "required")
                    .map((s) => (
                      <span key={s.name} className="chip chip-off">
                        {s.name} (required)
                      </span>
                    ))}
                </p>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}
