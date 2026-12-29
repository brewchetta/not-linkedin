-- Happy Hour "Trending topics": the 10 threads with the most activity in the past week, shown on the
-- board's front page (src/app/happy-hour/page.tsx, rules in src/lib/trending-topics.ts).
--
-- WHAT "ACTIVITY" MEANS (decided with the owner, Dec 29 2026)
--   The number of VISIBLE posts written in the thread in the last 7 days (the opening post counts if it
--   was written inside the window, so a brand-new thread with a lively start can trend). It is NOT the
--   all-time reply count: a long, old thread that got one reply this week should not beat a thread that
--   is busy right now. Ties go to the more recently active thread, then the id, so the order never flips
--   between page loads.
--
--   This replaces nothing: the per-category "Trending threads" card on the live-chat categories
--   (splitTrending in src/lib/board.ts) keeps its own simpler rule, computed from the page it already
--   loaded. This function is the "count recent posts" version that file's comment asked for.
--
-- WHY A DATABASE FUNCTION (and not a query in the page)
--   board_threads and board_posts have no grants at all (migration 0027): the only way in is a
--   `security definer` function that decides what a caller may see. Counting recent posts needs to read
--   board_posts, which also holds `author_id`, so the count must be done in here, where we choose
--   exactly which columns leave the database.
--
-- PRIVACY (the board's anonymity promise)
--   The result has NO author fields at all (no opener, no alias, no account id): a "what's hot" list
--   does not need them, and leaving them out means this function can't be joined with anything to point
--   at a person. The two counts it returns (posts this week, all-time replies) and the latest-activity
--   time can already be read off the thread page itself (every post shows its time), so nothing new
--   about anybody is revealed. Hidden posts (archived by their author, removed by a moderator) are never
--   counted, and hidden threads never appear (board_thread_visible, as everywhere else).
--
-- THE NUMBERS (10 threads, 7 days) are fixed here, not arguments, so a caller can't ask for a bigger
-- list or a wider window. TRENDING_TOPICS_COUNT and TRENDING_TOPICS_WINDOW_DAYS in
-- src/lib/trending-topics.ts are the same numbers (a drift test reads this file).
--
-- INACTIVE THREADS (migration 0043) need no extra rule: a thread with a post in the last 7 days is, by
-- definition, active (inactive = no post for 90 days).

-- ---------- 1. An index for "posts written recently" ----------
-- Partial (visible posts only), matching the function's own `hidden_at is null` filter, so the
-- index stays small and Postgres can use it for the 7-day range scan instead of reading every post.
create index board_posts_recent on board_posts (created_at) where hidden_at is null;

-- ---------- 2. The function ----------
-- Every signed-in account may call it (people and companies both read the board); a signed-out
-- caller gets no rows (and has no execute grant anyway, see section 3).
--   recent_post_count  visible posts written in the last 7 days (always >= 1: a thread with none
--                      this week is not trending)
--   reply_count        visible posts that are not the opening post, all time (the same number the
--                      category lists show, so the two pages never disagree)
--   title              the thread's own title, or the news story's title for a story thread
create function get_trending_threads()
returns table (
  thread_id uuid, title text, category_slug text, category_name text,
  recent_post_count bigint, reply_count bigint, last_post_at timestamptz
)
language sql stable security definer set search_path = public as $$
  with recent as (
    -- Visible posts from the window, counted per thread. `>=`: a post written exactly 7 days ago
    -- still counts (the tests pin both sides of the boundary).
    select p.thread_id, count(*) as n
    from board_posts p
    where p.hidden_at is null and p.created_at >= now() - interval '7 days'
    group by p.thread_id
  )
  select t.id, coalesce(t.title, s.title), c.slug, c.name,
    r.n,
    (select count(*) from board_posts p where p.thread_id = t.id and p.hidden_at is null and not p.is_opening),
    t.last_post_at
  from recent r
  join board_threads t on t.id = r.thread_id
  join board_categories c on c.id = t.category_id
  left join news_stories s on s.id = t.story_id
  where auth.uid() is not null and board_thread_visible(t)
  order by r.n desc, t.last_post_at desc, t.id desc
  limit 10
$$;

-- ---------- 3. Who may run it ----------
-- New functions are executable by PUBLIC by default in Postgres: take that away, then let signed-in
-- accounts in (the same pattern as every other board reader).
revoke execute on function get_trending_threads() from public, anon;
grant execute on function get_trending_threads() to authenticated;
