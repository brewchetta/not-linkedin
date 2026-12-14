-- 0033: one-click signup for Happy Hour events (workshops, volunteering, office hours, collabs).
--
-- Builds on migration 0032 (the community calendar), which owns the `events` table: every event has
-- an organizer (`events.organizer_id`), an optional `capacity` (NULL = unlimited) and is hidden by
-- setting `hidden_at` (archived, never deleted). This migration adds only the SIGN-UP side.
--
-- PRIVACY DECISION (documented in CLAUDE.md, "Event signups"):
--   * WHO signed up is visible to exactly three kinds of people: the person themself, the event's
--     organizer, and site admins (staff in `site_admins`). Nobody else, not even other attendees.
--     (A volunteer list or a workshop roster tells a lot about a person; only the organizer needs it.)
--   * HOW MANY signed up is visible to every signed-in user (needed for "5 spots left"). A count
--     does not point at a person.
--
-- Same approach as the board, reviews and the watchlist: both tables have RLS on and NO grants for
-- users, so nothing can be read or written directly. Everything goes through `security definer`
-- functions that check who is asking INSIDE Postgres, so a direct API call is no loophole.
--
-- Error codes the functions raise (the app turns them into friendly messages):
--   42501 not allowed (not signed in, own event, not an organizer, event type without signup)
--   P0002 the event doesn't exist or is hidden
--   NL001 banned/disabled account (from assert_can_take_part, migration 0022/0028)
--   NL002 signups are closed by the organizer
--   NL003 the event is full
--   NL004 the event is over
--   NL005 this account already has the maximum number of upcoming signups

-- ---------- Tables ----------

-- One row = one person signed up for one event. The primary key makes "sign up twice" impossible.
-- Rows vanish with the event or the account (cascade): a signup means nothing without both.
create table event_signups (
  event_id uuid not null references events (id) on delete cascade,
  account_id uuid not null references accounts (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (event_id, account_id)
);

-- "Which events did I sign up for?" and the per-person cap both look up by account.
create index event_signups_by_account on event_signups (account_id);

-- The organizer's "stop taking signups" switch. A row = closed; no row = open. Kept in its own
-- table (not a column on `events`) because `events` belongs to the calendar migration.
create table event_signup_closures (
  event_id uuid primary key references events (id) on delete cascade,
  closed_at timestamptz not null default now(),
  -- Who closed it (the organizer or an admin). If that account is deleted the closure stays.
  closed_by uuid references accounts (id) on delete set null
);

alter table event_signups enable row level security;
alter table event_signup_closures enable row level security;
revoke all on event_signups from anon, authenticated;
revoke all on event_signup_closures from anon, authenticated;

-- ---------- Shared rules ----------

-- Event types that take signups. 'career' (job postings) does not: you apply there, you don't "join".
-- The app mirrors this list in src/lib/signups.ts (a drift test compares them).
create function event_type_takes_signups(p_type text)
returns boolean
language sql immutable set search_path = public as $$
  select p_type in ('workshop', 'volunteering', 'office_hours', 'collab')
$$;
revoke execute on function event_type_takes_signups(text) from public, anon, authenticated;

-- ---------- Sign up (the one click) ----------
-- Returns true when the person was newly signed up, false when they already were (so a double
-- click or a replayed request is harmless and not an error).
create function signup_for_event(p_event_id uuid)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_event events%rowtype;
begin
  if v_uid is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  -- Banned or disabled accounts can't sign up (raises NL001).
  perform assert_can_take_part(v_uid);

  -- `for update` LOCKS the event row until this transaction ends. Two people clicking the last
  -- seat at the same moment are made to queue up: the second one waits, then counts again and
  -- sees the event is full. Without the lock both could count "9 of 10" and both get in.
  select * into v_event from events where id = p_event_id for update;
  if not found or v_event.hidden_at is not null then
    raise exception 'event not found' using errcode = 'P0002';
  end if;
  if not event_type_takes_signups(v_event.event_type) then
    raise exception 'this event does not take signups' using errcode = '42501';
  end if;
  -- Organizers are in by definition; signing up to your own event would only skew the count.
  if v_event.organizer_id = v_uid then
    raise exception 'organizers cannot sign up to their own event' using errcode = '42501';
  end if;

  -- Already in? Done, nothing else to check (a person who got a seat keeps it even if the
  -- organizer closes signups or the event is over).
  if exists (select 1 from event_signups where event_id = p_event_id and account_id = v_uid) then
    return false;
  end if;

  -- The event is over once its end (or, with no end time, its start) has passed.
  if coalesce(v_event.ends_at, v_event.starts_at) < now() then
    raise exception 'event is over' using errcode = 'NL004';
  end if;
  if exists (select 1 from event_signup_closures where event_id = p_event_id) then
    raise exception 'signups are closed' using errcode = 'NL002';
  end if;
  if v_event.capacity is not null
     and (select count(*) from event_signups where event_id = p_event_id) >= v_event.capacity then
    raise exception 'event is full' using errcode = 'NL003';
  end if;

  -- At most 50 upcoming signups per account, so one script can't grab seats everywhere.
  if (
    select count(*) from event_signups s join events e on e.id = s.event_id
    where s.account_id = v_uid and coalesce(e.ends_at, e.starts_at) >= now()
  ) >= 50 then
    raise exception 'too many upcoming signups' using errcode = 'NL005';
  end if;

  insert into event_signups (event_id, account_id) values (p_event_id, v_uid);
  return true;
end
$$;
revoke execute on function signup_for_event(uuid) from public, anon;
grant execute on function signup_for_event(uuid) to authenticated;

-- ---------- Cancel ----------
-- Returns true when a signup was removed. Always allowed (even when banned, closed or over):
-- leaving is never the problem. It only touches the CALLER's own row, so there's nothing to check.
create function cancel_my_signup(p_event_id uuid)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_removed integer;
begin
  if v_uid is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  delete from event_signups where event_id = p_event_id and account_id = v_uid;
  get diagnostics v_removed = row_count;
  return v_removed > 0;
end
$$;
revoke execute on function cancel_my_signup(uuid) from public, anon;
grant execute on function cancel_my_signup(uuid) to authenticated;

-- ---------- Counts and "am I in?" (what every signed-in person may see) ----------
-- For up to 50 events at once (a calendar page). Only visible events are answered. `signed_up` and
-- `is_organizer` are about the CALLER only; `signup_count` is a plain number.
create function get_event_signup_info(p_event_ids uuid[])
returns table (
  event_id uuid,
  signup_count integer,
  capacity integer,
  closed boolean,
  signed_up boolean,
  is_organizer boolean
)
language sql security definer stable set search_path = public as $$
  select e.id,
         (select count(*)::integer from event_signups s where s.event_id = e.id),
         e.capacity,
         exists (select 1 from event_signup_closures c where c.event_id = e.id),
         exists (select 1 from event_signups s where s.event_id = e.id and s.account_id = auth.uid()),
         e.organizer_id = auth.uid()
  from events e
  where auth.uid() is not null
    and e.hidden_at is null
    and e.id = any (p_event_ids[1:50])
$$;
revoke execute on function get_event_signup_info(uuid[]) from public, anon;
grant execute on function get_event_signup_info(uuid[]) to authenticated;

-- ---------- The roster (organizer and admins ONLY) ----------
-- Zero rows for anyone else, so a stranger learns nothing, not even that the event exists. The
-- organizer may read it even after the event is archived (hidden_at set).
create function get_event_signups(p_event_id uuid)
returns table (
  handle text,
  display_name text,
  avatar_url text,
  account_type text,
  signed_up_at timestamptz
)
language sql security definer stable set search_path = public as $$
  select a.handle, a.display_name, a.avatar_url, a.account_type, s.created_at
  from event_signups s
  join events e on e.id = s.event_id
  join accounts a on a.id = s.account_id
  where s.event_id = p_event_id
    and auth.uid() is not null
    and (e.organizer_id = auth.uid() or exists (select 1 from site_admins sa where sa.account_id = auth.uid()))
  order by s.created_at, a.handle
  limit 1000
$$;
revoke execute on function get_event_signups(uuid) from public, anon;
grant execute on function get_event_signups(uuid) to authenticated;

-- ---------- Open / close signups (organizer and admins) ----------
-- Closing does not remove anyone; it only stops NEW signups. Reopening deletes the closure row.
create function set_event_signups_closed(p_event_id uuid, p_closed boolean)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_organizer uuid;
begin
  if v_uid is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  perform assert_can_take_part(v_uid);
  select organizer_id into v_organizer from events where id = p_event_id;
  if not found then
    raise exception 'event not found' using errcode = 'P0002';
  end if;
  if v_organizer <> v_uid and not exists (select 1 from site_admins where account_id = v_uid) then
    raise exception 'only the organizer can do that' using errcode = '42501';
  end if;
  if p_closed then
    insert into event_signup_closures (event_id, closed_by) values (p_event_id, v_uid)
    on conflict (event_id) do nothing;
  else
    delete from event_signup_closures where event_id = p_event_id;
  end if;
end
$$;
revoke execute on function set_event_signups_closed(uuid, boolean) from public, anon;
grant execute on function set_event_signups_closed(uuid, boolean) to authenticated;

-- ---------- "My signups" ----------
-- The caller's own upcoming signups with the event's basics. Hidden (archived) events are left out.
create function get_my_signups()
returns table (
  event_id uuid,
  event_type text,
  title text,
  starts_at timestamptz,
  ends_at timestamptz,
  location text,
  is_online boolean,
  signed_up_at timestamptz
)
language sql security definer stable set search_path = public as $$
  select e.id, e.event_type, e.title, e.starts_at, e.ends_at, e.location, e.is_online, s.created_at
  from event_signups s
  join events e on e.id = s.event_id
  where s.account_id = auth.uid()
    and e.hidden_at is null
    and coalesce(e.ends_at, e.starts_at) >= now()
  order by e.starts_at, e.id
  limit 100
$$;
revoke execute on function get_my_signups() from public, anon;
grant execute on function get_my_signups() to authenticated;
