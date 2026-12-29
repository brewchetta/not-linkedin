// Happy Hour: the community board's front page, a list of its categories.
//
// Server Component: it asks the database (get_board_categories, migration 0027) for every
// category with its thread count and latest activity, then draws one panel per category. The
// board is for signed-in accounts only.
import Link from "next/link";
import { categoryHref, type CategoryRow } from "@/lib/board";
import BoardSearchForm from "../_components/BoardSearchForm";
import HappyHourColumns from "../_components/HappyHourColumns";
import TrendingTopics from "../_components/TrendingTopics";
import { parseTrendingTopics } from "@/lib/trending-topics";
import { boardTime, getViewer } from "./shared";

// Page title for the browser tab and screen readers (WCAG 2.4.2). The root layout's title template adds " | NotLinkedIn".
export const metadata = { title: "Happy Hour" };

export default async function HappyHourPage() {
  const { supabase } = await getViewer();
  // Both reads at once: the categories, and the week's trending threads (migration 0069). The trending
  // rows are checked by parseTrendingTopics, so an error or an odd row just means a shorter (or empty) list.
  const [{ data }, { data: trendingRows }] = await Promise.all([
    supabase.rpc("get_board_categories"),
    supabase.rpc("get_trending_threads"),
  ]);
  const categories = (data ?? []) as CategoryRow[];
  const trending = parseTrendingTopics(trendingRows);

  // The heading, intro and search box span the whole width; the two columns (the categories | the side
  // panels) start BELOW them, so "Your upcoming events" lines up with the first category card.
  const header = (
    <div className="mb-8">
      <h1>Happy Hour</h1>
      <p>
        The community board. Pick a category to read what people are talking about, start a thread, or join one. You can post under your
        own name or, if you are a person, under a random alias.
      </p>
      {/* Phones (owner, Dec 18 2026): extra room above the button so it sits evenly between the intro and the search. */}
      <p className="flex max-w-2xl flex-wrap gap-3 max-sm:!mt-10">
        <Link href="/happy-hour/calendar" className="btn">Community calendar</Link>
        {/* Barter / Trade (migration 0051): find people near you by skill, then swipe. People only; the page explains the opt-in. */}
        <Link href="/happy-hour/barter" className="btn btn-secondary">Barter / Trade near you</Link>
      </p>
      {/* Search every thread, archived ones included (migration 0043). */}
      {/* More room above the search on phones (owner, Dec 18 2026): `mt-10` there, the old `mt-6` from `sm` up. */}
      <div className="mb-6 mt-10 sm:mt-6">
        <BoardSearchForm />
      </div>
      <p className="max-w-2xl text-sm text-muted">
        If you archive a post, other people can no longer see it, but we keep a copy.
      </p>
    </div>
  );

  // The category grid uses `minmax(0,1fr)` so a card can shrink to the screen; a plain `1fr` track never goes below
  // its content's width, which pushed the cards off the page on phones (owner, Dec 18 2026).
  return (
    <HappyHourColumns header={header}>
      {/* Trending topics first, above the categories: it is the "what's happening now" view of the whole board.
          Left out when the board itself is unavailable (no categories), so the page shows one message, not two. */}
      {categories.length > 0 && <TrendingTopics topics={trending} />}
      {categories.length === 0 ? (
        <p>The board isn&apos;t available right now. Please try again later.</p>
      ) : (
        <ul className="m-0 grid list-none grid-cols-[minmax(0,1fr)] gap-6 p-0 sm:grid-cols-2">
          {categories.map((c) => {
            const threads = Number(c.thread_count);
            return (
              <li key={c.slug} className="card flex flex-col p-5">
                {/* `[overflow-wrap:anywhere]`: the corporate side's wide capitals made "IMPORTANT NOTICES & ANNOUNCEMENTS" wider than a 320px card, and the page clips sideways overflow, so the end of the word was hidden (WCAG 1.4.10). A very long word now breaks instead. */}
                <h2 className="m-0 text-center text-2xl [overflow-wrap:anywhere] sm:text-left sm:text-3xl">
                  <Link href={categoryHref(c.slug)}>{c.name}</Link>
                </h2>
                <p className="mb-0 mt-2 text-base">{c.description}</p>
                <p className="eyebrow mb-0 mt-auto pt-4 text-muted">
                  {c.who_can_start === "staff" && <span className="tag mr-2">Staff post</span>}
                  {threads === 1 ? "1 thread" : `${threads} threads`}
                  {c.last_post_at && <> · latest {boardTime(c.last_post_at)}</>}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </HappyHourColumns>
  );
}
