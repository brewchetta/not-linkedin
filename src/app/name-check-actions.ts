"use server";

// The Server Action behind the "Check this name" button in the brand kit editor (Resources > Brand kit). The rules
// (matching, the request to Claude, how its answer is checked, the verdict) are in `src/lib/name-check.ts`; this file only
// does the parts that need the session, the database, the budgets and the log.
//
// WHY A SERVER ACTION (not code in the browser): the Anthropic key and the budget counters must stay on the server, and
// the person comes from the SESSION, never from what the browser sends.
//
// FOUR SOURCES, run at the same time, each one allowed to fail without sinking the others:
//   1. our own `companies` table (read with the SIGNED-IN person's client, so row level security applies; the same
//      public read the company pages use. The person's own company is left out: checking your own name must not say
//      "taken" because of yourself),
//   2. domain registration (.com and .net) over RDAP,
//   3. Wikipedia article titles (one request),
//   4. Claude with web search (the only paid, model-driven part).
// A source that is refused by a budget, fails or times out is reported as "could not check" (never as "nothing
// found"), and the verdict says "incomplete" (see `decideVerdict`).
//
// THE RULES THIS ACTION FOLLOWS (the same as creative-actions.ts)
//   - COMPANIES ONLY, like all of Resources (the owner's rule, Dec 23 2026): checked first, from the account row, before
//     anything is spent.
//   - The name is untrusted: `parseNameCheckInput` cleans and limits it; it reaches Claude only inside the DATA markers.
//   - Claude's answer is untrusted: `parseNameCheckReply` keeps only findings whose address the search really returned.
//   - The per-account and shared Claude budgets are taken BEFORE anything is spent (a refusal ends the check); the RDAP
//     and Wikipedia budgets are taken before their own requests (a refusal just marks that source "could not check").
//   - NOTHING IS STORED, and nothing private is logged: the log gets the actor and COUNTS, never the name or a finding.
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { accountMayUseResources } from "@/lib/resources-access";
import { takeAllBudgets, takeBudget } from "@/lib/api-budget";
import { SHARED_BUDGETS, perAccountBudget, wikipediaPerMinute } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { callClaude } from "@/lib/claude-chat";
import { searchWikipediaTitles } from "@/lib/wikipedia";
import {
  DOMAIN_TLDS,
  assembleResult,
  buildNameCheckRequest,
  checkDomains,
  companySearchTerms,
  incompleteCount,
  parseNameCheckInput,
  parseNameCheckReply,
  pickCompanyMatches,
  pickWikipediaMatches,
  unchecked,
  webSource,
  type DomainResult,
  type NameCheckInput,
  type NameCheckState,
  type NameMatch,
  type Source,
  type WebFinding,
} from "@/lib/name-check";

// The most rows asked of the database for each search word: plenty to find a close name, small enough to be cheap.
const COMPANY_ROWS_PER_TERM = 20;

// Called by the editor's button with plain values ({ name, industry }), not a form.
export async function checkBrandName(raw: unknown): Promise<NameCheckState> {
  // Signed in? (The proxy already redirects signed-out visitors, but a Server Action can be called directly.)
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  const userId = data.user.id;

  // 0. COMPANIES ONLY (Resources are for company accounts, the owner's rule, Dec 23 2026). The page already shows anyone else a note
  // instead of the brand kit editor, but a Server Action can be called directly by anyone signed in, so the rule is checked HERE, from the
  // account row (never the form), before anything is spent. A refusal is logged with the actor only.
  if (!(await accountMayUseResources(supabase, userId))) {
    await logSecurityEvent({ type: "access.denied", actorId: userId, subject: "name_check" });
    return { status: "error", error: "companies_only" };
  }

  // 1. What we were sent (cheap checks first: nothing is spent on a bad name).
  const input = parseNameCheckInput(raw);
  if (input === null) return { status: "error", error: "bad_name" };

  // 2. The key, then the budget (this person, then the whole app) BEFORE anything is spent. Web search is billed by
  // Anthropic on top of the model's own cost, so this is the dearest button on the site.
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return { status: "error", error: "not_configured" };
  if (!(await takeAllBudgets([perAccountBudget.nameCheck(userId), SHARED_BUDGETS.nameCheckCalls]))) return { status: "error", error: "rate_limited" };

  // 3. The four sources at once. None of these can throw out of the action: each one catches its own trouble.
  const [companies, domains, wikipedia, web] = await Promise.all([
    findOwnCompanies(supabase, userId, input.name),
    findDomains(input.name),
    findWikipedia(input.name),
    searchWeb(apiKey, userId, input),
  ]);
  const evidence = { companies, domains, wikipedia, web: web.source };

  // 4. The verdict is OUR code's, from all four. Logged with the actor and counts only (how many sources could not be
  // checked, how many web findings were kept and how many refused): never the name or a word of a finding.
  const result = assembleResult(input.name, evidence);
  await logSecurityEvent({
    type: "namecheck.run",
    actorId: userId,
    details: { incomplete: incompleteCount(evidence), findings: web.source.items.length, dropped: web.dropped, verdict: result.verdict },
  });
  return { status: "done", result };
}

// ---------- Source 1: our own companies ----------

// One query per search word (`companySearchTerms`: letters and digits only, so the pattern holds no wildcard or filter
// character). `.neq("account_id", userId)` leaves out the person's own company. Any database error makes the whole source
// "could not check": a half-read list could hide a conflict.
async function findOwnCompanies(supabase: Awaited<ReturnType<typeof createClient>>, userId: string, name: string): Promise<Source<NameMatch>> {
  const terms = companySearchTerms(name);
  if (terms.length === 0) return unchecked();
  try {
    const answers = await Promise.all(
      terms.map((term) => supabase.from("companies").select("name").neq("account_id", userId).ilike("name", `%${term}%`).limit(COMPANY_ROWS_PER_TERM)),
    );
    if (answers.some((a) => a.error)) return unchecked();
    return { ok: true, items: pickCompanyMatches(name, answers.flatMap((a) => a.data ?? [])) };
  } catch {
    return unchecked();
  }
}

// ---------- Source 2: domains ----------

// RDAP is free and keyless, but a runaway loop should still be stopped: 2 requests (one per ending) are charged first.
async function findDomains(name: string): Promise<Source<DomainResult>> {
  try {
    if (!(await takeBudget(SHARED_BUDGETS.rdapRequests, DOMAIN_TLDS.length))) return unchecked();
    return await checkDomains(name);
  } catch {
    return unchecked();
  }
}

// ---------- Source 3: Wikipedia ----------

// One request. Wikimedia's limit per minute depends on whether we identify ourselves with a contact (see
// wikipediaPerMinute), so both the per-minute and the hourly budgets are charged first, exactly like the company "About" card.
async function findWikipedia(name: string): Promise<Source<NameMatch>> {
  try {
    const contact = process.env.WIKIMEDIA_CONTACT?.trim();
    const allowed = (await takeBudget(wikipediaPerMinute(Boolean(contact)), 1)) && (await takeBudget(SHARED_BUDGETS.wikipediaRequests, 1));
    if (!allowed) return unchecked();
    const found = await searchWikipediaTitles(name, contact);
    if (!found.ok) {
      // A fixed reason word only (the same as the company card logs).
      await logSecurityEvent({ type: "external.failed", subject: "wikipedia", details: { reason: found.error } });
      return unchecked();
    }
    return { ok: true, items: pickWikipediaMatches(name, found.titles) };
  } catch {
    return unchecked();
  }
}

// ---------- Source 4: Claude with web search ----------

async function searchWeb(apiKey: string, userId: string, input: NameCheckInput): Promise<{ source: Source<WebFinding>; dropped: number }> {
  try {
    // Offered tools, not forced (the API rejects a forced choice for this model); the request is built in one place so a
    // test can pin that. A web search the org has not enabled shows up here as an HTTP error: that is "could not check".
    const result = await callClaude(apiKey, buildNameCheckRequest(input));
    if (!result.ok) {
      // The reason and HTTP status only: nothing from the name.
      await logSecurityEvent({ type: "external.failed", actorId: userId, subject: "anthropic", details: { reason: result.reason, status: result.status ?? null } });
      return { source: webSource(null), dropped: 0 };
    }
    const parsed = parseNameCheckReply(result.reply);
    if (!parsed.ok) {
      await logSecurityEvent({ type: "external.failed", actorId: userId, subject: "anthropic", details: { reason: "bad_answer", status: null, code: parsed.error } });
      return { source: webSource(null), dropped: 0 };
    }
    return { source: webSource(parsed), dropped: parsed.dropped };
  } catch {
    return { source: webSource(null), dropped: 0 };
  }
}
