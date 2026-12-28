"use server";

// Server Actions for the employer screening assistant (candidate interviews + the shortlist).
//
// Why Server Actions (and not an API route)? They are how the rest of this app changes data, and
// Next.js automatically checks that the request comes from our own pages (CSRF protection).
// Why a separate file from actions.ts? That file is already long; everything about screening
// lives here so it can be read in one go.
//
// THE RULES EVERY ACTION FOLLOWS
//   1. Find out who is calling from the SESSION (supabase.auth.getUser()), never from anything the
//      browser sends. Ids that DO come from the browser (session id, job id) are only ever used
//      together with the caller's own id, and are checked against the database.
//   2. Read with the user's own client, so Row Level Security (migration 0016) already hides
//      other people's interviews. Write conversations with the admin (service-role) client:
//      no user has write privileges on those tables, so a candidate can't forge an assessment.
//   3. Ask for budget BEFORE paying for a Claude call, and log what happened WITHOUT conversation
//      text (see security-log.ts).
import { redirect } from "next/navigation";
import type { ScreeningStartError } from "@/lib/screening";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { takeAllBudgets } from "@/lib/api-budget";
import { SHARED_BUDGETS, perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { analyzeJob } from "@/lib/match";
import { toMatchingText } from "@/lib/rich-text";
import { callClaude } from "@/lib/claude-chat";
import {
  ASSESSMENT_TOOL_NAME,
  MAX_USER_TURNS,
  buildScreeningRequest,
  countUserTurns,
  decideFlag,
  openingMessage,
  parseAssessment,
  pickScreenedSkills,
  replyToShow,
  validateCandidateMessage,
  type ChatTurn,
} from "@/lib/screening";

// Ids are UUIDs. Anything else can't exist, so we refuse it before it reaches the database.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const str = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();

// What the chat box gets back. A plain object (not a redirect) because the chat updates in
// place without reloading the page.
export type SendResult = { ok: true; reply: string; completed: boolean } | { ok: false; error: string };

// Shown when we can't call Claude or save the conversation.
const UNAVAILABLE = "The screening assistant is unavailable right now. Please try again later.";

// ---------- 1. A candidate starts an interview ----------

export async function startScreening(formData: FormData) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const user = auth.user;

  const jobId = str(formData, "job_id");
  if (!UUID.test(jobId)) redirect("/search");
  const back = `/jobs/${jobId}/interview`;
  // A short code (SCREENING_START_ERRORS in src/lib/screening.ts), never a sentence: the page looks it up.
  const fail = (code: ScreeningStartError): never => redirect(`${back}?error=${code}`);

  // Only PEOPLE are interviewed (companies hire, they don't apply).
  const { data: account } = await supabase.from("accounts").select("account_type").eq("id", user.id).single();
  if (account?.account_type !== "person") {
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "screening.start" });
    redirect(`/jobs/${jobId}`);
  }

  // The candidate must have agreed to the notice on the interview page. We store WHEN.
  if (formData.get("consent") !== "on") fail("consent");

  // The listing must exist (listings are readable by every signed-in user).
  const { data: listing } = await supabase.from("job_listings").select("id, company_id").eq("id", jobId).maybeSingle();
  if (!listing) redirect("/search");

  const admin = createAdminClient();
  if (!admin || !process.env.ANTHROPIC_API_KEY) fail("unavailable");

  // Already started? Then just go to the chat (one interview per person per job).
  const { data: existing } = await supabase
    .from("screening_sessions")
    .select("id")
    .eq("job_id", jobId)
    .eq("candidate_id", user.id)
    .maybeSingle();
  if (existing) redirect(back);

  const { data: company } = await supabase.from("accounts").select("display_name").eq("id", listing.company_id).single();
  const { data: job } = await supabase.from("job_listings").select("title").eq("id", jobId).single();

  // The server fills in company_id from the listing, so a candidate can't pick someone else's.
  const { data: session, error } = await admin!
    .from("screening_sessions")
    .insert({
      job_id: jobId,
      company_id: listing.company_id,
      candidate_id: user.id,
      consented_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (error || !session) {
    // A unique-violation here just means two clicks raced: the other one created the session.
    if (error?.code === "23505") redirect(back);
    await logSecurityEvent({ type: "external.failed", actorId: user.id, subject: "supabase.screening_start" });
    fail("unavailable");
  }

  // The assistant's fixed greeting is the first message (no Claude call needed).
  await admin!.from("screening_messages").insert({
    session_id: session!.id,
    role: "assistant",
    content: openingMessage(company?.display_name ?? "the company", job?.title ?? "this"),
  });

  // Ids only: never the conversation.
  await logSecurityEvent({ type: "screening.started", actorId: user.id, subject: session!.id });
  redirect(back);
}

// ---------- 2. A candidate sends a message ----------

// Called from the chat box (a Client Component). Returns the assistant's reply.
export async function sendScreeningMessage(sessionId: string, text: string): Promise<SendResult> {
  // Server Action arguments come from the browser: check their TYPES, not just their values.
  if (typeof sessionId !== "string" || !UUID.test(sessionId)) return { ok: false, error: "This interview could not be found." };
  const message = validateCandidateMessage(text);
  if (!message.ok) return message;

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) return { ok: false, error: "Please sign in again to continue." };
  const user = auth.user;

  // Without the service key (can't save) or the Claude key (can't answer) the feature is off.
  // Checked BEFORE spending any budget.
  const admin = createAdminClient();
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!admin || !apiKey) return { ok: false, error: UNAVAILABLE };

  // The session must be the CALLER's own and still open. RLS would also let a company read it,
  // so we check candidate_id ourselves: a company must not be able to chat as the candidate.
  const { data: session } = await supabase
    .from("screening_sessions")
    .select("id, job_id, company_id, candidate_id, status")
    .eq("id", sessionId)
    .maybeSingle();
  if (!session || session.candidate_id !== user.id) {
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "screening.message" });
    return { ok: false, error: "This interview could not be found." };
  }
  if (session.status !== "active") return { ok: false, error: "This interview is already complete." };

  const { data: stored } = await supabase
    .from("screening_messages")
    .select("role, content")
    .eq("session_id", session.id)
    .order("id", { ascending: true });
  const history: ChatTurn[] = (stored ?? []).map((m) => ({ role: m.role as ChatTurn["role"], content: m.content as string }));
  const userTurns = countUserTurns(history) + 1; // including this new message
  if (userTurns > MAX_USER_TURNS) return { ok: false, error: "This interview is already complete." };

  // Budget: this person's hourly messages AND the whole app's hourly Claude calls for screening.
  if (!(await takeAllBudgets([perAccountBudget.screening(user.id), SHARED_BUDGETS.screeningCalls]))) {
    return { ok: false, error: "You have sent a lot of messages in a short time. Please wait a while and try again." };
  }

  // Gather what the assistant needs to know about the job and the candidate.
  const [{ data: listing }, { data: company }, { data: vocab }, { data: person }, { data: personSkills }] = await Promise.all([
    supabase.from("job_listings").select("title, description").eq("id", session.job_id).single(),
    supabase.from("accounts").select("display_name").eq("id", session.company_id).single(),
    supabase.from("skills").select("name").limit(1000),
    // Columns listed one by one: never select("*") on people (privacy rule in CLAUDE.md).
    // Only the PUBLIC headline is sent to Claude, never is_job_seeking or open_to_matches.
    supabase.from("people").select("headline").eq("account_id", user.id).single(),
    supabase.from("person_skills").select("skills(name)").eq("person_id", user.id),
  ]);
  if (!listing || !company) return { ok: false, error: UNAVAILABLE };

  // The same skill detection as the match feature, then the most important few.
  const screened = pickScreenedSkills(
    analyzeJob({
      vocabulary: (vocab ?? []).map((r) => r.name as string),
      jobTitle: listing.title,
      // Link addresses are removed so a URL can't count as a skill mention (rich-text.ts).
      description: toMatchingText(listing.description),
    }),
  );
  const mySkills = (personSkills ?? [])
    .map((r) => (r.skills as unknown as { name: string } | null)?.name)
    .filter((n): n is string => !!n);

  // On the last allowed answer the prompt tells the assistant to submit the assessment now, so the interview
  // ends. (The tool call is asked for in words, not forced: the API rejects a forced tool choice for this model.
  // See buildScreeningRequest.)
  const lastTurn = userTurns >= MAX_USER_TURNS;
  const result = await callClaude(
    apiKey,
    buildScreeningRequest({
      prompt: {
        companyName: company.display_name,
        jobTitle: listing.title,
        jobDescription: listing.description,
        skills: screened,
        profile: { headline: person?.headline ?? null, skills: mySkills },
      },
      history,
      message: message.text,
      lastTurn,
    }),
  );
  if (!result.ok) {
    // Reason and HTTP status only: nothing from the conversation.
    await logSecurityEvent({
      type: "external.failed",
      actorId: user.id,
      subject: "anthropic",
      details: { reason: result.reason, status: result.status ?? null },
    });
    // Nothing was stored, so the candidate can simply send the same message again.
    return { ok: false, error: "Sorry, I couldn't respond just now. Please send your message again." };
  }

  // Did the model try to finish? Its input is UNTRUSTED until parseAssessment says otherwise.
  const call = result.reply.toolCalls.find((c) => c.name === ASSESSMENT_TOOL_NAME);
  const assessment = call
    ? parseAssessment(call.input, screened.map((s) => s.name))
    : null;
  // The interview ends when the model has tried to finish (it called the tool) or when this was the last
  // allowed answer. It ends EVEN IF the assessment was unusable or missing: the candidate has been told it is
  // wrapping up (or has run out of answers), so leaving the chat open would strand them. The employer
  // still gets the full transcript (and a note that no assessment could be produced), and
  // nothing is flagged without a valid assessment.
  const completed = call !== undefined || lastTurn;
  const reply = replyToShow({ calledTool: call !== undefined, ended: completed, text: result.reply.text });

  // Store both messages together (one insert = all or nothing).
  const { error: saveError } = await admin.from("screening_messages").insert([
    { session_id: session.id, role: "user", content: message.text },
    { session_id: session.id, role: "assistant", content: reply.slice(0, 4000) },
  ]);
  if (saveError) {
    await logSecurityEvent({ type: "external.failed", actorId: user.id, subject: "supabase.screening_save" });
    return { ok: false, error: UNAVAILABLE };
  }

  if (completed) {
    // Only an ACTIVE session can be completed (guards against two racing requests).
    await admin
      .from("screening_sessions")
      .update({ status: "completed", completed_at: new Date().toISOString(), assessment })
      .eq("id", session.id)
      .eq("status", "active");

    // The code, not the model, decides whether to flag (see decideFlag in screening.ts).
    const decision = assessment ? decideFlag(assessment, screened, userTurns) : { flag: false, reason: "no usable assessment" };
    await logSecurityEvent({
      type: "screening.completed",
      actorId: user.id,
      subject: session.id,
      details: { turns: userTurns, flagged: decision.flag, decision: decision.reason },
    });
    if (decision.flag && assessment) {
      const { error: flagError } = await admin.from("shortlist_entries").insert({
        company_id: session.company_id,
        candidate_id: user.id,
        job_id: session.job_id,
        session_id: session.id,
        reasoning: assessment.summary,
      });
      // A duplicate (23505) can't happen with one session per person per job, but is harmless.
      if (!flagError) await logSecurityEvent({ type: "screening.flagged", actorId: user.id, subject: session.id });
    }
    // The company's pages read these tables, so make them re-fetch.
    revalidatePath(`/jobs/${session.job_id}/screening`);
    revalidatePath("/shortlist");
  }

  return { ok: true, reply, completed };
}

// ---------- 3. A candidate withdraws ----------

export async function withdrawScreening(formData: FormData) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const sessionId = str(formData, "session_id");
  if (!UUID.test(sessionId)) redirect("/search");
  // The user's own client: RLS only allows deleting the candidate's OWN session. Deleting it
  // cascades to the messages and the shortlist entry. `.select()` tells us whether a row was
  // really deleted (RLS blocks silently, with no error).
  const { data: deleted } = await supabase
    .from("screening_sessions")
    .delete()
    .eq("id", sessionId)
    .eq("candidate_id", auth.user.id)
    .select("id, job_id");
  if (!deleted || deleted.length === 0) {
    await logSecurityEvent({ type: "access.denied", actorId: auth.user.id, subject: "screening.withdraw" });
    redirect("/search");
  }
  await logSecurityEvent({ type: "screening.withdrawn", actorId: auth.user.id, subject: deleted[0].id });
  revalidatePath(`/jobs/${deleted[0].job_id}/screening`);
  revalidatePath("/shortlist");
  redirect(`/jobs/${deleted[0].job_id}`);
}

// ---------- 4. A company acts on a flag ----------

export async function setShortlistStatus(formData: FormData) {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  const entryId = str(formData, "entry_id");
  const status = str(formData, "status");
  // Only these two moves exist ("flagged" is the assistant's own starting state).
  if (!UUID.test(entryId) || (status !== "shortlisted" && status !== "dismissed")) redirect("/shortlist");

  // The column privilege lets a company change ONLY `status`, and RLS only on its own rows.
  // `.eq("company_id")` is belt and braces, and `.select()` reveals a silently blocked update.
  const { data: updated } = await supabase
    .from("shortlist_entries")
    .update({ status })
    .eq("id", entryId)
    .eq("company_id", auth.user.id)
    .select("id, job_id, session_id");
  if (!updated || updated.length === 0) {
    await logSecurityEvent({ type: "access.denied", actorId: auth.user.id, subject: "shortlist.update" });
    redirect("/shortlist");
  }
  await logSecurityEvent({
    type: "shortlist.updated",
    actorId: auth.user.id,
    subject: updated[0].id,
    details: { status },
  });
  revalidatePath("/shortlist");
  revalidatePath(`/jobs/${updated[0].job_id}/screening`);
  revalidatePath(`/jobs/${updated[0].job_id}/screening/${updated[0].session_id}`);
}
