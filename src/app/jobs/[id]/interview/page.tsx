// The candidate side of the screening assistant: a person chats with the company's AI
// assistant about one job listing.
//
// Before any chat there is a CONSENT screen. The candidate is told, in plain words, that this is
// an AI, who will see the conversation and what happens next, and must tick a box. Their consent
// time is stored with the interview (migration 0016). They can withdraw at any time, which
// deletes the whole interview.
//
// Why a Server Component? It loads the conversation on the server, so the browser only gets
// what this person is allowed to read. The chat box itself is the one Client Component.
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { startScreening, withdrawScreening } from "../../../screening-actions";
import ConfirmAction from "../../../_components/ConfirmAction";
import ScreeningChat from "../../../_components/ScreeningChat";
import { MAX_USER_TURNS, screeningStartError } from "@/lib/screening";
import ShowToast from "../../../_components/ShowToast";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Screening interview" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function InterviewPage({ params, searchParams }: PageProps<"/jobs/[id]/interview">) {
  // In Next.js 16 both are Promises.
  const { id } = await params;
  const { error } = await searchParams;
  if (!UUID.test(id)) notFound();

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const { data: listing } = await supabase
    .from("job_listings")
    .select("id, company_id, title")
    .eq("id", id)
    .maybeSingle();
  if (!listing) notFound();

  const [{ data: me }, { data: company }] = await Promise.all([
    supabase.from("accounts").select("account_type").eq("id", auth.user.id).single(),
    supabase.from("accounts").select("handle, display_name").eq("id", listing.company_id).single(),
  ]);

  // Only people are interviewed. Companies are sent back to the listing.
  if (me?.account_type !== "person") {
    return (
      <>
        <h1>Screening interview</h1>
        <p>Screening interviews are for people applying to a job. Company accounts review them instead.</p>
        <p>
          <Link href={`/jobs/${listing.id}`}>Back to the job</Link>
        </p>
      </>
    );
  }

  // Has this person already started? (RLS lets them read only their own sessions.)
  const { data: session } = await supabase
    .from("screening_sessions")
    .select("id, status, assessment")
    .eq("job_id", listing.id)
    .eq("candidate_id", auth.user.id)
    .maybeSingle();

  const companyName = company?.display_name ?? "the company";

  // ---------- No interview yet: the consent screen ----------
  if (!session) {
    // `error` is a short CODE from startScreening, turned into a sentence only through the fixed table in
    // src/lib/screening.ts (null for anything unknown, so a crafted link shows nothing).
    const message = screeningStartError(error);
    return (
      <>
        <h1>Screening interview</h1>
        <p>
          {listing.title} at {companyName}
        </p>
        <section className="card p-6">
          <h2 className="mt-0">Before you start</h2>
          <ul className="list-disc space-y-2 pl-5 text-muted">
            <li>
              You will chat with an <strong>AI assistant</strong> working for {companyName}. It asks about the skills
              this role needs, up to {MAX_USER_TURNS} questions.
            </li>
            <li>
              {companyName} will see the <strong>full conversation</strong> and the assistant&apos;s skill assessment.
              We also share your public headline and listed skills with the AI service (Anthropic) so it can ask
              relevant questions. We never share your private settings.
            </li>
            <li>
              {/* The explicit {" "} matters: JSX drops the space at a line break right after an expression. */}
              The assistant may recommend you to the hiring team. It never rejects anyone, and people at {companyName}{" "}
              make every hiring decision.
            </li>
            <li>You can withdraw at any time, which deletes the conversation and the assessment.</li>
          </ul>
          {/* A refused start pops up as an error toast (Toaster.tsx), then the code leaves the address. */}
          <ShowToast kind="error" text={message} clear={["error"]} />
          {/* A normal <form> calling a Server Action: it works even without JavaScript. */}
          <form action={startScreening} className="mt-4 space-y-4">
            <input type="hidden" name="job_id" value={listing.id} />
            <label className="flex items-start gap-3">
              <input type="checkbox" name="consent" required className="mt-1" />
              <span>
                I understand that {companyName} will see this conversation and the assessment, and I agree to take part.
              </span>
            </label>
            <button type="submit">Start the interview</button>
          </form>
        </section>
        <p className="mt-4">
          <Link href={`/jobs/${listing.id}`}>Back to the job</Link>
        </p>
      </>
    );
  }

  // ---------- Interview exists: show the chat ----------
  const { data: rows } = await supabase
    .from("screening_messages")
    .select("role, content")
    .eq("session_id", session.id)
    .order("id", { ascending: true });
  const messages = (rows ?? []).map((m) => ({ role: m.role as "user" | "assistant", content: m.content as string }));

  // The assessment belongs to the interview this person took part in, so they may read it too.
  const assessment = session.assessment as {
    ratings: { skill: string; rating: number; evidence: string }[];
    summary: string;
  } | null;

  return (
    <>
      <h1>Screening interview</h1>
      <p>
        {listing.title} at {companyName}
      </p>
      <ScreeningChat sessionId={session.id} initialMessages={messages} initiallyDone={session.status === "completed"} />

      {session.status === "completed" && assessment && (
        <section>
          <h2>Assessment shared with {companyName}</h2>
          <p>{assessment.summary}</p>
          <ul className="space-y-1 text-sm text-muted">
            {assessment.ratings.map((r) => (
              <li key={r.skill}>
                <strong>{r.skill}</strong>: {r.rating}/5. {r.evidence}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="mt-8">
        <ConfirmAction
          action={withdrawScreening}
          label="Withdraw and delete this interview"
          warning="The whole conversation and the assessment will be deleted for good, and the company will no longer see this interview. This cannot be undone."
          confirmLabel="Yes, withdraw and delete"
        >
          <input type="hidden" name="session_id" value={session.id} />
        </ConfirmAction>
      </div>
    </>
  );
}
