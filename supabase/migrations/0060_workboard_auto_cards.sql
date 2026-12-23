-- Migration 0060: things you do elsewhere on the site add cards to "My board" (branch: feature/workboard).
--
-- WHAT THIS ADDS
--   * `workboard_cards.source_kind` + `source_id`: what an automatic card came from (an event, a collab,
--     a company you watch...). Both are empty on cards the owner made by hand. At most ONE card per
--     owner, kind and source (a unique index), so signing up, cancelling and signing up again never
--     makes a second card: the second time adds a note to the first one instead.
--   * `workboards.auto_add`: the owner's "Add things I do to my board" switch. ON by default.
--   * Triggers on the feeder tables that add a card (top of the owner's FIRST column, whatever it is
--     called now) or a note on that card:
--       kind            owner          added when                                 notes later
--       event_attend    attendee       signs up for an event                      cancelled, archived, removed
--       event_host      organizer      posts an event                             signups closed/reopened, archived, removed
--       collab          each member    starts a collab or accepts an invite       left / removed, closed / reopened, deleted
--       collab_meeting  each member    a meeting is added to the collab           changed, deleted
--       watch           watcher        watches a company                          stopped watching
--       application     candidate      starts a screening interview for a job     finished, withdrawn, listing removed
--       same_day_shift  worker         ACCEPTS a company's same-day bid           (none)
--       same_day_job    company        posts a same-day job                       a worker accepted / declined, closed
--       barter          both people    become a Barter match                      (none)
--       shortlist       company        the screening assistant flags a candidate  each new flag, with the count waiting
--     `source_id` is the event, project, meeting, company, job listing, same-day job, or (barter) the
--     other person's account id.
--   * `get_my_workboard_links()`: the page's "Open event" / "Open job" links, worked out when the board
--     is read, so they follow renamed handles and disappear when the thing is gone or hidden.
--   * `set_workboard_auto_add(on)`: the switch.
--
-- WHY TRIGGERS IN THE DATABASE (and not calls in each Server Action)
--   Most of these rows are written by `security definer` functions that anyone with the public API key
--   can call directly, and some by the server's admin client (screening, shortlist). A trigger runs
--   whichever way the row was written, in the SAME transaction, so a card can't be skipped by calling
--   the RPC directly, and can't be faked: nobody can write `source_kind` themselves (the tables still
--   have only a SELECT grant, and the 0059 card functions never set it).
--
-- THE FEEDER ACTION ALWAYS WINS
--   Adding a card must never break signing up for an event. Every trigger catches its own errors
--   (`exception when others`, which undoes only the board part) and lets the action go on. Nothing is
--   added when the owner has no board, has switched auto-add off, has 300 cards (the 0059 cap; no
--   error, the card is just not added), or the card already has 50 notes. A deleted account gets
--   nothing: its board is going too.
--
-- LOCK ORDER (no deadlocks)
--   Each card or note takes the owner's board lock (0059's `workboard_lock`). When one action touches
--   several boards (an archived event, a closed collab, a Barter match) the boards are visited in
--   owner-id order, so two such actions can never wait on each other in a circle. Feeder row locks
--   (e.g. the event row in sign_up_for_event) are always taken BEFORE any board lock.
--
-- PRIVACY (nothing new becomes visible)
--   * A card is only ever put on the board of the account that DID the thing (or, for a Barter match
--     and a collab meeting, the people it is about). Things other people do TO you (an invite, a bid)
--     add nothing, so nobody can write onto your board.
--   * A card copies only what its owner can already see: titles, times and places they were shown,
--     and counts. A company's shortlist decisions are never put on a candidate's card; a same-day
--     company's note says "a worker accepted", never who.
--   * The copied text already passed the language screen (`screen_text`) where it was written; the
--     words added here are fixed sentences. The board is still private (0059's RLS is unchanged).
--   * `source_id` sits behind the same "read own" RLS as the rest of the card. The links function
--     answers for auth.uid()'s own cards only and adds no path to anything the owner couldn't open.
--
-- DATES AND TIMES are written in the site's calendar time zone, America/New_York (src/lib/calendar.ts
-- CALENDAR_TIME_ZONE), e.g. "Tue, Dec 30, 6:00 PM ET". A due date is that zone's calendar day.

-- ---------- 1. Columns ----------
alter table workboards add column auto_add boolean not null default true;

alter table workboard_cards
  add column source_kind text check (source_kind in (
    'event_attend', 'event_host', 'collab', 'collab_meeting', 'watch',
    'application', 'same_day_shift', 'same_day_job', 'barter', 'shortlist'
  )),
  add column source_id uuid,
  -- Both or neither.
  add constraint workboard_cards_source_pair check ((source_kind is null) = (source_id is null));
create unique index workboard_cards_source on workboard_cards (owner_id, source_kind, source_id)
  where source_kind is not null;
-- "Every card from this event" (for notes to all attendees).
create index workboard_cards_by_source on workboard_cards (source_kind, source_id) where source_kind is not null;

-- ---------- 2. Text helpers (pure, internal) ----------
-- One line: control characters and runs of spaces become one space, trimmed, cut to p_max. Empty text
-- comes back as NULL, so `coalesce(workboard_line(x), 'Not given')` and `'Label: ' || workboard_line(x)`
-- (a whole line that concat_ws then leaves out) both work.
create function workboard_line(p_text text, p_max integer)
returns text language sql immutable set search_path = public as $$
  select nullif(btrim(left(btrim(regexp_replace(coalesce(p_text, ''), '[[:cntrl:][:space:]]+', ' ', 'g')), p_max)), '')
$$;

-- Several lines (already cleaned with workboard_line) joined by line breaks, cut to p_max.
create function workboard_text(p_text text, p_max integer)
returns text language sql immutable set search_path = public as $$
  select btrim(left(btrim(coalesce(p_text, ''), E' \n\t'), p_max), E' \n\t')
$$;

-- "Tue, Dec 30, 6:00 PM ET" in the site's time zone.
create function workboard_when(p_at timestamptz)
returns text language sql stable set search_path = public as $$
  select to_char(p_at at time zone 'America/New_York', 'Dy, Mon FMDD, FMHH12:MI AM') || ' ET'
$$;

-- A start and an optional end: "Tue, Dec 30, 6:00 PM ET to 8:00 PM ET".
create function workboard_span(p_start timestamptz, p_end timestamptz)
returns text language sql stable set search_path = public as $$
  select workboard_when(p_start) || coalesce(' to ' || case
    when (p_end at time zone 'America/New_York')::date = (p_start at time zone 'America/New_York')::date
      then to_char(p_end at time zone 'America/New_York', 'FMHH12:MI AM') || ' ET'
    else workboard_when(p_end) end, '')
$$;

-- The calendar day in the site's time zone, as a due date.
create function workboard_day(p_at timestamptz)
returns date language sql stable set search_path = public as $$
  select (p_at at time zone 'America/New_York')::date
$$;

-- "$25.00/hr"
create function workboard_rate(p_cents integer)
returns text language sql immutable set search_path = public as $$
  select '$' || to_char(p_cents / 100.0, 'FM999,990.00') || '/hr'
$$;

-- ---------- 3. Adding a card or a note (internal) ----------
-- Adds an automatic card at the TOP of the owner's first column. Returns what happened:
--   'added', 'exists' (that owner already has a card for this kind and source), 'off' (no board, or
--   auto-add switched off), 'full' (300 cards), 'skipped' (no column, empty title, deleted account)
--   or 'error' (something failed; the board part was undone and the feeder action goes on).
create function workboard_auto_card(
  p_owner uuid, p_kind text, p_source uuid, p_title text, p_description text, p_priority text, p_due date
)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_title text := workboard_line(p_title, 120);
  v_column uuid;
begin
  if p_owner is null or p_source is null or v_title is null
     or not exists (select 1 from accounts where id = p_owner) then
    return 'skipped';
  end if;
  perform workboard_lock(p_owner);
  if not exists (select 1 from workboards where owner_id = p_owner and auto_add) then
    return 'off';
  end if;
  if exists (select 1 from workboard_cards where owner_id = p_owner and source_kind = p_kind and source_id = p_source) then
    return 'exists';
  end if;
  select id into v_column from workboard_columns where owner_id = p_owner order by position, created_at, id limit 1;
  if v_column is null then
    return 'skipped';
  end if;
  if (select count(*) from workboard_cards where owner_id = p_owner) >= 300 then
    return 'full';
  end if;
  -- Make room at the top: the new card is the first thing the owner sees in that column.
  update workboard_cards set position = position + 1 where column_id = v_column;
  insert into workboard_cards (owner_id, column_id, title, description, priority, due_date, source_kind, source_id, position)
  values (
    p_owner, v_column, v_title, workboard_text(p_description, 2000), coalesce(p_priority, 'medium'),
    case when p_due between date '2000-01-01' and date '2100-12-31' then p_due end,
    p_kind, p_source, 0
  );
  return 'added';
exception when others then
  raise warning 'workboard auto card not added (%)', sqlstate;
  return 'error';
end
$$;

-- Adds a note to the owner's automatic card for this kind and source, if there is one (and auto-add is
-- on, and the card has fewer than 50 notes). Never raises.
create function workboard_auto_note(p_owner uuid, p_kind text, p_source uuid, p_body text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_card uuid;
  v_body text := workboard_text(p_body, 1000);
begin
  if p_owner is null or v_body = '' or not exists (select 1 from accounts where id = p_owner) then
    return;
  end if;
  perform workboard_lock(p_owner);
  if not exists (select 1 from workboards where owner_id = p_owner and auto_add) then
    return;
  end if;
  select id into v_card from workboard_cards where owner_id = p_owner and source_kind = p_kind and source_id = p_source;
  if v_card is null or (select count(*) from workboard_notes where card_id = v_card) >= 50 then
    return;
  end if;
  insert into workboard_notes (owner_id, card_id, body) values (p_owner, v_card, v_body);
exception when others then
  raise warning 'workboard auto note not added (%)', sqlstate;
end
$$;

-- The same note on EVERY card made from this source (all attendees of an event, all members of a
-- collab), visiting the boards in owner-id order (see LOCK ORDER).
create function workboard_auto_note_all(p_kind text, p_source uuid, p_body text)
returns void language plpgsql security definer set search_path = public as $$
declare
  r record;
begin
  for r in select owner_id from workboard_cards where source_kind = p_kind and source_id = p_source order by owner_id loop
    perform workboard_auto_note(r.owner_id, p_kind, p_source, p_body);
  end loop;
end
$$;

-- ---------- 4. Events (0032, 0033) ----------
-- The lines every event card starts with.
create function workboard_event_lines(p_event events)
returns text language sql stable set search_path = public as $$
  select concat_ws(E'\n',
    case p_event.event_type
      when 'workshop' then 'Workshop' when 'volunteering' then 'Volunteering'
      when 'office_hours' then 'Office hours' when 'collab' then 'Collab' when 'career' then 'Career'
    end,
    'When: ' || workboard_span(p_event.starts_at, p_event.ends_at),
    'Where: ' || case
      when p_event.is_online then 'Online' || coalesce(' (' || workboard_line(p_event.location, 200) || ')', '')
      else coalesce(workboard_line(p_event.location, 200), 'Not given') end
  )
$$;

create function workboard_on_event_signup()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_event events;
begin
  if tg_op = 'INSERT' then
    select * into v_event from events where id = new.event_id;
    if found and workboard_auto_card(
      new.account_id, 'event_attend', v_event.id, 'Attend: ' || v_event.title,
      workboard_event_lines(v_event), 'medium', workboard_day(v_event.starts_at)
    ) = 'exists' then
      perform workboard_auto_note(new.account_id, 'event_attend', v_event.id, 'You signed up again.');
    end if;
  else
    perform workboard_auto_note(old.account_id, 'event_attend', old.event_id,
      case when exists (select 1 from events where id = old.event_id)
        then 'You cancelled your sign-up.' else 'This event was deleted.' end);
  end if;
  return null;
exception when others then
  raise warning 'workboard event signup trigger skipped (%)', sqlstate;
  return null;
end
$$;
create trigger workboard_auto_event_signup after insert or delete on event_signups
  for each row execute function workboard_on_event_signup();

create function workboard_on_event()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform workboard_auto_card(
      new.organizer_id, 'event_host', new.id, 'Host: ' || new.title,
      concat_ws(E'\n', workboard_event_lines(new),
        case when new.capacity is null then 'No limit on sign-ups' else 'Capacity: ' || new.capacity end),
      'high', workboard_day(new.starts_at));
  elsif old.hidden_at is null and new.hidden_at is not null then
    -- Archived by the host, or removed by a moderator. The host hears it, and so does every attendee.
    perform workboard_auto_note(new.organizer_id, 'event_host', new.id,
      case when new.hidden_reason = 'archived_by_author' then 'You archived this event.'
        else 'A moderator removed this event.' end);
    perform workboard_auto_note_all('event_attend', new.id,
      case when new.hidden_reason = 'archived_by_author' then 'The host archived this event.'
        else 'A moderator removed this event.' end);
  end if;
  return null;
exception when others then
  raise warning 'workboard event trigger skipped (%)', sqlstate;
  return null;
end
$$;
create trigger workboard_auto_event after insert or update of hidden_at on events
  for each row execute function workboard_on_event();

create function workboard_on_signup_closure()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_event uuid := case when tg_op = 'INSERT' then new.event_id else old.event_id end;
begin
  perform workboard_auto_note((select organizer_id from events where id = v_event), 'event_host', v_event,
    case when tg_op = 'INSERT' then 'You closed sign-ups.' else 'You opened sign-ups again.' end);
  return null;
exception when others then
  raise warning 'workboard signup closure trigger skipped (%)', sqlstate;
  return null;
end
$$;
create trigger workboard_auto_signup_closure after insert or delete on event_signup_closures
  for each row execute function workboard_on_signup_closure();

-- ---------- 5. Collabs (0055, 0056) ----------
-- DEFERRED to the end of the transaction: create_collab adds the owner as a member BEFORE it stores the
-- wanted skills, and the card lists them.
create function workboard_on_collab_member_added()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_project collab_projects;
  v_skills text;
begin
  -- Gone again before the end of the transaction: nothing to add.
  if not exists (select 1 from collab_members where project_id = new.project_id and person_id = new.person_id) then
    return null;
  end if;
  select * into v_project from collab_projects where id = new.project_id;
  if not found then
    return null;
  end if;
  select string_agg(s.name, ', ' order by s.name) into v_skills
  from collab_skills cs join skills s on s.id = cs.skill_id where cs.project_id = new.project_id;
  if workboard_auto_card(
    new.person_id, 'collab', v_project.id, 'Collab: ' || v_project.title,
    concat_ws(E'\n',
      case when new.role = 'owner' then 'You started this collab.' else 'You joined this collab.' end,
      'Skills wanted: ' || workboard_line(v_skills, 500)),
    'medium', null
  ) = 'exists' then
    perform workboard_auto_note(new.person_id, 'collab', v_project.id, 'You joined this collab again.');
  end if;
  return null;
exception when others then
  raise warning 'workboard collab member trigger skipped (%)', sqlstate;
  return null;
end
$$;
create constraint trigger workboard_auto_collab_member_added after insert on collab_members
  deferrable initially deferred for each row execute function workboard_on_collab_member_added();

create function workboard_on_collab_member_removed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform workboard_auto_note(old.person_id, 'collab', old.project_id,
    case
      when not exists (select 1 from collab_projects where id = old.project_id) then 'This collab was deleted.'
      when old.person_id = auth.uid() then 'You left this collab.'
      else 'You were removed from this collab.'
    end);
  return null;
exception when others then
  raise warning 'workboard collab member trigger skipped (%)', sqlstate;
  return null;
end
$$;
create trigger workboard_auto_collab_member_removed after delete on collab_members
  for each row execute function workboard_on_collab_member_removed();

create function workboard_on_collab_status()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then
    perform workboard_auto_note_all('collab', new.id,
      case when new.status = 'closed' then 'This collab was closed.' else 'This collab was reopened.' end);
  end if;
  return null;
exception when others then
  raise warning 'workboard collab status trigger skipped (%)', sqlstate;
  return null;
end
$$;
create trigger workboard_auto_collab_status after update of status on collab_projects
  for each row execute function workboard_on_collab_status();

create function workboard_meeting_lines(p_meeting collab_events)
returns text language sql stable set search_path = public as $$
  select concat_ws(E'\n',
    'When: ' || workboard_span(p_meeting.starts_at, p_meeting.ends_at),
    'Where: ' || coalesce(workboard_line(p_meeting.location, 200), 'Not given'))
$$;

create function workboard_on_collab_meeting()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_project text;
  r record;
begin
  if tg_op = 'INSERT' then
    select title into v_project from collab_projects where id = new.project_id;
    -- Every member gets the meeting, in owner-id order (see LOCK ORDER).
    for r in select person_id from collab_members where project_id = new.project_id order by person_id loop
      perform workboard_auto_card(
        r.person_id, 'collab_meeting', new.id,
        -- The project's name goes last, so a long one is what gets cut, never the meeting's.
        new.title || ' (' || coalesce(v_project, 'collab') || ')',
        workboard_meeting_lines(new), 'medium', workboard_day(new.starts_at));
    end loop;
  elsif tg_op = 'UPDATE' then
    if (new.title, new.starts_at, new.ends_at, new.location) is distinct from (old.title, old.starts_at, old.ends_at, old.location) then
      perform workboard_auto_note_all('collab_meeting', new.id,
        'This meeting changed: ' || workboard_line(new.title, 80) || E'\n' || workboard_meeting_lines(new));
    end if;
  else
    perform workboard_auto_note_all('collab_meeting', old.id, 'This meeting was deleted.');
  end if;
  return null;
exception when others then
  raise warning 'workboard collab meeting trigger skipped (%)', sqlstate;
  return null;
end
$$;
create trigger workboard_auto_collab_meeting after insert or update or delete on collab_events
  for each row execute function workboard_on_collab_meeting();

-- ---------- 6. Watchlist (0031) ----------
create function workboard_on_watch()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_name text;
  v_jobs integer;
begin
  if tg_op = 'INSERT' then
    select name into v_name from companies where account_id = new.company_id;
    select count(*) into v_jobs from job_listings where company_id = new.company_id;
    if v_name is not null and workboard_auto_card(
      new.account_id, 'watch', new.company_id, 'Research ' || v_name,
      concat_ws(E'\n', 'Read its reviews', 'Check its score',
        'Look at its open jobs (' || v_jobs || ' listed now)'),
      'low', null
    ) = 'exists' then
      perform workboard_auto_note(new.account_id, 'watch', new.company_id, 'You started watching this company again.');
    end if;
  else
    perform workboard_auto_note(old.account_id, 'watch', old.company_id,
      case when exists (select 1 from companies where account_id = old.company_id)
        then 'You stopped watching this company.' else 'This company left NotLinkedIn.' end);
  end if;
  return null;
exception when others then
  raise warning 'workboard watch trigger skipped (%)', sqlstate;
  return null;
end
$$;
create trigger workboard_auto_watch after insert or delete on watchlist_entries
  for each row execute function workboard_on_watch();

-- ---------- 7. Screening interviews and the shortlist (0016) ----------
-- One card per JOB (source_id = the listing), so a second interview for the same job adds a note.
create function workboard_on_screening()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_job text;
  v_company text;
begin
  if tg_op = 'INSERT' then
    select j.title, c.name into v_job, v_company
    from job_listings j join companies c on c.account_id = j.company_id where j.id = new.job_id;
    if v_job is not null and workboard_auto_card(
      new.candidate_id, 'application', new.job_id,
      -- The job title goes first: if the line is too long, the company's name is what gets cut.
      'Applied: ' || v_job || ' at ' || v_company,
      'You started the screening interview on ' || to_char(now() at time zone 'America/New_York', 'Mon FMDD, YYYY') || '.',
      'high', null
    ) = 'exists' then
      perform workboard_auto_note(new.candidate_id, 'application', new.job_id, 'You started another screening interview.');
    end if;
  elsif tg_op = 'UPDATE' then
    if old.status <> 'completed' and new.status = 'completed' then
      perform workboard_auto_note(new.candidate_id, 'application', new.job_id, 'You finished the screening interview.');
    end if;
  else
    perform workboard_auto_note(old.candidate_id, 'application', old.job_id,
      case when exists (select 1 from job_listings where id = old.job_id)
        then 'You withdrew your screening interview.' else 'This job listing was removed.' end);
  end if;
  return null;
exception when others then
  raise warning 'workboard screening trigger skipped (%)', sqlstate;
  return null;
end
$$;
create trigger workboard_auto_screening after insert or update of status or delete on screening_sessions
  for each row execute function workboard_on_screening();

-- The COMPANY's card: one per job, and a note with the number still waiting each time a candidate is
-- flagged. Never names the candidate (the shortlist page does that).
create function workboard_on_shortlist_flag()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_job text;
  v_waiting integer;
begin
  select title into v_job from job_listings where id = new.job_id;
  if v_job is null then
    return null;
  end if;
  perform workboard_auto_card(
    new.company_id, 'shortlist', new.job_id, 'Review shortlist: ' || v_job,
    'The screening assistant flags candidates for this job. Open your shortlist to review them.',
    'high', null);
  select count(*) into v_waiting from shortlist_entries where job_id = new.job_id and status = 'flagged';
  perform workboard_auto_note(new.company_id, 'shortlist', new.job_id,
    'A new candidate was flagged. ' || v_waiting || case when v_waiting = 1 then ' is' else ' are' end || ' waiting.');
  return null;
exception when others then
  raise warning 'workboard shortlist trigger skipped (%)', sqlstate;
  return null;
end
$$;
create trigger workboard_auto_shortlist after insert on shortlist_entries
  for each row execute function workboard_on_shortlist_flag();

-- ---------- 8. Same-day jobs (0058) ----------
-- Companies post jobs and bid on workers; a worker accepts or declines. So the WORKER's card comes
-- from accepting (their action), and the company's from posting.
create function workboard_same_day_lines(p_job same_day_jobs, p_rate integer)
returns text language sql stable set search_path = public as $$
  select concat_ws(E'\n',
    'When: ' || workboard_span(p_job.starts_at, p_job.ends_at),
    'Pay: ' || workboard_rate(p_rate),
    'Where: ' || case when p_job.work_mode = 'remote' then 'Remote' else 'On-site near ZIP ' || coalesce(p_job.site_zip, '?') end)
$$;

create function workboard_on_same_day_job()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform workboard_auto_card(
      new.company_id, 'same_day_job', new.id,
      'Fill: ' || new.title || ' (' || new.slots || case when new.slots = 1 then ' slot)' else ' slots)' end,
      workboard_same_day_lines(new, new.rate_cents), 'high', workboard_day(new.starts_at));
  elsif old.status = 'open' and new.status = 'closed' then
    perform workboard_auto_note(new.company_id, 'same_day_job', new.id, 'You closed this job.');
  end if;
  return null;
exception when others then
  raise warning 'workboard same-day job trigger skipped (%)', sqlstate;
  return null;
end
$$;
create trigger workboard_auto_same_day_job after insert or update of status on same_day_jobs
  for each row execute function workboard_on_same_day_job();

create function workboard_on_same_day_answer()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_job same_day_jobs;
  v_company text;
  v_filled integer;
begin
  if old.status = 'pending' and new.status in ('accepted', 'declined') then
    select * into v_job from same_day_jobs where id = new.job_id;
    if not found then
      return null;
    end if;
    if new.status = 'accepted' then
      select name into v_company from companies where account_id = v_job.company_id;
      -- Lock order: the worker's and the company's boards, lowest id first.
      if new.worker_id < v_job.company_id then
        perform workboard_auto_card(new.worker_id, 'same_day_shift', v_job.id,
          'Shift: ' || v_job.title || ' at ' || coalesce(v_company, 'a company'),
          workboard_same_day_lines(v_job, new.rate_cents), 'high', workboard_day(v_job.starts_at));
      end if;
      select count(*) into v_filled from same_day_bids where job_id = v_job.id and status = 'accepted';
      perform workboard_auto_note(v_job.company_id, 'same_day_job', v_job.id,
        'A worker accepted. ' || v_filled || ' of ' || v_job.slots || case when v_job.slots = 1 then ' slot' else ' slots' end || ' filled.');
      if new.worker_id > v_job.company_id then
        perform workboard_auto_card(new.worker_id, 'same_day_shift', v_job.id,
          'Shift: ' || v_job.title || ' at ' || coalesce(v_company, 'a company'),
          workboard_same_day_lines(v_job, new.rate_cents), 'high', workboard_day(v_job.starts_at));
      end if;
    else
      perform workboard_auto_note(v_job.company_id, 'same_day_job', v_job.id, 'A worker declined a bid.');
    end if;
  end if;
  return null;
exception when others then
  raise warning 'workboard same-day answer trigger skipped (%)', sqlstate;
  return null;
end
$$;
create trigger workboard_auto_same_day_answer after update of status on same_day_bids
  for each row execute function workboard_on_same_day_answer();

-- ---------- 9. Barter matches (0051) ----------
-- Both people get a card naming the other and the skills each could teach (the same lists as
-- get_my_barter_matches). a_id < b_id always (0051), so this visits the boards in id order.
create function workboard_barter_lines(p_me uuid, p_other uuid)
returns text language sql stable set search_path = public as $$
  select concat_ws(E'\n',
    'They can teach you: ' || coalesce(workboard_line((
      select string_agg(s.name, ', ' order by s.name) from person_skills ps
      join skills s on s.id = ps.skill_id
      join barter_wants w on w.skill_id = ps.skill_id and w.person_id = p_me
      where ps.person_id = p_other), 500), 'nothing listed yet'),
    'You can teach them: ' || coalesce(workboard_line((
      select string_agg(s.name, ', ' order by s.name) from person_skills ps
      join skills s on s.id = ps.skill_id
      join barter_wants w on w.skill_id = ps.skill_id and w.person_id = p_other
      where ps.person_id = p_me), 500), 'nothing listed yet'))
$$;

create function workboard_on_barter_match()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform workboard_auto_card(new.a_id, 'barter', new.b_id,
    'Barter with ' || (select display_name from accounts where id = new.b_id),
    workboard_barter_lines(new.a_id, new.b_id), 'medium', null);
  perform workboard_auto_card(new.b_id, 'barter', new.a_id,
    'Barter with ' || (select display_name from accounts where id = new.a_id),
    workboard_barter_lines(new.b_id, new.a_id), 'medium', null);
  return null;
exception when others then
  raise warning 'workboard barter trigger skipped (%)', sqlstate;
  return null;
end
$$;
create trigger workboard_auto_barter after insert on barter_matches
  for each row execute function workboard_on_barter_match();

-- ---------- 10. The switch and the links (public) ----------
create function workboard_set_auto_add_as(p_owner uuid, p_on boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform workboard_lock(p_owner);
  update workboards set auto_add = coalesce(p_on, true) where owner_id = p_owner;
  return found;
end
$$;

create function set_workboard_auto_add(p_on boolean)
returns boolean language sql security definer set search_path = public as $$
  select workboard_set_auto_add_as(workboard_caller(), p_on)
$$;

-- Where each of MY automatic cards' "Open ..." link goes. Null when the thing is gone or hidden (the
-- page then shows no link). Only the caller's own cards (auth.uid()); a signed-out caller gets nothing.
-- The page re-checks every path against a short allowlist (src/lib/workboard.ts isSourcePath).
create function get_my_workboard_links()
returns table (card_id uuid, path text)
language sql stable security definer set search_path = public as $$
  select c.id,
    case c.source_kind
      when 'event_attend' then (select '/happy-hour/t/' || e.thread_id from events e where e.id = c.source_id and e.hidden_at is null)
      when 'event_host' then (select '/happy-hour/t/' || e.thread_id from events e where e.id = c.source_id and e.hidden_at is null)
      when 'collab' then (select '/happy-hour/collab/' || p.id from collab_projects p where p.id = c.source_id)
      when 'collab_meeting' then (select '/happy-hour/collab/' || m.project_id from collab_events m where m.id = c.source_id)
      when 'watch' then (select '/p/' || a.handle from accounts a where a.id = c.source_id)
      when 'application' then (select '/jobs/' || j.id from job_listings j where j.id = c.source_id)
      -- The worker's view of their shifts is /same-day; a job's own page is for the company that posted it.
      when 'same_day_shift' then '/same-day'
      when 'same_day_job' then (select '/same-day/' || j.id from same_day_jobs j where j.id = c.source_id)
      when 'barter' then '/happy-hour/barter'
      when 'shortlist' then '/shortlist'
    end
  from workboard_cards c
  where c.owner_id = auth.uid() and c.source_kind is not null
$$;

-- ---------- 11. Permissions ----------
-- Internal: nobody calls these through the API (trigger functions can't be called directly anyway,
-- but revoking says so and a drift test checks every function in this file).
revoke execute on function workboard_line(text, integer) from public, anon, authenticated;
revoke execute on function workboard_text(text, integer) from public, anon, authenticated;
revoke execute on function workboard_when(timestamptz) from public, anon, authenticated;
revoke execute on function workboard_span(timestamptz, timestamptz) from public, anon, authenticated;
revoke execute on function workboard_day(timestamptz) from public, anon, authenticated;
revoke execute on function workboard_rate(integer) from public, anon, authenticated;
revoke execute on function workboard_auto_card(uuid, text, uuid, text, text, text, date) from public, anon, authenticated;
revoke execute on function workboard_auto_note(uuid, text, uuid, text) from public, anon, authenticated;
revoke execute on function workboard_auto_note_all(text, uuid, text) from public, anon, authenticated;
revoke execute on function workboard_event_lines(events) from public, anon, authenticated;
revoke execute on function workboard_on_event_signup() from public, anon, authenticated;
revoke execute on function workboard_on_event() from public, anon, authenticated;
revoke execute on function workboard_on_signup_closure() from public, anon, authenticated;
revoke execute on function workboard_on_collab_member_added() from public, anon, authenticated;
revoke execute on function workboard_on_collab_member_removed() from public, anon, authenticated;
revoke execute on function workboard_on_collab_status() from public, anon, authenticated;
revoke execute on function workboard_meeting_lines(collab_events) from public, anon, authenticated;
revoke execute on function workboard_on_collab_meeting() from public, anon, authenticated;
revoke execute on function workboard_on_watch() from public, anon, authenticated;
revoke execute on function workboard_on_screening() from public, anon, authenticated;
revoke execute on function workboard_on_shortlist_flag() from public, anon, authenticated;
revoke execute on function workboard_same_day_lines(same_day_jobs, integer) from public, anon, authenticated;
revoke execute on function workboard_on_same_day_job() from public, anon, authenticated;
revoke execute on function workboard_on_same_day_answer() from public, anon, authenticated;
revoke execute on function workboard_barter_lines(uuid, uuid) from public, anon, authenticated;
revoke execute on function workboard_on_barter_match() from public, anon, authenticated;
revoke execute on function workboard_set_auto_add_as(uuid, boolean) from public, anon, authenticated;

-- Public: signed-in users only.
revoke execute on function set_workboard_auto_add(boolean) from public, anon;
grant execute on function set_workboard_auto_add(boolean) to authenticated;
revoke execute on function get_my_workboard_links() from public, anon;
grant execute on function get_my_workboard_links() to authenticated;
