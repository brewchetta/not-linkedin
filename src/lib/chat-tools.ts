// The tools of the site chatbot: the code that actually looks things up when the AI asks.
//
// WHY THESE ARE THE ONLY WINDOW THE AI HAS
// The AI cannot reach our database. It can only ask for one of the seven look-ups in chatbot.ts
// (CHAT_TOOLS), and this file decides what each one returns. That makes this the file that keeps
// the promise "the chatbot never talks about other users": every query below reads ONLY
//   - `companies` and `accounts` rows of type 'company',
//   - `job_listings`,
//   - the `get_company_review_summary` function (averages, never a single review),
//   - and, for the recommendation, the signed-in person's OWN skills,
//   - and the knowledge library (our own advice documents), through the `search_knowledge_chunks`
//     function that only the service role may call (see knowledge-search.ts).
// There is deliberately no query on `people`, `person_skills` (for anyone else), `work_experiences`,
// `company_reviews`, `get_match_candidates()` or the screening tables, and no tool that takes a
// table name or SQL. Row Level Security would NOT stop such a query (any signed-in user may read
// most of those tables), so this allowlist, not the database, is the protection.
//
// HOW IT RUNS
// `executeChatTool` receives the database client as an argument instead of importing one. In the
// app it is the signed-in user's own client (so RLS and column privileges still apply as a second
// layer), and in the integration tests it is a client for a real test user. Because nothing here
// imports `server-only` or `@/`, Node can run it in those tests. The caller's id (`userId`) comes
// from the login session on the server, never from anything the AI wrote.

import type { SupabaseClient } from "@supabase/supabase-js";
import { analyzeJob, scoreJob } from "./match.ts";
import { toMatchingText } from "./rich-text.ts";
import { MIN_REVIEWS_TO_SHOW } from "./reviews.ts";
import { LIBRARY_UNAVAILABLE, runKnowledgeSearch, type KnowledgeSearchDeps } from "./knowledge-search.ts";
import {
  clip,
  COMPANY_DESCRIPTION_CHARS,
  LISTING_DETAIL_CHARS,
  LISTING_SNIPPET_CHARS,
  MAX_LISTINGS_SCANNED,
  MAX_RECOMMENDATIONS,
  MAX_SEARCH_RESULTS,
  MAX_SKILLS_SHOWN,
  type ChatAccountType,
  type ParsedTool,
  type ToolOutcome,
} from "./chatbot.ts";

// What we tell the AI when a look-up fails. The real error is never passed on: it could contain
// table or column names.
const LOOKUP_FAILED: ToolOutcome = { ok: false, error: "That look-up failed. Try again or answer without it." };

// Small helpers to build the paths the chat turns into links.
const companyPath = (handle: string) => `/p/${handle}`;
const listingPath = (id: string) => `/jobs/${id}`;

type CompanyRow = {
  account_id: string;
  name: string;
  industry: string | null;
  size_range: string | null;
  website: string | null;
  description: string | null;
  location: string | null;
  stock_ticker: string | null;
};

// The company columns we read (an explicit list, never `select("*")`).
const COMPANY_COLUMNS = "account_id, name, industry, size_range, website, description, location, stock_ticker";

// Finds a company account by handle. Returns null if there is no COMPANY with that handle (a
// person's handle gives null too, on purpose: a person's handle is not a lookup key here).
async function findCompany(db: SupabaseClient, handle: string): Promise<{ id: string; handle: string } | null> {
  const { data } = await db
    .from("accounts")
    .select("id, handle")
    .eq("handle", handle)
    .eq("account_type", "company")
    .maybeSingle();
  return data ? { id: data.id as string, handle: data.handle as string } : null;
}

// For a set of company ids: their names and handles. Only company accounts are returned.
async function companyLabels(
  db: SupabaseClient,
  ids: string[],
): Promise<Map<string, { name: string; handle: string }> | null> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const [accounts, companies] = await Promise.all([
    db.from("accounts").select("id, handle").eq("account_type", "company").in("id", unique),
    db.from("companies").select("account_id, name").in("account_id", unique),
  ]);
  if (accounts.error || companies.error) return null;
  const names = new Map((companies.data ?? []).map((c) => [c.account_id as string, c.name as string]));
  const labels = new Map<string, { name: string; handle: string }>();
  for (const a of accounts.data ?? []) {
    labels.set(a.id as string, { name: names.get(a.id as string) ?? (a.handle as string), handle: a.handle as string });
  }
  return labels;
}

// ---------- The tools ----------

async function searchCompanies(db: SupabaseClient, call: Extract<ParsedTool, { name: "search_companies" }>): Promise<ToolOutcome> {
  let query = db.from("companies").select(COMPANY_COLUMNS).order("name").limit(MAX_SEARCH_RESULTS + 1);
  // `call.query` has already been cleaned of filter-syntax characters (safeSearchTerm).
  if (call.query) {
    query = query.or(`name.ilike.%${call.query}%,description.ilike.%${call.query}%,industry.ilike.%${call.query}%`);
  }
  if (call.industry) query = query.ilike("industry", `%${call.industry}%`);
  if (call.location) query = query.ilike("location", `%${call.location}%`);
  const { data, error } = await query;
  if (error) return LOOKUP_FAILED;

  const rows = (data ?? []) as unknown as CompanyRow[];
  const labels = await companyLabels(db, rows.map((r) => r.account_id));
  if (!labels) return LOOKUP_FAILED;

  const companies = rows
    .filter((r) => labels.has(r.account_id)) // only real company accounts
    .slice(0, MAX_SEARCH_RESULTS)
    .map((r) => ({
      name: r.name,
      path: companyPath(labels.get(r.account_id)!.handle),
      industry: r.industry,
      location: r.location,
      description: clip(r.description ?? "", COMPANY_DESCRIPTION_CHARS),
    }));
  return { ok: true, data: { companies, moreMayExist: rows.length > MAX_SEARCH_RESULTS } };
}

async function getCompany(db: SupabaseClient, call: Extract<ParsedTool, { name: "get_company" }>): Promise<ToolOutcome> {
  const account = await findCompany(db, call.handle);
  if (!account) return { ok: true, data: { found: false } };

  const [company, listings] = await Promise.all([
    db.from("companies").select(COMPANY_COLUMNS).eq("account_id", account.id).maybeSingle(),
    db
      .from("job_listings")
      .select("id, title, created_at")
      .eq("company_id", account.id)
      .order("created_at", { ascending: false })
      .limit(20),
  ]);
  if (company.error || listings.error) return LOOKUP_FAILED;
  if (!company.data) return { ok: true, data: { found: false } };
  const c = company.data as unknown as CompanyRow;
  return {
    ok: true,
    data: {
      found: true,
      name: c.name,
      path: companyPath(account.handle),
      industry: c.industry,
      size: c.size_range,
      website: c.website,
      location: c.location,
      stockTicker: c.stock_ticker,
      description: clip(c.description ?? "", LISTING_DETAIL_CHARS),
      openListings: (listings.data ?? []).map((l) => ({ title: l.title as string, path: listingPath(l.id as string) })),
    },
  };
}

async function searchJobListings(db: SupabaseClient, call: Extract<ParsedTool, { name: "search_job_listings" }>): Promise<ToolOutcome> {
  let query = db
    .from("job_listings")
    .select("id, company_id, title, description, created_at")
    .order("created_at", { ascending: false })
    .limit(MAX_SEARCH_RESULTS + 1);
  if (call.companyHandle) {
    const account = await findCompany(db, call.companyHandle);
    if (!account) return { ok: true, data: { listings: [], note: "No company with that handle." } };
    query = query.eq("company_id", account.id);
  }
  if (call.query) query = query.or(`title.ilike.%${call.query}%,description.ilike.%${call.query}%`);
  const { data, error } = await query;
  if (error) return LOOKUP_FAILED;

  const rows = data ?? [];
  const labels = await companyLabels(db, rows.map((r) => r.company_id as string));
  if (!labels) return LOOKUP_FAILED;
  const listings = rows.slice(0, MAX_SEARCH_RESULTS).map((r) => ({
    title: r.title as string,
    path: listingPath(r.id as string),
    company: labels.get(r.company_id as string)?.name ?? null,
    companyPath: labels.has(r.company_id as string) ? companyPath(labels.get(r.company_id as string)!.handle) : null,
    snippet: clip((r.description as string) ?? "", LISTING_SNIPPET_CHARS),
  }));
  return { ok: true, data: { listings, moreMayExist: rows.length > MAX_SEARCH_RESULTS } };
}

async function getJobListing(db: SupabaseClient, call: Extract<ParsedTool, { name: "get_job_listing" }>): Promise<ToolOutcome> {
  const { data, error } = await db
    .from("job_listings")
    .select("id, company_id, title, description, created_at")
    .eq("id", call.id)
    .maybeSingle();
  if (error) return LOOKUP_FAILED;
  if (!data) return { ok: true, data: { found: false } };
  const labels = await companyLabels(db, [data.company_id as string]);
  if (!labels) return LOOKUP_FAILED;
  const company = labels.get(data.company_id as string);
  return {
    ok: true,
    data: {
      found: true,
      title: data.title as string,
      path: listingPath(data.id as string),
      company: company?.name ?? null,
      companyPath: company ? companyPath(company.handle) : null,
      description: clip((data.description as string) ?? "", LISTING_DETAIL_CHARS),
    },
  };
}

// One decimal place, e.g. 3.84 -> 3.8. Averages come back from the database as numbers or strings.
function oneDecimal(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
}

async function getReviewSummary(db: SupabaseClient, call: Extract<ParsedTool, { name: "get_company_review_summary" }>): Promise<ToolOutcome> {
  const account = await findCompany(db, call.handle);
  if (!account) return { ok: true, data: { found: false } };
  const { data, error } = await db.rpc("get_company_review_summary", { p_company_id: account.id });
  if (error) return LOOKUP_FAILED;
  const row = Array.isArray(data) ? data[0] : data;
  const count = Number(row?.review_count ?? 0);
  // Below the threshold we share NOTHING, not even how many reviews there are: with one or two
  // reviews an average is almost a single person's opinion (see "Company reviews" in CLAUDE.md).
  if (!row || !Number.isFinite(count) || count < MIN_REVIEWS_TO_SHOW) {
    return { ok: true, data: { found: true, available: false, note: "Not enough reviews yet to share averages." } };
  }
  return {
    ok: true,
    data: {
      found: true,
      available: true,
      reviews: count,
      averages: {
        overall: oneDecimal(row.avg_overall),
        culture: oneDecimal(row.avg_culture),
        compensation: oneDecimal(row.avg_compensation),
        workLifeBalance: oneDecimal(row.avg_work_life_balance),
        management: oneDecimal(row.avg_management),
        careerGrowth: oneDecimal(row.avg_career_growth),
      },
      scale: "1 (worst) to 5 (best)",
    },
  };
}

// Recommends companies for the signed-in PERSON from THEIR OWN skills. Same method as the
// /matches page: read the skills each listing asks for (analyzeJob), compare with the person's
// skills (scoreJob), keep each company's best listing.
async function recommendCompanies(db: SupabaseClient, userId: string, accountType: ChatAccountType): Promise<ToolOutcome> {
  if (accountType !== "person") {
    return { ok: false, error: "Recommendations are only for job seekers (person accounts)." };
  }
  // `.eq("person_id", userId)` is what limits this to the caller's OWN skills: RLS alone would let
  // us read everybody's rows.
  const [skillRows, vocabRows, listingRows] = await Promise.all([
    db.from("person_skills").select("skills(name)").eq("person_id", userId),
    db.from("skills").select("name").limit(1000),
    db
      .from("job_listings")
      .select("id, company_id, title, description")
      .order("created_at", { ascending: false })
      .limit(MAX_LISTINGS_SCANNED),
  ]);
  if (skillRows.error || vocabRows.error || listingRows.error) return LOOKUP_FAILED;

  const mySkills = (skillRows.data ?? [])
    .map((r) => (r.skills as unknown as { name: string } | null)?.name)
    .filter((n): n is string => Boolean(n));
  if (mySkills.length === 0) {
    return { ok: true, data: { needsSkills: true, note: "The user has no skills on their profile yet. Suggest adding some on the Edit profile page." } };
  }
  const vocabulary = (vocabRows.data ?? []).map((r) => r.name as string);

  // Best-scoring listing per company.
  type Best = { score: number; listingId: string; title: string; covered: string[]; missing: string[] };
  const best = new Map<string, Best>();
  for (const l of listingRows.data ?? []) {
    const jobSkills = analyzeJob({ vocabulary: [...vocabulary, ...mySkills], jobTitle: l.title as string, description: toMatchingText(l.description as string) });
    const match = scoreJob(jobSkills, mySkills);
    // No recognisable skills in the listing, or none of them are the person's: not a recommendation.
    if (match.score === null || match.covered.length === 0) continue;
    const prev = best.get(l.company_id as string);
    if (!prev || match.score > prev.score) {
      best.set(l.company_id as string, {
        score: match.score,
        listingId: l.id as string,
        title: l.title as string,
        covered: match.covered.slice(0, MAX_SKILLS_SHOWN).map((s) => clip(s.name, 60)),
        missing: match.missing.slice(0, MAX_SKILLS_SHOWN).map((s) => clip(s.name, 60)),
      });
    }
  }

  const top = [...best.entries()].sort((a, b) => b[1].score - a[1].score || b[1].covered.length - a[1].covered.length).slice(0, MAX_RECOMMENDATIONS);
  const labels = await companyLabels(db, top.map(([companyId]) => companyId));
  if (!labels) return LOOKUP_FAILED;

  const recommendations = top
    .filter(([companyId]) => labels.has(companyId))
    .map(([companyId, b]) => ({
      company: labels.get(companyId)!.name,
      path: companyPath(labels.get(companyId)!.handle),
      bestListing: { title: b.title, path: listingPath(b.listingId) },
      matchScore: b.score, // 0-99, a rough guide
      skillsYouHave: b.covered,
      skillsToBuild: b.missing,
    }));
  return {
    ok: true,
    data: {
      recommendations,
      listingsChecked: (listingRows.data ?? []).length,
      note: recommendations.length === 0 ? "No current listing mentions the user's skills." : undefined,
    },
  };
}

// ---------- Entry point ----------

// Runs one already-validated tool request for the signed-in user. Never throws for database
// problems (they become a short error the AI can read); the caller also catches anything else.
//
// `knowledge` is how the knowledge search reaches the outside world (budget, Voyage, the database
// function that only the service role may call). It is passed in, never built here, so this file
// never holds a key or an admin client. Without it the tool answers "unavailable".
export async function executeChatTool(
  db: SupabaseClient,
  userId: string,
  accountType: ChatAccountType,
  call: ParsedTool,
  knowledge?: KnowledgeSearchDeps,
): Promise<ToolOutcome> {
  switch (call.name) {
    case "search_companies":
      return searchCompanies(db, call);
    case "get_company":
      return getCompany(db, call);
    case "search_job_listings":
      return searchJobListings(db, call);
    case "get_job_listing":
      return getJobListing(db, call);
    case "get_company_review_summary":
      return getReviewSummary(db, call);
    case "recommend_companies_for_me":
      return recommendCompanies(db, userId, accountType);
    case "search_knowledge":
      // Only the question and the audience (from the caller's account type) are used: the library
      // holds our own advice text, and the search has no way to name a user.
      return knowledge ? runKnowledgeSearch(knowledge, call.query, accountType) : { ok: false, error: LIBRARY_UNAVAILABLE };
  }
}
