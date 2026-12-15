"use server";

// The Server Action behind the "Brand identity starter kit" (Resources > Brand kit). See "Brand identity
// starter kit" in CLAUDE.md.
//
// ONE STEP: the person writes a short brief; we ask Claude for a kit; our code checks the answer; the page
// shows it. NOTHING IS STORED (no table, no file): the kit lives only in the page until the person leaves it.
//
// THE RULES THIS ACTION FOLLOWS (the same as resume-import-actions.ts and screening-actions.ts)
//   - Who is calling comes from the SESSION, never from the form. Any signed-in person or company may use it.
//   - The brief is untrusted text: it goes through `parseBriefForm`, and it reaches Claude only in the `user`
//     turn, inside the DATA markers (see buildKitRequest in src/lib/creative-brief.ts).
//   - Claude's answer is untrusted too: `parseBrandKitReply` checks every value, then `screenKit` checks the
//     words (the model proposes, our code decides).
//   - The budget is taken BEFORE the paid Claude call, and nothing private is logged: never the brief and never
//     a word of the generated kit (see security-log.ts). The log records only "who made a kit" and failure reasons.
//   - A failed or refused attempt stores nothing, so the person can simply press the button again.
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { takeAllBudgets } from "@/lib/api-budget";
import { SHARED_BUDGETS, perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { callClaude } from "@/lib/claude-chat";
import {
  buildKitRequest,
  checkSwatches,
  echoValues,
  kitTextContrast,
  parseBrandKitReply,
  parseBriefForm,
  screenKit,
  type GenerateErrorCode,
  type GenerateState,
} from "@/lib/creative-brief";

// Called by the brief form (a Client Component using `useActionState`), so it takes the previous state first
// and the form second.
export async function generateBrandKit(_previous: GenerateState, formData: FormData): Promise<GenerateState> {
  // Signed in? (The proxy already redirects signed-out visitors, but a Server Action can be called directly,
  // so we check again here.)
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  const userId = data.user.id;

  // What the person typed, kept so a refusal can refill the form.
  const values = echoValues(formData);
  const fail = (error: GenerateErrorCode): GenerateState => ({ status: "error", error, values });

  // 1. The brief itself (cheap checks first: nothing is spent on a bad form).
  const parsed = parseBriefForm(formData);
  if (!parsed.ok) return fail(parsed.error);

  // 2. The feature needs the Claude key. Without it nothing is spent and the person is told it's unavailable.
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return fail("not_configured");

  // 3. Budget BEFORE the paid call: this person first, then the whole app. (A refusal is logged by takeAllBudgets.)
  if (!(await takeAllBudgets([perAccountBudget.creativeGenerate(userId), SHARED_BUDGETS.creativeCalls]))) return fail("rate_limited");

  // 4. Ask Claude. The tool is offered, not forced (the API rejects a forced choice for this model); the request
  // is built in one place so a test can pin that. A failed call stores nothing.
  const result = await callClaude(apiKey, buildKitRequest(parsed.brief));
  if (!result.ok) {
    // The reason and HTTP status only: nothing from the brief.
    await logSecurityEvent({ type: "external.failed", actorId: userId, subject: "anthropic", details: { reason: result.reason, status: result.status ?? null } });
    return fail("read_failed");
  }

  // 5. Check the answer. One bad value refuses the whole draft; the log says which kind of problem, never the text.
  const kitResult = parseBrandKitReply(result.reply);
  if (!kitResult.ok) {
    await logSecurityEvent({ type: "external.failed", actorId: userId, subject: "anthropic", details: { reason: "bad_answer", status: null, code: kitResult.error } });
    return fail("read_failed");
  }

  // 6. Check the words. The person just sees "try again"; the log records the category of the problem only.
  const problem = screenKit(kitResult.kit);
  if (problem !== null) {
    await logSecurityEvent({ type: "creative.blocked", actorId: userId, details: { category: problem } });
    return fail("unusable");
  }

  // 7. Success. Logged with the actor only (and which font pairing, a value from OUR list): never the brief or the kit.
  await logSecurityEvent({ type: "creative.generated", actorId: userId, details: { font: kitResult.kit.fonts.id } });
  return {
    status: "done",
    kit: kitResult.kit,
    swatches: checkSwatches(kitResult.kit.palette),
    textContrast: kitTextContrast(kitResult.kit),
    values,
  };
}
