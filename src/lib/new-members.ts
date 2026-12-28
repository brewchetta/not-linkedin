/*
  "New members" spotlight (migrations 0065 and 0066): the pure rules and wording behind the strip on /search.

  WHO IS IN THE STRIP is decided inside Postgres, by `get_new_members()`, not here: anyone with the
  public API key can call an RPC directly, so the privacy rules (companies always; people only if they
  opted in, and only for company viewers; never disabled accounts or yourself) must live in the
  database. This file only:
    - holds the policy numbers, so the page and the tests share one copy, and a drift test
      (new-members.test.ts) ties them to the SQL;
    - checks the rows that come back (`parseNewMembers`), so a surprise from the database can never
      put something odd on the page;
    - holds the strip's wording, which depends on who is looking.

  NAMES ONLY (owner, Dec 23 2026; migration 0066): the strip shows each member's name as a link to their
  profile and nothing else, and the function returns only the handle (for the link) and the name.

  It is pure (no `server-only`, no `@/` imports) so Node's test runner can import it.
*/

/** How long an account counts as "new": joined within this many days. Mirrors `interval '14 days'` in 0066. */
export const NEW_MEMBER_WINDOW_DAYS = 14;

/** The most entries the strip shows. Mirrors the `least(..., 8)` clamp in 0066. */
export const MAX_NEW_MEMBERS = 8;

/** One entry, exactly the columns the RPC returns. There is no id, no date, no photo or type on purpose (see 0066). */
export type NewMember = {
  handle: string;
  displayName: string;
};

// The same rule as accounts.handle's CHECK in 0001. A row whose handle doesn't match would build a
// broken /p/<handle> link, so it is dropped rather than shown.
const HANDLE = /^[a-z0-9][a-z0-9-]{1,38}$/;

/** Non-empty trimmed text, or null. */
function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/**
  Turns whatever `get_new_members()` returned into entries, strictly: anything that isn't an array gives
  nothing, and a row missing a valid handle or a name is skipped. Never more than MAX_NEW_MEMBERS entries,
  even if the database sent more. A handle seen twice is shown once (React keys are handles). Any extra
  column a row carries is ignored, so only the name and the link can ever reach the page.
*/
export function parseNewMembers(rows: unknown): NewMember[] {
  if (!Array.isArray(rows)) return [];
  const out: NewMember[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (out.length >= MAX_NEW_MEMBERS) break;
    if (typeof row !== "object" || row === null) continue;
    const r = row as Record<string, unknown>;
    const handle = typeof r.handle === "string" && HANDLE.test(r.handle) ? r.handle : null;
    const displayName = text(r.display_name);
    if (!handle || !displayName || seen.has(handle)) continue;
    seen.add(handle);
    out.push({ handle, displayName });
  }
  return out;
}

/**
  The strip's heading and one-line explanation. A company viewer may see new people as well as new
  companies; a person viewer sees new companies only (the same split as search, src/lib/search-scope.ts).
  Only an exact "company" counts as a company viewer, like sideFor() in side.ts: the database applies
  the real rule, so the worst a wrong guess here can do is word the heading too narrowly.
*/
export function newMembersCopy(viewerType: unknown): { heading: string; blurb: string } {
  const window = "the last two weeks";
  return viewerType === "company"
    ? { heading: "New members", blurb: `People and companies who joined in ${window}.` }
    : { heading: "New companies", blurb: `Companies that joined in ${window}.` };
}
