import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { clampPage, pageRange, parsePage, searchHref, totalPages } from "@/lib/pagination";
import { safeSearchTerm } from "@/lib/search-terms";
import {
  buildSearchFilter,
  INDUSTRY_ORDER_COLUMN,
  INDUSTRY_ORDER_OPTIONS,
  MAX_INDUSTRY_MATCHES,
} from "@/lib/search-filter";
import { canSearchPeople, effectiveSearchType } from "@/lib/search-scope";
import Avatar from "../_components/Avatar";

// The embedded `companies` row comes back as an object (or null for people). Take the industry text
// out of it defensively, since a blank industry is stored as null or an empty string.
function industryOf(company: unknown): string {
  const value = (company as { industry?: string | null } | null)?.industry;
  return typeof value === "string" ? value.trim() : "";
}

export default async function SearchPage({ searchParams }: PageProps<"/search">) {
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim() : "";
  // What the address bar asked for. It is only a REQUEST: who may search for what is decided below.
  const requestedType = sp.type === "person" || sp.type === "company" ? sp.type : "";

  // Which page of results? `?page=2` in the address bar; anything odd means page 1 (see pagination.ts).
  const requestedPage = parsePage(sp.page);

  const supabase = await createClient();

  // Who is searching? A person may only search for companies; a company may search for people or companies
  // (see src/lib/search-scope.ts). The signed-out proxy redirect already keeps visitors out; this check
  // makes the page safe on its own too.
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const { data: me } = await supabase.from("accounts").select("account_type").eq("id", auth.user.id).maybeSingle();
  const peopleAllowed = canSearchPeople(me?.account_type);
  // The filter really used, even if a person types `?type=person` or leaves `type` out by hand.
  const type = effectiveSearchType(me?.account_type, requestedType);

  // The text filter, built once because two queries below need it (the page of results and, if the
  // page number is too high, a count). `safe` has the characters that mean something in PostgREST
  // filter syntax / LIKE patterns stripped out (the same rule the chatbot's look-up tools use, see
  // src/lib/search-terms.ts).
  const safe = q ? safeSearchTerm(q) : "";

  // Industry and job-title search: those texts live in OTHER tables (`companies.industry`,
  // `work_experiences.title`, `people.headline`) and one `.or()` can't mix tables. So first ask each
  // table which accounts match the (cleaned) text, then let buildSearchFilter add those ids next to the
  // name and handle conditions. Skipped when there is no text. All three run on the user's own session
  // (signed-in users may read them: they are public profile data; we never select `is_job_seeking`).
  // Job titles count past jobs too, because profiles show them. Titles are only looked up when people
  // can be searched (a person's search is companies only), and the lists are capped at the same size.
  let extraIds: string[] = [];
  if (safe) {
    const pattern = `%${safe}%`;
    const [industry, titles, headlines] = await Promise.all([
      supabase.from("companies").select("account_id").ilike("industry", pattern).limit(MAX_INDUSTRY_MATCHES),
      peopleAllowed && type !== "company"
        ? supabase.from("work_experiences").select("person_id").ilike("title", pattern).limit(MAX_INDUSTRY_MATCHES)
        : null,
      peopleAllowed && type !== "company"
        ? supabase.from("people").select("account_id").ilike("headline", pattern).limit(MAX_INDUSTRY_MATCHES)
        : null,
    ]);
    extraIds = [
      ...(industry.data ?? []).map((c) => c.account_id as string),
      ...(titles?.data ?? []).map((w) => w.person_id as string),
      ...(headlines?.data ?? []).map((p) => p.account_id as string),
    ];
  }
  const textFilter = buildSearchFilter(safe, extraIds);

  // Only one page of rows is fetched (`.range`), never the whole table. `count: "exact"` also asks
  // the database how many rows match in total, which is what "Page 2 of 5" needs.
  // Ordering by handle after the name makes the order stable: two people with the same display name
  // would otherwise come back in any order and could appear on two pages, or on neither.
  // The FIRST sort key is the company's industry, A to Z, with accounts that have none (people, companies
  // that left it blank) last. `companies(industry)` is the embedded one-to-one row, so selecting it
  // below is also what lets PostgREST sort by it. Name and handle then order companies within one industry.
  const { from, to } = pageRange(requestedPage);
  let query = supabase
    .from("accounts")
    .select("handle, display_name, account_type, avatar_url, companies(industry)", { count: "exact" })
    .order(INDUSTRY_ORDER_COLUMN, INDUSTRY_ORDER_OPTIONS)
    .order("display_name")
    .order("handle")
    .range(from, to);
  if (type) query = query.eq("account_type", type);
  if (safe) query = query.or(textFilter);
  const { data: results, count } = await query;

  // A page past the end (an old bookmark, or someone editing the URL) comes back empty and without
  // a count. Count the matches separately and send them to the last real page instead of showing
  // "No results" for a search that has results.
  if (requestedPage > 1 && !results?.length) {
    let countQuery = supabase.from("accounts").select("handle", { count: "exact", head: true });
    if (type) countQuery = countQuery.eq("account_type", type);
    if (safe) countQuery = countQuery.or(textFilter);
    const { count: matches } = await countQuery;
    const last = clampPage(requestedPage, totalPages(matches ?? 0));
    if (last !== requestedPage) redirect(searchHref({ q, type, page: last }));
  }

  const total = count ?? results?.length ?? 0;
  const pages = totalPages(total);
  const page = clampPage(requestedPage, pages);

  return (
    <>
      <p className="label-mono mb-3 text-acid">{peopleAllowed ? "Find your people" : "Find your next crew"}</p>
      <h1>Search</h1>
      {/* A plain GET form (no JavaScript): the text and filter go into the URL as ?q=...&type=...
          and this page reads them back above. The labels are visually hidden (`sr-only`) because the
          placeholder and options already say what each control is, but screen readers still need them. */}
      <form className="mb-12 flex flex-wrap items-center gap-4">
        <label htmlFor="search-q" className="sr-only">
          Search by name, industry, or job title
        </label>
        <input
          id="search-q"
          name="q"
          defaultValue={q}
          placeholder="Search by name, industry, or job title"
          className="min-w-64 flex-1"
        />
        {/* Only companies get the "who" filter. A person's search is always companies, so there is nothing
            to choose and no `type` field is sent (the server ignores one anyway). */}
        {peopleAllowed && (
          <>
            <label htmlFor="search-type" className="sr-only">
              Show
            </label>
            <select id="search-type" name="type" defaultValue={type}>
              <option value="">Everyone</option>
              <option value="person">People</option>
              <option value="company">Companies</option>
            </select>
          </>
        )}
        <button type="submit" className="btn-punk [--shadow:var(--color-signal)]">
          Search
        </button>
      </form>
      {/* One row per result: photo, big name, and a tag saying person or company. Hovering a row
          lifts it and shows a hard yellow shadow, like the job cards on /matches. */}
      {/* Equal-size cards: grid items already stretch to the tallest one in their row, and the <li> is a
          flex box whose link is `w-full` and fills it, so both cards in a row are the same height and width.
          `min-h-36` also gives every card the same minimum height across rows. */}
      <ul className="m-0 grid list-none gap-6 p-0 sm:grid-cols-2">
        {results?.map((r) => (
          <li key={r.handle} className="flex">
            <Link
              href={`/p/${r.handle}`}
              className="flex min-h-36 w-full items-stretch gap-4 border-4 border-bone bg-ink p-4 text-bone no-underline transition hover:-translate-x-1 hover:-translate-y-1 hover:text-bone hover:shadow-[8px_8px_0_var(--color-acid)]"
            >
              {/* The photo box is as tall as the text beside it (`self-stretch`) and square (`aspect-square`
                  makes its width follow that height). The photo itself is absolutely positioned to fill
                  the box, so it adds nothing to the card's height: the text decides the height. */}
              <span className="relative aspect-square shrink-0 self-stretch">
                <Avatar url={r.avatar_url} name={r.display_name} size="fill" />
              </span>
              <span className="min-w-0 self-center">
                <span className="block truncate font-display text-3xl uppercase leading-none">{r.display_name}</span>
                <span className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="tag">{r.account_type}</span>
                  <span className="label-mono text-muted">@{r.handle}</span>
                </span>
                {/* Companies show their industry (the thing the list is sorted by) on its own line, under
                    the tag and handle. `block` puts it on a new line; `truncate` keeps one long industry
                    from stretching the card. */}
                {industryOf(r.companies) && (
                  <span className="label-mono mt-2 block truncate text-muted">{industryOf(r.companies)}</span>
                )}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {results?.length === 0 && <p className="text-lg text-muted">No results. Try fewer words.</p>}
      {/* Paging controls: only when there is more than one page. They are plain links (the page
          number is in the URL), so they work without JavaScript and keep the search text and filter.
          At the first/last page the unavailable button is a greyed-out span, not a dead link. */}
      {pages > 1 && (
        <nav aria-label="Search result pages" className="mt-12 flex flex-wrap items-center justify-between gap-4">
          {page > 1 ? (
            <Link href={searchHref({ q, type, page: page - 1 })} rel="prev" className="btn-punk btn-ghost min-h-11 text-lg">
              Previous
            </Link>
          ) : (
            <span aria-disabled="true" className="btn-punk btn-ghost min-h-11 text-lg opacity-40">
              Previous
            </span>
          )}
          <p className="label-mono m-0 text-muted" aria-live="polite">
            Page {page} of {pages} · {total} results
          </p>
          {page < pages ? (
            <Link href={searchHref({ q, type, page: page + 1 })} rel="next" className="btn-punk min-h-11 text-lg [--shadow:var(--color-signal)]">
              Next
            </Link>
          ) : (
            <span aria-disabled="true" className="btn-punk min-h-11 text-lg opacity-40">
              Next
            </span>
          )}
        </nav>
      )}
    </>
  );
}
