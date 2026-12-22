-- Migration 0056: a calendar inside each collab project, with reminders (branch: feature/collab-scouting).
--
-- WHAT THIS ADDS
--   * `collab_events`: events of ONE collab project (a call, a work session, a deadline). Any member
--     adds them; only the person who added an event, or the project's owner, can change or delete it.
--   * `collab_reminder_sends`: which reminder emails went out (one per person per event), so the hourly
--     daily reminder run never emails anyone twice about the same event. Server-only.
--   * Email topic 'collab_reminders' in `email_preferences` (0035): opt-in, like every topic (no row =
--     no email). The run (src/lib/collab-reminders-run.ts) ALSO only mails the allowlist in
--     src/lib/job-digest.ts while the site is in its private test phase.
--   * RPCs: add / update / delete an event, read a project's events, read MY upcoming collab events
--     (the in-app reminder panel), and one service-role-only function for the reminder run.
--
-- PRIVACY APPROACH (the same as 0055)
--   * The tables have RLS on and NO grants. Users reach events only through `security definer`
--     functions that check `auth.uid()` INSIDE Postgres. Events are for MEMBERS ONLY: a project page
--     is readable by anyone signed in, but its calendar (times and places of meetups) is not.
--   * Member-visible text (title, place, details) goes through the language screen `screen_text`.
--   * A removed or departed member loses access at once (every check reads `collab_members` now).
--   * Events are logged inside the database as `collab.event_*`: the actor only, never the text.

-- ---------- 1. Tables ----------
create table collab_events (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references collab_projects (id) on delete cascade,
  -- Who added it and who changed it last. Kept when they leave (shown by name to members), cleared
  -- if their account is deleted.
  created_by uuid references people (account_id) on delete set null,
  updated_by uuid references people (account_id) on delete set null,
  -- Same limits as src/lib/collab-calendar.ts (a drift test reads this file).
  title text not null check (char_length(title) between 3 and 80 and title !~ '^\s*$'),
  starts_at timestamptz not null,
  ends_at timestamptz check (ends_at is null or (ends_at > starts_at and ends_at <= starts_at + interval '14 days')),
  location text check (location is null or char_length(location) between 1 and 200),
  details text check (details is null or char_length(details) between 1 and 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index collab_events_project_time on collab_events (project_id, starts_at);
create index collab_events_time on collab_events (starts_at);

create table collab_reminder_sends (
  event_id uuid not null references collab_events (id) on delete cascade,
  person_id uuid not null references people (account_id) on delete cascade,
  sent_at timestamptz not null default now(),
  primary key (event_id, person_id)
);

alter table collab_events enable row level security;
alter table collab_reminder_sends enable row level security;
revoke all on collab_events, collab_reminder_sends from anon, authenticated;
-- The reminder run writes its claims with the service role (it has no signed-in user).
grant select, insert, delete on collab_reminder_sends to service_role;

-- The new email topic (0035's CHECK, one more word). src/lib/unsubscribe.ts EMAIL_TOPICS must match.
alter table email_preferences drop constraint email_preferences_topic_check;
alter table email_preferences add constraint email_preferences_topic_check
  check (topic in ('daily_digest', 'event_reminders', 'signup_confirmations', 'collab_reminders'));

-- ---------- 2. Internal helper ----------
-- Checks one event's fields; raises 23514 with no detail when a rule is broken. The start may be at
-- most an hour in the past (a clock a little behind) and at most two years ahead, like 0032.
create function collab_event_check(p_title text, p_starts_at timestamptz, p_ends_at timestamptz, p_location text, p_details text)
returns void language plpgsql immutable set search_path = public as $$
begin
  if p_starts_at is null or char_length(coalesce(p_title, '')) not between 3 and 80
     or (p_ends_at is not null and (p_ends_at <= p_starts_at or p_ends_at > p_starts_at + interval '14 days'))
     or char_length(coalesce(p_location, '')) > 200 or char_length(coalesce(p_details, '')) > 1000 then
    raise exception 'event rule' using errcode = '23514';
  end if;
end
$$;
revoke execute on function collab_event_check(text, timestamptz, timestamptz, text, text) from public, anon, authenticated;

-- ---------- 3. Writing events ----------
-- add_collab_event: any member of the project (open or closed). Returns the new id, or NULL when the
-- language screen blocked the text (the attempt is recorded). Errors:
--   42501  not a person who may take part, or not a member
--   23514  a rule broke (length, times, start in the past or more than two years ahead)
--   54000  the project already has 100 upcoming events
create function add_collab_event(p_project_id uuid, p_title text, p_starts_at timestamptz, p_ends_at timestamptz,
                                 p_location text, p_details text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_title text := regexp_replace(coalesce(p_title, ''), '^\s+|\s+$', '', 'g');
  v_location text := nullif(regexp_replace(coalesce(p_location, ''), '^\s+|\s+$', '', 'g'), '');
  v_details text := nullif(regexp_replace(coalesce(p_details, ''), '^\s+|\s+$', '', 'g'), '');
  v_text text;
  v_blocked text;
  v_id uuid;
begin
  if not collab_caller_ok('add_collab_event') or not collab_is_member(p_project_id, auth.uid()) then
    raise exception 'members only' using errcode = '42501';
  end if;
  perform collab_event_check(v_title, p_starts_at, p_ends_at, v_location, v_details);
  if p_starts_at < now() - interval '1 hour' or p_starts_at > now() + interval '2 years' then
    raise exception 'start out of range' using errcode = '23514';
  end if;
  if (select count(*) from collab_events where project_id = p_project_id and starts_at >= now()) >= 100 then
    raise exception 'too many events' using errcode = '54000';
  end if;

  v_text := v_title || E'\n' || coalesce(v_location, '') || E'\n' || coalesce(v_details, '');
  v_blocked := screen_text(v_text);
  if v_blocked is not null then
    perform record_blocked_attempt(auth.uid(), 'collab', v_blocked, v_text);
    return null;
  end if;

  insert into collab_events (project_id, created_by, updated_by, title, starts_at, ends_at, location, details)
  values (p_project_id, auth.uid(), auth.uid(), v_title, p_starts_at, p_ends_at, v_location, v_details)
  returning id into v_id;
  perform collab_log('collab.event_added', 'info', 'add_collab_event', '{}'::jsonb);
  return v_id;
end
$$;

-- update_collab_event: the person who added it (while still a member) or the project's owner. Returns
-- true when saved, NULL when the screen blocked it, false when the caller may not change it (or there
-- is no such event: the same answer, so ids can't be probed). 23514 as above. An event already in
-- the past can be edited (fixing notes), but a NEW start may not be in the past. Moving the start
-- clears the reminder record, so a moved event is reminded about again.
create function update_collab_event(p_event_id uuid, p_title text, p_starts_at timestamptz, p_ends_at timestamptz,
                                    p_location text, p_details text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_title text := regexp_replace(coalesce(p_title, ''), '^\s+|\s+$', '', 'g');
  v_location text := nullif(regexp_replace(coalesce(p_location, ''), '^\s+|\s+$', '', 'g'), '');
  v_details text := nullif(regexp_replace(coalesce(p_details, ''), '^\s+|\s+$', '', 'g'), '');
  v_event collab_events;
  v_text text;
  v_blocked text;
begin
  if not collab_caller_ok('update_collab_event') then return false; end if;
  select e.* into v_event from collab_events e join collab_projects c on c.id = e.project_id
  where e.id = p_event_id
    and (c.owner_id = auth.uid() or (e.created_by = auth.uid() and collab_is_member(c.id, auth.uid())))
  for update of e;
  if not found then
    perform collab_log('access.denied', 'warn', 'update_collab_event', '{}'::jsonb);
    return false;
  end if;
  perform collab_event_check(v_title, p_starts_at, p_ends_at, v_location, v_details);
  if p_starts_at is distinct from v_event.starts_at
     and (p_starts_at < now() - interval '1 hour' or p_starts_at > now() + interval '2 years') then
    raise exception 'start out of range' using errcode = '23514';
  end if;

  v_text := v_title || E'\n' || coalesce(v_location, '') || E'\n' || coalesce(v_details, '');
  v_blocked := screen_text(v_text);
  if v_blocked is not null then
    perform record_blocked_attempt(auth.uid(), 'collab', v_blocked, v_text);
    return null;
  end if;

  update collab_events set title = v_title, starts_at = p_starts_at, ends_at = p_ends_at, location = v_location,
    details = v_details, updated_by = auth.uid(), updated_at = now()
  where id = p_event_id;
  if p_starts_at is distinct from v_event.starts_at then
    delete from collab_reminder_sends where event_id = p_event_id;
  end if;
  perform collab_log('collab.event_updated', 'info', 'update_collab_event', '{}'::jsonb);
  return true;
end
$$;

-- delete_collab_event: the same people as update. Deleting is permanent (the page asks first).
create function delete_collab_event(p_event_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return false; end if;
  delete from collab_events e using collab_projects c
  where e.id = p_event_id and c.id = e.project_id
    and (c.owner_id = auth.uid() or (e.created_by = auth.uid() and collab_is_member(c.id, auth.uid())));
  if not found then
    perform collab_log('access.denied', 'warn', 'delete_collab_event', '{}'::jsonb);
    return false;
  end if;
  perform collab_log('collab.event_deleted', 'info', 'delete_collab_event', '{}'::jsonb);
  return true;
end
$$;

-- ---------- 4. Reading events ----------
-- A project's events between two moments (end exclusive), soonest first, at most 300 rows and a window
-- of at most 100 days. MEMBERS ONLY: anyone else gets no rows. `can_edit` is the update/delete rule
-- above, so the page shows Edit / Delete only where they would work.
create function get_collab_events(p_project_id uuid, p_from timestamptz, p_to timestamptz)
returns table (id uuid, title text, starts_at timestamptz, ends_at timestamptz, location text, details text,
               created_by_name text, updated_by_name text, updated_at timestamptz, can_edit boolean)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_owner boolean;
begin
  if auth.uid() is null or not collab_is_member(p_project_id, auth.uid()) then return; end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to > p_from + interval '100 days' then return; end if;
  v_owner := exists (select 1 from collab_projects where id = p_project_id and owner_id = auth.uid());
  return query
  select e.id, e.title, e.starts_at, e.ends_at, e.location, e.details, ca.display_name, ua.display_name, e.updated_at,
         v_owner or e.created_by = auth.uid()
  from collab_events e
  left join accounts ca on ca.id = e.created_by
  left join accounts ua on ua.id = e.updated_by
  where e.project_id = p_project_id and e.starts_at >= p_from and e.starts_at < p_to
  order by e.starts_at, e.id
  limit 300;
end
$$;

-- One event, for its edit page: only for someone who may edit it (else no row).
create function get_collab_event_for_edit(p_event_id uuid)
returns table (id uuid, project_id uuid, title text, starts_at timestamptz, ends_at timestamptz, location text, details text)
language sql stable security definer set search_path = public as $$
  select e.id, e.project_id, e.title, e.starts_at, e.ends_at, e.location, e.details
  from collab_events e join collab_projects c on c.id = e.project_id
  where e.id = p_event_id and auth.uid() is not null
    and (c.owner_id = auth.uid() or (e.created_by = auth.uid() and collab_is_member(c.id, auth.uid())))
$$;

-- MY upcoming collab events (the in-app reminders): events in OPEN projects I'm a member of, starting
-- from an hour ago up to p_days ahead (clamped to 1-31), soonest first, at most 20.
create function get_my_upcoming_collab_events(p_days int default 7)
returns table (event_id uuid, project_id uuid, project_title text, title text, starts_at timestamptz,
               ends_at timestamptz, location text)
language sql stable security definer set search_path = public as $$
  select e.id, c.id, c.title, e.title, e.starts_at, e.ends_at, e.location
  from collab_members m
  join collab_projects c on c.id = m.project_id and c.status = 'open'
  join collab_events e on e.project_id = c.id
  where m.person_id = auth.uid()
    and e.starts_at >= now() - interval '1 hour'
    and e.starts_at < now() + make_interval(days => least(greatest(coalesce(p_days, 7), 1), 31))
  order by e.starts_at, e.id
  limit 20
$$;

-- ---------- 5. The reminder run (service role only) ----------
-- The events one person should get an email about now: in an OPEN project they are a member of,
-- starting between p_from and p_to, and not reminded about yet. Called by the scheduled run with the
-- service role, never by users (no grant to authenticated).
create function collab_reminders_due(p_person uuid, p_from timestamptz, p_to timestamptz)
returns table (event_id uuid, project_id uuid, project_title text, title text, starts_at timestamptz,
               ends_at timestamptz, location text)
language sql stable security definer set search_path = public as $$
  select e.id, c.id, c.title, e.title, e.starts_at, e.ends_at, e.location
  from collab_members m
  join collab_projects c on c.id = m.project_id and c.status = 'open'
  join collab_events e on e.project_id = c.id
  where m.person_id = p_person
    and e.starts_at >= p_from and e.starts_at < p_to
    and not exists (select 1 from collab_reminder_sends s where s.event_id = e.id and s.person_id = p_person)
  order by e.starts_at, e.id
  limit 20
$$;
revoke execute on function collab_reminders_due(uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function collab_reminders_due(uuid, timestamptz, timestamptz) to service_role;

-- ---------- 6. Permissions ----------
revoke execute on function add_collab_event(uuid, text, timestamptz, timestamptz, text, text) from public, anon;
revoke execute on function update_collab_event(uuid, text, timestamptz, timestamptz, text, text) from public, anon;
revoke execute on function delete_collab_event(uuid) from public, anon;
revoke execute on function get_collab_events(uuid, timestamptz, timestamptz) from public, anon;
revoke execute on function get_collab_event_for_edit(uuid) from public, anon;
revoke execute on function get_my_upcoming_collab_events(int) from public, anon;
grant execute on function add_collab_event(uuid, text, timestamptz, timestamptz, text, text) to authenticated;
grant execute on function update_collab_event(uuid, text, timestamptz, timestamptz, text, text) to authenticated;
grant execute on function delete_collab_event(uuid) to authenticated;
grant execute on function get_collab_events(uuid, timestamptz, timestamptz) to authenticated;
grant execute on function get_collab_event_for_edit(uuid) to authenticated;
grant execute on function get_my_upcoming_collab_events(int) to authenticated;
