// Builds the text filter of the /search page (names, handles AND industries) and holds the sort rule.
// Pure code with no framework imports, so Node's test runner can load it (see search-filter.test.ts).
//
// WHY THIS IS MORE THAN ONE LINE: the page searches the `accounts` table (names and handles live
// there), but the INDUSTRY lives in a different table, `companies`. PostgREST (the layer between our
// code and Postgres) cannot put columns of two tables into one `.or()` filter. So the page does two
// steps: (1) ask `companies` which accounts have an industry containing the text, (2) add those ids to
// the `.or()` filter next to the name and handle conditions. This file builds the filter of step 2.

// How many extra (industry / job title) matched accounts we put into the filter. Every id adds ~37 characters to the
// request address, and addresses much over 8 KB are refused by proxies, so the list is capped. With
// the cap reached, companies beyond it are still found by name or handle but not by industry or title word;
// the page asks for exactly this many rows. (A real fix for thousands of companies is a database
// function; not needed at today's size.)
export const MAX_INDUSTRY_MATCHES = 150;

// A uuid in its usual text form. Ids come from our own database, but they are about to be pasted into
// a filter string, so each one is checked anyway: a value that is not a plain uuid is dropped, so it
// can never carry filter syntax (`,` `)` ...) into the query.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// `safe` MUST already have been through `safeSearchTerm` (no commas, parentheses, quotes or wildcards).
// `extraAccountIds` are accounts found in OTHER tables by the same text: companies whose industry matched,
// people with a job title (or headline) that matched. The same account may appear twice (it is
// de-duplicated, so a repeat doesn't eat into the cap).
// Result: a string for supabase-js `.or(...)`, e.g.
//   display_name.ilike.%shoes%,handle.ilike.%shoes%,id.in.(uuid1,uuid2)
export function buildSearchFilter(safe: string, extraAccountIds: readonly string[]): string {
  const parts = [`display_name.ilike.%${safe}%`, `handle.ilike.%${safe}%`];
  const valid = extraAccountIds.filter((id) => UUID_PATTERN.test(id));
  const ids = [...new Set(valid)].slice(0, MAX_INDUSTRY_MATCHES);
  // An empty `id.in.()` is invalid filter syntax, so the condition is left out when there is nothing.
  if (ids.length > 0) parts.push(`id.in.(${ids.join(",")})`);
  return parts.join(",");
}

// The sort for results, as the options supabase-js `.order()` takes. Companies are sorted by the
// industry text of their `companies` row (a to-one embedded column, written `companies(industry)`),
// A to Z. `nullsFirst: false` puts accounts WITHOUT an industry last: people (who have no company row
// at all) and companies that left it blank. The name and handle sorts that follow keep the order stable
// (see the page): two companies in one industry would otherwise come back in any order and could show
// on two pages or none.
export const INDUSTRY_ORDER_COLUMN = "companies(industry)";
export const INDUSTRY_ORDER_OPTIONS = { ascending: true, nullsFirst: false } as const;
