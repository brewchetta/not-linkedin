/*
  Happy Hour "Trending topics" (migration 0069): the pure rules and wording behind the list of the
  10 threads with the most activity in the past week, on the board's front page.

  WHICH THREADS TREND is decided inside Postgres, by `get_trending_threads()`: the board's tables have
  no grants (migration 0027), and counting recent posts means reading `board_posts`, which holds the
  real author of every anonymous post. So the counting happens in a `security definer` function that
  returns no author fields at all. This file only:
    - holds the policy numbers, so the page and the tests share one copy, and a drift test
      (trending-topics.test.ts) ties them to the SQL;
    - checks the rows that come back (`parseTrendingTopics`), so a surprise from the database can
      never put something odd on the page (a bad id would build a broken link, a missing title an
      empty one);
    - holds the wording of the counts.

  It is pure (no `server-only`, no `@/` imports) so Node's test runner can import it.
*/
import { isUuid } from "./security-log.ts";

/** How many threads the list shows. Mirrors `limit 10` in migration 0069. */
export const TRENDING_TOPICS_COUNT = 10;

/** "The past week": posts written within this many days count. Mirrors `interval '7 days'` in 0069. */
export const TRENDING_TOPICS_WINDOW_DAYS = 7;

/** One trending thread, as the page uses it (camelCase, counts as plain numbers). */
export type TrendingTopic = {
  threadId: string;
  title: string;
  categorySlug: string;
  categoryName: string;
  /** Visible posts written in the thread in the past week (always at least 1). */
  recentPosts: number;
  /** Visible replies, all time (the opening post is not a reply), the same number the category lists show. */
  replies: number;
  lastPostAt: string;
};

/** Non-empty trimmed text, or null. */
function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/**
  A whole, non-negative count, or null. PostgREST sends Postgres `bigint` as a JSON number, but a
  string is accepted too (as in board.ts), because bigints may arrive as text from other clients.
*/
function count(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
  Turns whatever `get_trending_threads()` returned into topics, strictly: anything that isn't an array
  gives nothing, and a row is SKIPPED (never repaired) when its id isn't a uuid, its title, category or
  date is missing or unreadable, or a count isn't a whole number. A thread with no post this week is
  not trending, so `recent_post_count` must be at least 1. Never more than TRENDING_TOPICS_COUNT
  topics, a thread id seen twice is shown once (React keys are ids), and the database's order (the
  ranking) is kept. Any extra column is ignored, so nothing but these fields can reach the page.
*/
export function parseTrendingTopics(rows: unknown): TrendingTopic[] {
  if (!Array.isArray(rows)) return [];
  const out: TrendingTopic[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (out.length >= TRENDING_TOPICS_COUNT) break;
    if (typeof row !== "object" || row === null) continue;
    const r = row as Record<string, unknown>;
    const threadId = typeof r.thread_id === "string" && isUuid(r.thread_id) ? r.thread_id.toLowerCase() : null;
    const title = text(r.title);
    const categorySlug = text(r.category_slug);
    const categoryName = text(r.category_name);
    const recentPosts = count(r.recent_post_count);
    const replies = count(r.reply_count);
    const lastPostAt = typeof r.last_post_at === "string" && !Number.isNaN(Date.parse(r.last_post_at)) ? r.last_post_at : null;
    if (!threadId || !title || !categorySlug || !categoryName || recentPosts === null || replies === null || !lastPostAt) continue;
    if (recentPosts < 1 || seen.has(threadId)) continue;
    seen.add(threadId);
    out.push({ threadId, title, categorySlug, categoryName, recentPosts, replies, lastPostAt });
  }
  return out;
}

/** "1 post this week" / "12 posts this week" (the list's main number, always in words, never colour alone). */
export function recentPostsLabel(n: number): string {
  return n === 1 ? "1 post this week" : `${n} posts this week`;
}
