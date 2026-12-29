// "Trending topics" on the Happy Hour front page (migration 0069): the 10 threads with the most posts in
// the past week, ranked.
//
// A Server Component with no state: the page asks the database (`get_trending_threads`, which decides who
// trends and returns no author fields), checks the rows with `parseTrendingTopics` (src/lib/trending-topics.ts)
// and hands the result here. Plain links, so it works without JavaScript.
//
// Accessibility: an ordered list, so a screen reader announces "list, 10 items" and the position; the rank
// is ALSO drawn as a big numeral (font-display is allowed for big numerals) and every number is in words
// ("12 posts this week"), never shown by colour alone.
import Link from "next/link";
import { categoryHref, replyCountLabel, threadHref } from "@/lib/board";
import { TRENDING_TOPICS_WINDOW_DAYS, recentPostsLabel, type TrendingTopic } from "@/lib/trending-topics";
import { boardTime } from "../happy-hour/shared";

export default function TrendingTopics({ topics }: { topics: TrendingTopic[] }) {
  return (
    <section aria-labelledby="trending-topics-heading" className="card mb-8 p-4 sm:p-5">
      <h2 id="trending-topics-heading" className="m-0 text-2xl sm:text-3xl">Trending topics</h2>
      <p className="m-0 mt-2 text-base text-muted">
        The threads with the most posts in the last {TRENDING_TOPICS_WINDOW_DAYS} days, across every category.
      </p>
      {topics.length === 0 ? (
        <p className="mb-0 mt-4">Nothing is trending this week. Start a thread, or reply to one.</p>
      ) : (
        <ol className="m-0 mt-4 list-none p-0">
          {topics.map((t, i) => (
            // Two columns: a fixed-width rank and the thread. `minmax(0,1fr)` lets a long title wrap
            // instead of pushing the card wider than a phone screen (the body clips sideways overflow).
            <li
              key={t.threadId}
              className="m-0 grid grid-cols-[2.75rem_minmax(0,1fr)] items-baseline gap-3 border-t-2 border-line/30 py-3 first:border-t-0 first:pt-0 last:pb-0"
            >
              {/* The rank is decoration for sighted readers; the <ol> already tells assistive tech the position. */}
              <span aria-hidden="true" className="text-right font-display text-3xl leading-none">{i + 1}</span>
              <div className="min-w-0">
                <Link href={threadHref(t.threadId)} className="font-bold [overflow-wrap:anywhere]">{t.title}</Link>
                <p className="eyebrow m-0 mt-1 text-muted">
                  <Link href={categoryHref(t.categorySlug)}>{t.categoryName}</Link>
                  {" · "}
                  {recentPostsLabel(t.recentPosts)}
                  {" · "}
                  {replyCountLabel(t.replies)}
                  {" · latest "}
                  {boardTime(t.lastPostAt)}
                </p>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
