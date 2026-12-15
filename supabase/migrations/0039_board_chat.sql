-- Happy Hour live chat: one real-time room in each of three board categories (venting,
-- coworking, collabs), open to every signed-in member (people and companies).
--
-- HOW IT WORKS (and why it is built this way)
--   * Messages live in `board_chat_messages`. Like the board's posts, the table has RLS on and NO
--     privileges for users, so `author_id` of an alias message can never be read. Everything users
--     see goes through `security definer` functions.
--   * Real time = Supabase Realtime BROADCAST, not "Postgres Changes". Postgres Changes would send
--     whole table rows (including `author_id`) to every listener, and column privileges do not
--     filter that. Instead the database itself broadcasts a hand-made, sanitised payload
--     (`realtime.send`) from inside `send_board_chat_message`: it carries the name only when the
--     message is not anonymous, and never an account id. Channels are PRIVATE: the policy on
--     `realtime.messages` below lets signed-in members LISTEN to the three chat topics, and there
--     is no insert policy, so a browser cannot broadcast anything itself.
--   * The broadcast is best-effort: if Realtime is off or fails, the message is still saved (it is
--     simply not pushed) and the page's history loads it.
--   * Moderation reuses the board's pieces: the ban / disabled check (assert_can_take_part), the
--     language screen and its flags (migration 0029; blocked attempts of kind 'chat'), reports and
--     the admin panel (this file adds the chat's own report table and admin functions).
--   * Messages are kept 30 days (`prune_board_chat`, run daily by pg_cron), up to 100 are shown.
--   * Rate limit, enforced HERE because anyone holding the public API key can call the function
--     directly: at most 10 messages a minute and 200 an hour per account (NL010).
--
-- Error codes of the user-callable functions:
--   42501  not signed in; a company asked for an alias; reporting your own message
--   NL001  banned or disabled
--   NL010  sending too fast (rate limit)
--   P0002  unknown room / message
--   23505  you already reported that message
--   23514  the text or the report broke a rule

-- ---------- 1. Tables ----------
create table board_chat_messages (
  id bigint generated always as identity primary key,
  -- The room = the slug of its board category. A CHECK (not a foreign key) keeps it to the three
  -- chat rooms; add a room later by changing this list (and CHAT_ROOMS in src/lib/board-chat.ts).
  room text not null check (room in ('venting', 'coworking', 'collabs')),
  -- The real author. Users have no privilege on this table, so for an alias message it is never readable by them.
  author_id uuid not null references accounts (id) on delete cascade,
  is_anonymous boolean not null default false,
  alias text check (char_length(alias) between 1 and 60),
  -- 1-500 characters, not only whitespace. MAX_CHAT_LENGTH in src/lib/board-chat.ts is the same number.
  body text not null check (char_length(body) between 1 and 500 and body !~ '^\s*$'),
  created_at timestamptz not null default now(),
  -- "Hidden" = gone from the site, still here for admins.
  hidden_at timestamptz,
  hidden_reason text check (hidden_reason = 'removed_by_moderator'),
  check ((hidden_at is null) = (hidden_reason is null)),
  check (is_anonymous = (alias is not null))
);
create index board_chat_messages_room on board_chat_messages (room, created_at desc, id desc);
create index board_chat_messages_author on board_chat_messages (author_id, created_at desc);

-- One alias per account per room, like board_aliases per thread.
create table board_chat_aliases (
  room text not null check (room in ('venting', 'coworking', 'collabs')),
  account_id uuid not null references accounts (id) on delete cascade,
  alias text not null check (char_length(alias) between 1 and 60),
  primary key (room, account_id),
  unique (room, alias)
);

create table board_chat_reports (
  id bigint generated always as identity primary key,
  message_id bigint not null references board_chat_messages (id) on delete cascade,
  reporter_id uuid not null references accounts (id) on delete cascade,
  reason text not null check (reason in ('spam', 'inappropriate', 'harassment', 'other')),
  -- MAX_REPORT_DETAILS_LENGTH in src/lib/board.ts is the same number.
  details text check (char_length(details) between 1 and 500),
  created_at timestamptz not null default now(),
  status text not null default 'open' check (status in ('open', 'dismissed', 'actioned')),
  resolved_at timestamptz,
  resolved_by uuid references accounts (id) on delete set null,
  resolution_note text check (char_length(resolution_note) between 1 and 1000),
  unique (message_id, reporter_id),
  check ((status = 'open') = (resolved_at is null))
);
create index board_chat_reports_queue on board_chat_reports (status, created_at);

alter table board_chat_messages enable row level security;
alter table board_chat_aliases enable row level security;
alter table board_chat_reports enable row level security;
revoke all on board_chat_messages, board_chat_aliases, board_chat_reports from anon, authenticated;

-- The language screen's blocked-attempt record learns a fourth kind of text.
alter table board_blocked_attempts drop constraint board_blocked_attempts_kind_check;
alter table board_blocked_attempts add constraint board_blocked_attempts_kind_check
  check (kind in ('thread', 'post', 'story_post', 'chat'));

-- ---------- 2. Realtime: who may listen ----------
-- Only signed-in members, only the three chat topics, only to RECEIVE broadcasts. No insert policy
-- exists, so clients cannot send. (Skipped when the `realtime` schema is not there yet.)
do $$
begin
  if to_regclass('realtime.messages') is not null then
    execute $p$
      create policy "members listen to board chat" on realtime.messages
        for select to authenticated
        using (
          realtime.messages.extension = 'broadcast'
          and (select realtime.topic()) in ('board-chat:venting', 'board-chat:coworking', 'board-chat:collabs')
          and exists (select 1 from public.accounts a where a.id = (select auth.uid()))
        )
    $p$;
  end if;
end
$$;

-- ---------- 3. Helpers (closed to users) ----------
create function get_or_create_chat_alias(p_room text, p_account_id uuid)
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
  select alias into v_existing from board_chat_aliases where room = p_room and account_id = p_account_id;
  if found then return v_existing; end if;
  for i in 1..25 loop
    v_alias := adjectives[1 + floor(random() * array_length(adjectives, 1))::int]
      || ' ' || animals[1 + floor(random() * array_length(animals, 1))::int]
      || ' ' || (10 + floor(random() * 90))::int;
    begin
      insert into board_chat_aliases (room, account_id, alias) values (p_room, p_account_id, v_alias);
      return v_alias;
    exception when unique_violation then
      select alias into v_existing from board_chat_aliases where room = p_room and account_id = p_account_id;
      if found then return v_existing; end if;
    end;
  end loop;
  raise exception 'could not pick an alias' using errcode = '55000';
end
$$;
revoke execute on function get_or_create_chat_alias(text, uuid) from public, anon, authenticated;

-- Pushes one sanitised event to everyone listening to a room. Never lets a failure escape: chat
-- must keep working (history on reload) when Realtime is off or slow.
create function broadcast_board_chat(p_room text, p_event text, p_payload jsonb)
returns void
language plpgsql security definer set search_path = public as $$
begin
  perform realtime.send(p_payload, p_event, 'board-chat:' || p_room, true);
exception when others then
  null;
end
$$;
revoke execute on function broadcast_board_chat(text, text, jsonb) from public, anon, authenticated;

-- ---------- 4. Sending ----------
-- Returns the new message id, or NULL when the language screen refused the text (nothing is
-- saved; the attempt is recorded and may open a flag, exactly like board posts).
create function send_board_chat_message(p_room text, p_body text, p_anonymous boolean)
returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := board_check_writer(p_anonymous);
  v_body text := regexp_replace(coalesce(p_body, ''), '^\s+|\s+$', '', 'g');
  v_blocked text;
  v_alias text;
  v_id bigint;
  v_created timestamptz;
  v_acc accounts;
begin
  if p_room is null or p_room not in ('venting', 'coworking', 'collabs') then
    raise exception 'unknown room' using errcode = 'P0002';
  end if;
  if v_body = '' or char_length(v_body) > 500 then
    raise exception 'message must be 1-500 characters' using errcode = '23514';
  end if;

  -- Rate limit (see the header). Serialise one account's sends so two parallel requests can't both
  -- slip under the limit.
  perform pg_advisory_xact_lock(hashtextextended('board-chat:' || v_uid::text, 0));
  if (select count(*) from board_chat_messages where author_id = v_uid and created_at > now() - interval '1 minute') >= 10
     or (select count(*) from board_chat_messages where author_id = v_uid and created_at > now() - interval '1 hour') >= 200 then
    raise exception 'sending too fast' using errcode = 'NL010';
  end if;

  -- The language screen of migration 0029.
  v_blocked := screen_text(v_body);
  if v_blocked is not null then
    perform record_blocked_attempt(v_uid, 'chat', v_blocked, v_body);
    return null;
  end if;

  if coalesce(p_anonymous, false) then
    v_alias := get_or_create_chat_alias(p_room, v_uid);
  end if;
  insert into board_chat_messages (room, author_id, is_anonymous, alias, body)
  values (p_room, v_uid, coalesce(p_anonymous, false), v_alias, v_body)
  returning id, created_at into v_id, v_created;

  select * into v_acc from accounts where id = v_uid;
  -- The payload is built by hand: the author's name only for a non-anonymous message, never an account id.
  perform broadcast_board_chat(p_room, 'message', jsonb_build_object(
    'id', v_id, 'room', p_room, 'body', v_body, 'created_at', v_created,
    'is_anonymous', coalesce(p_anonymous, false), 'alias', v_alias,
    'author_handle', case when p_anonymous then null else v_acc.handle end,
    'author_name', case when p_anonymous then null else v_acc.display_name end,
    'author_avatar_url', case when p_anonymous then null else v_acc.avatar_url end,
    'author_type', case when p_anonymous then null else v_acc.account_type::text end));
  return v_id;
end
$$;

-- ---------- 5. Reading history ----------
-- The newest p_limit (1-100) visible messages of a room, oldest first so a page can print them top
-- to bottom. Nothing for a signed-out caller. `is_mine` is the CALLER's own flag, never anyone else's.
create function get_board_chat(p_room text, p_limit int)
returns table (
  id bigint, body text, created_at timestamptz, is_anonymous boolean, alias text,
  author_handle text, author_name text, author_avatar_url text, author_type text, is_mine boolean
)
language sql stable security definer set search_path = public as $$
  select m.id, m.body, m.created_at, m.is_anonymous, m.alias,
         case when m.is_anonymous then null else a.handle end,
         case when m.is_anonymous then null else a.display_name end,
         case when m.is_anonymous then null else a.avatar_url end,
         case when m.is_anonymous then null else a.account_type::text end,
         m.author_id = auth.uid()
  from (
    select * from board_chat_messages
    where auth.uid() is not null and room = p_room and hidden_at is null
    order by created_at desc, id desc
    limit greatest(least(coalesce(p_limit, 100), 100), 1)
  ) m
  join accounts a on a.id = m.author_id
  order by m.created_at, m.id
$$;

-- ---------- 6. Reporting ----------
create function report_chat_message(p_message_id bigint, p_reason text, p_details text)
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
  select author_id into v_author from board_chat_messages where id = p_message_id and hidden_at is null;
  if not found then
    raise exception 'no such message' using errcode = 'P0002';
  end if;
  if v_author = v_uid then
    raise exception 'you cannot report your own message' using errcode = '42501';
  end if;
  insert into board_chat_reports (message_id, reporter_id, reason, details)
  values (p_message_id, v_uid, p_reason, nullif(regexp_replace(coalesce(p_details, ''), '^\s+|\s+$', '', 'g'), ''));
end
$$;

-- ---------- 7. Admin ----------
-- Both return nothing / raise 42501 for anyone not on the staff list (like every admin_* function).
-- One row per REPORTED MESSAGE, newest report first, with the real author even for an alias
-- message (the chat form says admins can see this). Page size clamped to 1-50.
create function admin_get_chat_reports(p_status text, p_limit int, p_offset int)
returns table (
  message_id bigint, total_count bigint, room text, body text, message_created_at timestamptz,
  message_hidden boolean, is_anonymous boolean, alias text,
  author_id uuid, author_handle text, author_name text, author_type text,
  report_count bigint, open_count bigint, latest_report_at timestamptz, reports jsonb
)
language sql stable security definer set search_path = public as $$
  with grouped as (
    select r.message_id, count(*) as report_count,
           count(*) filter (where r.status = 'open') as open_count,
           max(r.created_at) as latest_report_at
    from board_chat_reports r
    where is_site_admin()
    group by r.message_id
    having case when p_status = 'open'
                then count(*) filter (where r.status = 'open') > 0
                else count(*) filter (where r.status = 'open') = 0 end
  ), page as (
    select g.*, count(*) over () as total_count from grouped g
    order by g.latest_report_at desc, g.message_id
    limit greatest(least(coalesce(p_limit, 10), 50), 1)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select m.id, g.total_count, m.room, m.body, m.created_at, m.hidden_at is not null, m.is_anonymous, m.alias,
         a.id, a.handle, a.display_name, a.account_type::text,
         g.report_count, g.open_count, g.latest_report_at,
         (select jsonb_agg(jsonb_build_object('id', r.id, 'reason', r.reason, 'details', r.details,
            'status', r.status, 'created_at', r.created_at, 'reporter_handle', ra.handle)
            order by r.created_at, r.id)
          from board_chat_reports r join accounts ra on ra.id = r.reporter_id where r.message_id = m.id)
  from page g
  join board_chat_messages m on m.id = g.message_id
  join accounts a on a.id = m.author_id
  order by g.latest_report_at desc, g.message_id
$$;

-- Closes every open report on a message: 'dismiss' (leave it up) or 'hide_message' (take it down).
-- Hiding also tells everyone who has the room open to remove it (a 'hidden' broadcast with only the id).
-- Returns how many reports were closed. Errors: 42501 not staff, 22023 unknown action, 23514 note too long.
create function admin_resolve_chat_reports(p_message_id bigint, p_action text, p_note text)
returns int
language plpgsql security definer set search_path = public as $$
declare
  v_admin uuid := assert_site_admin();
  v_note text := nullif(regexp_replace(coalesce(p_note, ''), '^\s+|\s+$', '', 'g'), '');
  v_room text;
  v_closed int;
begin
  if p_action not in ('dismiss', 'hide_message') then
    raise exception 'unknown action' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 1000 then
    raise exception 'note too long' using errcode = '23514';
  end if;
  update board_chat_reports
     set status = case p_action when 'dismiss' then 'dismissed' else 'actioned' end,
         resolved_at = now(), resolved_by = v_admin, resolution_note = v_note
   where message_id = p_message_id and status = 'open';
  get diagnostics v_closed = row_count;
  if p_action = 'hide_message' then
    update board_chat_messages
       set hidden_at = coalesce(hidden_at, now()), hidden_reason = coalesce(hidden_reason, 'removed_by_moderator')
     where id = p_message_id
     returning room into v_room;
    if v_room is not null then
      perform broadcast_board_chat(v_room, 'hidden', jsonb_build_object('id', p_message_id));
    end if;
  end if;
  return v_closed;
end
$$;

-- ---------- 8. Retention ----------
-- Deletes messages older than 30 days (their reports go with them). Service role / cron only.
create function prune_board_chat()
returns bigint
language plpgsql security definer set search_path = public as $$
declare v_n bigint;
begin
  delete from board_chat_messages where created_at < now() - interval '30 days';
  get diagnostics v_n = row_count;
  return v_n;
end
$$;
revoke execute on function prune_board_chat() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('prune-board-chat', '23 4 * * *', 'select public.prune_board_chat()');
  end if;
end
$$;

-- ---------- 9. Who may call what ----------
revoke execute on function send_board_chat_message(text, text, boolean) from public, anon;
revoke execute on function get_board_chat(text, int) from public, anon;
revoke execute on function report_chat_message(bigint, text, text) from public, anon;
revoke execute on function admin_get_chat_reports(text, int, int) from public, anon;
revoke execute on function admin_resolve_chat_reports(bigint, text, text) from public, anon;
grant execute on function send_board_chat_message(text, text, boolean) to authenticated;
grant execute on function get_board_chat(text, int) to authenticated;
grant execute on function report_chat_message(bigint, text, text) to authenticated;
grant execute on function admin_get_chat_reports(text, int, int) to authenticated;
grant execute on function admin_resolve_chat_reports(bigint, text, text) to authenticated;
