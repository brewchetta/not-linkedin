"use server";

// The Server Action behind "Report a bug" (migration 0045): `submitBugReport`.
//
// Why a Server Action and a plain <form>? The project's convention (see CLAUDE.md): data changes go
// through Server Actions and the forms work even without JavaScript. After the action we redirect,
// and a problem is reported with a fixed `?error=<code>` that the page turns into words (the words
// live in src/lib/bug-report.ts), never with free text in the address.
//
// Who may do what is decided by the DATABASE (`create_bug_report`: signed in, not banned or
// disabled, the lengths, the 5-an-hour / 15-a-day / 20-open limits, the soft language flag). This
// file adds what the database can't know: the user's session, the friendly early check of the form,
// a cheap per-account counter in front of the database, the automatic context (page route, site
// version, browser class) and the security log.
//
// What is attached to a report and what never is: see "Bug reports" in CLAUDE.md. In short: a
// normalised page route, the short commit id, the environment and a coarse browser class. Never the
// email, the IP address, the raw user agent or anything else about the person.
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { currentEnvironment } from "@/lib/security-log";
import {
  bugErrorFromDb,
  bugHref,
  bugsNewHref,
  classifyUserAgent,
  normalizeRoute,
  parseBugForm,
  shortVersion,
  type BugErrorCode,
} from "@/lib/bug-report";

export async function submitBugReport(formData: FormData) {
  // 1. Who is asking? Always from the SESSION, never from the form.
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  const user = data.user;

  // Where to come back to if something is wrong (the form re-opens with the page prefilled).
  const from = normalizeRoute(formData.get("page_route"));
  // The explicit `never` type (written as a named type) is what lets TypeScript know that the code
  // after `if (!ok) back(...)` only runs on success (the same trick as board-actions.ts).
  type Back = (error: BugErrorCode) => never;
  const back: Back = (error) => redirect(bugsNewHref({ from, error }));

  // 2. Friendly early check of the form (the database repeats every rule).
  const parsed = parseBugForm((name) => formData.get(name));
  if (!parsed.ok) back(parsed.error);
  const input = parsed.value;

  // 3. A cheap counter in front of the database. (The database enforces the same limit itself,
  // because anyone with the public API key can call the function without this action.)
  if (!(await takeBudget(perAccountBudget.bugReport(user.id)))) {
    await logSecurityEvent({ type: "bug_report.rate_limited", actorId: user.id });
    back("rate_limited");
  }

  // 4. The automatic context, built on the server so the browser can't choose it.
  const requestHeaders = await headers();
  const { data: id, error } = await supabase.rpc("create_bug_report", {
    p_title: input.title,
    p_actual: input.actual,
    p_expected: input.expected,
    p_steps: input.steps,
    p_severity: input.severity,
    p_is_security: input.isSecurity,
    p_page_route: input.route,
    p_app_version: shortVersion(process.env.VERCEL_GIT_COMMIT_SHA),
    p_client_class: classifyUserAgent(requestHeaders.get("user-agent")),
    p_environment: currentEnvironment(process.env.NODE_ENV, process.env.SECURITY_LOG_ENVIRONMENT),
  });

  if (error || id === null || id === undefined) {
    const code = bugErrorFromDb(error?.code);
    // The database's own limits are logged like the app's: a run of them is a spammer.
    if (error?.code === "NL020" || error?.code === "NL021") {
      await logSecurityEvent({ type: "bug_report.rate_limited", actorId: user.id });
    } else if (error?.code === "NL001" || error?.code === "42501") {
      await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "create_bug_report" });
    }
    back(code);
  }

  // 5. Log that it happened: the actor and two short words, never the title, text or page.
  await logSecurityEvent({
    type: "bug_report.created",
    actorId: user.id,
    details: { severity: input.severity, security: input.isSecurity },
  });
  // A member says it may be a security or privacy problem: a warning, which the alert rule turns
  // into an alert on the dashboard.
  if (input.isSecurity) await logSecurityEvent({ type: "bug_report.security_flagged", actorId: user.id });

  redirect(bugHref(String(id), { notice: "sent" }));
}
