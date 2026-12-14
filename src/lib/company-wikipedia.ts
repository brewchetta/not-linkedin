// A company's Wikipedia summary, with a once-a-day cache. The WHEN side of src/lib/wikipedia.ts,
// the same split as src/lib/stock-snapshot.ts (when) and src/lib/cnbc.ts (how).
//
// On every call:
//   1. Ask the database "may I fetch this company now?" (claim_company_info, migration 0036). Only
//      ONE caller gets "yes" per company per 24 hours, even if two page views arrive together.
//   2. If yes, and the shared hourly Wikipedia budget has room: ask Wikipedia and save the answer
//      (or the failure; older data is kept on a failure).
//   3. Either way, return what the row holds.
//
// FAIL CLOSED, like the CNBC cache: if the claim errors for any reason except "function missing", we
// do NOT fetch (falling back to "fetch on every view" would remove the daily limit exactly when
// something is wrong). Failures are logged as `external.failed` (subject "wikipedia") so the
// `outside_api_failures` alert (migration 0015) can notice Wikipedia blocking us.
import "server-only"; // uses the service-role key
import { cache } from "react";
import { createAdminClient } from "@/lib/supabase/admin";
import { takeBudget } from "@/lib/api-budget";
import { SHARED_BUDGETS, TtlCache, wikipediaPerMinute } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { claimCompanyInfo, readCompanyInfo, releaseInfoClaim, saveInfoFailure, saveInfoResult } from "@/lib/company-info-store";
import { WIKI_MAX_REQUESTS, fetchWikipedia, readStoredWikipedia, type WikiCompany, type WikipediaData } from "@/lib/wikipedia";

// What the card gets.
//   found   - `data` is the summary
//   none    - we looked and found no confident match
//   error   - the last attempt failed and there is no older data
//   busy    - we may not (or could not) ask right now; try again later
export type CompanyWikipedia = {
  state: "found" | "none" | "error" | "busy";
  data: WikipediaData | null;
  fetchedAt: string | null;
};

const BUSY: CompanyWikipedia = { state: "busy", data: null, fetchedAt: null };

// Records a failed fetch in the security log. Only a fixed reason word is stored, never page text.
async function logFailure(reason: string) {
  await logSecurityEvent({ type: "external.failed", subject: "wikipedia", details: { reason } });
}

// May we make one company's worth of requests right now? Two budgets, per minute first (the one
// that can refuse a burst; Wikimedia answers HTTP 429 above its per-minute limit, which depends on
// whether we send a contact) and then per hour. Each is charged the most one company can cost, up front.
async function mayAskWikipedia(): Promise<boolean> {
  const hasContact = Boolean(process.env.WIKIMEDIA_CONTACT?.trim());
  return (
    (await takeBudget(wikipediaPerMinute(hasContact), WIKI_MAX_REQUESTS)) &&
    (await takeBudget(SHARED_BUDGETS.wikipediaRequests, WIKI_MAX_REQUESTS))
  );
}

// With no database (no service key, or migration 0036 not applied) results are kept in memory for
// a few minutes so a busy page doesn't call Wikipedia on every view. Weaker than the database
// claim (per server process), but still under the shared hourly budget.
const UNCACHED_TTL_MS = 10 * 60 * 1000;
const uncached = new TtlCache<CompanyWikipedia>(UNCACHED_TTL_MS, 100);

async function fetchUncached(companyId: string, company: WikiCompany): Promise<CompanyWikipedia> {
  const recent = uncached.get(companyId);
  if (recent) return recent;
  if (!(await mayAskWikipedia())) return BUSY;
  const result = await fetchWikipedia(company, process.env.WIKIMEDIA_CONTACT);
  let answer: CompanyWikipedia;
  if (!result.ok) {
    await logFailure(result.error);
    answer = { state: "error", data: null, fetchedAt: new Date().toISOString() };
  } else {
    answer = { state: result.data ? "found" : "none", data: result.data, fetchedAt: new Date().toISOString() };
  }
  uncached.set(companyId, answer);
  return answer;
}

// `companyId` is the company's account id; `company` is what the page already read from `companies`.
async function loadCompanyWikipedia(companyId: string, company: WikiCompany): Promise<CompanyWikipedia> {
  const admin = createAdminClient();
  if (!admin) return fetchUncached(companyId, company);

  const claim = await claimCompanyInfo(admin, companyId, "wikipedia");
  if (claim === "missing_function") return fetchUncached(companyId, company);
  if (claim === "error") return BUSY;

  if (claim === "claimed") {
    if (!(await mayAskWikipedia())) {
      // Won the claim but a budget is used up: don't make the company wait a day.
      await releaseInfoClaim(admin, companyId, "wikipedia");
    } else {
      const result = await fetchWikipedia(company, process.env.WIKIMEDIA_CONTACT);
      if (!result.ok) {
        await logFailure(result.error);
        if (result.error === "rate_limited") {
          // Wikimedia said "slow down" (HTTP 429): that says nothing about THIS company, so give the
          // claim back and let it be retried in a few minutes instead of losing a whole day.
          await releaseInfoClaim(admin, companyId, "wikipedia");
        } else {
          await saveInfoFailure(admin, companyId, "wikipedia", result.error);
        }
      } else {
        await saveInfoResult(admin, companyId, "wikipedia", result.data);
      }
    }
  }

  const row = await readCompanyInfo(admin, companyId, "wikipedia");
  if (!row) return BUSY;
  // Re-check what the database gives back (see readStoredWikipedia): a bad row shows as "no data".
  const data = readStoredWikipedia(row.data);
  if (data) return { state: "found", data, fetchedAt: row.fetchedAt };
  if (row.status === "none") return { state: "none", data: null, fetchedAt: row.fetchedAt };
  if (row.status === "pending") return BUSY; // another request is fetching right now
  return { state: "error", data: null, fetchedAt: row.fetchedAt };
}

// React's cache() shares one call per page request (the card may be asked for twice).
export const getCompanyWikipedia = cache(loadCompanyWikipedia);
