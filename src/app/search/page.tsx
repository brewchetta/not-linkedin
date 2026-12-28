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
import NewMembersStrip from "../_components/NewMembersStrip";
import { LiveResults, LiveSearch, LiveSearchForm } from "../_components/LiveSearch";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Search" };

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
      <p className="eyebrow mb-3 text-emphasis">{peopleAllowed ? "Find your people" : "Find your next crew"}</p>
      <h1>Search</h1>
      {/* Live search: the text and filter go into the URL as ?q=...&type=... and this page reads them back above.
          `LiveSearchForm` fetches the new results in the background as you type or change the filter (no page
          reload; see LiveSearch.tsx), and is still a plain GET form when JavaScript is off. The labels are visually hidden (`sr-only`) because the
          placeholder and options already say what each control is, but screen readers still need them. */}
      {/* On phones the search box takes its own full-width row (`basis-full`) with the filter and button
          beside each other underneath; from `sm` up everything shares one row. The placeholder is short on
          purpose: the long wording ("Search by name, industry, or job title", which is still the label for
          screen readers) did not fit a phone-width box at a readable size. */}
      <LiveSearch>
      <LiveSearchForm action="/search" typing className="mb-8 flex flex-wrap items-center gap-3 sm:mb-12 sm:gap-4">
        <label htmlFor="search-q" className="sr-only">
          Search by name, industry, or job title
        </label>
        <input
          id="search-q"
          name="q"
          defaultValue={q}
          placeholder="Name, industry, or job title"
          className="search-field min-w-0 flex-1 basis-full sm:basis-64"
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
        <button type="submit" className="btn">
          Search
        </button>
      </LiveSearchForm>
      {/* "New members" (migration 0065): accounts that joined in the last two weeks, shown only on the plain
          first page (no search text). Once someone types, the results take its place, so the strip never
          pushes the results down mid-search. Who appears is decided in the database (get_new_members). */}
      {!q && page === 1 && <NewMembersStrip viewerType={me?.account_type} />}
      {/* `summary` is read out by screen readers when the results change in place (see LiveResults). */}
      <LiveResults summary={total === 0 ? "No results" : total === 1 ? "1 result" : `${total} results`}>
      {/* One row per result: photo, big name, and a tag saying person or company. Hovering a row
          lifts it a little. */}
      {/* Equal-size cards: grid items already stretch to the tallest one in their row, and the <li> is a
          flex box whose link is `w-full` and fills it, so both cards in a row are the same height and width.
          From `lg` up `min-h-36` also gives every card the same minimum height across rows; below `lg` there is
          no minimum, so a stacked card is exactly as tall as its content. */}
      {/* COLUMN SIZING (owner, Dec 23 2026: two columns started too early). It used to be one column on phones
          and two from `sm` (640px). But the photo here is a square as tall as the text beside it, so in a narrow
          card a long name wraps, the text grows taller, the photo grows wider and the text column shrinks
          again: from 640px to about 900px names broke mid-word, ran a letter per line or were clipped.
          Now the grid fits as many columns as there is room for, but never one narrower than 32rem
          (`auto-fill` + `minmax(min(100%,32rem),1fr)`), the width at which names, the tag and the industry
          read naturally beside the photo. With the page's side padding that means ONE column until about 1170px
          wide, two up to about 1730px, three up to about 2290px and four beyond (each card stays about 590px or
          wider). It was 28rem until Dec 28 2026 (owner: on a 2560px screen the cards were squeezed): 28rem let a
          2560px screen fit five ~474px cards, too narrow for a long name beside the photo. The New members strip
          above uses the same rule with 20rem, because its cards are smaller (a fixed-size photo, a smaller name).
          `min(100%, ...)` lets the single column shrink to a phone's width instead of forcing 32rem (the body
          clips sideways overflow, it never scrolls), and the `minmax` floor still stops a long unbreakable name
          or handle from pushing a card off the right edge. Tailwind only sees complete class strings, so the
          value is written out in full. */}
      <ul className="m-0 grid list-none gap-4 p-0 sm:gap-6 [grid-template-columns:repeat(auto-fill,minmax(min(100%,32rem),1fr))]">
        {results?.map((r) => (
          <li key={r.handle} className="flex">
            <Link
              href={`/p/${r.handle}`}
              className="flex w-full min-w-0 flex-col items-center gap-3 card p-4 text-center lg:min-h-36 lg:flex-row lg:items-stretch lg:gap-4 lg:text-left text-fg no-underline transition hover:-translate-x-1 hover:-translate-y-1 hover:text-fg"
            >
              {/* STACKED BELOW `lg` (owner, Dec 28 2026: on a 744px portrait tablet the side-by-side card was
                  scrunched and text ran off it). On phones AND tablets (under `lg`, 1024px) everything in the card
                  stacks (`flex-col`) and is centred: the photo on top at a fixed, small 80px square, then the name,
                  the tag and handle, and the industry, one under the other. The card has no fixed or minimum height
                  there, so it grows to fit whatever wraps. The breakpoint used to be `sm` (640px), which put
                  portrait tablets in the row layout below.
                  From `lg` up the card is a row: a FIXED 112px photo (`lg:h-28 lg:w-28`, exactly the inner height
                  of a `min-h-36` card), vertically centred beside the text. It used to stretch to the text's height
                  (`self-stretch` + `aspect-square`), but that made a loop: a long name wraps, the text gets taller,
                  the photo gets wider, the text column gets narrower and the name wraps again, until it spilled out
                  of the top of the card (owner, Dec 28 2026). A fixed size breaks the loop: if the text is taller
                  than the photo, the card simply grows. The photo is absolutely positioned to fill this box. */}
              <span className="relative aspect-square h-20 w-20 shrink-0 lg:h-28 lg:w-28 lg:self-center">
                <Avatar url={r.avatar_url} name={r.display_name} size="fill" />
              </span>
              <span className="min-w-0 max-w-full lg:self-center">
                <span className="block break-words font-heading text-xl uppercase leading-tight sm:text-2xl lg:leading-none">{r.display_name}</span>
                <span className="mt-2 flex flex-wrap items-center justify-center gap-2 lg:justify-start">
                  <span className="tag">{r.account_type}</span>
                  {/* Names, handles and industries WRAP instead of being cut off with an ellipsis ("DEERE & ...", "@DEERE-AND-COMPA"):
                      a cut-off name hides the one thing the card is for, and with two columns on a tablet it happened
                      on most cards (WCAG 1.4.10 and 1.4.4: no loss of information). `[overflow-wrap:anywhere]`
                      breaks a long handle at any letter if it must. */}
                  <span className="eyebrow min-w-0 max-w-full text-muted [overflow-wrap:anywhere]">@{r.handle}</span>
                </span>
                {/* Companies show their industry (the thing the list is sorted by) on its own line, under
                    the tag and handle. `block` puts it on a new line; `break-words` wraps a long industry
                    inside the card instead of stretching it or cutting it off. */}
                {industryOf(r.companies) && (
                  <span className="eyebrow mt-2 block break-words text-muted">{industryOf(r.companies)}</span>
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
        // Previous / page count / Next stay on ONE line on phones (`flex-nowrap`). Below `sm` the two buttons are
        // red-block arrows and the middle text drops its "· N results" part (`sr-only`), so all three fit a
        // phone-width row. From `sm` up the words and the full count return, and the row may wrap if it needs to.
        <nav aria-label="Search result pages" className="mt-8 flex flex-nowrap items-center justify-between gap-2 sm:mt-12 sm:flex-wrap sm:gap-4">
          <PagerButton direction="prev" href={page > 1 ? searchHref({ q, type, page: page - 1 }) : null} />
          <p className="eyebrow m-0 min-w-0 text-center text-muted" aria-live="polite">
            Page {page} of {pages}
            <span className="sr-only sm:not-sr-only"> · {total} results</span>
          </p>
          <PagerButton direction="next" href={page < pages ? searchHref({ q, type, page: page + 1 }) : null} />
        </nav>
      )}
      </LiveResults>
      </LiveSearch>
    </>
  );
}

/**
 * One Previous / Next button. `href` is null when there is no such page (first or last page): the button is then
 * a greyed-out span, not a dead link.
 *
 * Two looks, swapped by CSS, because a `.btn*` class must never carry a Tailwind display utility (the swap
 * needs `hidden`), so each look sits inside its own wrapper that is shown or hidden instead:
 *   - phones (below `sm`): a red block (`.btn`) with just an arrow, for BOTH directions;
 *   - `sm` and up: the words, as before (Previous is the quieter `.btn-secondary`, Next the red `.btn`).
 * Whichever wrapper is `display: none` is also hidden from screen readers, so each button is announced once
 * (as "Previous" / "Next", via the `sr-only` text in the arrow version).
 */
function PagerButton({ direction, href }: { direction: "prev" | "next"; href: string | null }) {
  const prev = direction === "prev";
  const word = prev ? "Previous" : "Next";
  const arrow = prev ? "←" : "→";
  const rel = prev ? "prev" : "next";
  const phoneClass = "btn min-h-11 min-w-14 px-4 text-xl";
  const wideClass = `${prev ? "btn-secondary" : "btn"} min-h-11 text-lg`;
  const content = (cls: string, children: React.ReactNode, disabledClass = "") =>
    href ? (
      <Link href={href} rel={rel} className={cls}>
        {children}
      </Link>
    ) : (
      <span aria-disabled="true" className={`${cls} ${disabledClass}`}>
        {children}
      </span>
    );
  return (
    <>
      <span className="sm:hidden">
        {content(
          phoneClass,
          <>
            <span aria-hidden="true">{arrow}</span>
            <span className="sr-only">{word}</span>
          </>,
          "opacity-40",
        )}
      </span>
      <span className="hidden sm:block">{content(wideClass, word, "opacity-40")}</span>
    </>
  );
}
