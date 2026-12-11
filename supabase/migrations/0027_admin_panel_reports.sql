-- Admin panel, step 1: reports on Happy Hour posts, a moderation queue, and disabling accounts.
--
-- What this migration adds
--   1. `board_post_reports`: "this post is spam / inappropriate / harassment / other" reports
--      filed by signed-in users. One report per person per post.
--   2. `account_disables`: the history of accounts an admin has switched off (who, why, when, and
--      when it was switched back on). The app also tells Supabase Auth to refuse that account's
--      sign-ins (the Server Action does that with the service key; see src/app/admin-actions.ts).
--   3. `assert_can_take_part` (from 0022) now ALSO refuses a disabled account, so a disabled
--      account stops posting and reporting at once (the Auth ban alone only takes effect when its
--      sign-in token next refreshes, up to an hour later).
--   4. `report_board_post`: what a user calls to report a post.
--   5. `admin_*` functions: the moderation queue, an account's page, search, resolving reports,
--      disabling / enabling an account. Each one checks `site_admins` INSIDE the database, so the
--      admin pages are not the only protection.
--
-- Decisions (project owner, Dec 2026)
--   - Admins are the accounts in `site_admins` (migration 0026). There is no way to become one
--     from the app: add a row from the Supabase SQL editor.
--   - Admins DO see who is behind an alias on a reported post. The alias hides a poster from other
--     USERS; moderation needs the real account. The board's alias checkbox says so.
--   - Nothing is deleted: "hide" a post sets `hidden_at` + `hidden_reason = 'removed_by_moderator'`
--     (the same archive columns as 0026), and "enable" an account keeps its disable history.
--   - IP address tracking and blocking is NOT part of this step (a later one).
--
-- Same privacy approach as 0022 / 0026: RLS on, no policy, no grants for users on either table;
-- everything goes through `security definer` functions with a pinned search_path.

-- ---------- 1. Tables ----------
create table board_post_reports (
  id bigint generated always as identity primary key,
  -- Reports live and die with their post (a post row is removed only when its author's ACCOUNT is
  -- deleted, and then there is nothing left to moderate).
  post_id uuid not null references board_posts (id) on delete cascade,
  -- The reporter's account is kept so an admin can spot someone who reports everything.
  reporter_id uuid not null references accounts (id) on delete cascade,
  reason text not null check (reason in ('spam', 'inappropriate', 'harassment', 'other')),
  -- Optional words from the reporter. MAX_REPORT_DETAILS_LENGTH in src/lib/moderation.ts is the
  -- same number (a drift test reads this file).
  details text check (char_length(details) between 1 and 500),
  created_at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open', 'dismissed', 'actioned')),
  resolved_at timestamptz,
  resolved_by uuid references accounts (id) on delete set null,
  -- MAX_NOTE_LENGTH in src/lib/moderation.ts.
  resolution_note text check (char_length(resolution_note) between 1 and 1000),
  -- One report per person per post: pressing the button twice, or a script, can't pile up.
  unique (post_id, reporter_id),
  check ((status = 'open') = (resolved_at is null))
);
create index board_post_reports_queue on board_post_reports (status, created_at);
create index board_post_reports_post on board_post_reports (post_id);

create table account_disables (
  id bigint generated always as identity primary key,
  account_id uuid not null references accounts (id) on delete cascade,
  disabled_by uuid references accounts (id) on delete set null,
  reason text not null check (char_length(reason) between 1 and 1000),
  disabled_at timestamptz not null default now(),
  -- null = still disabled.
  enabled_at timestamptz,
  enabled_by uuid references accounts (id) on delete set null
);
-- An account is disabled at most once at a time (history rows have `enabled_at` set).
create unique index account_disables_one_active on account_disables (account_id) where enabled_at is null;

alter table board_post_reports enable row level security;
alter table account_disables enable row level security;
revoke all on board_post_reports, account_disables from anon, authenticated;

-- ---------- 2. Internal helpers (nobody can call these directly) ----------

-- Returns the caller's id, or raises 42501 unless the caller is on the staff list. Every admin
-- function that CHANGES something starts with this.
create function assert_site_admin()
returns uuid
language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not exists (select 1 from site_admins where account_id = v_uid) then
    raise exception 'admins only' using errcode = '42501';
  end if;
  return v_uid;
end
$$;
revoke execute on function assert_site_admin() from public, anon, authenticated;

-- 0022's ban check, now also refusing a DISABLED account. Same error code (NL001), so the board
-- and news actions need no change. (`create or replace` keeps the existing grants: none.)
create or replace function assert_can_take_part(p_account uuid)
returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if exists (
    select 1 from news_comment_bans b
    where b.account_id = p_account and (b.expires_at is null or b.expires_at > now())
  ) or exists (
    select 1 from account_disables d where d.account_id = p_account and d.enabled_at is null
  ) then
    raise exception 'this account may not take part in comments' using errcode = 'NL001';
  end if;
end
$$;

-- ---------- 3. Reporting (users) ----------
-- Errors (the Server Action turns them into friendly messages):
--   42501  not signed in, or reporting your own post
--   NL001  the caller is banned / disabled
--   P0002  that post doesn't exist or isn't visible (archived posts can't be reported)
--   23505  the caller already reported this post
--   23514  the reason isn't one of the four, or the details are too long
create function report_board_post(p_post_id uuid, p_reason text, p_details text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_author uuid;
begin
  if v_uid is null or not exists (select 1 from accounts where id = v_uid) then
    raise exception 'sign in to report' using errcode = '42501';
  end if;
  perform assert_can_take_part(v_uid);

  select p.author_id into v_author
  from board_posts p join board_threads t on t.id = p.thread_id
  where p.id = p_post_id and p.hidden_at is null and board_thread_visible(t);
  if not found then
    raise exception 'no such post' using errcode = 'P0002';
  end if;
  if v_author = v_uid then
    raise exception 'you cannot report your own post' using errcode = '42501';
  end if;

  insert into board_post_reports (post_id, reporter_id, reason, details)
  values (p_post_id, v_uid, p_reason,
    nullif(regexp_replace(coalesce(p_details, ''), '^\s+|\s+$', '', 'g'), ''));
end
$$;

-- ---------- 4. Admin: who am I? ----------
-- The one admin-ish function ordinary users may call: "am I staff?" (to show or hide the Admin
-- link and to guard the /admin pages). It says nothing about anyone else.
create function am_i_site_admin()
returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (select 1 from site_admins where account_id = auth.uid())
$$;

-- ---------- 5. Admin: reading ----------
-- All of these return NOTHING to a caller who is not on the staff list (`is_site_admin()`), the same
-- way the board's reads return nothing to a signed-out caller.

-- The moderation queue, one row per REPORTED POST (five reports on one post are one row), newest
-- report first. p_status 'open' = posts with at least one unresolved report; anything else =
-- posts whose reports are all resolved. Shows the real author even for an alias post (see the
-- header), and the individual reports as a JSON array. Page size clamped to 1-50.
create function admin_get_report_queue(p_status text, p_limit int, p_offset int)
returns table (
  post_id uuid, total_count bigint,
  thread_id uuid, thread_title text, category_name text,
  body text, post_created_at timestamptz, post_hidden boolean, post_hidden_reason text,
  is_anonymous boolean, alias text,
  author_id uuid, author_handle text, author_name text, author_type text, author_disabled boolean,
  report_count bigint, open_count bigint, latest_report_at timestamptz,
  reports jsonb
)
language sql stable security definer set search_path = public as $$
  with grouped as (
    select r.post_id,
           count(*) as report_count,
           count(*) filter (where r.status = 'open') as open_count,
           max(r.created_at) as latest_report_at
    from board_post_reports r
    where is_site_admin()
    group by r.post_id
    having case when p_status = 'open'
                then count(*) filter (where r.status = 'open') > 0
                else count(*) filter (where r.status = 'open') = 0 end
  ), page as (
    select g.*, count(*) over () as total_count
    from grouped g
    order by g.latest_report_at desc, g.post_id
    limit greatest(least(coalesce(p_limit, 10), 50), 1)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select
    p.id, g.total_count,
    t.id, coalesce(t.title, s.title), c.name,
    p.body, p.created_at, p.hidden_at is not null, p.hidden_reason,
    p.is_anonymous, p.alias,
    a.id, a.handle, a.display_name, a.account_type::text,
    exists (select 1 from account_disables d where d.account_id = a.id and d.enabled_at is null),
    g.report_count, g.open_count, g.latest_report_at,
    (select jsonb_agg(jsonb_build_object(
        'id', r.id, 'reason', r.reason, 'details', r.details, 'status', r.status,
        'created_at', r.created_at, 'resolution_note', r.resolution_note,
        'reporter_handle', ra.handle, 'reporter_name', ra.display_name)
        order by r.created_at, r.id)
     from board_post_reports r join accounts ra on ra.id = r.reporter_id
     where r.post_id = p.id)
  from page g
  join board_posts p on p.id = g.post_id
  join board_threads t on t.id = p.thread_id
  join board_categories c on c.id = t.category_id
  left join news_stories s on s.id = t.story_id
  join accounts a on a.id = p.author_id
  order by g.latest_report_at desc, g.post_id
$$;

-- One account, as an admin sees it. Deliberately NO email: the panel needs to recognise the
-- account, not to read its owner's address.
create function admin_get_account(p_account_id uuid)
returns table (
  account_id uuid, handle text, display_name text, account_type text, avatar_url text,
  joined_at timestamptz,
  post_count bigint, moderated_post_count bigint,
  reports_against bigint, open_reports_against bigint, reports_filed bigint,
  is_admin boolean, is_disabled boolean, disabled_at timestamptz, disabled_reason text
)
language sql stable security definer set search_path = public as $$
  select
    a.id, a.handle, a.display_name, a.account_type::text, a.avatar_url, a.created_at,
    (select count(*) from board_posts p where p.author_id = a.id),
    (select count(*) from board_posts p where p.author_id = a.id and p.hidden_reason = 'removed_by_moderator'),
    (select count(*) from board_post_reports r join board_posts p on p.id = r.post_id where p.author_id = a.id),
    (select count(*) from board_post_reports r join board_posts p on p.id = r.post_id
       where p.author_id = a.id and r.status = 'open'),
    (select count(*) from board_post_reports r where r.reporter_id = a.id),
    exists (select 1 from site_admins sa where sa.account_id = a.id),
    d.id is not null, d.disabled_at, d.reason
  from accounts a
  left join account_disables d on d.account_id = a.id and d.enabled_at is null
  where a.id = p_account_id and is_site_admin()
$$;

-- Everything one account has posted on the board, newest first, INCLUDING archived and removed
-- posts (the admin sees what the public no longer can) and aliases. Page size clamped to 1-50.
create function admin_get_account_posts(p_account_id uuid, p_limit int, p_offset int)
returns table (
  post_id uuid, total_count bigint, thread_id uuid, thread_title text,
  body text, created_at timestamptz, is_anonymous boolean, alias text,
  hidden_at timestamptz, hidden_reason text, report_count bigint
)
language sql stable security definer set search_path = public as $$
  with page as (
    select p.*, count(*) over () as total_count
    from board_posts p
    where p.author_id = p_account_id and is_site_admin()
    order by p.created_at desc, p.id
    limit greatest(least(coalesce(p_limit, 20), 50), 1)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select
    g.id, g.total_count, g.thread_id, coalesce(t.title, s.title),
    g.body, g.created_at, g.is_anonymous, g.alias, g.hidden_at, g.hidden_reason,
    (select count(*) from board_post_reports r where r.post_id = g.id)
  from page g
  join board_threads t on t.id = g.thread_id
  left join news_stories s on s.id = t.story_id
  order by g.created_at desc, g.id
$$;

-- Find an account by (part of) its handle or display name. Text is matched with position(), not
-- LIKE, so `%` and `_` in the search are plain characters. At most 20 results.
create function admin_search_accounts(p_query text)
returns table (
  account_id uuid, handle text, display_name text, account_type text, avatar_url text, is_disabled boolean
)
language sql stable security definer set search_path = public as $$
  select a.id, a.handle, a.display_name, a.account_type::text, a.avatar_url,
         exists (select 1 from account_disables d where d.account_id = a.id and d.enabled_at is null)
  from accounts a
  where is_site_admin()
    and char_length(btrim(coalesce(p_query, ''))) >= 1
    and (position(lower(btrim(p_query)) in lower(a.handle)) > 0
         or position(lower(btrim(p_query)) in lower(a.display_name)) > 0)
  order by a.handle
  limit 20
$$;

-- The accounts that are switched off right now, most recently disabled first. Page size 1-50.
create function admin_get_disabled_accounts(p_limit int, p_offset int)
returns table (
  account_id uuid, total_count bigint, handle text, display_name text, account_type text,
  avatar_url text, disabled_at timestamptz, disabled_reason text, disabled_by_handle text
)
language sql stable security definer set search_path = public as $$
  with page as (
    select d.*, count(*) over () as total_count
    from account_disables d
    where d.enabled_at is null and is_site_admin()
    order by d.disabled_at desc, d.id
    limit greatest(least(coalesce(p_limit, 20), 50), 1)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select a.id, g.total_count, a.handle, a.display_name, a.account_type::text, a.avatar_url,
         g.disabled_at, g.reason, by_a.handle
  from page g
  join accounts a on a.id = g.account_id
  left join accounts by_a on by_a.id = g.disabled_by
  order by g.disabled_at desc, g.id
$$;

-- ---------- 6. Admin: acting ----------
-- Errors: 42501 not staff (or a protected target), P0002 nothing to act on, 22023 bad action,
-- 23514 a text over its limit.

-- Closes every OPEN report on a post, in one step:
--   'dismiss'    the reports were wrong: they are marked dismissed, the post stays.
--   'hide_post'  the post is hidden from everyone (hidden_reason 'removed_by_moderator'; if it is
--                the opening post of a user's thread the whole thread goes, like an author's
--                archive) and the reports are marked actioned.
-- A post that is already hidden keeps its original reason. Returns how many reports it closed.
create function admin_resolve_post_reports(p_post_id uuid, p_action text, p_note text)
returns int
language plpgsql security definer set search_path = public as $$
declare
  v_admin uuid := assert_site_admin();
  v_note text := nullif(regexp_replace(coalesce(p_note, ''), '^\s+|\s+$', '', 'g'), '');
  v_status text;
  v_thread uuid;
  v_opening boolean;
  v_count int;
begin
  if p_action not in ('dismiss', 'hide_post') then
    raise exception 'unknown action' using errcode = '22023';
  end if;
  v_status := case p_action when 'dismiss' then 'dismissed' else 'actioned' end;

  select thread_id, is_opening into v_thread, v_opening from board_posts where id = p_post_id;
  if not found or not exists (select 1 from board_post_reports where post_id = p_post_id and status = 'open') then
    raise exception 'no open reports on that post' using errcode = 'P0002';
  end if;

  if p_action = 'hide_post' then
    update board_posts
    set hidden_at = coalesce(hidden_at, now()), hidden_reason = coalesce(hidden_reason, 'removed_by_moderator')
    where id = p_post_id;
    if v_opening then
      update board_threads
      set hidden_at = coalesce(hidden_at, now()), hidden_reason = coalesce(hidden_reason, 'removed_by_moderator')
      where id = v_thread;
    end if;
  end if;

  update board_post_reports
  set status = v_status, resolved_at = now(), resolved_by = v_admin, resolution_note = v_note
  where post_id = p_post_id and status = 'open';
  get diagnostics v_count = row_count;
  return v_count;
end
$$;

-- Switches an account off. Staff accounts (including the caller) can't be disabled from here, so
-- nobody can lock the admins out. The reason is required and kept. This function only RECORDS
-- the decision and blocks posting at once; the Server Action then asks Supabase Auth to refuse the
-- account's sign-ins. Disabling an already-disabled account changes nothing.
create function admin_disable_account(p_account_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_admin uuid := assert_site_admin();
  v_reason text := regexp_replace(coalesce(p_reason, ''), '^\s+|\s+$', '', 'g');
begin
  if not exists (select 1 from accounts where id = p_account_id) then
    raise exception 'no such account' using errcode = 'P0002';
  end if;
  if exists (select 1 from site_admins where account_id = p_account_id) then
    raise exception 'staff accounts cannot be disabled here' using errcode = '42501';
  end if;
  if char_length(v_reason) not between 1 and 1000 then
    raise exception 'a reason of 1-1000 characters is required' using errcode = '23514';
  end if;
  insert into account_disables (account_id, disabled_by, reason)
  values (p_account_id, v_admin, v_reason)
  on conflict (account_id) where enabled_at is null do nothing;
end
$$;

-- Switches an account back on (the history row stays, with `enabled_at` set).
create function admin_enable_account(p_account_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_admin uuid := assert_site_admin();
begin
  update account_disables set enabled_at = now(), enabled_by = v_admin
  where account_id = p_account_id and enabled_at is null;
  if not found then
    raise exception 'that account is not disabled' using errcode = 'P0002';
  end if;
end
$$;

-- ---------- 7. Who may call what ----------
-- Functions are executable by PUBLIC unless revoked, so each user-facing one is revoked from
-- public + anon and granted to `authenticated` only. The admin_* functions check `site_admins`
-- themselves, so granting them to every signed-in user is safe (a non-admin gets nothing / 42501).
revoke execute on function
  report_board_post(uuid, text, text),
  am_i_site_admin(),
  admin_get_report_queue(text, int, int),
  admin_get_account(uuid),
  admin_get_account_posts(uuid, int, int),
  admin_search_accounts(text),
  admin_get_disabled_accounts(int, int),
  admin_resolve_post_reports(uuid, text, text),
  admin_disable_account(uuid, text),
  admin_enable_account(uuid)
from public, anon;
grant execute on function
  report_board_post(uuid, text, text),
  am_i_site_admin(),
  admin_get_report_queue(text, int, int),
  admin_get_account(uuid),
  admin_get_account_posts(uuid, int, int),
  admin_search_accounts(text),
  admin_get_disabled_accounts(int, int),
  admin_resolve_post_reports(uuid, text, text),
  admin_disable_account(uuid, text),
  admin_enable_account(uuid)
to authenticated;
