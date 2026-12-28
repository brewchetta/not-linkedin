"use server";

// The one Server Action of the design tools (Resources > Design tools, companies only): "Import from Figma".
//
// WHY A SERVER ACTION when the rest of the tool runs in the browser? Every call to an outside service must take a budget
// first and be logged (CLAUDE.md, "Outside calls"), and both live on the server. It also keeps Figma's answers on our
// side until they have been checked: the browser only ever receives a token set that passed the gate.
//
// NOTHING IS STORED. The person pastes a Figma personal access token with the file link. The token is used for this one
// request (only in the `X-Figma-Token` header, see src/lib/figma-import.ts) and then dropped: it is never written to a
// table, never logged (the log records actor and counts only, and its detail filter drops token-named keys anyway) and
// never sent back to the browser. The file link, its key and the style names aren't logged either.
//
// THE RULES THIS ACTION FOLLOWS (the same as social-calendar-actions.ts)
//   - Who is calling comes from the SESSION, never from the form.
//   - COMPANIES ONLY, like all of Resources: `accountMayUseResources` is checked first, before anything is read or spent,
//     because a Server Action can be called directly by anyone signed in (a drift test in resources.test.ts pins this).
//   - Cheap checks on the link and the token before any budget is spent.
//   - Budget BEFORE the outside calls (this account, then the whole app), failing closed.
//   - Figma's answers are untrusted: hand-written validators, rebuilt names and values, and the token gate.
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { accountMayUseResources } from "@/lib/resources-access";
import { takeAllBudgets } from "@/lib/api-budget";
import { SHARED_BUDGETS, perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import {
  FIGMA_FIELDS,
  importFigmaStyles,
  isPlausibleToken,
  parseFigmaFileUrl,
  type FigmaImportErrorCode,
  type FigmaImportState,
} from "@/lib/figma-import";

// Called by the form (a Client Component using `useActionState`), so it takes the previous state first and the form second.
export async function importFromFigma(_previous: FigmaImportState, formData: FormData): Promise<FigmaImportState> {
  // Signed in? (The proxy already redirects signed-out visitors, but a Server Action can be called directly, so check again.)
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  const userId = data.user.id;

  const fail = (error: FigmaImportErrorCode): FigmaImportState => ({ status: "error", error });

  // 1. COMPANIES ONLY, from the signed-in account's own row (never the form). Nothing has been read or spent yet.
  if (!(await accountMayUseResources(supabase, userId))) {
    await logSecurityEvent({ type: "access.denied", actorId: userId, subject: "design_tools.figma_import" });
    return fail("companies_only");
  }

  // 2. The link and the token, checked for shape only (nothing is spent on a bad form). Neither is logged.
  const url = formData.get(FIGMA_FIELDS.url);
  const fileKey = typeof url === "string" ? parseFigmaFileUrl(url) : null;
  if (fileKey === null) return fail("bad_url");
  const rawToken = formData.get(FIGMA_FIELDS.token);
  const token = typeof rawToken === "string" ? rawToken.trim() : "";
  if (!isPlausibleToken(token)) return fail("bad_token");

  // 3. Budget BEFORE calling Figma: this account first, then the whole app. (A refusal is logged by takeAllBudgets.)
  if (!(await takeAllBudgets([perAccountBudget.figmaImport(userId), SHARED_BUDGETS.figmaImportCalls]))) return fail("rate_limited");

  // 4. Read the file's styles and convert them (2 or 3 calls to Figma, on the company's own token and rate limit).
  const result = await importFigmaStyles(fileKey, token);
  if (!result.ok) {
    // A failed CALL is logged as external.failed (fixed reason words and numbers only: never Figma's text, the link or the
    // token); "the file has no usable styles" is the file's content, not a failure of Figma, so it isn't.
    if (result.failure !== undefined) {
      const failure = result.failure;
      await logSecurityEvent({
        type: "external.failed",
        actorId: userId,
        subject: "figma",
        details: {
          reason: failure.reason,
          status: failure.reason === "status" ? failure.status : null,
          seat: failure.reason === "rate_limited" ? failure.seat : null,
          calls: result.calls,
        },
      });
    }
    return fail(result.error);
  }

  // 5. Success. Logged with the actor and counts only.
  await logSecurityEvent({
    type: "design_tools.figma_imported",
    actorId: userId,
    details: { tokens: result.set.tokens.length, modes: result.set.modes.length, skipped: result.skipped.length + result.moreSkipped, calls: result.calls },
  });
  return { status: "done", set: result.set, skipped: result.skipped, moreSkipped: result.moreSkipped };
}
