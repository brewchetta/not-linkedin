"use server";

// The Server Action behind the "Pitch deck designer" (Resources > Pitch deck). See "Pitch deck designer" in CLAUDE.md.
//
// ONE STEP: the person writes a short brief; we ask Claude for the six slides of a deck (a headline and a few short lines each);
// our code checks the answer; the page draws the slides and the person downloads a PDF.
// NOTHING IS STORED (no table, no file, no log of the text): the deck lives only in the page until the person leaves it, and the
// page says so. A failed or refused attempt stores nothing either, so the person can simply press the button again.
//
// FOR PEOPLE ONLY (the owner's rule, Dec 21 2026): a company account may not use this tool. The page and the Resources index
// already hide it, but a Server Action can be called directly by anyone signed in, so the rule is checked HERE too, from the
// account row, before anything is spent. A company that gets this far is refused and the attempt is logged (`access.denied`).
//
// THE RULES THIS ACTION FOLLOWS (the same as ad-actions.ts, creative-actions.ts and screening-actions.ts)
//   - Who is calling comes from the SESSION, never from the form.
//   - The brief is untrusted text: it goes through `parsePitchBrief`, and it reaches Claude only in the `user` turn, inside the
//     DATA markers (see buildPitchRequest in src/lib/pitch-copy.ts).
//   - Claude's answer is untrusted too: `parsePitchReply` checks every value, then `screenAll` checks the words (the model
//     proposes, our code decides). The model never picks a colour, font or layout: code does (src/lib/pitch-layout.ts).
//   - The budget is taken BEFORE the paid Claude call, and nothing private is logged: never the brief and never a word of the
//     generated text (see security-log.ts). The log records only "who wrote a deck", counts and failure reasons.
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { takeAllBudgets } from "@/lib/api-budget";
import { SHARED_BUDGETS, perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { callClaude } from "@/lib/claude-chat";
import {
  buildPitchRequest,
  buildPitchSlideRequest,
  echoPitchValues,
  parsePitchBrief,
  parsePitchReply,
  parsePitchSlideReply,
  parsePitchSlideRequest,
  pitchTexts,
  type PitchErrorCode,
  type PitchSlideState,
  type PitchState,
} from "@/lib/pitch-copy";
import { screenAll } from "@/lib/output-screen";

// Called by the brief form (a Client Component using `useActionState`), so it takes the previous state first and the form second.
export async function generatePitchDeck(_previous: PitchState, formData: FormData): Promise<PitchState> {
  // Signed in? (The proxy already redirects signed-out visitors, but a Server Action can be called directly, so we check again.)
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  const userId = data.user.id;

  // What the person typed, kept so a refusal can refill the form.
  const values = echoPitchValues(formData);
  const fail = (error: PitchErrorCode): PitchState => ({ status: "error", error, values });

  // 1. PEOPLE ONLY. The account type comes from the database row of the signed-in user. Anything other than exactly "person"
  // (a company, a missing row, an unknown value) is refused: the safe default when the question is "may this account use it?".
  // Nothing has been spent yet, and the refusal is logged with the actor only.
  const { data: account } = await supabase.from("accounts").select("account_type").eq("id", userId).maybeSingle();
  if (account?.account_type !== "person") {
    await logSecurityEvent({ type: "access.denied", actorId: userId, subject: "pitch.generate" });
    return fail("not_for_companies");
  }

  // 2. The brief itself (cheap checks first: nothing is spent on a bad form).
  const parsed = parsePitchBrief(formData);
  if (!parsed.ok) return fail(parsed.error);

  // 3. The feature needs the Claude key. Without it nothing is spent and the person is told it's unavailable (never a fake success).
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return fail("not_configured");

  // 4. Budget BEFORE the paid call: this person first, then the whole app. (A refusal is logged by takeAllBudgets.)
  if (!(await takeAllBudgets([perAccountBudget.pitchGenerate(userId), SHARED_BUDGETS.pitchGenerateCalls]))) return fail("rate_limited");

  // 5. Ask Claude. The tool is offered, not forced (the API rejects a forced choice for this model); the request is built in one
  // place so a test can pin that. A failed call stores nothing.
  const result = await callClaude(apiKey, buildPitchRequest(parsed.brief));
  if (!result.ok) {
    // The reason and HTTP status only: nothing from the brief.
    await logSecurityEvent({ type: "external.failed", actorId: userId, subject: "anthropic", details: { reason: result.reason, status: result.status ?? null } });
    return fail("read_failed");
  }

  // 6. Check the answer. One bad value refuses the whole draft; the log says which kind of problem, never the text.
  const answer = parsePitchReply(result.reply);
  if (!answer.ok) {
    await logSecurityEvent({ type: "external.failed", actorId: userId, subject: "anthropic", details: { reason: "bad_answer", status: null, code: answer.error } });
    return fail("read_failed");
  }

  // 7. Check the words. The person just sees "try again"; the log records the category of the problem only.
  const problem = screenAll(pitchTexts(answer.slides));
  if (problem !== null) {
    await logSecurityEvent({ type: "pitch.blocked", actorId: userId, details: { category: problem } });
    return fail("unusable");
  }

  // 8. Success. Logged with the actor only (and how many slides, a number): never the brief or the text.
  await logSecurityEvent({ type: "pitch.generated", actorId: userId, details: { slides: answer.slides.length } });
  return { status: "done", slides: answer.slides, brief: parsed.brief, values };
}

// ---------- Writing ONE slide again ("regenerate") ----------
//
// Called from a button on a slide, with `{ slideId, brief, current }` (see parsePitchSlideRequest). It follows the SAME steps as
// `generatePitchDeck`, in the same order, with its own budgets: session, PEOPLE ONLY, the request, the key, the budgets, Claude, the
// answer check, the language check. Nothing is stored and nothing but the actor is logged. What comes back is one checked slide; the
// browser keeps the previous version so the person can go back to it.
export async function regeneratePitchSlide(raw: unknown): Promise<PitchSlideState> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  const userId = data.user.id;
  const fail = (error: PitchErrorCode): PitchSlideState => ({ status: "error", error });

  // 1. PEOPLE ONLY, from the signed-in user's own account row (the same rule as the deck, and checked before anything is spent).
  const { data: account } = await supabase.from("accounts").select("account_type").eq("id", userId).maybeSingle();
  if (account?.account_type !== "person") {
    await logSecurityEvent({ type: "access.denied", actorId: userId, subject: "pitch.regenerate" });
    return fail("not_for_companies");
  }

  // 2. The request: a slide id from our list, a brief that passes the form's checks, and (optionally) the current slide.
  const parsed = parsePitchSlideRequest(raw);
  if (!parsed.ok) return fail(parsed.error);

  // 3. The key (never a fake success), then 4. the budgets BEFORE the paid call: this person first, then the whole app.
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return fail("not_configured");
  if (!(await takeAllBudgets([perAccountBudget.pitchRegenerate(userId), SHARED_BUDGETS.pitchRegenerateCalls]))) return fail("rate_limited");

  // 5. Ask Claude (tool offered, never forced).
  const result = await callClaude(apiKey, buildPitchSlideRequest(parsed.request));
  if (!result.ok) {
    await logSecurityEvent({ type: "external.failed", actorId: userId, subject: "anthropic", details: { reason: result.reason, status: result.status ?? null } });
    return fail("read_failed");
  }

  // 6. Check the answer, 7. check the words.
  const answer = parsePitchSlideReply(result.reply, parsed.request.id);
  if (!answer.ok) {
    await logSecurityEvent({ type: "external.failed", actorId: userId, subject: "anthropic", details: { reason: "bad_answer", status: null, code: answer.error } });
    return fail("read_failed");
  }
  const problem = screenAll(pitchTexts([answer.slide]));
  if (problem !== null) {
    await logSecurityEvent({ type: "pitch.blocked", actorId: userId, details: { category: problem } });
    return fail("unusable");
  }

  // 8. Success: the actor only.
  await logSecurityEvent({ type: "pitch.regenerated", actorId: userId });
  return { status: "done", slide: answer.slide };
}
