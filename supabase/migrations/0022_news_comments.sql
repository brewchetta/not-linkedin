-- Comments on the news stories shown on a company's profile.
--
-- What this migration adds
--   1. `news_stories`: one row per headline, with a STABLE id. Until now the headlines only
--      lived inside the `news` jsonb array of `company_stock_snapshots`, which is replaced
--      wholesale on every daily CNBC refresh, so a headline had no identity a comment
--      could point at. `sync_news_stories()` keeps this table in step with each scrape.
--   2. `news_comments`: the comments themselves (attributed, or under a generated alias).
--   3. `news_comment_aliases`: the alias each account was given on each story.
--   4. `news_comment_likes`: a "+1" per account per comment.
--   5. `news_comment_reports`: "this is spam / offensive" reports, for a moderation panel
--      that is NOT built yet (there is a read-only view for it at the bottom).
--   6. `news_comment_bans`: accounts that may no longer comment, like or report.
--   7. The functions the app calls. Users never touch the tables directly.
--
-- Decisions (project owner, Dec 2026)
--   - NOTHING IS DELETED when a story leaves CNBC's list or an author removes a comment. The
--     row is only marked (`archived_at` / `hidden_at`) and disappears from every page, so an
--     admin can still look at it when handling a report or a ban. (The first idea was a
--     database cascade delete; it was dropped for exactly this reason.)
--   - Comments are tied to the STORY (ticker + link), not to a company, because the headline
--     belongs to the stock: two company accounts that share a ticker share the stories and
--     their comments, the same way they share the cached quote.
--   - A person may comment attributed or under an alias; a company may ONLY comment attributed.
--   - Admins (a panel to be built later) may see who is behind an alias. Users never can.
--
-- The alias privacy approach is the same as anonymous company reviews (migrations 0009 and
-- 0013): the table that holds `author_id` has NO privileges for users at all, so the author of
-- an anonymous comment can't be selected, and everything users see goes through
-- `security definer` functions that decide what may leave the database.

-- ---------- 1. Stories ----------
create table news_stories (
  id uuid primary key default gen_random_uuid(),
  -- Which stock's list this headline came from. No `on delete cascade`: stories (and the
  -- comments under them) are kept, never removed along with something else.
  ticker text not null references company_stock_snapshots (ticker),
  -- The link is the story's identity: CNBC keeps the same link for the same story, and the
  -- scraper only ever produces https links (cnbc.ts, safeHttpsUrl). Re-checked here.
  url text not null check (url ~ '^https://' and char_length(url) <= 2000),
  -- Kept for admins who see a report ("what story was this under?"); the page itself shows
  -- the title from the snapshot.
  title text not null check (char_length(title) between 1 and 500),
  source text check (char_length(source) <= 200),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  -- Set when a refresh no longer lists the story. The story and its comments then vanish
  -- from the site but stay in the table. If CNBC lists it again, this goes back to null.
  archived_at timestamptz,
  unique (ticker, url)
);

-- ---------- 2. Comments ----------
create table news_comments (
  id uuid primary key default gen_random_uuid(),
  -- `restrict` (the default): deleting a story row by hand can't silently destroy comments.
  story_id uuid not null references news_stories (id),
  -- The real author. Users have no privilege on this table, so for an anonymous comment
  -- this column is never readable by them (see the header).
  author_id uuid not null references accounts (id) on delete cascade,
  is_anonymous boolean not null default false,
  -- The generated pseudonym (e.g. "Quiet Falcon 41") for an anonymous comment, else null.
  alias text check (char_length(alias) between 1 and 60),
  -- 1-2000 characters, not only whitespace (`\s` covers newlines and tabs, which plain btrim()
  -- would leave behind). MAX_COMMENT_LENGTH in src/lib/news-comments.ts is the same number (a
  -- drift test reads this file).
  body text not null check (char_length(body) between 1 and 2000 and body !~ '^\s*$'),
  created_at timestamptz not null default now(),
  -- "Hidden" = gone from the site, still here for admins. Set by the author ("delete") or,
  -- later, by a moderator.
  hidden_at timestamptz,
  hidden_reason text check (hidden_reason in ('deleted_by_author', 'removed_by_moderator')),
  -- An anonymous comment has an alias and an attributed one has none.
  check (is_anonymous = (alias is not null)),
  check ((hidden_at is null) = (hidden_reason is null))
);
create index news_comments_story on news_comments (story_id, created_at);
-- For the planned "most commented stories yesterday" email: find recent comments quickly.
create index news_comments_created on news_comments (created_at);
create index news_comments_author on news_comments (author_id);

-- ---------- 3. Aliases ----------
-- One alias per account per story, so a person keeps the same name through a conversation
-- but can't be recognised from one story to the next. `unique (story_id, alias)`: two people
-- under one story never share an alias.
create table news_comment_aliases (
  story_id uuid not null references news_stories (id),
  account_id uuid not null references accounts (id) on delete cascade,
  alias text not null check (char_length(alias) between 1 and 60),
  created_at timestamptz not null default now(),
  primary key (story_id, account_id),
  unique (story_id, alias)
);

-- ---------- 4. Likes ----------
create table news_comment_likes (
  -- A like is only meaningful with its comment, so it goes when the comment row is deleted
  -- (which happens only when the author's ACCOUNT is deleted; comments are otherwise hidden,
  -- never removed). Without this, deleting an account whose comments had likes would fail.
  comment_id uuid not null references news_comments (id) on delete cascade,
  account_id uuid not null references accounts (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (comment_id, account_id)
);

-- ---------- 5. Reports ----------
create table news_comment_reports (
  id bigint generated always as identity primary key,
  -- Same reasoning as the likes: reports go only when the comment row itself is deleted (its
  -- author's account was deleted, so there is nobody left to moderate).
  comment_id uuid not null references news_comments (id) on delete cascade,
  reporter_id uuid not null references accounts (id) on delete cascade,
  -- The two reasons the product asked for. The reporter's own account is kept so a moderator
  -- can spot someone who reports everything.
  reason text not null check (reason in ('spam', 'offensive')),
  details text check (char_length(details) between 1 and 500),
  created_at timestamptz not null default now(),
  -- What the moderation panel does with it (nothing reads these yet).
  status text not null default 'open' check (status in ('open', 'dismissed', 'actioned')),
  resolved_at timestamptz,
  resolution_note text check (char_length(resolution_note) <= 1000),
  -- One report per person per comment: pressing the button twice, or a script, can't pile up.
  unique (comment_id, reporter_id)
);
create index news_comment_reports_open on news_comment_reports (status, created_at);

-- ---------- 6. Bans ----------
-- A banned account can't comment, like or report (see assert_can_take_part below). A moderator
-- adds a row (by hand or from the future panel); `expires_at` null = permanent.
create table news_comment_bans (
  account_id uuid primary key references accounts (id) on delete cascade,
  banned_at timestamptz not null default now(),
  expires_at timestamptz,
  reason text check (char_length(reason) <= 1000)
);

-- ---------- Row Level Security: no policy, no grant, for any of the six ----------
-- RLS on with no policy means "nobody", and the revoke removes the table privilege too, so
-- the ONLY way in is the service role (our server) and the functions below. This is what keeps
-- `author_id`, the alias table and the likers hidden.
alter table news_stories enable row level security;
alter table news_comments enable row level security;
alter table news_comment_aliases enable row level security;
alter table news_comment_likes enable row level security;
alter table news_comment_reports enable row level security;
alter table news_comment_bans enable row level security;
revoke all on news_stories, news_comments, news_comment_aliases, news_comment_likes,
  news_comment_reports, news_comment_bans from anon, authenticated;

-- ---------- 7a. Keeping the stories in step with each scrape ----------
-- Called by the server (stock-snapshot.ts) after a successful scrape with the NEW headline
-- list, and once more lazily when the page notices a headline without a story row (the
-- first view after this migration). It is safe to call repeatedly:
--   - every listed headline is inserted, or refreshed if already known (and un-archived if it
--     had been archived);
--   - every story of this ticker that is NOT in the list gets archived.
-- Items without an https link or a title are skipped, matching the table's CHECKs.
-- It RETURNS the stories that are listed afterwards (id + link), so the caller learns the ids
-- from the same call. (A second SELECT right after would not be a safe way to find out: inside
-- one page render Next.js reuses the answer to an identical GET request, so it could hand back
-- the "before" picture.)
create function sync_news_stories(p_ticker text, p_items jsonb)
returns table (story_id uuid, story_url text)
language plpgsql
set search_path = public
as $$
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'p_items must be a JSON array' using errcode = '22023';
  end if;

  insert into news_stories (ticker, url, title, source)
  select p_ticker, i ->> 'url', left(btrim(i ->> 'title'), 500), left(i ->> 'source', 200)
  from jsonb_array_elements(p_items) i
  where i ->> 'url' ~ '^https://' and char_length(i ->> 'url') <= 2000
    and btrim(coalesce(i ->> 'title', '')) <> ''
  on conflict (ticker, url) do update
    set title = excluded.title, source = excluded.source, last_seen_at = now(), archived_at = null;

  update news_stories s
  set archived_at = now()
  where s.ticker = p_ticker and s.archived_at is null
    and not exists (select 1 from jsonb_array_elements(p_items) i where i ->> 'url' = s.url);

  return query
    select s.id, s.url from news_stories s where s.ticker = p_ticker and s.archived_at is null;
end
$$;
revoke execute on function sync_news_stories(text, jsonb) from public, anon, authenticated;
grant execute on function sync_news_stories(text, jsonb) to service_role;

-- ---------- 7b. Internal helpers (nobody can call these directly) ----------

-- Refuses a banned account. Error code NL001 is our own ("not a standard Postgres code"),
-- so the Server Action can tell "you are banned" from other refusals.
create function assert_can_take_part(p_account uuid)
returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if exists (
    select 1 from news_comment_bans b
    where b.account_id = p_account and (b.expires_at is null or b.expires_at > now())
  ) then
    raise exception 'this account may not take part in comments' using errcode = 'NL001';
  end if;
end
$$;
revoke execute on function assert_can_take_part(uuid) from public, anon, authenticated;

-- The alias this account uses on this story: reuse the one it already has, else make one up.
-- "Adjective Animal NN" from two word lists, with a number so there is room for many people
-- on one story. If the random pick is taken (unique (story_id, alias)) try again; if two
-- requests from the SAME account race, the loser picks up the winner's alias.
-- The lists are plain, friendly words so an alias can't pass for a real person or company.
create function get_or_create_news_alias(p_story_id uuid, p_account_id uuid)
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
  select alias into v_existing from news_comment_aliases
  where story_id = p_story_id and account_id = p_account_id;
  if found then return v_existing; end if;

  for i in 1..25 loop
    v_alias := adjectives[1 + floor(random() * array_length(adjectives, 1))::int]
      || ' ' || animals[1 + floor(random() * array_length(animals, 1))::int]
      || ' ' || (10 + floor(random() * 90))::int;
    begin
      insert into news_comment_aliases (story_id, account_id, alias) values (p_story_id, p_account_id, v_alias);
      return v_alias;
    exception when unique_violation then
      -- Either that alias belongs to someone else (pick again), or we lost a race with
      -- ourselves and the alias now exists (use it).
      select alias into v_existing from news_comment_aliases
      where story_id = p_story_id and account_id = p_account_id;
      if found then return v_existing; end if;
    end;
  end loop;
  raise exception 'could not pick an alias' using errcode = '55000';
end
$$;
revoke execute on function get_or_create_news_alias(uuid, uuid) from public, anon, authenticated;

-- ---------- 7c. Writing a comment ----------
-- Error codes (the Server Action turns them into friendly messages):
--   42501  not signed in, or a company asked for an alias
--   NL001  the account is banned from comments
--   P0002  that story doesn't exist or is no longer listed
--   23514  the text broke the length rule
create function create_news_comment(p_story_id uuid, p_body text, p_anonymous boolean)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_type text;
  v_alias text;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'sign in to comment' using errcode = '42501';
  end if;
  select account_type into v_type from accounts where id = v_uid;
  if not found then
    raise exception 'sign in to comment' using errcode = '42501';
  end if;
  perform assert_can_take_part(v_uid);

  -- The rule "companies can't use an alias" lives HERE, not only in the form, so a crafted
  -- request can't get around it.
  if p_anonymous and v_type = 'company' then
    raise exception 'companies comment under their own name' using errcode = '42501';
  end if;

  -- Only a story that is currently listed can be commented on. `for share` stops the story
  -- being archived between this check and the insert.
  perform 1 from news_stories where id = p_story_id and archived_at is null for share;
  if not found then
    raise exception 'unknown story' using errcode = 'P0002';
  end if;

  if p_anonymous then
    v_alias := get_or_create_news_alias(p_story_id, v_uid);
  end if;

  insert into news_comments (story_id, author_id, is_anonymous, alias, body)
  values (p_story_id, v_uid, coalesce(p_anonymous, false), v_alias,
    -- Trim ALL leading/trailing whitespace (newlines too), like the form does.
    regexp_replace(coalesce(p_body, ''), '^\s+|\s+$', '', 'g'))
  returning id into v_id;
  return v_id;
end
$$;

-- ---------- 7d. Reading comments ----------
-- One call returns the comments of several stories (the company page lists up to ten), each
-- row carrying the story's total so the page can print "12 comments" while collapsed.
-- What a reader may learn: the text, when it was written, who wrote it IF the author chose to
-- be named, an alias otherwise, the like count, whether THEY liked it and whether it is
-- THEIR OWN. Never `author_id`, never who liked what.
--   - hidden comments and comments of archived stories are left out entirely (the total too);
--   - at most 100 comments per story (the NEWEST 100, shown oldest first), at most 50 stories.
-- Keep the 100 in sync with MAX_COMMENTS_SHOWN in src/lib/news-comments.ts.
create function get_news_comments(p_story_ids uuid[])
returns table (
  story_id uuid, total_count bigint, id uuid, body text, created_at timestamptz,
  is_anonymous boolean, alias text,
  author_handle text, author_name text, author_avatar_url text, author_type text,
  like_count bigint, liked_by_me boolean, is_mine boolean
)
language sql security definer set search_path = public stable as $$
  with visible as (
    select c.*,
      count(*) over (partition by c.story_id) as total_count,
      row_number() over (partition by c.story_id order by c.created_at desc, c.id desc) as rn
    from news_comments c
    join news_stories s on s.id = c.story_id
    where c.story_id = any (p_story_ids[1:50])
      and c.hidden_at is null and s.archived_at is null
      and auth.uid() is not null
  )
  select
    v.story_id, v.total_count, v.id, v.body, v.created_at, v.is_anonymous, v.alias,
    -- The author's public details are only released when they chose to be named.
    case when v.is_anonymous then null else a.handle end,
    case when v.is_anonymous then null else a.display_name end,
    case when v.is_anonymous then null else a.avatar_url end,
    case when v.is_anonymous then null else a.account_type::text end,
    (select count(*) from news_comment_likes l where l.comment_id = v.id),
    exists (select 1 from news_comment_likes l where l.comment_id = v.id and l.account_id = auth.uid()),
    v.author_id = auth.uid()
  from visible v
  join accounts a on a.id = v.author_id
  where v.rn <= 100
  order by v.story_id, v.created_at, v.id
$$;

-- ---------- 7e. Deleting your own comment ----------
-- "Delete" hides the comment (see the header: nothing is destroyed). Only the author's own,
-- still-visible comment qualifies, so someone else's id changes nothing and gets P0002.
create function delete_my_news_comment(p_comment_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  update news_comments
  set hidden_at = now(), hidden_reason = 'deleted_by_author'
  where id = p_comment_id and author_id = auth.uid() and hidden_at is null;
  if not found then
    raise exception 'no such comment of yours' using errcode = 'P0002';
  end if;
end
$$;

-- ---------- 7f. Likes ----------
-- Sets whether the caller likes a comment, and returns the new like count. Setting it to the
-- state it is already in does nothing (so a double click or a replay can't add two likes; the
-- primary key forbids it anyway). You can't like your own comment: it would let an author
-- inflate their own alias.
create function set_my_comment_like(p_comment_id uuid, p_liked boolean)
returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_author uuid;
begin
  if v_uid is null then
    raise exception 'sign in to like comments' using errcode = '42501';
  end if;
  perform assert_can_take_part(v_uid);

  select c.author_id into v_author
  from news_comments c join news_stories s on s.id = c.story_id
  where c.id = p_comment_id and c.hidden_at is null and s.archived_at is null;
  if not found then
    raise exception 'unknown comment' using errcode = 'P0002';
  end if;
  if v_author = v_uid then
    raise exception 'you can not like your own comment' using errcode = '42501';
  end if;

  if p_liked then
    insert into news_comment_likes (comment_id, account_id) values (p_comment_id, v_uid)
    on conflict do nothing;
  else
    delete from news_comment_likes where comment_id = p_comment_id and account_id = v_uid;
  end if;
  return (select count(*) from news_comment_likes where comment_id = p_comment_id);
end
$$;

-- ---------- 7g. Reports ----------
-- Error codes: 42501 not signed in / your own comment, NL001 banned, P0002 unknown comment,
-- 23505 you already reported this one, 23514 bad reason or details.
create function report_news_comment(p_comment_id uuid, p_reason text, p_details text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_author uuid;
begin
  if v_uid is null then
    raise exception 'sign in to report comments' using errcode = '42501';
  end if;
  perform assert_can_take_part(v_uid);

  select c.author_id into v_author
  from news_comments c join news_stories s on s.id = c.story_id
  where c.id = p_comment_id and c.hidden_at is null and s.archived_at is null;
  if not found then
    raise exception 'unknown comment' using errcode = 'P0002';
  end if;
  if v_author = v_uid then
    raise exception 'you can not report your own comment' using errcode = '42501';
  end if;

  insert into news_comment_reports (comment_id, reporter_id, reason, details)
  values (p_comment_id, v_uid, p_reason, nullif(regexp_replace(coalesce(p_details, ''), '^\s+|\s+$', '', 'g'), ''));
end
$$;

-- ---------- 7h. Who may run the user-facing functions ----------
-- New functions are executable by PUBLIC by default in Postgres, so revoke that and grant
-- only to signed-in users (the pattern from 0009 / 0013).
revoke execute on function create_news_comment(uuid, text, boolean) from public, anon;
revoke execute on function get_news_comments(uuid[]) from public, anon;
revoke execute on function delete_my_news_comment(uuid) from public, anon;
revoke execute on function set_my_comment_like(uuid, boolean) from public, anon;
revoke execute on function report_news_comment(uuid, text, text) from public, anon;
grant execute on function create_news_comment(uuid, text, boolean) to authenticated;
grant execute on function get_news_comments(uuid[]) to authenticated;
grant execute on function delete_my_news_comment(uuid) to authenticated;
grant execute on function set_my_comment_like(uuid, boolean) to authenticated;
grant execute on function report_news_comment(uuid, text, text) to authenticated;

-- ---------- 8. For the moderation panel that is not built yet ----------
-- One row per report, with what a moderator needs to decide: the comment, WHO REALLY WROTE
-- IT (even when it was posted under an alias), who reported it, the story, and how many
-- reports the comment has. Read it with the service role (Supabase dashboard > SQL editor,
-- or the future admin panel). `security_invoker` plus the revoke below mean no signed-in user
-- can read it through the API. To ban someone:
--   insert into news_comment_bans (account_id, reason) values ('<author_id>', 'why');
-- and to close a report:
--   update news_comment_reports set status = 'actioned', resolved_at = now() where id = <id>;
-- To hide a comment: update news_comments set hidden_at = now(), hidden_reason = 'removed_by_moderator' ...
create view news_comment_report_queue with (security_invoker = true) as
select
  r.id as report_id, r.status, r.reason, r.details, r.created_at as reported_at,
  r.reporter_id, rep.handle as reporter_handle,
  c.id as comment_id, c.body, c.is_anonymous, c.alias, c.created_at as commented_at, c.hidden_at,
  c.author_id, au.handle as author_handle, au.display_name as author_name, au.account_type as author_type,
  s.id as story_id, s.title as story_title, s.url as story_url, s.ticker,
  (select count(*) from news_comment_reports x where x.comment_id = c.id) as reports_on_comment
from news_comment_reports r
join news_comments c on c.id = r.comment_id
join news_stories s on s.id = c.story_id
join accounts au on au.id = c.author_id
join accounts rep on rep.id = r.reporter_id;
revoke all on news_comment_report_queue from anon, authenticated;
