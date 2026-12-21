// The employer side: every screening interview for ONE of the company's job listings.
//
// Only the company that owns the listing may open this page. That is checked here (a UI
// decision) AND by the database: Row Level Security (migration 0016) only ever returns
// interviews whose company_id is the signed-in company, so even a bug in this page could not
// show another company's candidates.
import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import Avatar from "../../../_components/Avatar";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Screening interviews" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// How each shortlist status is labelled.
const STATUS_LABEL: Record<string, string> = {
  flagged: "Recommended by assistant",
  shortlisted: "Shortlisted",
  dismissed: "Dismissed",
};

export default async function JobScreeningPage({ params }: PageProps<"/jobs/[id]/screening">) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  const { data: listing } = await supabase
    .from("job_listings")
    .select("id, company_id, title")
    .eq("id", id)
    .maybeSingle();
  // Not the owner? Behave exactly as if the page didn't exist.
  if (!listing || !auth.user || listing.company_id !== auth.user.id) notFound();

  const { data: sessions } = await supabase
    .from("screening_sessions")
    .select("id, candidate_id, status, created_at, completed_at")
    .eq("job_id", listing.id)
    .order("created_at", { ascending: false });
  const list = sessions ?? [];

  // Look up the candidates' public names and the flags in two queries (not one per row).
  const candidateIds = list.map((s) => s.candidate_id);
  const [{ data: people }, { data: entries }] = await Promise.all([
    candidateIds.length
      ? supabase.from("accounts").select("id, handle, display_name, avatar_url").in("id", candidateIds)
      : Promise.resolve({ data: [] }),
    supabase.from("shortlist_entries").select("session_id, status").eq("job_id", listing.id),
  ]);
  const personById = new Map((people ?? []).map((p) => [p.id as string, p]));
  const statusBySession = new Map((entries ?? []).map((e) => [e.session_id as string, e.status as string]));

  return (
    <>
      <h1>Screening interviews</h1>
      <p>
        <Link href={`/jobs/${listing.id}`}>{listing.title}</Link>
      </p>
      <p className="text-sm text-muted">
        Candidates talk to the AI screening assistant from this job&apos;s page. It may recommend candidates it
        found strong, but it never rejects anyone: you read the conversation and make every hiring decision.
      </p>

      {list.length === 0 && <p>No one has taken the interview yet.</p>}

      <ul className="mt-4 space-y-4">
        {list.map((s) => {
          const person = personById.get(s.candidate_id);
          const flag = statusBySession.get(s.id);
          return (
            <li key={s.id} className="list-none card p-5">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <Avatar url={person?.avatar_url} name={person?.display_name ?? "Candidate"} size="sm" />
                  <Link href={`/jobs/${listing.id}/screening/${s.id}`} className="text-lg font-bold">
                    {person?.display_name ?? "Candidate"}
                  </Link>
                </div>
                <span className="flex shrink-0 gap-2 text-sm">
                  <span className="tag tag-quiet">
                    {s.status === "completed" ? "Completed" : "In progress"}
                  </span>
                  {flag && (
                    <span
                      className={
                        "tag " +
                        (flag === "dismissed" ? "tag-quiet" : "")
                      }
                    >
                      {STATUS_LABEL[flag] ?? flag}
                    </span>
                  )}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
