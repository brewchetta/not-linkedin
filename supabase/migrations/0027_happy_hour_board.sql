-- Happy Hour, feature 1: the posting board (categories, threads, posts).
--
-- What this migration adds
--   1. `site_admins`: the accounts allowed to START threads in "staff only" categories
--      (today: announcements). Filled by hand; see the note on that table.
--   2. `board_categories`: the sections of the board, seeded below. All are global for now
--      (regional boards such as NYC / Colorado / NC come later).
--   3. `board_threads` + `board_posts`: a thread is either a user's own thread (a title and
--      an opening post) or the discussion of ONE news story (`story_id`, no title of its
--      own: the story is its header). Replies are posts.
--   4. `board_aliases`: the random alias a person got in a thread when they chose to post
--      anonymously (same idea as news comments, migration 0022).
--   5. The functions the app calls. Users never touch the tables directly.
--
-- Decisions (project owner, Dec 2026)
--   - NOTHING IS DELETED. When an author removes a post it is ARCHIVED: `hidden_at` is set and
--     the row disappears for every other user, but it stays in the database. The site says
--     "archive" (never "delete") and tells people exactly that. Hard deletion only happens when
--     an author's whole ACCOUNT is deleted (posts cascade from `accounts`).
--   - A person may post attributed or under a generated alias; a company may ONLY post
--     attributed (the same rule as news comments).
--   - A news-story thread is created by the first post on that story. It has no author, so
--     creating it reveals nobody: the first commenter is just the first reply.
--   - Moderation is deliberately minimal in this first version: length limits, rate limits
--     (in the app), "archive your own post", and the existing ban check from migration 0022
--     (`assert_can_take_part`). Reports, a language screen and an admin panel are next.
--
-- Privacy approach = news comments (0022) and anonymous reviews (0009 / 0013): every table
-- has RLS on and NO privileges for users, so `author_id` of an alias post can't be selected.
-- Everything users see goes through `security definer` functions that decide what may leave
-- the database.

-- ---------- 1. Staff ----------
-- Accounts that may start threads in staff-only categories. There is no admin panel yet: add a
-- member from the Supabase SQL editor (service role):
--   insert into site_admins (account_id) values ('<the account id>');
create table site_admins (
  account_id uuid primary key references accounts (id) on delete cascade,
  added_at timestamptz not null default now()
);

-- ---------- 2. Categories ----------
create table board_categories (
  id smallint generated always as identity primary key,
  -- The word used in the address (/happy-hour/<slug>). Kept forever, like a knowledge document id.
  slug text not null unique check (slug ~ '^[a-z][a-z0-9-]{0,39}$'),
  name text not null check (char_length(name) between 1 and 80),
  description text not null check (char_length(description) <= 300),
  sort_order smallint not null,
  -- 'members' = any signed-in account may start a thread; 'staff' = only `site_admins`.
  -- Everyone signed in may REPLY in every category.
  who_can_start text not null default 'members' check (who_can_start in ('members', 'staff'))
);

insert into board_categories (slug, name, description, sort_order, who_can_start) values
  ('announcements', 'Important notices & announcements',
    'Official notices from the NotLinkedIn team. Staff start the threads; everyone can reply.', 1, 'staff'),
  ('career-opportunities', 'Career opportunities',
    'Openings, referrals and leads worth sharing with the community.', 2, 'members'),
  ('current-events', 'Current events & news stories',
    'Talk about the news. Every company news story gets its own thread here, and you can start your own.', 3, 'members'),
  ('office-hours', 'Office hours',
    'Ask experienced people your questions, or offer some of your time to help.', 4, 'members'),
  ('volunteering', 'Volunteering',
    'Find or offer ways to give your time and skills.', 5, 'members'),
  ('workshops', 'Workshops',
    'Announce, find and discuss workshops and learning sessions.', 6, 'members'),
  ('collabs', 'Collabs',
    'Looking for people to build, write or research something with? Start here.', 7, 'members');

-- ---------- 3. Threads and posts ----------
create table board_threads (
  id uuid primary key default gen_random_uuid(),
  category_id smallint not null references board_categories (id),
  -- A user's own thread has a title (1-120 characters, not only whitespace). A news-story
  -- thread has NO title: the story's title is shown instead. See the CHECK below.
  title text check (char_length(title) between 1 and 120 and title !~ '^\s*$'),
  -- The news story this thread discusses, if any. `unique`: one thread per story, so two people
  -- who comment first at the same moment end up in the same thread. No `on delete cascade`:
  -- a story row can't take a thread with it (stories are archived, never deleted: 0022).
  story_id uuid unique references news_stories (id),
  created_at timestamptz not null default now(),
  -- When the newest post arrived: lists are ordered by it. It is NOT lowered when a post is
  -- archived (that would need a rescan), so it can be slightly newer than the newest visible post.
  last_post_at timestamptz not null default now(),
  -- "Archived" = gone from the site, still here. Set when the author of the OPENING post
  -- archives it (the whole thread goes) and, later, by a moderator.
  hidden_at timestamptz,
  hidden_reason text check (hidden_reason in ('archived_by_author', 'removed_by_moderator')),
  check ((story_id is null) = (title is not null)),
  check ((hidden_at is null) = (hidden_reason is null))
);
create index board_threads_category on board_threads (category_id, last_post_at desc);

create table board_posts (
  id uuid primary key default gen_random_uuid(),
  -- `restrict` (the default): a thread row can't be removed while it has posts.
  thread_id uuid not null references board_threads (id),
  -- The real author. Users have no privilege on this table, so for an anonymous post this
  -- column is never readable by them (see the header).
  author_id uuid not null references accounts (id) on delete cascade,
  is_anonymous boolean not null default false,
  alias text check (char_length(alias) between 1 and 60),
  -- 1-3000 characters, not only whitespace (`\s` also covers newlines and tabs, which plain
  -- btrim() would leave behind). MAX_POST_LENGTH in src/lib/board.ts is the same number (a drift
  -- test reads this file).
  body text not null check (char_length(body) between 1 and 3000 and body !~ '^\s*$'),
  -- The first post of a user's own thread. A news-story thread has none.
  is_opening boolean not null default false,
  created_at timestamptz not null default now(),
  hidden_at timestamptz,
  hidden_reason text check (hidden_reason in ('archived_by_author', 'removed_by_moderator')),
  check (is_anonymous = (alias is not null)),
  check ((hidden_at is null) = (hidden_reason is null))
);
create index board_posts_thread on board_posts (thread_id, created_at, id);
create index board_posts_author on board_posts (author_id);
-- At most one opening post per thread.
create unique index board_posts_one_opening on board_posts (thread_id) where is_opening;

-- One alias per account per thread, unique inside the thread (so two people in one thread never
-- share a name, and one person can't be recognised from one thread to the next).
create table board_aliases (
  thread_id uuid not null references board_threads (id),
  account_id uuid not null references accounts (id) on delete cascade,
  alias text not null check (char_length(alias) between 1 and 60),
  created_at timestamptz not null default now(),
  primary key (thread_id, account_id),
  unique (thread_id, alias)
);

-- ---------- Row Level Security: no policy, no grant ----------
-- RLS on with no policy means "nobody", and the revoke removes the table privilege too, so the
-- ONLY ways in are the service role (our server) and the functions below.
alter table site_admins enable row level security;
alter table board_categories enable row level security;
alter table board_threads enable row level security;
alter table board_posts enable row level security;
alter table board_aliases enable row level security;
revoke all on site_admins, board_categories, board_threads, board_posts, board_aliases from anon, authenticated;

-- ---------- 4. Internal helpers (nobody can call these directly) ----------

-- Is the caller on the staff list?
create function is_site_admin()
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from site_admins where account_id = auth.uid())
$$;
revoke execute on function is_site_admin() from public, anon, authenticated;

-- A thread the site shows: not archived and, for a user's own thread, its opening post is still
-- there and visible. (If an author's whole account is deleted their posts cascade away; the
-- thread would be left with replies under nothing, so it simply stops being shown.)
create function board_thread_visible(t board_threads)
returns boolean
language sql stable security definer set search_path = public as $$
  select t.hidden_at is null
    and (t.story_id is not null
         or exists (select 1 from board_posts p where p.thread_id = t.id and p.is_opening and p.hidden_at is null))
$$;
revoke execute on function board_thread_visible(board_threads) from public, anon, authenticated;

-- Checks that the caller may write at all and returns their id:
--   42501  not signed in, or a company asking for an alias
--   NL001  banned (the ban list from migration 0022; the same account can't comment on news either)
-- The "companies can't use an alias" rule lives HERE, not only in the form, so a crafted request
-- can't get around it.
create function board_check_writer(p_anonymous boolean)
returns uuid
language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_type text;
begin
  if v_uid is null then
    raise exception 'sign in to post' using errcode = '42501';
  end if;
  select account_type into v_type from accounts where id = v_uid;
  if not found then
    raise exception 'sign in to post' using errcode = '42501';
  end if;
  perform assert_can_take_part(v_uid);
  if coalesce(p_anonymous, false) and v_type = 'company' then
    raise exception 'companies post under their own name' using errcode = '42501';
  end if;
  return v_uid;
end
$$;
revoke execute on function board_check_writer(boolean) from public, anon, authenticated;

-- The alias this account uses in this thread: reuse the one it has, else make one up, as
-- "Adjective Animal NN" (the same lists as news aliases, see get_or_create_news_alias in 0022).
-- If the random pick is taken (unique (thread_id, alias)) try again; if two requests from the SAME
-- account race, the loser picks up the winner's alias.
create function get_or_create_board_alias(p_thread_id uuid, p_account_id uuid)
returns text
language plpgsql security definer set search_path = public as $$
declare
  adjectives text[] := array['Quiet','Brave','Calm','Clever','Curious','Eager','Gentle','Honest',
    'Jolly','Keen','Lucky','Mellow','Nimble','Patient','Plucky','Proud','Silent','Steady','Swift',
    'Thoughtful','Warm','Witty','Bold','Bright'];
  animals text[] := array['Falcon','Otter','Heron','Badger','Lynx','Fox','Owl','Marmot','Raven',
    'Beaver','Finch','Gecko','Ibis','Koala','Lemur','Newt','Osprey','Panda','Quail','Robin',
    'Stoat','Tapir','Wombat','Yak'];
  v_alias text;
  v_existing text;
begin
  select alias into v_existing from board_aliases
  where thread_id = p_thread_id and account_id = p_account_id;
  if found then return v_existing; end if;

  for i in 1..25 loop
    v_alias := adjectives[1 + floor(random() * array_length(adjectives, 1))::int]
      || ' ' || animals[1 + floor(random() * array_length(animals, 1))::int]
      || ' ' || (10 + floor(random() * 90))::int;
    begin
      insert into board_aliases (thread_id, account_id, alias) values (p_thread_id, p_account_id, v_alias);
      return v_alias;
    exception when unique_violation then
      select alias into v_existing from board_aliases
      where thread_id = p_thread_id and account_id = p_account_id;
      if found then return v_existing; end if;
    end;
  end loop;
  raise exception 'could not pick an alias' using errcode = '55000';
end
$$;
revoke execute on function get_or_create_board_alias(uuid, uuid) from public, anon, authenticated;

-- Adds one post to a thread and bumps the thread's `last_post_at`. The caller has already
-- checked who may write and that the thread may be posted to. Trims ALL leading/trailing
-- whitespace (newlines too), like the form does.
create function add_board_post(p_thread_id uuid, p_uid uuid, p_body text, p_anonymous boolean, p_opening boolean)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_alias text;
  v_id uuid;
begin
  if coalesce(p_anonymous, false) then
    v_alias := get_or_create_board_alias(p_thread_id, p_uid);
  end if;
  insert into board_posts (thread_id, author_id, is_anonymous, alias, body, is_opening)
  values (p_thread_id, p_uid, coalesce(p_anonymous, false), v_alias,
    regexp_replace(coalesce(p_body, ''), '^\s+|\s+$', '', 'g'), p_opening)
  returning id into v_id;
  update board_threads set last_post_at = now() where id = p_thread_id;
  return v_id;
end
$$;
revoke execute on function add_board_post(uuid, uuid, text, boolean, boolean) from public, anon, authenticated;

-- ---------- 5. Writing ----------
-- Error codes (the Server Actions turn them into friendly messages):
--   42501  not signed in, a company asked for an alias, or a non-staff account tried to start a
--          thread in a staff-only category
--   NL001  the account is banned
--   P0002  that category / thread / story doesn't exist or isn't available
--   23514  the text broke a length rule

-- Starts a user's own thread: the thread and its opening post in ONE transaction. Returns the thread id.
create function create_board_thread(p_category_slug text, p_title text, p_body text, p_anonymous boolean)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := board_check_writer(p_anonymous);
  v_category board_categories;
  v_thread uuid;
begin
  select * into v_category from board_categories where slug = p_category_slug;
  if not found then
    raise exception 'unknown category' using errcode = 'P0002';
  end if;
  -- The staff rule lives here, in the database, not only in the page that hides the button.
  if v_category.who_can_start = 'staff' and not is_site_admin() then
    raise exception 'only staff can start threads here' using errcode = '42501';
  end if;

  insert into board_threads (category_id, title)
  values (v_category.id, regexp_replace(coalesce(p_title, ''), '^\s+|\s+$', '', 'g'))
  returning id into v_thread;
  perform add_board_post(v_thread, v_uid, p_body, p_anonymous, true);
  return v_thread;
end
$$;

-- Replies to a thread. Works in every category, for every signed-in account that isn't banned.
create function create_board_post(p_thread_id uuid, p_body text, p_anonymous boolean)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := board_check_writer(p_anonymous);
  v_thread board_threads;
begin
  -- `for share` stops the thread being archived between this check and the insert.
  select * into v_thread from board_threads where id = p_thread_id for share;
  if not found or not board_thread_visible(v_thread) then
    raise exception 'unknown thread' using errcode = 'P0002';
  end if;
  return add_board_post(p_thread_id, v_uid, p_body, p_anonymous, false);
end
$$;

-- Posts on a news story's thread, creating the thread first if this is the first post.
-- Returns the thread id. Only a story that is currently listed can get a NEW thread; once a
-- thread exists it stays open for replies even after the story drops off CNBC's list.
create function create_board_story_post(p_story_id uuid, p_body text, p_anonymous boolean)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := board_check_writer(p_anonymous);
  v_thread board_threads;
  v_new uuid;
begin
  select * into v_thread from board_threads where story_id = p_story_id;
  if not found then
    -- No thread yet: the story must exist and be listed. `for share` stops it being archived
    -- between this check and the insert.
    perform 1 from news_stories where id = p_story_id and archived_at is null for share;
    if not found then
      raise exception 'unknown story' using errcode = 'P0002';
    end if;
    -- `on conflict do nothing`: if someone else created the thread a moment ago, we don't fail.
    insert into board_threads (category_id, story_id)
    select id, p_story_id from board_categories where slug = 'current-events'
    on conflict (story_id) do nothing
    returning id into v_new;
    select * into v_thread from board_threads where story_id = p_story_id;
  end if;
  if not board_thread_visible(v_thread) then
    raise exception 'unknown thread' using errcode = 'P0002';
  end if;
  perform add_board_post(v_thread.id, v_uid, p_body, p_anonymous, false);
  return v_thread.id;
end
$$;

-- "Archive" your own post: it disappears for everyone else but stays in the database. Only the
-- author's own, still-visible post qualifies, so someone else's id changes nothing and gets
-- P0002. Archiving the OPENING post of a user's thread archives the whole thread (replies stay
-- in the table, hidden with it).
create function archive_my_board_post(p_post_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_thread uuid;
  v_opening boolean;
begin
  update board_posts
  set hidden_at = now(), hidden_reason = 'archived_by_author'
  where id = p_post_id and author_id = auth.uid() and hidden_at is null
  returning thread_id, is_opening into v_thread, v_opening;
  if not found then
    raise exception 'no such post of yours' using errcode = 'P0002';
  end if;
  if v_opening then
    update board_threads set hidden_at = now(), hidden_reason = 'archived_by_author'
    where id = v_thread and hidden_at is null;
  end if;
end
$$;

-- ---------- 6. Reading ----------
-- What a reader may learn about a post: the text, when it was written, who wrote it IF the
-- author chose to be named, an alias otherwise, and whether it is THEIR OWN. Never `author_id`.
-- All of them return nothing to a signed-out caller (`auth.uid() is not null`).

-- The categories with how busy they are. `can_start` says whether THIS caller may start a thread.
create function get_board_categories()
returns table (
  slug text, name text, description text, sort_order smallint, who_can_start text,
  can_start boolean, thread_count bigint, last_post_at timestamptz
)
language sql stable security definer set search_path = public as $$
  select c.slug, c.name, c.description, c.sort_order, c.who_can_start,
    (c.who_can_start = 'members' or is_site_admin()),
    (select count(*) from board_threads t where t.category_id = c.id and board_thread_visible(t)),
    (select max(t.last_post_at) from board_threads t where t.category_id = c.id and board_thread_visible(t))
  from board_categories c
  where auth.uid() is not null
  order by c.sort_order
$$;

-- One page of a category's threads, most recently active first. `total_count` is the number of
-- threads in the category (the same on every row) for "Page 2 of 5". `reply_count` counts the
-- visible posts that are not the opening post. A news-story thread shows the story's title and
-- source and has no opener. The page size is clamped to 1-50.
create function get_board_threads(p_category_slug text, p_limit int, p_offset int)
returns table (
  thread_id uuid, title text, story_id uuid, story_source text,
  created_at timestamptz, last_post_at timestamptz, reply_count bigint, total_count bigint,
  opener_is_anonymous boolean, opener_alias text,
  opener_handle text, opener_name text, opener_avatar_url text, opener_type text
)
language sql stable security definer set search_path = public as $$
  with page as (
    select t.*, count(*) over () as total_count
    from board_threads t
    join board_categories c on c.id = t.category_id
    where c.slug = p_category_slug and auth.uid() is not null and board_thread_visible(t)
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
    case when o.is_anonymous then null else a.account_type::text end
  from page v
  left join news_stories s on s.id = v.story_id
  left join board_posts o on o.thread_id = v.id and o.is_opening and o.hidden_at is null
  left join accounts a on a.id = o.author_id
  order by v.last_post_at desc, v.id desc
$$;

-- One thread's header: its category and, for a news-story thread, the story (title, link out,
-- summary, picture link and ticker; the page looks up the company or companies by ticker).
-- `story_archived` is true when the story has dropped off CNBC's list (the thread stays open).
-- Returns no row for an unknown or archived thread.
create function get_board_thread(p_thread_id uuid)
returns table (
  thread_id uuid, title text, category_slug text, category_name text,
  created_at timestamptz, last_post_at timestamptz,
  story_id uuid, story_url text, story_source text, story_summary text,
  story_image_url text, story_ticker text, story_archived boolean
)
language sql stable security definer set search_path = public as $$
  select t.id, coalesce(t.title, s.title), c.slug, c.name, t.created_at, t.last_post_at,
    t.story_id, s.url, s.source, s.summary, s.image_url, s.ticker, s.archived_at is not null
  from board_threads t
  join board_categories c on c.id = t.category_id
  left join news_stories s on s.id = t.story_id
  where t.id = p_thread_id and auth.uid() is not null and board_thread_visible(t)
$$;

-- One page of a thread's visible posts, oldest first. `total_count` is every visible post of the
-- thread (the same on every row). The page size is clamped to 1-100.
create function get_board_posts(p_thread_id uuid, p_limit int, p_offset int)
returns table (
  post_id uuid, total_count bigint, body text, created_at timestamptz, is_opening boolean,
  is_anonymous boolean, alias text,
  author_handle text, author_name text, author_avatar_url text, author_type text,
  is_mine boolean
)
language sql stable security definer set search_path = public as $$
  with page as (
    select p.*, count(*) over () as total_count
    from board_posts p
    join board_threads t on t.id = p.thread_id
    where p.thread_id = p_thread_id and p.hidden_at is null
      and auth.uid() is not null and board_thread_visible(t)
    order by p.created_at, p.id
    limit greatest(least(coalesce(p_limit, 25), 100), 1)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select
    v.id, v.total_count, v.body, v.created_at, v.is_opening, v.is_anonymous, v.alias,
    case when v.is_anonymous then null else a.handle end,
    case when v.is_anonymous then null else a.display_name end,
    case when v.is_anonymous then null else a.avatar_url end,
    case when v.is_anonymous then null else a.account_type::text end,
    v.author_id = auth.uid()
  from page v
  join accounts a on a.id = v.author_id
  order by v.created_at, v.id
$$;

-- A news story by id, for the page that invites the first comment when no thread exists yet.
-- Returns the story whether or not it is still listed (`archived` says which); the page only
-- offers the comment form for a listed one. The same story fields as get_board_thread.
create function get_board_story(p_story_id uuid)
returns table (
  story_id uuid, title text, url text, source text, summary text,
  image_url text, ticker text, archived boolean
)
language sql stable security definer set search_path = public as $$
  select s.id, s.title, s.url, s.source, s.summary, s.image_url, s.ticker, s.archived_at is not null
  from news_stories s
  where s.id = p_story_id and auth.uid() is not null
$$;

-- For the "Discuss" link on each story card of a company page: which of these stories already
-- has a thread, and how many replies it has. At most 50 story ids are looked at.
create function get_board_story_threads(p_story_ids uuid[])
returns table (story_id uuid, thread_id uuid, reply_count bigint)
language sql stable security definer set search_path = public as $$
  select t.story_id, t.id,
    (select count(*) from board_posts p where p.thread_id = t.id and p.hidden_at is null)
  from board_threads t
  where t.story_id = any (p_story_ids[1:50]) and auth.uid() is not null and board_thread_visible(t)
$$;

-- ---------- 7. Who may run the user-facing functions ----------
-- New functions are executable by PUBLIC by default in Postgres, so revoke that and grant only
-- to signed-in users (the pattern from 0009 / 0013 / 0022).
revoke execute on function create_board_thread(text, text, text, boolean) from public, anon;
revoke execute on function create_board_post(uuid, text, boolean) from public, anon;
revoke execute on function create_board_story_post(uuid, text, boolean) from public, anon;
revoke execute on function archive_my_board_post(uuid) from public, anon;
revoke execute on function get_board_categories() from public, anon;
revoke execute on function get_board_threads(text, int, int) from public, anon;
revoke execute on function get_board_thread(uuid) from public, anon;
revoke execute on function get_board_posts(uuid, int, int) from public, anon;
revoke execute on function get_board_story_threads(uuid[]) from public, anon;
revoke execute on function get_board_story(uuid) from public, anon;
grant execute on function create_board_thread(text, text, text, boolean) to authenticated;
grant execute on function create_board_post(uuid, text, boolean) to authenticated;
grant execute on function create_board_story_post(uuid, text, boolean) to authenticated;
grant execute on function archive_my_board_post(uuid) to authenticated;
grant execute on function get_board_categories() to authenticated;
grant execute on function get_board_threads(text, int, int) to authenticated;
grant execute on function get_board_thread(uuid) to authenticated;
grant execute on function get_board_posts(uuid, int, int) to authenticated;
grant execute on function get_board_story_threads(uuid[]) to authenticated;
grant execute on function get_board_story(uuid) to authenticated;
