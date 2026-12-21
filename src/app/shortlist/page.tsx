// A company's shortlist: candidates the screening assistant recommended (and ones the company
// has already shortlisted or dismissed), across all of its job listings.
//
// Companies only. A person who opens this URL sees an explanation, and the database would
// return no rows for them anyway (Row Level Security on shortlist_entries, migration 0016).
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import Avatar from "../_components/Avatar";
import { setShortlistStatus } from "../screening-actions";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Shortlist" };

export default async function ShortlistPage() {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const { data: me } = await supabase.from("accounts").select("account_type").eq("id", auth.user.id).single();
  if (me?.account_type !== "company") {
    return (
      <>
        <h1>Shortlist</h1>
        <p>The shortlist is for company accounts. It lists candidates the screening assistant recommended for a job.</p>
      </>
    );
  }

  // Newest first. Dismissed entries are kept (so a flag isn't silently lost) but listed last.
  const { data: entries } = await supabase
    .from("shortlist_entries")
    .select("id, candidate_id, job_id, session_id, reasoning, status, created_at")
    .order("created_at", { ascending: false });
  const rows = entries ?? [];

  // Two lookups for ALL rows (not one query per row): the candidates and the jobs.
  const candidateIds = [...new Set(rows.map((e) => e.candidate_id as string))];
  const jobIds = [...new Set(rows.map((e) => e.job_id as string))];
  const [{ data: people }, { data: jobs }] = await Promise.all([
    candidateIds.length
      ? supabase.from("accounts").select("id, display_name, avatar_url").in("id", candidateIds)
      : Promise.resolve({ data: [] }),
    jobIds.length ? supabase.from("job_listings").select("id, title").in("id", jobIds) : Promise.resolve({ data: [] }),
  ]);
  const personById = new Map((people ?? []).map((p) => [p.id as string, p]));
  const titleById = new Map((jobs ?? []).map((j) => [j.id as string, j.title as string]));

  const active = rows.filter((e) => e.status !== "dismissed");
  const dismissed = rows.filter((e) => e.status === "dismissed");

  const renderEntry = (e: (typeof rows)[number]) => {
    const person = personById.get(e.candidate_id);
    return (
      <li key={e.id} className="list-none card p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <Avatar url={person?.avatar_url} name={person?.display_name ?? "Candidate"} size="sm" />
            <div>
              <Link href={`/jobs/${e.job_id}/screening/${e.session_id}`} className="text-lg font-bold">
                {person?.display_name ?? "Candidate"}
              </Link>
              <p className="m-0 text-sm text-muted">For: {titleById.get(e.job_id) ?? "a job"}</p>
            </div>
          </div>
          <span
            className={
              "tag shrink-0 " +
              (e.status === "dismissed" ? "tag-quiet" : "")
            }
          >
            {e.status === "flagged" ? "Recommended" : e.status === "shortlisted" ? "Shortlisted" : "Dismissed"}
          </span>
        </div>
        <p className="mt-3 text-sm text-muted">{e.reasoning}</p>
        <div className="flex gap-3">
          {(["shortlisted", "dismissed"] as const).map((status) => (
            <form key={status} action={setShortlistStatus}>
              <input type="hidden" name="entry_id" value={e.id} />
              <input type="hidden" name="status" value={status} />
              <button
                type="submit"
                disabled={e.status === status}
                className={status === "dismissed" ? "btn-secondary min-h-11 text-lg" : "btn min-h-11 text-lg"}
              >
                {status === "shortlisted" ? "Shortlist" : "Dismiss"}
                <span className="sr-only"> {person?.display_name ?? "candidate"}</span>
              </button>
            </form>
          ))}
        </div>
      </li>
    );
  };

  return (
    <>
      <h1>Shortlist</h1>
      <p className="text-sm text-muted">
        Candidates the screening assistant recommended after interviewing them. A recommendation is not a hiring
        decision: open each one to read the full conversation first.
      </p>
      {rows.length === 0 && (
        <p>Nothing here yet. Recommended candidates appear after people take the interview on one of your jobs.</p>
      )}
      <ul className="mt-4 space-y-4">{active.map(renderEntry)}</ul>
      {dismissed.length > 0 && (
        <>
          <h2>Dismissed</h2>
          <ul className="space-y-4">{dismissed.map(renderEntry)}</ul>
        </>
      )}
    </>
  );
}
