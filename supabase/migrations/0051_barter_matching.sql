-- Migration 0051: Barter / Trade matching in Happy Hour (branch: feature/barter-skill-matching).
--
-- WHAT THIS ADDS
--   * `people.barter_opt_in`: a SEPARATE, off-by-default opt-in. Never reuse `open_to_matches` (job
--     matches for companies) or `is_job_seeking`. Private like them: no column grant.
--   * `barter_profiles`: where an opted-in person is, as a COARSE grid point (about 5 km squares).
--   * `barter_wants`: the skills a person is looking for (same `skills` table as everything else).
--     "Skills I offer" are the person's existing `person_skills`; no new table.
--   * `barter_swipes` and `barter_matches`: yes / pass choices, and the pairs who both said yes.
--   * RPCs: set/get my opt-in, add/remove a want, search by radius, swipe, list matches.
--
-- PRIVACY APPROACH (same as 0006 / 0015 / 0032)
--   * Every new table has RLS on and NO grants for users. Users reach data only through
--     `security definer` functions that check `auth.uid()` INSIDE Postgres, because anyone with the
--     public API key can call a function directly, bypassing our pages.
--   * Only PEOPLE can take part (a company caller is refused and logged as `access.denied`), and a
--     person must be opted in to search, swipe or read matches. Opting out hides you from everyone.
--   * Location is rounded to a 0.05 degree grid HERE in SQL, whatever the caller sends. Search
--     results show only a distance BAND (under 5, 5-10, 10-25, 25-50, 50+ miles), never coordinates
--     or an exact distance, so repeated searches cannot be used to triangulate a home.
--   * A swipe is never readable by anyone. A one-sided "yes" reveals nothing: `barter_swipe`
--     returns true only when the other person had already said yes.
--   * Unlike the Happy Hour board, barter is NOT anonymous: people meet by name. It only shows
--     fields that are already visible on a profile (handle, name, avatar, headline, skills), and
--     nothing here is joined to board aliases.
--   * The only member-visible text added is a new skill NAME, screened with `screen_text` (0029).
--   * Events (`barter.*`) are written inside the database, like `candidates.viewed` in 0015.

-- ---------- 1. Opt-in flag and private tables ----------
alter table people add column barter_opt_in boolean not null default false;
-- No column grant on purpose (see 0001: people is readable column by column).

create table barter_profiles (
  account_id uuid primary key references people (account_id) on delete cascade,
  lat double precision not null check (lat between -90 and 90),
  lng double precision not null check (lng between -180 and 180),
  updated_at timestamptz not null default now()
);

create table barter_wants (
  person_id uuid not null references people (account_id) on delete cascade,
  skill_id uuid not null references skills (id) on delete cascade,
  primary key (person_id, skill_id)
);

create table barter_swipes (
  swiper_id uuid not null references people (account_id) on delete cascade,
  target_id uuid not null references people (account_id) on delete cascade,
  choice text not null check (choice in ('yes', 'pass')),
  created_at timestamptz not null default now(),
  primary key (swiper_id, target_id),
  check (swiper_id <> target_id)
);
create index barter_swipes_target on barter_swipes (target_id);

-- One row per matched pair, stored smaller id first so a pair can only exist once.
create table barter_matches (
  a_id uuid not null references people (account_id) on delete cascade,
  b_id uuid not null references people (account_id) on delete cascade,
  matched_at timestamptz not null default now(),
  primary key (a_id, b_id),
  check (a_id < b_id)
);
create index barter_matches_b on barter_matches (b_id);

alter table barter_profiles enable row level security;
alter table barter_wants enable row level security;
alter table barter_swipes enable row level security;
alter table barter_matches enable row level security;
revoke all on barter_profiles, barter_wants, barter_swipes, barter_matches from anon, authenticated;

-- ---------- 2. Internal helpers (nobody can call these through the API) ----------
create function barter_log(p_type text, p_severity text, p_subject text, p_details jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  env text := coalesce(nullif(current_setting('app.security_log_environment', true), ''), 'development');
begin
  insert into security_events (environment, event_type, severity, actor_id, subject, details)
  values (env, p_type, p_severity, auth.uid(), p_subject, coalesce(p_details, '{}'::jsonb));
end
$$;
revoke execute on function barter_log(text, text, text, jsonb) from public, anon, authenticated;

-- Is the caller a person who is opted in? Logs `access.denied` (with the function's name) if not.
-- `p_need_opt_in = false` is for the opt-in setter itself, which only needs "a person".
create function barter_caller_ok(p_fn text, p_need_opt_in boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and exists (
    select 1 from people p
    where p.account_id = auth.uid() and (not p_need_opt_in or p.barter_opt_in)
      and not exists (select 1 from account_disables d where d.account_id = p.account_id and d.enabled_at is null)
  ) then
    return true;
  end if;
  perform barter_log('access.denied', 'warn', p_fn, '{}'::jsonb);
  return false;
end
$$;
revoke execute on function barter_caller_ok(text, boolean) from public, anon, authenticated;

-- Great-circle distance in miles (haversine). Pure maths, so it is safe to expose to nobody.
create function barter_miles(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
returns double precision language sql immutable as $$
  select 3958.8 * 2 * asin(least(1, sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)
  )))
$$;
revoke execute on function barter_miles(double precision, double precision, double precision, double precision) from public, anon, authenticated;

-- ---------- 3. My opt-in and location ----------
create function get_my_barter()
returns table (opted_in boolean, has_location boolean)
language sql stable security definer set search_path = public as $$
  select p.barter_opt_in, exists (select 1 from barter_profiles b where b.account_id = p.account_id)
  from people p where p.account_id = auth.uid()
$$;

-- The caller's OWN rounded point, for the map on the dashboard (centre of the radius circles).
-- Owner only: it answers for auth.uid() alone, and only while opted in. It is the grid point,
-- never what was typed, and nobody else's location is reachable from any function.
create function get_my_barter_center()
returns table (lat double precision, lng double precision)
language sql stable security definer set search_path = public as $$
  select b.lat, b.lng from barter_profiles b
  join people p on p.account_id = b.account_id and p.barter_opt_in
  where b.account_id = auth.uid()
$$;

-- Turns barter on or off. Turning it on needs a location; the grid rounding happens here so a
-- caller cannot store a precise point. Mirrored by roundToGrid() in src/lib/geo.ts.
create function set_my_barter(opt_in boolean, p_lat double precision, p_lng double precision)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  g constant double precision := 0.05;
begin
  if not barter_caller_ok('set_my_barter', false) then return false; end if;
  if coalesce(opt_in, false) then
    if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
      if not exists (select 1 from barter_profiles where account_id = auth.uid()) then return false; end if;
    else
      insert into barter_profiles (account_id, lat, lng)
      values (auth.uid(), round(p_lat / g) * g, round(p_lng / g) * g)
      on conflict (account_id) do update set lat = excluded.lat, lng = excluded.lng, updated_at = now();
    end if;
    update people set barter_opt_in = true where account_id = auth.uid();
    perform barter_log('barter.opted_in', 'info', 'set_my_barter', '{}'::jsonb);
  else
    update people set barter_opt_in = false where account_id = auth.uid();
    -- Leaving removes the stored location too: nothing to keep once you are out.
    delete from barter_profiles where account_id = auth.uid();
    perform barter_log('barter.opted_out', 'info', 'set_my_barter', '{}'::jsonb);
  end if;
  return true;
end
$$;

-- ---------- 4. Skills I am looking for ----------
create function get_my_barter_wants()
returns table (skill_id uuid, name text)
language sql stable security definer set search_path = public as $$
  select s.id, s.name from barter_wants w join skills s on s.id = w.skill_id
  where w.person_id = auth.uid() and exists (select 1 from people p where p.account_id = auth.uid() and p.barter_opt_in)
  order by s.name
$$;

-- Adds a want by skill name. Returns a short code: 'ok', 'denied', 'invalid', 'blocked', 'limit'.
-- An existing skill is reused (case-insensitive); a new name is length-checked and run through the
-- language screen first, because it becomes member-visible text.
create function add_my_barter_want(p_name text)
returns text language plpgsql security definer set search_path = public as $$
declare
  nm text := btrim(coalesce(p_name, ''));
  sid uuid;
begin
  if not barter_caller_ok('add_my_barter_want', true) then return 'denied'; end if;
  if char_length(nm) not between 1 and 40 or nm ~ '[[:cntrl:]]' then return 'invalid'; end if;
  if (select count(*) from barter_wants where person_id = auth.uid()) >= 10 then return 'limit'; end if;
  select id into sid from skills where lower(name) = lower(nm) limit 1;
  if sid is null then
    if screen_text(nm) is not null then return 'blocked'; end if;
    insert into skills (name) values (nm) on conflict (name) do nothing;
    select id into sid from skills where lower(name) = lower(nm) limit 1;
  end if;
  insert into barter_wants (person_id, skill_id) values (auth.uid(), sid) on conflict do nothing;
  return 'ok';
end
$$;

create function remove_my_barter_want(p_skill_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not barter_caller_ok('remove_my_barter_want', true) then return; end if;
  delete from barter_wants where person_id = auth.uid() and skill_id = p_skill_id;
end
$$;

-- ---------- 5. Search by radius ----------
-- radius_mi is snapped to 5/10/25/50/100. With no skill names given, the caller's own wants are
-- used. Returns opted-in people only (never the caller, nobody already swiped, no disabled
-- accounts), best skill overlap first. `band` is 1..5: under 5, 5-10, 10-25, 25-50, 50+ miles.
create function barter_search(radius_mi int, skill_names text[], max_rows int default 30, skip_rows int default 0)
returns table (handle text, display_name text, avatar_url text, headline text, offers text[], band int)
language plpgsql security definer volatile set search_path = public as $$
#variable_conflict use_column
declare
  r int := case when radius_mi >= 100 then 100 when radius_mi >= 50 then 50 when radius_mi >= 25 then 25
                when radius_mi >= 10 then 10 else 5 end;
  me barter_profiles%rowtype;
  wanted text[];
  lim int := least(greatest(coalesce(max_rows, 30), 1), 50);
  off int := greatest(coalesce(skip_rows, 0), 0);
  n int;
  -- One degree of latitude is about 69 miles; the longitude box widens with latitude.
  dlat double precision := r / 69.0;
begin
  if not barter_caller_ok('barter_search', true) then return; end if;
  select * into me from barter_profiles where account_id = auth.uid();
  if not found then return; end if;

  select coalesce(array_agg(lower(btrim(x))) filter (where btrim(x) <> ''), '{}') into wanted
  from unnest(coalesce(skill_names, '{}')) as x;
  if cardinality(wanted) = 0 then
    select coalesce(array_agg(lower(s.name)), '{}') into wanted
    from barter_wants w join skills s on s.id = w.skill_id where w.person_id = auth.uid();
  end if;
  if cardinality(wanted) > 10 then wanted := wanted[1:10]; end if;

  return query
  with near as (
    select bp.account_id,
           barter_miles(me.lat, me.lng, bp.lat, bp.lng) as miles
    from barter_profiles bp
    join people p on p.account_id = bp.account_id and p.barter_opt_in
    where bp.account_id <> auth.uid()
      and bp.lat between me.lat - dlat and me.lat + dlat
      and bp.lng between me.lng - dlat / greatest(cos(radians(me.lat)), 0.05)
                     and me.lng + dlat / greatest(cos(radians(me.lat)), 0.05)
      and not exists (select 1 from barter_swipes sw where sw.swiper_id = auth.uid() and sw.target_id = bp.account_id)
      and not exists (select 1 from account_disables d where d.account_id = bp.account_id and d.enabled_at is null)
  ), scored as (
    select nr.account_id, nr.miles,
           coalesce(array_agg(s.name order by s.name) filter (where lower(s.name) = any (wanted)), '{}') as hits
    from near nr
    left join person_skills ps on ps.person_id = nr.account_id
    left join skills s on s.id = ps.skill_id
    where nr.miles <= r
    group by nr.account_id, nr.miles
  )
  select a.handle, a.display_name, a.avatar_url, p.headline, sc.hits,
         case when sc.miles < 5 then 1 when sc.miles < 10 then 2 when sc.miles < 25 then 3
              when sc.miles < 50 then 4 else 5 end
  from scored sc
  join accounts a on a.id = sc.account_id
  join people p on p.account_id = sc.account_id
  where cardinality(wanted) = 0 or cardinality(sc.hits) > 0
  order by cardinality(sc.hits) desc, sc.miles, a.handle
  limit lim offset off;

  get diagnostics n = row_count;
  perform barter_log('barter.searched', 'info', 'barter_search', jsonb_build_object('count', n, 'radius', r));
end
$$;

-- ---------- 6. Swipe ----------
-- Records my yes / pass about one person. Returns true ONLY when that person had already said yes
-- (a match is created). A missing, hidden or ineligible target answers false, exactly like a
-- plain "no match", so handles cannot be probed for who is opted in.
create function barter_swipe(target_handle text, p_choice text)
returns boolean language plpgsql security definer volatile set search_path = public as $$
declare
  tid uuid;
  lo uuid;
  hi uuid;
begin
  if not barter_caller_ok('barter_swipe', true) then return false; end if;
  if p_choice not in ('yes', 'pass') then return false; end if;
  select a.id into tid
  from accounts a join people p on p.account_id = a.id
  where a.handle = target_handle and p.barter_opt_in and a.id <> auth.uid()
    and exists (select 1 from barter_profiles b where b.account_id = a.id)
    and not exists (select 1 from account_disables d where d.account_id = a.id and d.enabled_at is null);
  if tid is null then return false; end if;

  insert into barter_swipes (swiper_id, target_id, choice) values (auth.uid(), tid, p_choice)
  on conflict do nothing;
  perform barter_log('barter.swiped', 'info', 'barter_swipe', jsonb_build_object('choice', p_choice));

  if p_choice = 'yes' and exists (
    select 1 from barter_swipes where swiper_id = tid and target_id = auth.uid() and choice = 'yes'
  ) then
    lo := least(auth.uid(), tid);
    hi := greatest(auth.uid(), tid);
    insert into barter_matches (a_id, b_id) values (lo, hi) on conflict do nothing;
    perform barter_log('barter.matched', 'info', 'barter_swipe', '{}'::jsonb);
    return true;
  end if;
  return false;
end
$$;

-- Lets me see people I passed on again (clears only MY pass choices).
create function reset_my_barter_passes()
returns void language plpgsql security definer set search_path = public as $$
begin
  if not barter_caller_ok('reset_my_barter_passes', true) then return; end if;
  delete from barter_swipes where swiper_id = auth.uid() and choice = 'pass';
end
$$;

-- ---------- 7. My matches ----------
-- `they_offer`: their skills that I am looking for. `you_offer`: my skills that they are looking
-- for. Both lists are the skills that would help the other person. Only people still opted in
-- (and enabled) are listed, so opting out hides a match.
create function get_my_barter_matches()
returns table (handle text, display_name text, avatar_url text, headline text,
               they_offer text[], you_offer text[], matched_at timestamptz)
-- Volatile (the default), not stable: a refused caller is logged, which writes a row.
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not barter_caller_ok('get_my_barter_matches', true) then return; end if;
  return query
  select a.handle, a.display_name, a.avatar_url, p.headline,
    coalesce((select array_agg(s.name order by s.name) from person_skills ps
              join skills s on s.id = ps.skill_id
              join barter_wants w on w.skill_id = ps.skill_id and w.person_id = auth.uid()
              where ps.person_id = o.other_id), '{}'),
    coalesce((select array_agg(s.name order by s.name) from person_skills ps
              join skills s on s.id = ps.skill_id
              join barter_wants w on w.skill_id = ps.skill_id and w.person_id = o.other_id
              where ps.person_id = auth.uid()), '{}'),
    o.matched_at
  from (
    select case when m.a_id = auth.uid() then m.b_id else m.a_id end as other_id, m.matched_at
    from barter_matches m where m.a_id = auth.uid() or m.b_id = auth.uid()
  ) o
  join accounts a on a.id = o.other_id
  join people p on p.account_id = o.other_id and p.barter_opt_in
  where not exists (select 1 from account_disables d where d.account_id = o.other_id and d.enabled_at is null)
  order by o.matched_at desc
  limit 100;
end
$$;

-- ---------- 8. Permissions: signed-in users may call the public functions, nobody else ----------
revoke execute on function get_my_barter() from public, anon;
revoke execute on function get_my_barter_center() from public, anon;
grant execute on function get_my_barter_center() to authenticated;
revoke execute on function set_my_barter(boolean, double precision, double precision) from public, anon;
revoke execute on function get_my_barter_wants() from public, anon;
revoke execute on function add_my_barter_want(text) from public, anon;
revoke execute on function remove_my_barter_want(uuid) from public, anon;
revoke execute on function barter_search(int, text[], int, int) from public, anon;
revoke execute on function barter_swipe(text, text) from public, anon;
revoke execute on function reset_my_barter_passes() from public, anon;
revoke execute on function get_my_barter_matches() from public, anon;
grant execute on function get_my_barter() to authenticated;
grant execute on function set_my_barter(boolean, double precision, double precision) to authenticated;
grant execute on function get_my_barter_wants() to authenticated;
grant execute on function add_my_barter_want(text) to authenticated;
grant execute on function remove_my_barter_want(uuid) to authenticated;
grant execute on function barter_search(int, text[], int, int) to authenticated;
grant execute on function barter_swipe(text, text) to authenticated;
grant execute on function reset_my_barter_passes() to authenticated;
grant execute on function get_my_barter_matches() to authenticated;
