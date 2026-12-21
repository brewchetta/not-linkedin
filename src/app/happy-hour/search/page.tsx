// Happy Hour thread search results (migration 0043: search_board_threads).
//
// The address is `/happy-hour/search?q=<words>[&category=<slug>][&page=N]`, so a search can be
// bookmarked, works without JavaScript and keeps the back button. It finds threads by the words in
// their TITLE or in any visible POST, and it deliberately INCLUDES archived (inactive) threads:
// each one is marked with an "Archived" tag in words. Reading is for signed-in members only (the
// layout's proxy redirect, getViewer() and the database function all check it).
//
// Privacy: the database returns the same safe opener fields as the category lists (a name only when
// the opener chose to be named, the alias otherwise, never `author_id`), and it never searches
// people's names, so a search can't reveal who is behind an alias.
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ARCHIVED_TAG,
  BOARD_HOME,
  SEARCH_RESULTS_PER_PAGE,
  authorLabel,
  boardErrorMessage,
  categoryHref,
  parseCategorySlug,
  parseSearchInput,
  replyCountLabel,
  searchHref,
  searchResultCountLabel,
  threadHref,
  type CategoryRow,
  type SearchRow,
} from "@/lib/board";
import { clampPage, pageRange, parsePage, totalPages } from "@/lib/pagination";
import BoardSearchForm from "../../_components/BoardSearchForm";
import { LiveResults, LiveSearch } from "../../_components/LiveSearch";
import { boardTime, firstParam, getViewer } from "../shared";
import HappyHourColumns from "@/app/_components/HappyHourColumns";
import { BackLink } from "../../_components/Breadcrumb";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Search threads" };

export default async function BoardSearchPage({ searchParams }: PageProps<"/happy-hour/search">) {
  const query = await searchParams;
  const { supabase } = await getViewer();

  // The optional category filter: a malformed slug is ignored (everywhere), an unknown one finds nothing.
  const category = parseCategorySlug(firstParam(query.category));
  const rawQ = firstParam(query.q);
  const parsed = parseSearchInput(rawQ);

  // Category names for the "in <category>" line and the box label.
  const { data: categoryData } = await supabase.rpc("get_board_categories");
  const categories = (categoryData ?? []) as CategoryRow[];
  const scope = category ? categories.find((c) => c.slug === category) ?? null : null;

  const page = parsePage(query.page);
  let results: SearchRow[] = [];
  if (parsed.ok) {
    const { from } = pageRange(page, SEARCH_RESULTS_PER_PAGE);
    const { data } = await supabase.rpc("search_board_threads", {
      p_query: parsed.value.text,
      p_category_slug: category,
      p_limit: SEARCH_RESULTS_PER_PAGE,
      p_offset: from,
    });
    results = (data ?? []) as SearchRow[];
    // A page past the end (an old bookmark): go to the real last page.
    if (results.length === 0 && page > 1) {
      const { data: first } = await supabase.rpc("search_board_threads", {
        p_query: parsed.value.text,
        p_category_slug: category,
        p_limit: 1,
        p_offset: 0,
      });
      const total = Number(first?.[0]?.total_count ?? 0);
      redirect(searchHref(parsed.value.text, { category, page: clampPage(page, totalPages(total, SEARCH_RESULTS_PER_PAGE)) }));
    }
  }
  const total = Number(results[0]?.total_count ?? 0);
  const pages = totalPages(total, SEARCH_RESULTS_PER_PAGE);
  // Only complain about an empty box when a search was actually attempted (`?q=` present).
  const problem = !parsed.ok && rawQ !== undefined ? boardErrorMessage(parsed.error) : null;

  return (
    <HappyHourColumns>
      <p className="relative z-10 m-0">
        <BackLink href={BOARD_HOME}>Happy Hour</BackLink>
        {scope && (
          <>
            {" / "}
            <Link href={categoryHref(scope.slug)}>{scope.name}</Link>
          </>
        )}
      </p>
      <h1 className="mt-4 text-3xl leading-[1.1] sm:text-5xl">Search threads</h1>
      <p>
        Finds threads by the words in their title or in any post, including archived threads (the ones nobody has posted in for a while).
        Names and aliases are not searched.
      </p>

      {/* LiveSearch lets the form (submit-only here) and the results share a "searching" flag, so the old results dim while the new ones load in place. */}
      <LiveSearch>
      <BoardSearchForm category={scope?.slug ?? null} categoryName={scope?.name ?? null} defaultValue={parsed.ok ? parsed.value.text : (rawQ ?? "")} />
      {scope && (
        <p className="mt-2 text-sm text-muted">
          Searching only in {scope.name}. <Link href={searchHref(parsed.ok ? parsed.value.text : "")}>Search everywhere</Link>
        </p>
      )}

      {/* `summary` is read out by screen readers when the results change in place (see LiveResults). */}
      <LiveResults summary={parsed.ok ? searchResultCountLabel(total) : undefined}>
      {problem && <p role="alert" className="alert mt-4">{problem}</p>}

      {parsed.ok && (
        <>
          <h2 className="mt-8 text-3xl">{searchResultCountLabel(total)}</h2>
          {results.length === 0 ? (
            <p>Nothing matches those words. Try fewer or shorter words: each word also matches longer ones that start with it.</p>
          ) : (
            <ul className="m-0 list-none space-y-4 p-0">
              {results.map((t) => {
                const opener = authorLabel({
                  isAnonymous: t.opener_is_anonymous,
                  alias: t.opener_alias,
                  name: t.opener_name,
                  handle: t.opener_handle,
                });
                return (
                  <li key={t.thread_id} className="card p-5">
                    <h3 className="m-0 text-2xl">
                      <Link href={threadHref(t.thread_id)}>{t.title}</Link>
                    </h3>
                    {t.snippet && <p className="mb-0 mt-2 text-base">…{t.snippet}…</p>}
                    <p className="eyebrow mb-0 mt-2 text-muted">
                      {/* Archived is said in words, never only by colour or position. */}
                      {t.is_archived && <span className="tag mr-2">{ARCHIVED_TAG}</span>}
                      <Link href={categoryHref(t.category_slug)}>{t.category_name}</Link>
                      {" · "}
                      {t.story_id ? (
                        <>
                          <span className="tag mr-2">News story</span>
                          {t.story_source}
                        </>
                      ) : (
                        <>
                          {opener.name}
                          {t.opener_is_anonymous && <span className="tag-quiet ml-2 px-1">alias</span>}
                          {t.opener_type === "company" && <span className="tag ml-2">Company</span>}
                        </>
                      )}
                      {" · "}
                      {replyCountLabel(Number(t.reply_count))}
                      {" · latest "}
                      {boardTime(t.last_post_at)}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
          {pages > 1 && parsed.ok && (
            <nav aria-label="Pages" className="mt-8 flex items-center gap-4">
              {page > 1 ? (
                <Link href={searchHref(parsed.value.text, { category, page: page - 1 })}>← Previous</Link>
              ) : (
                <span className="text-muted">← Previous</span>
              )}
              <span className="eyebrow text-muted">
                Page {page} of {pages}
              </span>
              {page < pages ? (
                <Link href={searchHref(parsed.value.text, { category, page: page + 1 })}>Next →</Link>
              ) : (
                <span className="text-muted">Next →</span>
              )}
            </nav>
          )}
        </>
      )}
      </LiveResults>
      </LiveSearch>
    </HappyHourColumns>
  );
}
