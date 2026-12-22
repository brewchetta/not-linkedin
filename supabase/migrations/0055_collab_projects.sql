-- Migration 0055: Collab projects in Happy Hour, with skill scouting and invites (branch: feature/collab-scouting).
--
-- WHAT THIS ADDS
--   * `collab_projects`: a project a person starts in the Collabs category. It has a title, a DETAILED
--     description (the same small markdown subset as job postings, see src/lib/rich-text.ts), the
--     skills it is looking for, and its own Collabs board thread for discussion.
--   * `collab_members`: who is in the project (the person who started it is the owner).
--   * `collab_skills`: the skills the project wants (at most 8, like calendar events in 0032).
--   * `collab_invites`: a member's invitation to a person they found. The invitee accepts or
--     declines in their inbox (/happy-hour/collab/mine). No email is sent.
--   * `people.collab_invites_off`: a person can say "don't send me collab invites". That also
--     keeps them out of scouting results. Off by default (the owner chose "anyone with the skill
--     can be found"), private like the other people flags: no column grant.
--   * RPCs to create, edit, close, scout, invite, answer, withdraw, leave and remove.
--
-- PRIVACY APPROACH (the same as 0032 / 0051)
--   * Every new table has RLS on and NO grants. Users reach the data only through `security
--     definer` functions that check `auth.uid()` INSIDE Postgres, because anyone with the public
--     API key can call a function directly, bypassing our pages and Server Actions.
--   * Only PEOPLE take part (create, join, scout, invite). A company is refused in the database.
--     Anyone signed in may READ a project page, like the board itself.
--   * Collab projects are NOT anonymous: like Barter, members are listed by name, and the thread's
--     opening post is written under the owner's real name. Nothing here reads or returns a board
--     alias, so a project can't be joined to an alias. The thread page warns that a reply under an
--     alias in a small project's thread is easy to guess (src/app/happy-hour/t/[id]/page.tsx).
--   * Scouting returns only what a profile already shows to every member (handle, name, avatar,
--     headline, skills: see the 0001 RLS policies on skills and person_skills), and only the
--     skills that matched. No ids, no counts of other projects, nothing about job seeking.
--   * An invite is seen by the invitee, by whoever sent it, and by the owner. Other members only
--     see that a person "was invited" (pending, or declined in the last 30 days, without saying
--     which), so a decline isn't broadcast to the whole team.
--   * Asking to invite a person who doesn't exist, isn't a person, is disabled or has invites off
--     all answer the same 'unknown', so the invite form can't be used to learn who opted out.
--   * Member-visible text (title, description, invite note, NEW skill names) goes through the
--     language screen `screen_text` (0029). A blocked attempt is recorded (kind 'collab') and
--     nothing is saved.
--   * Events are logged inside the database as `collab.*`: the actor and at most a count or a
--     fixed word. NEVER a title, description, note, skill name or who was invited.

-- ---------- 1. The private flag and the tables ----------
alter table people add column collab_invites_off boolean not null default false;
-- No column grant on purpose (see 0001: people is readable column by column).

create table collab_projects (
  id uuid primary key default gen_random_uuid(),
  -- The person who started it. If their account is deleted, the project goes with it (the
  -- thread stays on the board, like any thread whose author left).
  owner_id uuid not null references people (account_id) on delete cascade,
  -- Same limits as src/lib/collab.ts (a drift test reads this file).
  title text not null check (char_length(title) between 3 and 120 and title !~ '^\s*$'),
  description text not null check (char_length(description) between 50 and 5000),
  status text not null default 'open' check (status in ('open', 'closed')),
  -- The project's own discussion thread in the Collabs category.
  thread_id uuid not null unique references board_threads (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index collab_projects_open on collab_projects (status, created_at desc);
create index collab_projects_owner on collab_projects (owner_id);

create table collab_members (
  project_id uuid not null references collab_projects (id) on delete cascade,
  person_id uuid not null references people (account_id) on delete cascade,
  role text not null check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  primary key (project_id, person_id)
);
create index collab_members_person on collab_members (person_id);
-- Exactly one owner row per project.
create unique index collab_members_one_owner on collab_members (project_id) where role = 'owner';

create table collab_skills (
  project_id uuid not null references collab_projects (id) on delete cascade,
  skill_id uuid not null references skills (id) on delete cascade,
  primary key (project_id, skill_id)
);

create table collab_invites (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references collab_projects (id) on delete cascade,
  invitee_id uuid not null references people (account_id) on delete cascade,
  -- Who sent it. If the sender's account is deleted the invite stays (the project still wants them).
  inviter_id uuid references people (account_id) on delete set null,
  note text check (note is null or char_length(note) between 1 and 300),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'withdrawn')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  check ((status = 'pending') = (responded_at is null))
);
-- One PENDING invite per person per project; answered invites are history.
create unique index collab_invites_one_pending on collab_invites (project_id, invitee_id) where status = 'pending';
create index collab_invites_invitee on collab_invites (invitee_id, status);

alter table collab_projects enable row level security;
alter table collab_members enable row level security;
alter table collab_skills enable row level security;
alter table collab_invites enable row level security;
revoke all on collab_projects, collab_members, collab_skills, collab_invites from anon, authenticated;

-- A refused collab text is recorded like a refused board post (0029), as kind 'collab'.
alter table board_blocked_attempts drop constraint board_blocked_attempts_kind_check;
alter table board_blocked_attempts add constraint board_blocked_attempts_kind_check
  check (kind in ('thread', 'post', 'story_post', 'chat', 'collab'));

-- ---------- 2. Internal helpers (nobody can call these through the API) ----------
create function collab_log(p_type text, p_severity text, p_subject text, p_details jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  env text := coalesce(nullif(current_setting('app.security_log_environment', true), ''), 'development');
begin
  insert into security_events (environment, event_type, severity, actor_id, subject, details)
  values (env, p_type, p_severity, auth.uid(), p_subject, coalesce(p_details, '{}'::jsonb));
end
$$;
revoke execute on function collab_log(text, text, text, jsonb) from public, anon, authenticated;

-- May the caller take part? A signed-in PERSON whose account isn't disabled and who isn't banned
-- from the board (the same ban list as assert_can_take_part, 0028). Logs `access.denied` with the
-- function's name if not.
create function collab_caller_ok(p_fn text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and exists (
    select 1 from people p
    where p.account_id = auth.uid()
      and not exists (select 1 from account_disables d where d.account_id = p.account_id and d.enabled_at is null)
      and not exists (select 1 from news_comment_bans b
                      where b.account_id = p.account_id and (b.expires_at is null or b.expires_at > now()))
  ) then
    return true;
  end if;
  perform collab_log('access.denied', 'warn', p_fn, '{}'::jsonb);
  return false;
end
$$;
revoke execute on function collab_caller_ok(text) from public, anon, authenticated;

-- Is this person in this project?
create function collab_is_member(p_project uuid, p_person uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from collab_members where project_id = p_project and person_id = p_person)
$$;
revoke execute on function collab_is_member(uuid, uuid) from public, anon, authenticated;

-- Tidies a list of typed skill names: trims, drops blanks, keeps the first spelling of repeats
-- (ignoring case). Raises 23514 for more than 8 or a name that breaks the rule. The rule is
-- add_event's from 0032 (2-40 characters; never % _ or \, which are wildcards where skill names
-- are searched); src/lib/calendar.ts `parseSkillList` is the same rule in TypeScript.
create function collab_clean_skills(p_names text[])
returns text[] language plpgsql immutable set search_path = public as $$
declare
  v_name text;
  v_out text[] := '{}';
begin
  foreach v_name in array coalesce(p_names, '{}'::text[]) loop
    v_name := regexp_replace(coalesce(v_name, ''), '^\s+|\s+$', '', 'g');
    continue when v_name = '';
    if v_name !~ '^[A-Za-z0-9][A-Za-z0-9 .+#/&()''-]{1,39}$' then
      raise exception 'bad skill name' using errcode = '23514';
    end if;
    continue when lower(v_name) = any (select lower(x) from unnest(v_out) as x);
    v_out := v_out || v_name;
  end loop;
  if cardinality(v_out) > 8 then
    raise exception 'too many skills' using errcode = '23514';
  end if;
  return v_out;
end
$$;
revoke execute on function collab_clean_skills(text[]) from public, anon, authenticated;

-- The names in this list that are NOT already skills: those are new member-visible text and must be
-- screened before they are inserted.
create function collab_new_skill_text(p_names text[])
returns text language sql stable security definer set search_path = public as $$
  select coalesce(string_agg(x, E'\n'), '')
  from unnest(coalesce(p_names, '{}'::text[])) as x
  where not exists (select 1 from skills s where lower(s.name) = lower(x))
$$;
revoke execute on function collab_new_skill_text(text[]) from public, anon, authenticated;

-- Replaces the project's wanted skills with this (already cleaned and screened) list. An existing
-- skill is reused, whatever its case; a new one is added to `skills`.
create function collab_store_skills(p_project uuid, p_names text[])
returns void language plpgsql security definer set search_path = public as $$
declare
  v_name text;
  v_skill uuid;
begin
  delete from collab_skills where project_id = p_project;
  foreach v_name in array coalesce(p_names, '{}'::text[]) loop
    select id into v_skill from skills where lower(name) = lower(v_name) limit 1;
    if v_skill is null then
      insert into skills (name) values (v_name) on conflict (name) do nothing;
      select id into v_skill from skills where name = v_name;
    end if;
    insert into collab_skills (project_id, skill_id) values (p_project, v_skill) on conflict do nothing;
  end loop;
end
$$;
revoke execute on function collab_store_skills(uuid, text[]) from public, anon, authenticated;

-- The fixed opening post of a project's thread. It is written by the database (not typed), so the
-- only member text in it is the title, which has already been screened.
-- `set search_path` even though it reads no table: Supabase's security advisor flags any function
-- without a pinned search path (lint function_search_path_mutable), and pinning it costs nothing.
create function collab_thread_body(p_title text)
returns text language sql immutable set search_path = public as $$
  select 'This is the discussion thread for the collab project "' || p_title || '". '
      || 'The project page has its full description, its members and the skills it is looking for.'
$$;
revoke execute on function collab_thread_body(text) from public, anon, authenticated;

-- ---------- 3. Creating and editing a project ----------
-- create_collab: what the "Start a collab project" form calls. Returns the new project's id, or
-- NULL when the language screen blocked the text (the attempt is recorded; a raised error would
-- roll that record back). Errors (the Server Action maps them to fixed codes):
--   42501  not signed in, or not a person (companies can't start collab projects)
--   NL001  banned / disabled account (from board_check_writer)
--   23514  a length rule, a bad skill name or more than 8 skills
create function create_collab(p_title text, p_description text, p_skill_names text[])
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := board_check_writer(false);
  v_title text := regexp_replace(coalesce(p_title, ''), '^\s+|\s+$', '', 'g');
  v_description text := regexp_replace(coalesce(p_description, ''), '^\s+|\s+$', '', 'g');
  v_skills text[];
  v_text text;
  v_blocked text;
  v_category smallint;
  v_thread uuid;
  v_project uuid;
begin
  if not collab_caller_ok('create_collab') then
    raise exception 'only people can start collab projects' using errcode = '42501';
  end if;
  v_skills := collab_clean_skills(p_skill_names);
  -- Checked here too (the table CHECKs would also refuse), so nothing is screened or recorded for
  -- text that could never be saved.
  if char_length(v_title) not between 3 and 120 or char_length(v_description) not between 50 and 5000 then
    raise exception 'length rule' using errcode = '23514';
  end if;

  v_text := v_title || E'\n' || v_description || E'\n' || collab_new_skill_text(v_skills);
  v_blocked := screen_text(v_text);
  if v_blocked is not null then
    perform record_blocked_attempt(v_uid, 'collab', v_blocked, v_text);
    return null;
  end if;

  select id into v_category from board_categories where slug = 'collabs';
  if v_category is null then
    raise exception 'no collabs category' using errcode = 'P0002';
  end if;
  insert into board_threads (category_id, title) values (v_category, v_title) returning id into v_thread;
  -- Attributed, never an alias: members are named on the project page anyway.
  perform add_board_post(v_thread, v_uid, collab_thread_body(v_title), false, true);

  insert into collab_projects (owner_id, title, description, thread_id)
  values (v_uid, v_title, v_description, v_thread)
  returning id into v_project;
  insert into collab_members (project_id, person_id, role) values (v_project, v_uid, 'owner');
  perform collab_store_skills(v_project, v_skills);

  perform collab_log('collab.created', 'info', 'create_collab', jsonb_build_object('skills', cardinality(v_skills)));
  return v_project;
end
$$;

-- update_collab: the owner edits the title, description and wanted skills. Returns true when saved,
-- NULL when the language screen blocked it (recorded), false when the caller isn't the owner (or
-- the project doesn't exist: the same answer, so ids can't be probed). 23514 as for create_collab.
-- The thread's title follows the project's.
create function update_collab(p_project_id uuid, p_title text, p_description text, p_skill_names text[])
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_title text := regexp_replace(coalesce(p_title, ''), '^\s+|\s+$', '', 'g');
  v_description text := regexp_replace(coalesce(p_description, ''), '^\s+|\s+$', '', 'g');
  v_skills text[];
  v_text text;
  v_blocked text;
  v_thread uuid;
begin
  if not collab_caller_ok('update_collab') then return false; end if;
  select thread_id into v_thread from collab_projects where id = p_project_id and owner_id = auth.uid();
  if v_thread is null then
    perform collab_log('access.denied', 'warn', 'update_collab', '{}'::jsonb);
    return false;
  end if;
  v_skills := collab_clean_skills(p_skill_names);
  if char_length(v_title) not between 3 and 120 or char_length(v_description) not between 50 and 5000 then
    raise exception 'length rule' using errcode = '23514';
  end if;

  v_text := v_title || E'\n' || v_description || E'\n' || collab_new_skill_text(v_skills);
  v_blocked := screen_text(v_text);
  if v_blocked is not null then
    perform record_blocked_attempt(auth.uid(), 'collab', v_blocked, v_text);
    return null;
  end if;

  update collab_projects set title = v_title, description = v_description, updated_at = now()
  where id = p_project_id;
  update board_threads set title = v_title where id = v_thread;
  perform collab_store_skills(p_project_id, v_skills);
  perform collab_log('collab.updated', 'info', 'update_collab', '{}'::jsonb);
  return true;
end
$$;

-- set_collab_status: the owner closes or reopens the project. Closing withdraws every pending invite
-- (nobody can join a closed project) and stops scouting; reopening doesn't bring them back.
create function set_collab_status(p_project_id uuid, p_status text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not collab_caller_ok('set_collab_status') then return false; end if;
  if p_status not in ('open', 'closed') then return false; end if;
  update collab_projects set status = p_status, updated_at = now()
  where id = p_project_id and owner_id = auth.uid();
  if not found then
    perform collab_log('access.denied', 'warn', 'set_collab_status', '{}'::jsonb);
    return false;
  end if;
  if p_status = 'closed' then
    update collab_invites set status = 'withdrawn', responded_at = now()
    where project_id = p_project_id and status = 'pending';
  end if;
  perform collab_log('collab.status_changed', 'info', 'set_collab_status', jsonb_build_object('status', p_status));
  return true;
end
$$;

-- ---------- 4. Reading projects ----------
-- One project, for its page. Anyone signed in may read it (the board is readable by every member).
-- `thread_id` is null when the thread is no longer shown (archived by its author or an admin).
-- `members` is a JSON list of {handle, display_name, avatar_url, role}; disabled accounts are left out.
create function get_collab(p_project_id uuid)
returns table (id uuid, title text, description text, status text, created_at timestamptz,
               thread_id uuid, owner_handle text, owner_name text, skills text[], members jsonb,
               is_member boolean, is_owner boolean)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if auth.uid() is null then return; end if;
  return query
  select c.id, c.title, c.description, c.status, c.created_at,
    (select t.id from board_threads t where t.id = c.thread_id and board_thread_visible(t)),
    oa.handle, oa.display_name,
    coalesce((select array_agg(s.name order by s.name) from collab_skills cs join skills s on s.id = cs.skill_id
              where cs.project_id = c.id), '{}'),
    coalesce((select jsonb_agg(jsonb_build_object('handle', a.handle, 'display_name', a.display_name,
                                                  'avatar_url', a.avatar_url, 'role', m.role)
                               order by (m.role = 'owner') desc, m.joined_at)
              from collab_members m join accounts a on a.id = m.person_id
              where m.project_id = c.id
                and not exists (select 1 from account_disables d where d.account_id = m.person_id and d.enabled_at is null)),
             '[]'::jsonb),
    collab_is_member(c.id, auth.uid()),
    c.owner_id = auth.uid()
  from collab_projects c
  join accounts oa on oa.id = c.owner_id
  where c.id = p_project_id
    and not exists (select 1 from account_disables d where d.account_id = c.owner_id and d.enabled_at is null);
end
$$;

-- Open projects for the Collabs category page, newest first, optionally only those wanting one
-- skill (matched ignoring case). Page size clamped to 1-50. `total_count` is on every row.
create function list_collabs(p_skill text, p_limit int default 20, p_offset int default 0)
returns table (id uuid, title text, owner_handle text, owner_name text, skills text[],
               member_count int, created_at timestamptz, total_count bigint)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_skill text := lower(nullif(btrim(coalesce(p_skill, '')), ''));
begin
  if auth.uid() is null then return; end if;
  return query
  select c.id, c.title, oa.handle, oa.display_name,
    coalesce((select array_agg(s.name order by s.name) from collab_skills cs join skills s on s.id = cs.skill_id
              where cs.project_id = c.id), '{}'),
    (select count(*)::int from collab_members m where m.project_id = c.id),
    c.created_at,
    count(*) over ()
  from collab_projects c
  join accounts oa on oa.id = c.owner_id
  where c.status = 'open'
    and not exists (select 1 from account_disables d where d.account_id = c.owner_id and d.enabled_at is null)
    and (v_skill is null or exists (
      select 1 from collab_skills cs join skills s on s.id = cs.skill_id
      where cs.project_id = c.id and lower(s.name) = v_skill))
  order by c.created_at desc, c.id
  limit least(greatest(coalesce(p_limit, 20), 1), 50)
  offset greatest(coalesce(p_offset, 0), 0);
end
$$;

-- The projects I'm in (open and closed), with my role, the member count and, for owners, how many
-- invites are waiting for an answer.
create function get_my_collabs()
returns table (id uuid, title text, status text, role text, member_count int, pending_invites int)
language sql stable security definer set search_path = public as $$
  select c.id, c.title, c.status, m.role,
    (select count(*)::int from collab_members x where x.project_id = c.id),
    case when m.role = 'owner'
         then (select count(*)::int from collab_invites i where i.project_id = c.id and i.status = 'pending')
         else 0 end
  from collab_members m join collab_projects c on c.id = m.project_id
  where m.person_id = auth.uid()
  order by (c.status = 'open') desc, c.updated_at desc
  limit 100
$$;

-- The project that owns a board thread, for a link on the thread page. Nothing if none.
create function get_collab_for_thread(p_thread_id uuid)
returns table (id uuid, title text)
language sql stable security definer set search_path = public as $$
  select c.id, c.title from collab_projects c
  where c.thread_id = p_thread_id and auth.uid() is not null
$$;

-- ---------- 5. Scouting ----------
-- Members look for people with skills. With no names given, the project's own wanted skills are
-- used. Returns PEOPLE who have at least one of the skills and are not: the caller, already in the
-- project, disabled, or opted out of invites. Best overlap first. `skills` holds only the matching
-- skills; `invited` is true while an invite is pending or was declined in the last 30 days (the
-- invite form would refuse them; which of the two is not said). Page size clamped to 1-50.
create function collab_scout(p_project_id uuid, p_skill_names text[], p_limit int default 30, p_offset int default 0)
returns table (handle text, display_name text, avatar_url text, headline text, skills text[], invited boolean)
language plpgsql volatile security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_wanted text[];
  v_n int;
begin
  if not collab_caller_ok('collab_scout') then return; end if;
  if not collab_is_member(p_project_id, auth.uid())
     or not exists (select 1 from collab_projects c where c.id = p_project_id and c.status = 'open') then
    perform collab_log('access.denied', 'warn', 'collab_scout', '{}'::jsonb);
    return;
  end if;

  select coalesce(array_agg(distinct lower(btrim(x))) filter (where btrim(x) <> ''), '{}') into v_wanted
  from unnest(coalesce(p_skill_names, '{}'::text[])) as x;
  if cardinality(v_wanted) = 0 then
    select coalesce(array_agg(lower(s.name)), '{}') into v_wanted
    from collab_skills cs join skills s on s.id = cs.skill_id where cs.project_id = p_project_id;
  end if;
  if cardinality(v_wanted) = 0 then return; end if;
  if cardinality(v_wanted) > 8 then v_wanted := v_wanted[1:8]; end if;

  return query
  with hits as (
    select ps.person_id, array_agg(s.name order by s.name) as names
    from person_skills ps join skills s on s.id = ps.skill_id
    where lower(s.name) = any (v_wanted)
    group by ps.person_id
  )
  select a.handle, a.display_name, a.avatar_url, p.headline, h.names,
    exists (select 1 from collab_invites i
            where i.project_id = p_project_id and i.invitee_id = h.person_id
              and (i.status = 'pending' or (i.status = 'declined' and i.responded_at > now() - interval '30 days')))
  from hits h
  join people p on p.account_id = h.person_id and not p.collab_invites_off
  join accounts a on a.id = h.person_id and a.account_type = 'person'
  where h.person_id <> auth.uid()
    and not collab_is_member(p_project_id, h.person_id)
    and not exists (select 1 from account_disables d where d.account_id = h.person_id and d.enabled_at is null)
  order by cardinality(h.names) desc, a.handle
  limit least(greatest(coalesce(p_limit, 30), 1), 50)
  offset greatest(coalesce(p_offset, 0), 0);

  get diagnostics v_n = row_count;
  perform collab_log('collab.scouted', 'info', 'collab_scout', jsonb_build_object('count', v_n));
end
$$;

-- ---------- 6. Invites ----------
-- A member invites a person by handle, with an optional short note. Returns a fixed code:
--   'ok'       sent
--   'denied'   the caller isn't a member of an open project (or may not take part)
--   'unknown'  no such person, or they are disabled or have invites off (one answer for all, on purpose)
--   'member'   they are already in the project
--   'pending'  they already have an invite waiting
--   'cooldown' they declined an invite to this project in the last 30 days
--   'limit'    the project already has 25 invites waiting
--   'invalid'  the note is longer than 300 characters
--   'blocked'  the language screen refused the note (the attempt is recorded)
create function send_collab_invite(p_project_id uuid, p_handle text, p_note text)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_target uuid;
  v_note text := nullif(regexp_replace(coalesce(p_note, ''), '^\s+|\s+$', '', 'g'), '');
  v_blocked text;
begin
  if not collab_caller_ok('send_collab_invite') then return 'denied'; end if;
  if not collab_is_member(p_project_id, auth.uid())
     or not exists (select 1 from collab_projects c where c.id = p_project_id and c.status = 'open') then
    perform collab_log('access.denied', 'warn', 'send_collab_invite', '{}'::jsonb);
    return 'denied';
  end if;

  select a.id into v_target
  from accounts a join people p on p.account_id = a.id
  where a.handle = p_handle and a.account_type = 'person' and a.id <> auth.uid()
    and not p.collab_invites_off
    and not exists (select 1 from account_disables d where d.account_id = a.id and d.enabled_at is null);
  if v_target is null then return 'unknown'; end if;
  if collab_is_member(p_project_id, v_target) then return 'member'; end if;
  if exists (select 1 from collab_invites where project_id = p_project_id and invitee_id = v_target and status = 'pending') then
    return 'pending';
  end if;
  if exists (select 1 from collab_invites where project_id = p_project_id and invitee_id = v_target
             and status = 'declined' and responded_at > now() - interval '30 days') then
    return 'cooldown';
  end if;
  if (select count(*) from collab_invites where project_id = p_project_id and status = 'pending') >= 25 then
    return 'limit';
  end if;
  if v_note is not null and char_length(v_note) > 300 then return 'invalid'; end if;
  if v_note is not null then
    v_blocked := screen_text(v_note);
    if v_blocked is not null then
      perform record_blocked_attempt(auth.uid(), 'collab', v_blocked, v_note);
      return 'blocked';
    end if;
  end if;

  insert into collab_invites (project_id, invitee_id, inviter_id, note)
  values (p_project_id, v_target, auth.uid(), v_note);
  perform collab_log('collab.invited', 'info', 'send_collab_invite', '{}'::jsonb);
  return 'ok';
exception when unique_violation then
  -- Two members invited the same person at the same moment: the other one won.
  return 'pending';
end
$$;

-- The invites waiting for me to answer (only for open projects whose owner is still active).
create function get_my_collab_invites()
returns table (invite_id uuid, project_id uuid, title text, inviter_handle text, inviter_name text,
               note text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select i.id, c.id, c.title, a.handle, a.display_name, i.note, i.created_at
  from collab_invites i
  join collab_projects c on c.id = i.project_id and c.status = 'open'
  left join accounts a on a.id = i.inviter_id
  where i.invitee_id = auth.uid() and i.status = 'pending'
    and not exists (select 1 from account_disables d where d.account_id = c.owner_id and d.enabled_at is null)
  order by i.created_at desc
  limit 100
$$;

-- A project's waiting invites, for its page. The owner sees all of them; another member sees only
-- the ones they sent; anyone else sees nothing. That is the same rule as withdraw_collab_invite, so
-- every row listed can be withdrawn by the person looking at it.
create function get_collab_invites(p_project_id uuid)
returns table (invite_id uuid, handle text, display_name text, inviter_name text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select i.id, a.handle, a.display_name, ia.display_name, i.created_at
  from collab_invites i
  join collab_projects c on c.id = i.project_id
  join accounts a on a.id = i.invitee_id
  left join accounts ia on ia.id = i.inviter_id
  where i.project_id = p_project_id and i.status = 'pending'
    and (c.owner_id = auth.uid() or (i.inviter_id = auth.uid() and collab_is_member(c.id, auth.uid())))
  order by i.created_at desc
  limit 100
$$;

-- The invitee answers. Returns 'ok', 'gone' (no such pending invite of mine), 'closed' (the project
-- closed meanwhile) or 'denied' (I may not take part). Accepting makes me a member.
create function respond_collab_invite(p_invite_id uuid, p_accept boolean)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_invite collab_invites;
begin
  if not collab_caller_ok('respond_collab_invite') then return 'denied'; end if;
  select * into v_invite from collab_invites
  where id = p_invite_id and invitee_id = auth.uid() and status = 'pending'
  for update;
  if not found then return 'gone'; end if;

  if coalesce(p_accept, false) then
    if not exists (select 1 from collab_projects where id = v_invite.project_id and status = 'open') then
      return 'closed';
    end if;
    insert into collab_members (project_id, person_id, role) values (v_invite.project_id, auth.uid(), 'member')
    on conflict do nothing;
    update collab_invites set status = 'accepted', responded_at = now() where id = p_invite_id;
    perform collab_log('collab.invite_accepted', 'info', 'respond_collab_invite', '{}'::jsonb);
  else
    update collab_invites set status = 'declined', responded_at = now() where id = p_invite_id;
    perform collab_log('collab.invite_declined', 'info', 'respond_collab_invite', '{}'::jsonb);
  end if;
  return 'ok';
end
$$;

-- The member who sent an invite, or the owner, takes it back while it is still pending.
create function withdraw_collab_invite(p_invite_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not collab_caller_ok('withdraw_collab_invite') then return false; end if;
  update collab_invites i set status = 'withdrawn', responded_at = now()
  from collab_projects c
  where i.id = p_invite_id and i.status = 'pending' and c.id = i.project_id
    and (c.owner_id = auth.uid() or (i.inviter_id = auth.uid() and collab_is_member(c.id, auth.uid())));
  if not found then return false; end if;
  perform collab_log('collab.invite_withdrawn', 'info', 'withdraw_collab_invite', '{}'::jsonb);
  return true;
end
$$;

-- ---------- 7. Membership ----------
-- A member leaves. The owner can't (a project always has its owner); they close it instead.
create function leave_collab(p_project_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return false; end if;
  delete from collab_members where project_id = p_project_id and person_id = auth.uid() and role = 'member';
  if not found then return false; end if;
  perform collab_log('collab.left', 'info', 'leave_collab', '{}'::jsonb);
  return true;
end
$$;

-- The owner removes a member (never themself).
create function remove_collab_member(p_project_id uuid, p_handle text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not collab_caller_ok('remove_collab_member') then return false; end if;
  if not exists (select 1 from collab_projects where id = p_project_id and owner_id = auth.uid()) then
    perform collab_log('access.denied', 'warn', 'remove_collab_member', '{}'::jsonb);
    return false;
  end if;
  delete from collab_members m using accounts a
  where m.project_id = p_project_id and m.role = 'member' and a.id = m.person_id and a.handle = p_handle;
  if not found then return false; end if;
  perform collab_log('collab.member_removed', 'info', 'remove_collab_member', '{}'::jsonb);
  return true;
end
$$;

-- ---------- 8. My invite setting ----------
-- Owner-only (answers for auth.uid() alone): is "don't send me collab invites" on?
create function get_my_collab_settings()
returns table (invites_off boolean)
language sql stable security definer set search_path = public as $$
  select p.collab_invites_off from people p where p.account_id = auth.uid()
$$;

-- Switches it. Returns false for anyone who isn't a person. Turning it on doesn't touch invites
-- already waiting: the person can still answer those.
create function set_my_collab_invites(p_off boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return false; end if;
  update people set collab_invites_off = coalesce(p_off, false) where account_id = auth.uid();
  if not found then
    perform collab_log('access.denied', 'warn', 'set_my_collab_invites', '{}'::jsonb);
    return false;
  end if;
  perform collab_log('collab.invites_setting', 'info', 'set_my_collab_invites', jsonb_build_object('off', coalesce(p_off, false)));
  return true;
end
$$;

-- ---------- 9. Permissions: signed-in users may call the public functions, nobody else ----------
revoke execute on function create_collab(text, text, text[]) from public, anon;
revoke execute on function update_collab(uuid, text, text, text[]) from public, anon;
revoke execute on function set_collab_status(uuid, text) from public, anon;
revoke execute on function get_collab(uuid) from public, anon;
revoke execute on function list_collabs(text, int, int) from public, anon;
revoke execute on function get_my_collabs() from public, anon;
revoke execute on function get_collab_for_thread(uuid) from public, anon;
revoke execute on function collab_scout(uuid, text[], int, int) from public, anon;
revoke execute on function send_collab_invite(uuid, text, text) from public, anon;
revoke execute on function get_my_collab_invites() from public, anon;
revoke execute on function get_collab_invites(uuid) from public, anon;
revoke execute on function respond_collab_invite(uuid, boolean) from public, anon;
revoke execute on function withdraw_collab_invite(uuid) from public, anon;
revoke execute on function leave_collab(uuid) from public, anon;
revoke execute on function remove_collab_member(uuid, text) from public, anon;
revoke execute on function get_my_collab_settings() from public, anon;
revoke execute on function set_my_collab_invites(boolean) from public, anon;
grant execute on function create_collab(text, text, text[]) to authenticated;
grant execute on function update_collab(uuid, text, text, text[]) to authenticated;
grant execute on function set_collab_status(uuid, text) to authenticated;
grant execute on function get_collab(uuid) to authenticated;
grant execute on function list_collabs(text, int, int) to authenticated;
grant execute on function get_my_collabs() to authenticated;
grant execute on function get_collab_for_thread(uuid) to authenticated;
grant execute on function collab_scout(uuid, text[], int, int) to authenticated;
grant execute on function send_collab_invite(uuid, text, text) to authenticated;
grant execute on function get_my_collab_invites() to authenticated;
grant execute on function get_collab_invites(uuid) to authenticated;
grant execute on function respond_collab_invite(uuid, boolean) to authenticated;
grant execute on function withdraw_collab_invite(uuid) to authenticated;
grant execute on function leave_collab(uuid) to authenticated;
grant execute on function remove_collab_member(uuid, text) to authenticated;
grant execute on function get_my_collab_settings() to authenticated;
grant execute on function set_my_collab_invites(boolean) to authenticated;
