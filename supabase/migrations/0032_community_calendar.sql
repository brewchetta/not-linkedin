-- Migration 0032: the Happy Hour community calendar (branch: claude/happy-hour-calendar).
--
-- WHAT THIS ADDS
--   * `events`: a dated event (workshop, volunteering shift, office hours, collab, career event).
--     Every event owns a board THREAD (migration 0027), so the discussion lives on the board and
--     the calendar is just a dated view of those threads. The five event types map 1:1 to five
--     board categories (workshops, volunteering, office-hours, collabs, career-opportunities).
--   * `event_skills`: up to 8 skills an event is about (the same `skills` table people use).
--   * `event_reminder_subscriptions`: "remind me about this event". Private: own rows only.
--   * `people.notify_skill_events`: a per-person, off-by-default opt-in "tell me about events that
--     match my skills". Private like `is_job_seeking` / `open_to_matches`: no column grant, only
--     owner-only RPCs.
--   * NO EMAIL IS SENT by anything here. This is only the data model. The service-role function
--     `get_event_alert_recipients` is how a later job will find who to email.
--
-- PRIVACY APPROACH (same as the board, news comments and reviews)
--   * `events` and `event_skills` have RLS on and NO grants for users; users read through
--     `security definer` RPCs that show only events whose thread is visible.
--   * The organizer is shown by name on purpose (an event is a public announcement), so an event
--     can't be made under an alias. Events can't be created by a banned or disabled account.
--   * `event_reminder_subscriptions` has RLS with ONE policy (account_id = auth.uid()); users get
--     only SELECT and DELETE (of their own rows) through it. Inserts go through
--     `set_event_reminder` so the event is checked. Nobody, including the organizer, can see who
--     subscribed to what. Never add a "count of subscribers" or a read-all policy.
--   * `people.notify_skill_events` is never readable by other users or by the organizer.

-- ---------- 1. The opt-in flag (people only, private) ----------
alter table people add column notify_skill_events boolean not null default false;

-- Column privileges, like is_job_seeking: the table is readable by users column by column, so a
-- new column is NOT readable unless granted. We don't grant it. (Other code must never
-- `select('*')` on people.)
create function get_my_notify_skill_events() returns boolean
language sql stable security definer set search_path = public as $$
  select notify_skill_events from people where account_id = auth.uid()
$$;
create function set_my_notify_skill_events(opt_in boolean) returns void
language sql security definer set search_path = public as $$
  update people set notify_skill_events = coalesce(opt_in, false) where account_id = auth.uid()
$$;
revoke execute on function get_my_notify_skill_events() from public, anon;
revoke execute on function set_my_notify_skill_events(boolean) from public, anon;
grant execute on function get_my_notify_skill_events() to authenticated;
grant execute on function set_my_notify_skill_events(boolean) to authenticated;

-- ---------- 2. Events ----------
create table events (
  id uuid primary key default gen_random_uuid(),
  -- The discussion thread. One thread per event, one event per thread. `restrict` (the default):
  -- a thread row can't be removed from under an event.
  thread_id uuid not null unique references board_threads (id),
  -- Who organizes it (a person or a company). Deleting the account removes its events' rows
  -- (the board thread's posts cascade away too, which hides the thread).
  organizer_id uuid not null references accounts (id) on delete cascade,
  -- The five kinds. Each maps to a board category (see `event_category_slug`).
  event_type text not null
    check (event_type in ('workshop', 'volunteering', 'office_hours', 'collab', 'career')),
  title text not null check (char_length(title) between 1 and 120 and title !~ '^\s*$'),
  -- The short blurb shown on the event; the same text is the opening post of the thread.
  description text not null check (char_length(description) between 1 and 3000 and description !~ '^\s*$'),
  starts_at timestamptz not null,
  -- null = no end time given.
  ends_at timestamptz,
  location text check (char_length(location) between 1 and 200),
  is_online boolean not null default false,
  -- Free text like companies.industry, same 80-character cap (see migration 0014).
  industry text check (char_length(industry) between 1 and 80),
  -- null = unlimited. The one-click signup feature (migration 0033) counts against this.
  capacity integer check (capacity between 1 and 100000),
  created_at timestamptz not null default now(),
  -- "Archived" = gone from the site, still here (same idea as board posts).
  hidden_at timestamptz,
  hidden_reason text check (hidden_reason in ('archived_by_author', 'removed_by_moderator')),
  check (ends_at is null or ends_at >= starts_at),
  check ((hidden_at is null) = (hidden_reason is null))
);
-- The month view asks "what starts between A and B?".
create index events_starts_at on events (starts_at);
create index events_organizer on events (organizer_id);

create table event_skills (
  event_id uuid not null references events (id) on delete cascade,
  skill_id uuid not null references skills (id) on delete cascade,
  primary key (event_id, skill_id)
);
-- "Which events mention this skill?" (the skill filter and the alert recipients lookup).
create index event_skills_skill on event_skills (skill_id);

create table event_reminder_subscriptions (
  event_id uuid not null references events (id) on delete cascade,
  account_id uuid not null references accounts (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (event_id, account_id)
);
create index event_reminders_account on event_reminder_subscriptions (account_id);

alter table events enable row level security;
alter table event_skills enable row level security;
alter table event_reminder_subscriptions enable row level security;
revoke all on events from anon, authenticated;
revoke all on event_skills from anon, authenticated;
revoke all on event_reminder_subscriptions from anon, authenticated;

-- Reminders: a person may see and remove only their OWN subscriptions. (They are added by
-- `set_event_reminder`, which checks that the event exists and is visible.)
grant select, delete on event_reminder_subscriptions to authenticated;
create policy event_reminders_own_select on event_reminder_subscriptions
  for select to authenticated using (account_id = auth.uid());
create policy event_reminders_own_delete on event_reminder_subscriptions
  for delete to authenticated using (account_id = auth.uid());

-- ---------- 3. Helpers (closed to users) ----------
-- Event type -> board category slug. Kept in ONE place so a new type is one edit.
create function event_category_slug(p_type text)
returns text
language sql immutable set search_path = public as $$
  select case p_type
    when 'workshop' then 'workshops'
    when 'volunteering' then 'volunteering'
    when 'office_hours' then 'office-hours'
    when 'collab' then 'collabs'
    when 'career' then 'career-opportunities'
  end
$$;
revoke execute on function event_category_slug(text) from public, anon, authenticated;

-- An event the site shows: not archived AND its thread is visible (so archiving the opening
-- post, or a moderator hiding the thread, takes the event off the calendar too).
create function event_visible(e events)
returns boolean
language sql stable security definer set search_path = public as $$
  select e.hidden_at is null
    and exists (select 1 from board_threads t where t.id = e.thread_id and board_thread_visible(t))
$$;
revoke execute on function event_visible(events) from public, anon, authenticated;

-- ---------- 4. Creating events ----------
-- add_event: the ONE place an event is made. It makes the thread, the opening post, the event row
-- and its skills. It does NOT check who is calling or screen the text (callers do that), so it is
-- closed to users: seeds and the service role call it directly, users call `create_event`.
-- Skills that don't exist yet are added to `skills` by name; names are matched ignoring case.
create function add_event(
  p_organizer uuid, p_event_type text, p_title text, p_description text,
  p_starts_at timestamptz, p_ends_at timestamptz, p_location text, p_is_online boolean,
  p_industry text, p_skill_names text[], p_capacity integer
)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_category smallint;
  v_thread uuid;
  v_event uuid;
  v_name text;
  v_skill uuid;
  v_title text := regexp_replace(coalesce(p_title, ''), '^\s+|\s+$', '', 'g');
begin
  select id into v_category from board_categories where slug = event_category_slug(p_event_type);
  if v_category is null then
    raise exception 'unknown event type' using errcode = '23514';
  end if;
  -- More than 8 skills is refused rather than silently cut.
  if coalesce(array_length(p_skill_names, 1), 0) > 8 then
    raise exception 'too many skills' using errcode = '23514';
  end if;

  insert into board_threads (category_id, title) values (v_category, v_title)
  returning id into v_thread;
  -- The opening post is the description, attributed (never an alias).
  perform add_board_post(v_thread, p_organizer, p_description, false, true);

  insert into events (thread_id, organizer_id, event_type, title, description, starts_at, ends_at,
                      location, is_online, industry, capacity)
  values (v_thread, p_organizer, p_event_type, v_title,
          regexp_replace(coalesce(p_description, ''), '^\s+|\s+$', '', 'g'),
          p_starts_at, p_ends_at,
          nullif(regexp_replace(coalesce(p_location, ''), '^\s+|\s+$', '', 'g'), ''),
          coalesce(p_is_online, false),
          nullif(regexp_replace(coalesce(p_industry, ''), '^\s+|\s+$', '', 'g'), ''),
          p_capacity)
  returning id into v_event;

  foreach v_name in array coalesce(p_skill_names, '{}'::text[]) loop
    v_name := regexp_replace(coalesce(v_name, ''), '^\s+|\s+$', '', 'g');
    -- Same shape as the resume importer's rule: 2-40 characters of letters, digits, space and a
    -- few symbols. NEVER % _ or \ (they are LIKE wildcards: skill names are searched with them).
    if v_name !~ '^[A-Za-z0-9][A-Za-z0-9 .+#/&()''-]{1,39}$' then
      raise exception 'bad skill name' using errcode = '23514';
    end if;
    select id into v_skill from skills where lower(name) = lower(v_name) limit 1;
    if v_skill is null then
      insert into skills (name) values (v_name) on conflict (name) do nothing;
      select id into v_skill from skills where name = v_name;
    end if;
    insert into event_skills (event_id, skill_id) values (v_event, v_skill) on conflict do nothing;
  end loop;

  return v_event;
end
$$;
revoke execute on function add_event(uuid, text, text, text, timestamptz, timestamptz, text, boolean, text, text[], integer)
  from public, anon, authenticated;

-- create_event: what the site's form calls. Errors (the Server Action maps them to messages):
--   42501  not signed in, or a staff-only category (not reachable for the five event types today)
--   NL001  banned / disabled account
--   23514  a rule broke: dates in the past or too far ahead, end before start, bad skill, a CHECK
-- Returns NULL (and records an attempt, like create_board_thread) when the language screen
-- blocks the text: a raised error would roll back the record of the attempt.
create function create_event(
  p_event_type text, p_title text, p_description text,
  p_starts_at timestamptz, p_ends_at timestamptz, p_location text, p_is_online boolean,
  p_industry text, p_skill_names text[], p_capacity integer
)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := board_check_writer(false);
  v_blocked text;
  v_text text := coalesce(p_title, '') || E'\n' || coalesce(p_description, '') || E'\n'
    || coalesce(p_location, '') || E'\n' || coalesce(p_industry, '');
begin
  if p_starts_at is null then
    raise exception 'a start time is required' using errcode = '23514';
  end if;
  -- Not in the past (an hour of slack for a clock a little behind) and within two years.
  if p_starts_at < now() - interval '1 hour' or p_starts_at > now() + interval '2 years' then
    raise exception 'start time out of range' using errcode = '23514';
  end if;
  if event_category_slug(p_event_type) is null then
    raise exception 'unknown event type' using errcode = '23514';
  end if;

  v_blocked := screen_text(v_text);
  if v_blocked is not null then
    perform record_blocked_attempt(v_uid, 'thread', v_blocked, v_text);
    return null;
  end if;

  return add_event(v_uid, p_event_type, p_title, p_description, p_starts_at, p_ends_at,
                   p_location, p_is_online, p_industry, p_skill_names, p_capacity);
end
$$;

-- Archive an event you organize. The event and its thread both go (the replies stay in the table).
create function archive_my_event(p_event_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_thread uuid;
begin
  update events set hidden_at = now(), hidden_reason = 'archived_by_author'
  where id = p_event_id and organizer_id = auth.uid() and hidden_at is null
  returning thread_id into v_thread;
  if not found then
    raise exception 'no such event of yours' using errcode = 'P0002';
  end if;
  update board_threads set hidden_at = now(), hidden_reason = 'archived_by_author'
  where id = v_thread and hidden_at is null;
end
$$;

-- ---------- 5. Reading ----------
-- The month view and the event box on a thread page. Every filter is optional (null = no filter):
--   p_from / p_to  start time window [from, to)
--   p_types        event types to keep
--   p_industry     case-insensitive "contains" match on the industry text (position(), not LIKE,
--                  so % and _ typed by a user are just characters)
--   p_skill        case-insensitive "contains" match on any of the event's skill names
--   p_thread_id    only the event of this thread
-- Returns nothing to a signed-out caller. At most 500 rows, soonest first. Never returns
-- anything about who subscribed; `i_am_subscribed` is the caller's own flag.
create function get_calendar_events(
  p_from timestamptz, p_to timestamptz, p_types text[], p_industry text, p_skill text, p_thread_id uuid
)
returns table (
  event_id uuid, thread_id uuid, event_type text, title text, description text,
  starts_at timestamptz, ends_at timestamptz, location text, is_online boolean, industry text,
  capacity integer, skills text[], organizer_id uuid, organizer_handle text,
  organizer_name text, organizer_type text, i_am_organizer boolean, i_am_subscribed boolean
)
language sql stable security definer set search_path = public as $$
  select e.id, e.thread_id, e.event_type, e.title, e.description, e.starts_at, e.ends_at,
    e.location, e.is_online, e.industry, e.capacity,
    coalesce((select array_agg(s.name order by s.name)
              from event_skills es join skills s on s.id = es.skill_id where es.event_id = e.id),
             '{}'::text[]),
    a.id, a.handle, a.display_name, a.account_type::text,
    (e.organizer_id = auth.uid()),
    exists (select 1 from event_reminder_subscriptions r
            where r.event_id = e.id and r.account_id = auth.uid())
  from events e
  join accounts a on a.id = e.organizer_id
  where auth.uid() is not null
    and event_visible(e)
    and (p_from is null or e.starts_at >= p_from)
    and (p_to is null or e.starts_at < p_to)
    and (p_types is null or e.event_type = any (p_types))
    and (p_thread_id is null or e.thread_id = p_thread_id)
    and (nullif(btrim(p_industry), '') is null
         or position(lower(btrim(p_industry)) in lower(coalesce(e.industry, ''))) > 0)
    and (nullif(btrim(p_skill), '') is null
         or exists (select 1 from event_skills es join skills s on s.id = es.skill_id
                    where es.event_id = e.id
                      and position(lower(btrim(p_skill)) in lower(s.name)) > 0))
  order by e.starts_at, e.id
  limit 500
$$;
revoke execute on function get_calendar_events(timestamptz, timestamptz, text[], text, text, uuid) from public, anon;
grant execute on function get_calendar_events(timestamptz, timestamptz, text[], text, text, uuid) to authenticated;

revoke execute on function create_event(text, text, text, timestamptz, timestamptz, text, boolean, text, text[], integer) from public, anon;
grant execute on function create_event(text, text, text, timestamptz, timestamptz, text, boolean, text, text[], integer) to authenticated;
revoke execute on function archive_my_event(uuid) from public, anon;
grant execute on function archive_my_event(uuid) to authenticated;

-- ---------- 6. Reminder subscriptions ----------
-- Idempotent: the form sends the state it WANTS. Subscribing needs a visible, not-yet-over event and
-- an account that may take part; unsubscribing is always allowed (even for banned accounts).
--   42501 not signed in   P0002 no such (visible) event   NL001 banned / disabled
create function set_event_reminder(p_event_id uuid, p_subscribe boolean)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_event events;
begin
  if v_uid is null or not exists (select 1 from accounts where id = v_uid) then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  if not coalesce(p_subscribe, false) then
    delete from event_reminder_subscriptions where event_id = p_event_id and account_id = v_uid;
    return;
  end if;
  perform assert_can_take_part(v_uid);
  select * into v_event from events where id = p_event_id;
  if not found or not event_visible(v_event)
     or coalesce(v_event.ends_at, v_event.starts_at) < now() then
    raise exception 'unknown event' using errcode = 'P0002';
  end if;
  insert into event_reminder_subscriptions (event_id, account_id)
  values (p_event_id, v_uid) on conflict do nothing;
end
$$;
revoke execute on function set_event_reminder(uuid, boolean) from public, anon;
grant execute on function set_event_reminder(uuid, boolean) to authenticated;

-- ---------- 7. Who to alert (service role only; NO email is sent here) ----------
-- People who opted in (`notify_skill_events`) and have at least one of the event's skills.
-- Not the organizer, not a disabled account. Returns account ids only. The future email job
-- (service role) calls this; no user can, so nobody can learn who opted in.
create function get_event_alert_recipients(p_event_id uuid)
returns table (account_id uuid, matching_skills integer)
language sql stable security definer set search_path = public as $$
  select ps.person_id, count(*)::int
  from event_skills es
  join person_skills ps on ps.skill_id = es.skill_id
  join people p on p.account_id = ps.person_id
  join events e on e.id = es.event_id
  where es.event_id = p_event_id
    and p.notify_skill_events
    and ps.person_id <> e.organizer_id
    and event_visible(e)
    and not exists (select 1 from account_disables d where d.account_id = ps.person_id and d.enabled_at is null)
  group by ps.person_id
  order by 2 desc, 1
$$;
revoke execute on function get_event_alert_recipients(uuid) from public, anon, authenticated;
grant execute on function get_event_alert_recipients(uuid) to service_role;
