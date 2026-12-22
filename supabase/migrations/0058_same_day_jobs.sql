-- Migration 0058: Same-day jobs with open, competitive bids (branch: feature/same-day-jobs).
--
-- WHAT THIS ADDS
--   * `same_day_workers`: a person's OWN opt-in to same-day work ("available") and the lowest
--     hourly rate they will take. A separate opt-in on purpose: it never reuses
--     `people.is_job_seeking` or `people.open_to_matches` (see CLAUDE.md).
--   * `same_day_jobs`: a company's same-day gig. Fixed hourly rate, start and end time (the start is
--     within the next 24 hours, the shift is at most 16 hours), a headcount (`slots`, 1-20) and an
--     expiry time after which no bid can be placed or accepted.
--   * `same_day_job_skills`: the skills the job needs (at most 8), stored with the collab helpers
--     from 0055 so new skill names go through the language screen.
--   * `same_day_bids`: a company's bid on ONE worker for ONE job, at an hourly rate that is at
--     least the job's posted rate AND the worker's minimum. A company raises a bid by updating it
--     (one row per job and worker). The worker accepts or declines. Pay is display only: no money
--     moves through the app.
--
-- EXPIRY IS COMPUTED WHEN READ (the 0043 pattern, no cron job)
--   A job is "live" while it is open, before `expires_at` and not yet full. A pending bid on a job
--   that is no longer live is SHOWN as expired / filled / withdrawn by the read functions; no
--   scheduled job has to flip rows, so a late or failed cron can never leave a stale "pending" bid
--   that could still be accepted. Every write re-checks liveness under a row lock.
--
-- PRIVACY APPROACH (the same as 0051 / 0055)
--   * Every new table has RLS on and NO grants. Users reach the data only through `security
--     definer` functions that check `auth.uid()` INSIDE Postgres, because anyone with the public
--     API key can call a function directly, bypassing our pages and Server Actions.
--   * Companies post and bid; people opt in and answer. Each side is checked in the database with
--     an exact `account_type` match.
--   * A worker's availability and minimum rate are seen only by the worker and, through
--     `same_day_candidates`, by a company scouting for one of its own live jobs. Only workers with a
--     matching skill are listed.
--   * Bids are OPEN (the owner chose this): a scouting company sees the highest pending bid on a
--     worker across every live job, as a bare number. No function ever tells one company which
--     other company bid, or how many did.
--   * Only the owning company sees who accepted its job. The worker sees the company's name on
--     every bid (companies are public).
--   * Asking to bid on a person who doesn't exist, isn't a person, is disabled, isn't available or
--     has none of the job's skills all answer the same 'unknown', so the form can't be used to learn
--     who opted in.
--   * Member-visible text (title, description, NEW skill names) goes through `screen_text` (0029).
--     A blocked attempt is recorded (kind 'same_day') and nothing is saved.
--   * Events are logged inside the database as `same_day.*`: the actor and at most a count or a
--     fixed word. NEVER a title, a rate, a skill name or who was bid on.

-- ---------- 1. Tables ----------
create table same_day_workers (
  person_id uuid primary key references people (account_id) on delete cascade,
  available boolean not null default false,
  -- Cents per hour. Same bounds as src/lib/same-day.ts (a drift test reads this file).
  min_rate_cents int check (min_rate_cents is null or min_rate_cents between 725 and 50000),
  -- Nobody can be "available" without saying what they'll work for: the floor of every bid.
  check (not available or min_rate_cents is not null),
  updated_at timestamptz not null default now()
);

create table same_day_jobs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies (account_id) on delete cascade,
  title text not null check (char_length(title) between 3 and 120 and title !~ '^\s*$'),
  description text not null check (char_length(description) between 20 and 2000),
  rate_cents int not null check (rate_cents between 725 and 50000),
  slots int not null check (slots between 1 and 20),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  expires_at timestamptz not null,
  status text not null default 'open' check (status in ('open', 'closed')),
  created_at timestamptz not null default now(),
  check (ends_at > starts_at and ends_at <= starts_at + interval '16 hours'),
  check (expires_at <= starts_at)
);
create index same_day_jobs_company on same_day_jobs (company_id, created_at desc);

create table same_day_job_skills (
  job_id uuid not null references same_day_jobs (id) on delete cascade,
  skill_id uuid not null references skills (id) on delete cascade,
  primary key (job_id, skill_id)
);

create table same_day_bids (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references same_day_jobs (id) on delete cascade,
  worker_id uuid not null references people (account_id) on delete cascade,
  rate_cents int not null check (rate_cents between 725 and 50000),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined', 'withdrawn')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  responded_at timestamptz,
  check ((status = 'pending') = (responded_at is null)),
  -- One bid per worker per job: raising updates this row instead of adding another.
  unique (job_id, worker_id)
);
create index same_day_bids_worker on same_day_bids (worker_id, status);

alter table same_day_workers enable row level security;
alter table same_day_jobs enable row level security;
alter table same_day_job_skills enable row level security;
alter table same_day_bids enable row level security;
revoke all on same_day_workers, same_day_jobs, same_day_job_skills, same_day_bids from anon, authenticated;

-- A refused same-day text is recorded like a refused board post (0029), as kind 'same_day'.
alter table board_blocked_attempts drop constraint board_blocked_attempts_kind_check;
alter table board_blocked_attempts add constraint board_blocked_attempts_kind_check
  check (kind in ('thread', 'post', 'story_post', 'chat', 'collab', 'same_day'));

-- ---------- 2. Internal helpers (nobody can call these through the API) ----------
create function same_day_log(p_type text, p_severity text, p_subject text, p_details jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  env text := coalesce(nullif(current_setting('app.security_log_environment', true), ''), 'development');
begin
  insert into security_events (environment, event_type, severity, actor_id, subject, details)
  values (env, p_type, p_severity, auth.uid(), p_subject, coalesce(p_details, '{}'::jsonb));
end
$$;
revoke execute on function same_day_log(text, text, text, jsonb) from public, anon, authenticated;

-- Is the caller a signed-in, not-disabled account of exactly this kind ('company' or 'person')?
-- Logs `access.denied` with the function's name if not.
create function same_day_caller(p_fn text, p_kind text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and exists (
    select 1 from accounts a
    where a.id = auth.uid() and a.account_type::text = p_kind
      and not exists (select 1 from account_disables d where d.account_id = a.id and d.enabled_at is null)
  ) then
    return true;
  end if;
  perform same_day_log('access.denied', 'warn', p_fn, '{}'::jsonb);
  return false;
end
$$;
revoke execute on function same_day_caller(text, text) from public, anon, authenticated;

-- How many workers have accepted this job.
create function same_day_filled(p_job uuid)
returns int language sql stable security definer set search_path = public as $$
  select count(*)::int from same_day_bids where job_id = p_job and status = 'accepted'
$$;
revoke execute on function same_day_filled(uuid) from public, anon, authenticated;

-- The job's state as everyone sees it: 'closed' (by the company), 'full', 'expired' or 'open'.
-- Closed wins over full, full over expired, so a job that filled up before its timer says "full".
create function same_day_job_state(p_job same_day_jobs)
returns text language sql stable security definer set search_path = public as $$
  select case
    when p_job.status = 'closed' then 'closed'
    when same_day_filled(p_job.id) >= p_job.slots then 'full'
    when now() >= p_job.expires_at then 'expired'
    else 'open'
  end
$$;
revoke execute on function same_day_job_state(same_day_jobs) from public, anon, authenticated;

-- A bid's state as shown: its stored status, except that a PENDING bid on a job that is no longer
-- open reads as that job's state ('closed' / 'full' / 'expired'). This is the "computed on read"
-- expiry: nothing has to rewrite the row.
create function same_day_bid_state(p_status text, p_job same_day_jobs)
returns text language sql stable security definer set search_path = public as $$
  select case when p_status <> 'pending' then p_status
              else case same_day_job_state(p_job) when 'open' then 'pending' else same_day_job_state(p_job) end
         end
$$;
revoke execute on function same_day_bid_state(text, same_day_jobs) from public, anon, authenticated;

-- Has this worker already accepted another job whose shift overlaps [p_start, p_end)?
-- Half-open ranges: a 9-1 shift and a 1-5 shift don't overlap.
create function same_day_overlaps(p_worker uuid, p_start timestamptz, p_end timestamptz, p_except uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from same_day_bids b join same_day_jobs j on j.id = b.job_id
    where b.worker_id = p_worker and b.status = 'accepted' and j.id <> p_except
      and tstzrange(j.starts_at, j.ends_at, '[)') && tstzrange(p_start, p_end, '[)')
  )
$$;
revoke execute on function same_day_overlaps(uuid, timestamptz, timestamptz, uuid) from public, anon, authenticated;

-- The job's skills, alphabetically.
create function same_day_skill_names(p_job uuid)
returns text[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(s.name order by s.name), '{}')
  from same_day_job_skills js join skills s on s.id = js.skill_id where js.job_id = p_job
$$;
revoke execute on function same_day_skill_names(uuid) from public, anon, authenticated;

-- ---------- 3. A worker's own setting ----------
-- Owner-only: answers for auth.uid() alone. No row yet means "not available, no rate".
create function get_my_same_day_settings()
returns table (available boolean, min_rate_cents int)
language sql stable security definer set search_path = public as $$
  select coalesce(w.available, false), w.min_rate_cents
  from accounts a left join same_day_workers w on w.person_id = a.id
  where a.id = auth.uid() and a.account_type = 'person'
$$;

-- Saves it. Returns 'ok', 'denied' (not a person) or 'invalid' (no rate while available, or a rate
-- out of bounds). Turning availability off doesn't touch bids already waiting: the worker can still
-- answer those.
create function set_my_same_day_settings(p_available boolean, p_min_rate_cents int)
returns text language plpgsql security definer set search_path = public as $$
begin
  if not same_day_caller('set_my_same_day_settings', 'person') then return 'denied'; end if;
  if (coalesce(p_available, false) and p_min_rate_cents is null)
     or (p_min_rate_cents is not null and p_min_rate_cents not between 725 and 50000) then
    return 'invalid';
  end if;
  insert into same_day_workers (person_id, available, min_rate_cents, updated_at)
  values (auth.uid(), coalesce(p_available, false), p_min_rate_cents, now())
  on conflict (person_id) do update
    set available = excluded.available, min_rate_cents = excluded.min_rate_cents, updated_at = now();
  perform same_day_log('same_day.settings', 'info', 'set_my_same_day_settings',
                       jsonb_build_object('available', coalesce(p_available, false)));
  return 'ok';
end
$$;

-- ---------- 4. Posting and closing a job (companies) ----------
-- create_same_day_job: returns the new job's id, or NULL when the language screen blocked the text
-- (the attempt is recorded; a raised error would roll that record back). Errors, which the Server
-- Action maps to fixed codes:
--   42501  not signed in, not a company, or disabled
--   23514  a length rule, a bad rate / headcount / time, a bad skill name, no skills or more than 8
-- The offer closes `p_expires_minutes` (15 to 720) from now, or at the start time if that's sooner.
create function create_same_day_job(p_title text, p_description text, p_rate_cents int, p_slots int,
                                    p_starts_at timestamptz, p_ends_at timestamptz,
                                    p_expires_minutes int, p_skill_names text[])
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_title text := regexp_replace(coalesce(p_title, ''), '^\s+|\s+$', '', 'g');
  v_description text := regexp_replace(coalesce(p_description, ''), '^\s+|\s+$', '', 'g');
  v_skills text[];
  v_text text;
  v_blocked text;
  v_job uuid;
  v_name text;
  v_skill uuid;
begin
  if not same_day_caller('create_same_day_job', 'company') then
    raise exception 'only companies can post same-day jobs' using errcode = '42501';
  end if;
  v_skills := collab_clean_skills(p_skill_names);
  -- Checked here (the table CHECKs would also refuse) so nothing is screened or recorded for a job
  -- that could never be saved. "Same day" = it starts within the next 24 hours.
  if char_length(v_title) not between 3 and 120 or char_length(v_description) not between 20 and 2000
     or cardinality(v_skills) = 0
     or p_rate_cents is null or p_rate_cents not between 725 and 50000
     or p_slots is null or p_slots not between 1 and 20
     or p_starts_at is null or p_ends_at is null
     or p_starts_at <= now() or p_starts_at > now() + interval '24 hours'
     or p_ends_at <= p_starts_at or p_ends_at > p_starts_at + interval '16 hours'
     or p_expires_minutes is null or p_expires_minutes not between 15 and 720 then
    raise exception 'same-day job rule' using errcode = '23514';
  end if;

  v_text := v_title || E'\n' || v_description || E'\n' || collab_new_skill_text(v_skills);
  v_blocked := screen_text(v_text);
  if v_blocked is not null then
    perform record_blocked_attempt(auth.uid(), 'same_day', v_blocked, v_text);
    return null;
  end if;

  insert into same_day_jobs (company_id, title, description, rate_cents, slots, starts_at, ends_at, expires_at)
  values (auth.uid(), v_title, v_description, p_rate_cents, p_slots, p_starts_at, p_ends_at,
          least(now() + make_interval(mins => p_expires_minutes), p_starts_at))
  returning id into v_job;

  -- Same lookup as collab_store_skills (0055): reuse an existing skill whatever its case.
  foreach v_name in array v_skills loop
    select id into v_skill from skills where lower(name) = lower(v_name) limit 1;
    if v_skill is null then
      insert into skills (name) values (v_name) on conflict (name) do nothing;
      select id into v_skill from skills where name = v_name;
    end if;
    insert into same_day_job_skills (job_id, skill_id) values (v_job, v_skill) on conflict do nothing;
  end loop;

  perform same_day_log('same_day.posted', 'info', 'create_same_day_job',
                       jsonb_build_object('skills', cardinality(v_skills), 'slots', p_slots));
  return v_job;
end
$$;

-- The owning company closes its job early. Pending bids then read as 'closed'; workers who already
-- accepted keep their booking (the company sees them on the job page).
create function close_same_day_job(p_job_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not same_day_caller('close_same_day_job', 'company') then return false; end if;
  update same_day_jobs set status = 'closed' where id = p_job_id and company_id = auth.uid() and status = 'open';
  if not found then return false; end if;
  perform same_day_log('same_day.closed', 'info', 'close_same_day_job', '{}'::jsonb);
  return true;
end
$$;

-- ---------- 5. Reading jobs (owning company only) ----------
create function get_my_same_day_jobs()
returns table (id uuid, title text, rate_cents int, slots int, filled int, starts_at timestamptz,
               ends_at timestamptz, expires_at timestamptz, state text, pending_bids int, skills text[])
language sql stable security definer set search_path = public as $$
  select j.id, j.title, j.rate_cents, j.slots, same_day_filled(j.id), j.starts_at, j.ends_at, j.expires_at,
    same_day_job_state(j),
    (select count(*)::int from same_day_bids b where b.job_id = j.id and b.status = 'pending'),
    same_day_skill_names(j.id)
  from same_day_jobs j
  where j.company_id = auth.uid()
  order by (same_day_job_state(j) = 'open') desc, j.starts_at desc
  limit 100
$$;

-- One job for its page. Nothing unless the caller owns it (the same answer as "no such job").
create function get_same_day_job(p_job_id uuid)
returns table (id uuid, title text, description text, rate_cents int, slots int, filled int,
               starts_at timestamptz, ends_at timestamptz, expires_at timestamptz, state text, skills text[])
language sql stable security definer set search_path = public as $$
  select j.id, j.title, j.description, j.rate_cents, j.slots, same_day_filled(j.id), j.starts_at, j.ends_at,
    j.expires_at, same_day_job_state(j), same_day_skill_names(j.id)
  from same_day_jobs j
  where j.id = p_job_id and j.company_id = auth.uid()
$$;

-- Who accepted, and at what rate. Owning company only.
create function get_same_day_job_workers(p_job_id uuid)
returns table (handle text, display_name text, avatar_url text, rate_cents int, accepted_at timestamptz)
language sql stable security definer set search_path = public as $$
  select a.handle, a.display_name, a.avatar_url, b.rate_cents, b.responded_at
  from same_day_bids b
  join same_day_jobs j on j.id = b.job_id and j.company_id = auth.uid()
  join accounts a on a.id = b.worker_id
  where b.job_id = p_job_id and b.status = 'accepted'
  order by b.responded_at
$$;

-- ---------- 6. Scouting (owning company, open job) ----------
-- Available people with at least one of the job's skills, who aren't disabled, haven't already
-- accepted this job and aren't booked on an overlapping shift. Best skill overlap first.
--   skills         only the skills that matched
--   min_rate_cents the worker's floor (they chose to show it to companies by opting in)
--   top_bid_cents  the highest PENDING bid on this worker across every open job, from any company:
--                  the "open bids" rule. A bare number: never which company, never how many.
--   my_bid_*       this job's own bid on them, if any, and its shown state
-- Page size clamped to 1-50.
create function same_day_candidates(p_job_id uuid, p_limit int default 30, p_offset int default 0)
returns table (handle text, display_name text, avatar_url text, headline text, skills text[],
               min_rate_cents int, top_bid_cents int, my_bid_id uuid, my_bid_cents int, my_bid_state text)
language plpgsql volatile security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_job same_day_jobs;
  v_n int;
begin
  if not same_day_caller('same_day_candidates', 'company') then return; end if;
  select * into v_job from same_day_jobs where id = p_job_id and company_id = auth.uid();
  if not found or same_day_job_state(v_job) <> 'open' then
    perform same_day_log('access.denied', 'warn', 'same_day_candidates', '{}'::jsonb);
    return;
  end if;

  return query
  with hits as (
    select ps.person_id, array_agg(s.name order by s.name) as names
    from person_skills ps
    join same_day_job_skills js on js.skill_id = ps.skill_id and js.job_id = p_job_id
    join skills s on s.id = ps.skill_id
    group by ps.person_id
  )
  select a.handle, a.display_name, a.avatar_url, p.headline, h.names, w.min_rate_cents,
    (select max(ob.rate_cents) from same_day_bids ob join same_day_jobs oj on oj.id = ob.job_id
     where ob.worker_id = h.person_id and ob.status = 'pending' and same_day_job_state(oj) = 'open'),
    mb.id, mb.rate_cents,
    case when mb.id is null then null else same_day_bid_state(mb.status, v_job) end
  from hits h
  join same_day_workers w on w.person_id = h.person_id and w.available
  join people p on p.account_id = h.person_id
  join accounts a on a.id = h.person_id and a.account_type = 'person'
  left join same_day_bids mb on mb.job_id = p_job_id and mb.worker_id = h.person_id
  where not exists (select 1 from account_disables d where d.account_id = h.person_id and d.enabled_at is null)
    and coalesce(mb.status, '') <> 'accepted'
    and not same_day_overlaps(h.person_id, v_job.starts_at, v_job.ends_at, p_job_id)
  order by cardinality(h.names) desc, a.handle
  limit least(greatest(coalesce(p_limit, 30), 1), 50)
  offset greatest(coalesce(p_offset, 0), 0);

  get diagnostics v_n = row_count;
  perform same_day_log('same_day.scouted', 'info', 'same_day_candidates', jsonb_build_object('count', v_n));
end
$$;

-- ---------- 7. Bidding (owning company) ----------
-- Bid on a worker, or raise an earlier bid. Returns a fixed code:
--   'ok'         a new bid was placed
--   'raised'     an existing pending bid was raised
--   'denied'     not a company, or not the caller's job (one answer, so job ids can't be probed)
--   'closed' / 'full' / 'expired'   the job no longer takes bids
--   'invalid'    no rate, or a rate outside the bounds
--   'unknown'    no such person, or disabled, not available, or without any of the job's skills
--                (one answer for all, on purpose)
--   'hired'      they already accepted this job
--   'declined'   they declined this job's bid: the company can't keep asking
--   'overlap'    they are booked on an overlapping shift
--   'too_low'    below the job's posted rate or the worker's minimum, whichever is higher
--   'not_higher' a raise must be higher than the current bid
--   'limit'      the job already has 100 pending bids
create function place_same_day_bid(p_job_id uuid, p_handle text, p_rate_cents int)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_job same_day_jobs;
  v_state text;
  v_worker uuid;
  v_min int;
  v_bid same_day_bids;
  v_had boolean;
begin
  if not same_day_caller('place_same_day_bid', 'company') then return 'denied'; end if;
  -- Locks the job so a bid and an accept that fills the last slot can't cross.
  select * into v_job from same_day_jobs where id = p_job_id and company_id = auth.uid() for update;
  if not found then
    perform same_day_log('access.denied', 'warn', 'place_same_day_bid', '{}'::jsonb);
    return 'denied';
  end if;
  v_state := same_day_job_state(v_job);
  if v_state <> 'open' then return v_state; end if;
  if p_rate_cents is null or p_rate_cents not between 725 and 50000 then return 'invalid'; end if;

  select a.id, w.min_rate_cents into v_worker, v_min
  from accounts a
  join same_day_workers w on w.person_id = a.id and w.available
  where a.handle = p_handle and a.account_type = 'person'
    and not exists (select 1 from account_disables d where d.account_id = a.id and d.enabled_at is null)
    and exists (select 1 from person_skills ps join same_day_job_skills js on js.skill_id = ps.skill_id
                where ps.person_id = a.id and js.job_id = p_job_id);
  if v_worker is null then return 'unknown'; end if;

  select * into v_bid from same_day_bids where job_id = p_job_id and worker_id = v_worker for update;
  -- Kept in a variable: FOUND changes with every later statement.
  v_had := found;
  if v_had and v_bid.status = 'accepted' then return 'hired'; end if;
  if v_had and v_bid.status = 'declined' then return 'declined'; end if;
  if same_day_overlaps(v_worker, v_job.starts_at, v_job.ends_at, p_job_id) then return 'overlap'; end if;
  if p_rate_cents < greatest(v_job.rate_cents, v_min) then return 'too_low'; end if;

  if v_had and v_bid.status = 'pending' then
    if p_rate_cents <= v_bid.rate_cents then return 'not_higher'; end if;
    update same_day_bids set rate_cents = p_rate_cents, updated_at = now() where id = v_bid.id;
    perform same_day_log('same_day.bid_raised', 'info', 'place_same_day_bid', '{}'::jsonb);
    return 'raised';
  end if;

  if (select count(*) from same_day_bids where job_id = p_job_id and status = 'pending') >= 100 then
    return 'limit';
  end if;
  if v_had then
    -- A bid the company withdrew earlier: bid again on the same row.
    update same_day_bids set status = 'pending', rate_cents = p_rate_cents, updated_at = now(), responded_at = null
    where id = v_bid.id;
  else
    insert into same_day_bids (job_id, worker_id, rate_cents) values (p_job_id, v_worker, p_rate_cents);
  end if;
  perform same_day_log('same_day.bid_placed', 'info', 'place_same_day_bid', '{}'::jsonb);
  return 'ok';
exception when unique_violation then
  -- Two tabs bid on the same worker at the same moment: the other one won. Raise again if needed.
  return 'not_higher';
end
$$;

-- The owning company takes back a pending bid.
create function withdraw_same_day_bid(p_bid_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not same_day_caller('withdraw_same_day_bid', 'company') then return false; end if;
  update same_day_bids b set status = 'withdrawn', responded_at = now(), updated_at = now()
  from same_day_jobs j
  where b.id = p_bid_id and b.status = 'pending' and j.id = b.job_id and j.company_id = auth.uid();
  if not found then return false; end if;
  perform same_day_log('same_day.bid_withdrawn', 'info', 'withdraw_same_day_bid', '{}'::jsonb);
  return true;
end
$$;

-- ---------- 8. The worker's inbox and answer ----------
-- My bids: everything still waiting (whatever its shown state) and accepted shifts that haven't
-- ended more than a day ago. `clashes` is true for a pending bid whose shift overlaps one I already
-- accepted (accepting it would be refused).
create function get_my_same_day_bids()
returns table (bid_id uuid, company_handle text, company_name text, title text, description text,
               skills text[], rate_cents int, starts_at timestamptz, ends_at timestamptz,
               expires_at timestamptz, state text, clashes boolean, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select b.id, a.handle, c.name, j.title, j.description, same_day_skill_names(j.id), b.rate_cents,
    j.starts_at, j.ends_at, j.expires_at, same_day_bid_state(b.status, j),
    b.status = 'pending' and same_day_overlaps(b.worker_id, j.starts_at, j.ends_at, j.id),
    b.updated_at
  from same_day_bids b
  join same_day_jobs j on j.id = b.job_id
  join companies c on c.account_id = j.company_id
  join accounts a on a.id = j.company_id
  where b.worker_id = auth.uid()
    and (b.status = 'pending' or (b.status = 'accepted' and j.ends_at > now() - interval '1 day'))
    and not exists (select 1 from account_disables d where d.account_id = j.company_id and d.enabled_at is null)
  order by (same_day_bid_state(b.status, j) = 'pending') desc, j.starts_at, b.rate_cents desc
  limit 100
$$;

-- The worker answers. Returns 'accepted', 'declined', 'denied' (not a person / disabled), 'gone'
-- (no such pending bid of mine), 'closed' / 'full' / 'expired' (the job no longer takes answers),
-- or 'overlap' (I already accepted an overlapping shift). Declining always works while pending.
create function respond_same_day_bid(p_bid_id uuid, p_accept boolean)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_bid same_day_bids;
  v_job same_day_jobs;
  v_state text;
begin
  if not same_day_caller('respond_same_day_bid', 'person') then return 'denied'; end if;
  select * into v_bid from same_day_bids where id = p_bid_id and worker_id = auth.uid() and status = 'pending';
  if not found then return 'gone'; end if;
  -- Job first, then bid: the same lock order as place_same_day_bid, so the two can't deadlock.
  -- The job lock also makes "count accepted, then accept" safe when two workers take the last slot.
  select * into v_job from same_day_jobs where id = v_bid.job_id for update;
  select * into v_bid from same_day_bids where id = p_bid_id and status = 'pending' for update;
  if not found then return 'gone'; end if;

  if not coalesce(p_accept, false) then
    update same_day_bids set status = 'declined', responded_at = now(), updated_at = now() where id = p_bid_id;
    perform same_day_log('same_day.bid_declined', 'info', 'respond_same_day_bid', '{}'::jsonb);
    return 'declined';
  end if;

  v_state := same_day_job_state(v_job);
  if v_state <> 'open' then return v_state; end if;
  if same_day_overlaps(auth.uid(), v_job.starts_at, v_job.ends_at, v_job.id) then return 'overlap'; end if;
  update same_day_bids set status = 'accepted', responded_at = now(), updated_at = now() where id = p_bid_id;
  perform same_day_log('same_day.bid_accepted', 'info', 'respond_same_day_bid', '{}'::jsonb);
  return 'accepted';
end
$$;

-- ---------- 9. Permissions: signed-in users may call the public functions, nobody else ----------
revoke execute on function get_my_same_day_settings() from public, anon;
revoke execute on function set_my_same_day_settings(boolean, int) from public, anon;
revoke execute on function create_same_day_job(text, text, int, int, timestamptz, timestamptz, int, text[]) from public, anon;
revoke execute on function close_same_day_job(uuid) from public, anon;
revoke execute on function get_my_same_day_jobs() from public, anon;
revoke execute on function get_same_day_job(uuid) from public, anon;
revoke execute on function get_same_day_job_workers(uuid) from public, anon;
revoke execute on function same_day_candidates(uuid, int, int) from public, anon;
revoke execute on function place_same_day_bid(uuid, text, int) from public, anon;
revoke execute on function withdraw_same_day_bid(uuid) from public, anon;
revoke execute on function get_my_same_day_bids() from public, anon;
revoke execute on function respond_same_day_bid(uuid, boolean) from public, anon;
grant execute on function get_my_same_day_settings() to authenticated;
grant execute on function set_my_same_day_settings(boolean, int) to authenticated;
grant execute on function create_same_day_job(text, text, int, int, timestamptz, timestamptz, int, text[]) to authenticated;
grant execute on function close_same_day_job(uuid) to authenticated;
grant execute on function get_my_same_day_jobs() to authenticated;
grant execute on function get_same_day_job(uuid) to authenticated;
grant execute on function get_same_day_job_workers(uuid) to authenticated;
grant execute on function same_day_candidates(uuid, int, int) to authenticated;
grant execute on function place_same_day_bid(uuid, text, int) to authenticated;
grant execute on function withdraw_same_day_bid(uuid) to authenticated;
grant execute on function get_my_same_day_bids() to authenticated;
grant execute on function respond_same_day_bid(uuid, boolean) to authenticated;
