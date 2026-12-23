"use server";

// The Server Action behind the "Social ad generator" (Resources > Ad generator). See "Social ad generator" in CLAUDE.md.
//
// ONE STEP: the person writes a short brief and picks an ad size; we ask Claude for three ad variants (an angle, a
// headline and a call to action each); our code checks the answer; the page draws the ads and the person downloads a PDF.
// NOTHING IS STORED (no table, no file, no log of the text): the ads live only in the page until the person leaves it,
// and the page says so. A failed or refused attempt stores nothing either, so the person can simply press the button again.
//
// THE RULES THIS ACTION FOLLOWS (the same as creative-actions.ts, resume-import-actions.ts and screening-actions.ts)
//   - Who is calling comes from the SESSION, never from the form. Only a COMPANY may use it (Resources are companies-only,
//     the owner's rule, Dec 23 2026): `accountMayUseResources` is checked first, before anything is spent.
//   - The brief is untrusted text: it goes through `parseAdBrief`, and it reaches Claude only in the `user` turn,
//     inside the DATA markers (see buildAdRequest in src/lib/ad-copy.ts).
//   - Claude's answer is untrusted too: `parseAdReply` checks every value, then `screenAll` checks the words (the model
//     proposes, our code decides). The model never picks a colour, font or layout: code does (src/lib/ad-layout.ts).
//   - The budget is taken BEFORE the paid Claude call, and nothing private is logged: never the brief and never a word
//     of the generated copy (see security-log.ts). The log records only "who wrote ads", counts and failure reasons.
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { accountMayUseResources } from "@/lib/resources-access";
import { takeAllBudgets } from "@/lib/api-budget";
import { SHARED_BUDGETS, perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { callClaude } from "@/lib/claude-chat";
import { adTexts, buildAdRequest, echoAdValues, parseAdBrief, parseAdReply, type AdErrorCode, type AdState } from "@/lib/ad-copy";
import { screenAll } from "@/lib/output-screen";

// Called by the brief form (a Client Component using `useActionState`), so it takes the previous state first and the
// form second.
export async function generateAdCopy(_previous: AdState, formData: FormData): Promise<AdState> {
  // Signed in? (The proxy already redirects signed-out visitors, but a Server Action can be called directly, so we
  // check again here.)
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  const userId = data.user.id;

  // What the person typed, kept so a refusal can refill the form.
  const values = echoAdValues(formData);
  const fail = (error: AdErrorCode): AdState => ({ status: "error", error, values });

  // 0. COMPANIES ONLY (Resources are for company accounts, the owner's rule, Dec 23 2026). The page already shows anyone else a note
  // instead of the form, but a Server Action can be called directly by anyone signed in, so the rule is checked HERE, from the
  // account row (never the form), before anything is spent. A refusal is logged with the actor only.
  if (!(await accountMayUseResources(supabase, userId))) {
    await logSecurityEvent({ type: "access.denied", actorId: userId, subject: "ad.generate" });
    return fail("companies_only");
  }

  // 1. The brief itself (cheap checks first: nothing is spent on a bad form).
  const parsed = parseAdBrief(formData);
  if (!parsed.ok) return fail(parsed.error);

  // 2. The feature needs the Claude key. Without it nothing is spent and the person is told it's unavailable
  // (never a fake success).
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return fail("not_configured");

  // 3. Budget BEFORE the paid call: this person first, then the whole app. (A refusal is logged by takeAllBudgets.)
  if (!(await takeAllBudgets([perAccountBudget.adGenerate(userId), SHARED_BUDGETS.adGenerateCalls]))) return fail("rate_limited");

  // 4. Ask Claude. The tool is offered, not forced (the API rejects a forced choice for this model); the request is
  // built in one place so a test can pin that. A failed call stores nothing.
  const result = await callClaude(apiKey, buildAdRequest(parsed.brief));
  if (!result.ok) {
    // The reason and HTTP status only: nothing from the brief.
    await logSecurityEvent({ type: "external.failed", actorId: userId, subject: "anthropic", details: { reason: result.reason, status: result.status ?? null } });
    return fail("read_failed");
  }

  // 5. Check the answer. One bad value refuses the whole draft; the log says which kind of problem, never the text.
  const answer = parseAdReply(result.reply);
  if (!answer.ok) {
    await logSecurityEvent({ type: "external.failed", actorId: userId, subject: "anthropic", details: { reason: "bad_answer", status: null, code: answer.error } });
    return fail("read_failed");
  }

  // 6. Check the words. The person just sees "try again"; the log records the category of the problem only.
  const problem = screenAll(adTexts(answer.variants));
  if (problem !== null) {
    await logSecurityEvent({ type: "ad.blocked", actorId: userId, details: { category: problem } });
    return fail("unusable");
  }

  // 7. Success. Logged with the actor only (and how many variants, a number): never the brief or the copy.
  await logSecurityEvent({ type: "ad.generated", actorId: userId, details: { variants: answer.variants.length } });
  return { status: "done", variants: answer.variants, brief: parsed.brief, values };
}
