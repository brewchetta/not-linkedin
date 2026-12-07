// The employer's view of ONE screening interview: the assistant's skill assessment and the full
// transcript, plus Shortlist / Dismiss buttons if the assistant recommended the candidate.
//
// Access is limited to the owning company twice over: the check below, and Row Level Security
// in the database (a company only ever gets its own interviews back).
import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import Avatar from "../../../../_components/Avatar";
import { setShortlistStatus } from "../../../../screening-actions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Assessment = {
  ratings: { skill: string; rating: number; evidence: string }[];
  summary: string;
  recommendation: "strong" | "possible" | "weak";
};

export default async function ScreeningSessionPage({ params }: PageProps<"/jobs/[id]/screening/[sessionId]">) {
  const { id, sessionId } = await params;
  if (!UUID.test(id) || !UUID.test(sessionId)) notFound();

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) notFound();

  // The session must belong to THIS company AND to the job in the URL.
  const { data: session } = await supabase
    .from("screening_sessions")
    .select("id, job_id, company_id, candidate_id, status, assessment, created_at")
    .eq("id", sessionId)
    .eq("job_id", id)
    .maybeSingle();
  if (!session || session.company_id !== auth.user.id) notFound();

  const [{ data: listing }, { data: person }, { data: rows }, { data: entry }] = await Promise.all([
    supabase.from("job_listings").select("title").eq("id", id).single(),
    supabase.from("accounts").select("handle, display_name, avatar_url").eq("id", session.candidate_id).single(),
    supabase.from("screening_messages").select("role, content").eq("session_id", session.id).order("id", { ascending: true }),
    supabase.from("shortlist_entries").select("id, status, reasoning").eq("session_id", session.id).maybeSingle(),
  ]);
  const assessment = session.assessment as Assessment | null;
  const name = person?.display_name ?? "Candidate";

  return (
    <>
      <p>
        <Link href={`/jobs/${id}/screening`}>&larr; All interviews for {listing?.title ?? "this job"}</Link>
      </p>
      <div className="flex items-center gap-3">
        <Avatar url={person?.avatar_url} name={name} size="md" />
        <h1 className="m-0">{name}</h1>
      </div>
      {person && (
        <p className="mt-2">
          <Link href={`/p/${person.handle}`}>View profile</Link>
        </p>
      )}

      {/* The flag: shown only if the assistant recommended this candidate. */}
      {entry && (
        <section className="mt-4 rounded-2xl border border-lime-pop/40 bg-ink-soft p-5">
          <h2 className="mt-0">
            {entry.status === "flagged" && "Recommended by the assistant"}
            {entry.status === "shortlisted" && "Shortlisted"}
            {entry.status === "dismissed" && "Dismissed"}
          </h2>
          <p>{entry.reasoning}</p>
          <p className="text-sm text-white/60">
            This is a recommendation to take a look, not a hiring decision. Read the conversation below before
            you decide.
          </p>
          <div className="flex gap-3">
            {/* Each button is its own tiny form calling the Server Action. */}
            {(["shortlisted", "dismissed"] as const).map((status) => (
              <form key={status} action={setShortlistStatus}>
                <input type="hidden" name="entry_id" value={entry.id} />
                <input type="hidden" name="status" value={status} />
                <button
                  type="submit"
                  disabled={entry.status === status}
                  className={status === "dismissed" ? "border border-white/25 bg-transparent text-white hover:bg-white/10" : ""}
                >
                  {status === "shortlisted" ? "Shortlist" : "Dismiss"}
                </button>
              </form>
            ))}
          </div>
        </section>
      )}

      <h2>Skills assessment</h2>
      {session.status !== "completed" && <p>The interview is still in progress.</p>}
      {session.status === "completed" && !assessment && (
        <p>The assistant could not produce an assessment for this interview. Please read the conversation below.</p>
      )}
      {assessment && (
        <>
          <p>
            <strong>Assistant&apos;s recommendation:</strong> {assessment.recommendation}. {assessment.summary}
          </p>
          <ul className="space-y-3">
            {assessment.ratings.map((r) => (
              <li key={r.skill} className="list-none rounded-xl border border-white/15 bg-ink-soft p-4">
                <div className="flex items-center justify-between">
                  <strong>{r.skill}</strong>
                  <span className="rounded-full bg-white/10 px-3 py-1 text-sm">{r.rating}/5</span>
                </div>
                <p className="mb-0 mt-2 text-sm text-white/80">{r.evidence}</p>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-white/60">
            Generated by an AI from the conversation below. The candidate&apos;s answers are self-reported and not
            verified.
          </p>
        </>
      )}

      <h2>Conversation</h2>
      <div className="space-y-3 rounded-2xl border border-white/15 bg-ink-soft p-5">
        {(rows ?? []).map((m, i) => (
          <p key={i} className="m-0 whitespace-pre-wrap text-sm leading-relaxed">
            <strong className={m.role === "user" ? "text-lime-pop" : "text-cyan-glow"}>
              {m.role === "user" ? name : "Assistant"}:
            </strong>{" "}
            {m.content}
          </p>
        ))}
      </div>
    </>
  );
}
