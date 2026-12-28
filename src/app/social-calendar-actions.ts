"use server";

// The Server Action behind the "Social media calendar" (Resources > Social media calendar, companies only).
//
// ONE STEP: the company picks a trend report PDF and writes a short brief; the BROWSER takes the words out of the PDF and
// sends them with the brief (the file itself is never uploaded); we send both to Claude, which proposes a
// 90-day plan (trends, three phases and the posts); our code checks the answer; the page shows the plan to edit and the
// browser builds the spreadsheet.
// NOTHING IS STORED: the report's text is held in memory for this one request and never written anywhere (no table, no
// Storage bucket, no log of it); the plan lives only in the page until the company leaves it, and the page says so.
//
// THE RULES THIS ACTION FOLLOWS (the same as ad-actions.ts and pitch-actions.ts)
//   - Who is calling comes from the SESSION, never from the form.
//   - COMPANIES ONLY, like all of Resources (the owner's rule, Dec 23 2026): `accountMayUseResources` is checked first,
//     before anything is read or spent, because a Server Action can be called directly by anyone signed in.
//   - The brief and the report text are untrusted. The brief goes through `parseCalendarBrief`, the text through
//     `checkReportText`. Both reach Claude only in the `user` turn, between the DATA markers (see buildCalendarRequest in
//     src/lib/social-calendar.ts).
//   - Claude's answer is untrusted too: `parseCalendarReply` checks every value and the plan's shape, then `screenAll`
//     checks the words (the model proposes, our code decides).
//   - The budget is taken BEFORE the paid Claude call, and nothing private is logged: never the brief, the report or a word
//     of the plan (see security-log.ts). The log records only who made a plan, counts and failure reasons.
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { accountMayUseResources } from "@/lib/resources-access";
import { takeAllBudgets } from "@/lib/api-budget";
import { SHARED_BUDGETS, perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { callClaude } from "@/lib/claude-chat";
import { screenAll } from "@/lib/output-screen";
import {
  CALENDAR_FIELDS,
  buildCalendarRequest,
  calendarTexts,
  checkReportText,
  echoCalendarValues,
  parseCalendarBrief,
  parseCalendarReply,
  type CalendarErrorCode,
  type CalendarState,
} from "@/lib/social-calendar";

// Called by the form (a Client Component using `useActionState`), so it takes the previous state first and the form second.
export async function generateSocialCalendar(_previous: CalendarState, formData: FormData): Promise<CalendarState> {
  // Signed in? (The proxy already redirects signed-out visitors, but a Server Action can be called directly, so check again.)
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  const userId = data.user.id;

  // What the company typed, kept so a refusal can refill the form (the file input can't be refilled by any page).
  const values = echoCalendarValues(formData);
  const fail = (error: CalendarErrorCode): CalendarState => ({ status: "error", error, values });

  // 1. COMPANIES ONLY, from the signed-in account's own row (never the form). Nothing has been read or spent yet; the refusal
  // is logged with the actor only.
  if (!(await accountMayUseResources(supabase, userId))) {
    await logSecurityEvent({ type: "access.denied", actorId: userId, subject: "social_calendar.generate" });
    return fail("companies_only");
  }

  // 2. The brief (cheap checks first: nothing is spent on a bad form). "Today" comes from the server's clock, in UTC; the
  // parser allows a start date one day earlier for people whose evening is already tomorrow in UTC.
  const today = new Date().toISOString().slice(0, 10);
  const parsed = parseCalendarBrief(formData, today);
  if (!parsed.ok) return fail(parsed.error);

  // 3. The trend report's TEXT. The PDF itself never reaches us: the browser opened it and sent only the words (see "THE PDF
  // NEVER LEAVES THE BROWSER" in src/lib/social-calendar.ts), which keeps every request far under the host's 4.5 MB limit.
  // The text is untrusted (a hand-made request can send anything), so its length is checked again here.
  const report = checkReportText(formData.get(CALENDAR_FIELDS.reportText));
  if (!report.ok) {
    // The reason word only: never the text or its length.
    await logSecurityEvent({ type: "upload.rejected", actorId: userId, subject: "social_calendar", details: { reason: report.error } });
    return fail(report.error);
  }

  // 4. The feature needs the Claude key. Without it nothing is spent and the company is told it's unavailable (never a fake success).
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return fail("not_configured");

  // 5. Budget BEFORE the paid call: this account first, then the whole app. (A refusal is logged by takeAllBudgets.)
  if (!(await takeAllBudgets([perAccountBudget.socialCalendarGenerate(userId), SHARED_BUDGETS.socialCalendarCalls]))) return fail("rate_limited");

  // 6. Ask Claude. The tool is offered, not forced (the API rejects a forced choice for this model); the request is built in
  // one place so a test can pin that. A failed call stores nothing.
  const result = await callClaude(apiKey, buildCalendarRequest(parsed.brief, report.text));
  if (!result.ok) {
    // The reason and HTTP status only: nothing from the brief or the report.
    await logSecurityEvent({ type: "external.failed", actorId: userId, subject: "anthropic", details: { reason: result.reason, status: result.status ?? null } });
    return fail("read_failed");
  }

  // 7. Check the answer. One bad value refuses the whole plan; the log says which kind of problem, never the text.
  const answer = parseCalendarReply(result.reply, parsed.brief);
  if (!answer.ok) {
    await logSecurityEvent({ type: "external.failed", actorId: userId, subject: "anthropic", details: { reason: "bad_answer", status: null, code: answer.error } });
    return fail("read_failed");
  }

  // 8. Check the words. The company just sees "try again"; the log records the category of the problem only.
  const problem = screenAll(calendarTexts(answer.plan));
  if (problem !== null) {
    await logSecurityEvent({ type: "social_calendar.blocked", actorId: userId, details: { category: problem } });
    return fail("unusable");
  }

  // 9. Success. Logged with the actor and counts only: never the brief, the report or any post.
  await logSecurityEvent({ type: "social_calendar.generated", actorId: userId, details: { posts: answer.plan.posts.length, trends: answer.plan.trends.length } });
  return { status: "done", plan: answer.plan, brief: parsed.brief, values };
}
