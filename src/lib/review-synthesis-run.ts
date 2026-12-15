// Runs the AI review summary for one company: the WHEN and HOW side of src/lib/review-synthesis.ts
// (which holds the pure rules), the same split as company-wikipedia.ts / wikipedia.ts.
//
// On every call (a company profile view):
//   1. Read how many reviews the company has. Fewer than 10 -> nothing at all (no stored data is read,
//      no outside call). The page doesn't even call us then.
//   2. Read the cached report and ask the PURE rule `shouldRegenerate` whether it is worth a new one
//      (first report, +5 / +25% reviews, reviews deleted, edits older than a week, never twice in 6 h).
//      Usually the answer is "no" and the cached report is returned: a plain page view costs no Claude call.
//   3. If yes: win the atomic claim (claim_review_synthesis: ONE winner even if many page views arrive
//      together, and a 10-minute cooldown after any attempt), take the shared hourly budget, read the
//      anonymised review text through the service-role-only function, ask Haiku, validate, save.
//   4. Always return what the row holds afterwards.
//
// FAIL CLOSED: if the claim, the budget or the database errors for any reason, we do NOT call Claude
// (an unlimited fallback would switch the limit off exactly when something is wrong). No service key,
// no migration or no ANTHROPIC_API_KEY -> the page shows the "summary unavailable" note.
//
// PRIVACY: review text is read here and sent to Anthropic (headline, pros, cons and ratings only, no
// identity; see the migration). It is never logged and never stored anywhere but inside the model's
// request. Failures are logged as `external.failed` with a fixed reason word only.
import "server-only"; // uses the service-role key and the Anthropic key
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { takeBudget } from "@/lib/api-budget";
import { SHARED_BUDGETS } from "@/lib/api-limits";
import { callClaude } from "@/lib/claude-chat";
import { CLAUDE_MODEL } from "@/lib/sentiment";
import { logSecurityEvent } from "@/lib/security-events";
import {
  MIN_REVIEWS_FOR_SYNTHESIS,
  SYNTHESIS_TOOL_NAME,
  buildSynthesisRequest,
  containsDistinctiveQuote,
  parseSynthesis,
  prepareReviews,
  readStoredReport,
  shouldRegenerate,
  type SynthesisReport,
} from "@/lib/review-synthesis";
import {
  claimSynthesis,
  readReviewInputs,
  readReviewState,
  readStoredSynthesis,
  releaseSynthesisClaim,
  saveSynthesis,
  saveSynthesisFailure,
  storedMeta,
} from "@/lib/review-synthesis-store";

// What the page gets.
//   none        - fewer than 10 reviews: draw nothing
//   ready       - `report` is the summary, based on `reviewCount` reviews, written at `generatedAt`
//   pending     - a summary is being written right now by another request: say so, try again later
//   unavailable - no summary and we can't make one right now (no key, budget used up, failure...)
export type ReviewSynthesisResult =
  | { state: "none" }
  | { state: "ready"; report: SynthesisReport; reviewCount: number; generatedAt: string; model: string | null }
  | { state: "pending" }
  | { state: "unavailable" };

const SUBJECT = "anthropic_review_synthesis";

async function logFailure(subject: string, reason: string) {
  await logSecurityEvent({ type: "external.failed", subject, details: { reason } });
}

// The Claude part. Everything that can go wrong ends in saveSynthesisFailure with a fixed reason
// word (the previous report, if any, stays), and a log line with the same word, and returns null.
// A success returns the new report itself.
//
// WHY RETURN IT instead of letting the caller read the row back: inside one page render Next.js reuses
// the answer to an identical GET request, so a second `select` of the same row right after saving
// returned the OLD (empty) row and the page said "unavailable" although the database was already
// right (found in the first browser-less check; the same gotcha is documented for news stories).
type Fresh = { report: SynthesisReport; reviewCount: number; generatedAt: string; model: string };
async function generate(
  admin: NonNullable<ReturnType<typeof createAdminClient>>,
  apiKey: string,
  companyId: string,
  companyName: string,
  state: { reviewCount: number; lastChange: string | null },
): Promise<Fresh | null> {
  const fail = async (reason: string): Promise<null> => {
    await logFailure(SUBJECT, reason);
    await saveSynthesisFailure(admin, companyId, reason);
    return null;
  };

  // Budget AFTER the claim and BEFORE the call. If it is used up, give the claim back so the company
  // isn't locked out for the full cooldown. (takeBudget already logs the refusal.)
  if (!(await takeBudget(SHARED_BUDGETS.reviewSynthesisCalls))) {
    await releaseSynthesisClaim(admin, companyId);
    return null;
  }

  const rows = await readReviewInputs(admin, companyId);
  if (rows === null) return fail("inputs_failed");
  const reviews = prepareReviews(rows);
  // The database hands nothing over below 10 reviews, so fewer here means reviews were deleted meanwhile.
  if (reviews.length < MIN_REVIEWS_FOR_SYNTHESIS) return fail("too_few");

  const result = await callClaude(apiKey, buildSynthesisRequest(CLAUDE_MODEL, companyName, reviews));
  if (!result.ok) return fail(result.reason === "http" ? `http_${result.status ?? 0}` : result.reason);

  const call = result.reply.toolCalls.find((c) => c.name === SYNTHESIS_TOOL_NAME);
  if (!call) return fail("no_tool_call");
  const parsed = parseSynthesis(call.input, reviews.length);
  if (!parsed.ok) return fail(`bad_output_${parsed.reason}`);
  // The model may have copied a reviewer's own words despite the instructions: refuse such a report.
  if (containsDistinctiveQuote(parsed.report, reviews)) return fail("quote");

  const now = new Date();
  const { error } = await saveSynthesis(admin, companyId, {
    report: parsed.report,
    reviewCount: state.reviewCount,
    basedOnChangedAt: state.lastChange,
    model: CLAUDE_MODEL,
    now,
  });
  if (error) {
    await logFailure("supabase.review_synthesis_save", "save_failed");
    return null;
  }
  return { report: parsed.report, reviewCount: state.reviewCount, generatedAt: now.toISOString(), model: CLAUDE_MODEL };
}

async function loadSynthesis(companyId: string, companyName: string): Promise<ReviewSynthesisResult> {
  const admin = createAdminClient();
  if (!admin) return { state: "unavailable" };

  const state = await readReviewState(admin, companyId);
  if (!state) return { state: "unavailable" };
  if (state.reviewCount < MIN_REVIEWS_FOR_SYNTHESIS) return { state: "none" };

  const row = await readStoredSynthesis(admin, companyId);
  const decision = shouldRegenerate({
    reviewCount: state.reviewCount,
    lastChange: state.lastChange,
    stored: storedMeta(row),
    now: Date.now(),
  });

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (decision.regenerate && apiKey) {
    const claim = await claimSynthesis(admin, companyId);
    if (claim === "claimed") {
      const fresh = await generate(admin, apiKey, companyId, companyName, state);
      // A good new report wins. On any failure we fall through to what was stored before (if anything).
      if (fresh) return { state: "ready", ...fresh };
    } else if (claim === "error") {
      await logFailure("supabase.review_synthesis_claim", "claim_failed");
    }
    // "not_due": someone else is (or just was) generating. "missing_function": migration 0039 not applied.
  }

  // What to show: the stored report if it is still valid (re-checked: jsonb is "whatever was stored").
  const report = row && row.reviewCount !== null ? readStoredReport(row.report, row.reviewCount) : null;
  if (report && row && row.reviewCount !== null && row.generatedAt) {
    return { state: "ready", report, reviewCount: row.reviewCount, generatedAt: row.generatedAt, model: row.model };
  }
  // No report yet. A very recent attempt with no outcome means another request is writing it right now.
  if (row && row.status === "pending") return { state: "pending" };
  return { state: "unavailable" };
}

// React's cache() shares one call per page request.
export const getReviewSynthesis = cache(loadSynthesis);
