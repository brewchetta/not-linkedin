-- Happy Hour: INACTIVE-thread archive (90 days with no new post) and thread search.
--
-- WORDING, because two things are both called "archive" on this site:
--   * "Archived BY THE AUTHOR / removed by a moderator" (`hidden_at` + `hidden_reason`, migrations
--     0027/0028) = the thread is GONE for everyone but admins. Nothing in this file touches that.
--   * "Archived for INACTIVITY" (this file) = nobody has posted for 90 days. The thread leaves the
--     normal lists and the counts, but stays fully readable, searchable and repliable. In the UI it
--     carries an "Archived" tag in words. Everything below says "inactive" to keep the two apart.
--
-- DESIGN DECISION: the inactive state is COMPUTED ON READ from `last_post_at`, not stored.
--   A pg_cron job that stamps `archived_at` once a day was the alternative. Computing it is better
--   here because:
--     1. There is no state that can be stale or wrong. A cron job that is late, paused or fails
--        (as the digest scheduler did) would leave 90-day-old threads in the live lists, and a
--        crash between "stamp" and "list" could show a thread in both places. A predicate cannot.
--     2. REVIVAL is automatic and cannot be bypassed: every write goes through `add_board_post`,
--        which already sets `last_post_at = now()`, so one new post moves the thread out of the
--        inactive set. With a stored flag each write function would need its own "clear the flag"
--        line (and a forgotten one is a bug); here there is nothing to forget. The language screen
--        still runs BEFORE `add_board_post` in create_board_post / create_board_story_post
--        (migration 0029), so a blocked post does not revive anything (an integration test proves it).
--     3. No extra write traffic, no new column, no migration of existing rows.
--   Cost: a cheap extra predicate on `last_post_at`, which `board_threads_category` already indexes
--   (category_id, last_post_at desc). Re-check this if the table ever reaches millions of rows.
--
-- EVENTS AND STORIES
--   * Calendar events (migration 0032) are board threads. An event is never inactive while it is
--     still upcoming or running: the inactivity clock starts at the LATER of the last post and the
--     event's end (`coalesce(ends_at, starts_at)`), so an event 6 months away is never archived and
--     a finished event archives 90 days after it ended (or after its last reply). The calendar
--     itself (`get_calendar_events`, `event_visible`), reminders and signups do NOT look at this
--     state at all (an archived event thread is a finished event, which signups already refuse with
--     NL004), so none of them changed. Archived event threads still show in the calendar by date.
--   * A news-story thread (story_id) follows the same 90-day rule; a first reply on it after that
--     revives it. get_board_story_threads (the "Discuss (N)" link on a company's story card) is
--     unchanged: it counts archived threads too, because they are still readable.
--
-- SEARCH
--   `search_board_threads` finds threads by the words in their TITLE (or, for a story thread, the
--   story's title) or in any VISIBLE POST, archived-for-inactivity threads included. It uses
--   Postgres full-text search with the 'simple' configuration (no stemming, no stop words, so what
--   people type is what is matched) and a prefix match on every word ("arch" finds "archive"),
--   ALL words must appear in the same title or the same post. Why full-text and not a plain
--   "contains" (position()) like the admin search: a contains match must read every post body, a
--   GIN index (below) lets the board grow; and because the query is rebuilt from letters and digits
--   only, a typed `%`, `_`, `\`, quote, `&`, `|` or `!` can never become an operator or a wildcard.
--   Trade-offs, accepted: a match in the MIDDLE of a word ("ship" in "friendship") is not found, no
--   typo tolerance, and no stemming ("ran" does not find "running"; the prefix rule does make
--   "run" find "running").
--   AUTHORS ARE NOT SEARCHABLE: names, handles and aliases are never matched, so searching a
--   person's name cannot reveal which threads they posted in under an alias. The results carry the
--   same opener fields as get_board_threads (name only when the opener chose to be named, the alias
--   otherwise) and never `author_id`.

-- ---------- 1. The one number: how long a thread may sit unanswered ----------
-- INACTIVE_AFTER_DAYS in src/lib/board.ts is the same number (a drift test reads this file).
create function board_inactive_after()
returns interval
language sql immutable set search_path = public as $$
  select interval '90 days'
$$;
revoke execute on function board_inactive_after() from public, anon, authenticated;

-- ---------- 2. Is this thread inactive? (closed helper) ----------
-- True when the thread's last activity is OLDER than 90 days (a thread whose last activity was
-- exactly 90 days ago is still active: the comparison is strict, and the tests pin both sides).
-- Last activity = the later of the newest post and, for a calendar event, the event's end.
-- Only decides "inactive"; whether the thread is shown AT ALL is still board_thread_visible().
create function board_thread_inactive(t board_threads)
returns boolean
language sql stable security definer set search_path = public as $$
  select greatest(
           t.last_post_at,
           coalesce((select coalesce(e.ends_at, e.starts_at) from events e where e.thread_id = t.id), t.last_post_at)
         ) < now() - board_inactive_after()
$$;
revoke execute on function board_thread_inactive(board_threads) from public, anon, authenticated;

-- ---------- 3. Search indexes ----------
-- The expressions here must match the ones in the search function EXACTLY, or Postgres can't use
-- the index. Posts: only visible ones (the search function also filters `hidden_at is null`).
create index board_posts_body_search on board_posts using gin (to_tsvector('simple', body)) where hidden_at is null;
create index board_threads_title_search on board_threads using gin (to_tsvector('simple', coalesce(title, '')));

-- ---------- 4. The search text -> a safe tsquery (closed helper) ----------
-- Keeps only runs of letters and digits (at most 8 words, each cut to 40 characters, words of ONE
-- character dropped because "a:*" would match half the board), joins them with AND and gives each
-- a prefix match. Returns NULL when nothing usable is left. MAX_SEARCH_WORDS and friends in
-- src/lib/board.ts are the same numbers (a drift test reads this file).
-- plpgsql only so an unexpected parser complaint becomes "no search" instead of an error.
create function board_search_query(p_query text)
returns tsquery
language plpgsql stable set search_path = public as $$
declare
  v_terms text;
begin
  select string_agg(w || ':*', ' & ' order by n)
  into v_terms
  from (
    select left(m[1], 40) as w, n
    from regexp_matches(lower(left(coalesce(p_query, ''), 200)), '[[:alnum:]]+', 'g') with ordinality as r(m, n)
    where char_length(m[1]) >= 2
    order by n
    limit 8
  ) words;
  if v_terms is null then
    return null;
  end if;
  return to_tsquery('simple', v_terms);
exception when others then
  return null;
end
$$;
revoke execute on function board_search_query(text) from public, anon, authenticated;

-- ---------- 5. Reading: the category lists now leave out inactive threads ----------
-- Return types change, so the old versions are dropped first. PostgREST calls with named
-- arguments, so the new `p_archived` argument (default false) does not break the old 3-argument calls.
drop function get_board_categories();
drop function get_board_threads(text, int, int);
drop function get_board_thread(uuid);

-- The categories with how busy they are. `thread_count` and `last_post_at` count LIVE threads
-- (visible and not inactive); `archived_count` is the readable-but-inactive ones.
create function get_board_categories()
returns table (
  slug text, name text, description text, sort_order smallint, who_can_start text,
  can_start boolean, thread_count bigint, last_post_at timestamptz, archived_count bigint
)
language sql stable security definer set search_path = public as $$
  select c.slug, c.name, c.description, c.sort_order, c.who_can_start,
    (c.who_can_start = 'members' or is_site_admin()),
    (select count(*) from board_threads t
       where t.category_id = c.id and board_thread_visible(t) and not board_thread_inactive(t)),
    (select max(t.last_post_at) from board_threads t
       where t.category_id = c.id and board_thread_visible(t) and not board_thread_inactive(t)),
    (select count(*) from board_threads t
       where t.category_id = c.id and board_thread_visible(t) and board_thread_inactive(t))
  from board_categories c
  where auth.uid() is not null
  order by c.sort_order
$$;

-- One page of a category's threads, most recently active first. By default only LIVE threads;
-- with p_archived = true only the inactive ("Archived") ones. Everything else is as in 0027:
-- `total_count` is the number of threads in THIS list (the same on every row), `reply_count` the
-- visible posts that are not the opening post, a story thread shows the story's title and source,
-- and the opener is a name only when they chose to be named. The page size is clamped to 1-50.
create function get_board_threads(p_category_slug text, p_limit int, p_offset int, p_archived boolean default false)
returns table (
  thread_id uuid, title text, story_id uuid, story_source text,
  created_at timestamptz, last_post_at timestamptz, reply_count bigint, total_count bigint,
  opener_is_anonymous boolean, opener_alias text,
  opener_handle text, opener_name text, opener_avatar_url text, opener_type text,
  is_archived boolean
)
language sql stable security definer set search_path = public as $$
  with page as (
    select t.*, count(*) over () as total_count
    from board_threads t
    join board_categories c on c.id = t.category_id
    where c.slug = p_category_slug and auth.uid() is not null and board_thread_visible(t)
      and board_thread_inactive(t) = coalesce(p_archived, false)
    order by t.last_post_at desc, t.id desc
    limit greatest(least(coalesce(p_limit, 20), 50), 1)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select
    v.id, coalesce(v.title, s.title), v.story_id, s.source,
    v.created_at, v.last_post_at,
    (select count(*) from board_posts p where p.thread_id = v.id and p.hidden_at is null and not p.is_opening),
    v.total_count,
    o.is_anonymous, o.alias,
    case when o.is_anonymous then null else a.handle end,
    case when o.is_anonymous then null else a.display_name end,
    case when o.is_anonymous then null else a.avatar_url end,
    case when o.is_anonymous then null else a.account_type::text end,
    coalesce(p_archived, false)
  from page v
  left join news_stories s on s.id = v.story_id
  left join board_posts o on o.thread_id = v.id and o.is_opening and o.hidden_at is null
  left join accounts a on a.id = o.author_id
  order by v.last_post_at desc, v.id desc
$$;

-- One thread's header (as in 0027) plus `is_archived`: true when the thread is INACTIVE. The thread
-- is returned either way (it stays readable); a hidden one still returns no row.
create function get_board_thread(p_thread_id uuid)
returns table (
  thread_id uuid, title text, category_slug text, category_name text,
  created_at timestamptz, last_post_at timestamptz,
  story_id uuid, story_url text, story_source text, story_summary text,
  story_image_url text, story_ticker text, story_archived boolean,
  is_archived boolean
)
language sql stable security definer set search_path = public as $$
  select t.id, coalesce(t.title, s.title), c.slug, c.name, t.created_at, t.last_post_at,
    t.story_id, s.url, s.source, s.summary, s.image_url, s.ticker, s.archived_at is not null,
    board_thread_inactive(t)
  from board_threads t
  join board_categories c on c.id = t.category_id
  left join news_stories s on s.id = t.story_id
  where t.id = p_thread_id and auth.uid() is not null and board_thread_visible(t)
$$;

-- ---------- 6. Searching ----------
-- One page of threads matching the words in `p_query`, archived-for-inactivity ones INCLUDED
-- (`is_archived` says which). `p_category_slug` null or '' = every category, otherwise only that
-- one. Ordered: threads whose TITLE matches first, then most recently active. `title_match` says
-- whether the title (rather than a post) matched; `snippet` is a short excerpt, with no markup, of
-- the first visible post that matches (null when only the title matched). The same row fields as
-- get_board_threads otherwise. Nothing for a signed-out caller, nothing for a query with no usable
-- word (see board_search_query), page size clamped to 1-50.
create function search_board_threads(p_query text, p_category_slug text, p_limit int, p_offset int)
returns table (
  thread_id uuid, title text, category_slug text, category_name text, story_id uuid, story_source text,
  created_at timestamptz, last_post_at timestamptz, reply_count bigint, total_count bigint,
  opener_is_anonymous boolean, opener_alias text,
  opener_handle text, opener_name text, opener_avatar_url text, opener_type text,
  is_archived boolean, title_match boolean, snippet text
)
language sql stable security definer set search_path = public as $$
  with q as (select board_search_query(p_query) as tq),
  hits as (
    select t.*, c.slug as category_slug, c.name as category_name, q.tq,
      board_thread_inactive(t) as inactive,
      (to_tsvector('simple', coalesce(t.title, '')) @@ q.tq
        or to_tsvector('simple', coalesce(s.title, '')) @@ q.tq) as title_match
    from q
    join board_threads t on q.tq is not null
    join board_categories c on c.id = t.category_id
    left join news_stories s on s.id = t.story_id
    where auth.uid() is not null
      and (nullif(p_category_slug, '') is null or c.slug = p_category_slug)
      and board_thread_visible(t)
      and (
        to_tsvector('simple', coalesce(t.title, '')) @@ q.tq
        or to_tsvector('simple', coalesce(s.title, '')) @@ q.tq
        or exists (
          select 1 from board_posts p
          where p.thread_id = t.id and p.hidden_at is null
            and to_tsvector('simple', p.body) @@ q.tq
        )
      )
  ),
  page as (
    select h.*, count(*) over () as total_count
    from hits h
    order by h.title_match desc, h.last_post_at desc, h.id desc
    limit greatest(least(coalesce(p_limit, 20), 50), 1)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select
    v.id, coalesce(v.title, s.title), v.category_slug, v.category_name, v.story_id, s.source,
    v.created_at, v.last_post_at,
    (select count(*) from board_posts p where p.thread_id = v.id and p.hidden_at is null and not p.is_opening),
    v.total_count,
    o.is_anonymous, o.alias,
    case when o.is_anonymous then null else a.handle end,
    case when o.is_anonymous then null else a.display_name end,
    case when o.is_anonymous then null else a.avatar_url end,
    case when o.is_anonymous then null else a.account_type::text end,
    v.inactive,
    v.title_match,
    (select ts_headline('simple', m.body, v.tq,
              'StartSel="", StopSel="", MaxWords=35, MinWords=15, MaxFragments=0')
       from board_posts m
       where m.thread_id = v.id and m.hidden_at is null and to_tsvector('simple', m.body) @@ v.tq
       order by m.created_at, m.id
       limit 1)
  from page v
  left join news_stories s on s.id = v.story_id
  left join board_posts o on o.thread_id = v.id and o.is_opening and o.hidden_at is null
  left join accounts a on a.id = o.author_id
  order by v.title_match desc, v.last_post_at desc, v.id desc
$$;

-- ---------- 7. Who may run the user-facing functions ----------
revoke execute on function get_board_categories() from public, anon;
revoke execute on function get_board_threads(text, int, int, boolean) from public, anon;
revoke execute on function get_board_thread(uuid) from public, anon;
revoke execute on function search_board_threads(text, text, int, int) from public, anon;
grant execute on function get_board_categories() to authenticated;
grant execute on function get_board_threads(text, int, int, boolean) to authenticated;
grant execute on function get_board_thread(uuid) to authenticated;
grant execute on function search_board_threads(text, text, int, int) to authenticated;

-- REVIVAL needs no code here: see the design notes at the top. create_board_post and
-- create_board_story_post (0029) call add_board_post (0027), which sets last_post_at = now().
