-- Security logging and alerting (security audit finding F8: "no security logging, audit trail
-- or alerting anywhere").
--
-- THE PROBLEM
-- Until now nothing recorded failed sign-ins, refused actions, used-up API budgets or failing
-- outside services. If an account was taken over, reviews were stuffed or someone drained our
-- FEC/Unsplash/Claude quotas, we would not notice, and afterwards we could not work out what
-- had happened.
--
-- WHAT THIS MIGRATION ADDS
--   1. `security_events`: an append-only list of security-relevant things that happened
--      (written by src/lib/security-events.ts, one row per event).
--   2. `security_alert_rules`: the "suspicious pattern" rules, stored as ROWS so they can be
--      tuned with a plain UPDATE (no code change, no deploy).
--   3. `security_alerts`: what the rules found. This is our "dashboard": look at it in the
--      Supabase Table editor, or run `npm run security:report`.
--   4. `detect_security_alerts()`: checks every rule against recent events. pg_cron runs it
--      every 5 minutes.
--   5. `prune_security_events()`: deletes old events (we keep 90 days), run daily by pg_cron.
--   6. `get_match_candidates()` now logs every call (the candidate list is the most sensitive
--      thing a company account can read).
--
-- WHO CAN SEE THIS
-- Nobody but our server. Like the cache tables (0005, 0008, 0011, 0014): Row Level Security is
-- on, there are NO policies and NO grants for `anon` / `authenticated`, so the Supabase API
-- refuses every read and write from a browser. Only the service-role key (server code, the
-- report script, the Supabase dashboard) can touch it. A log that users could read would be a
-- privacy leak; a log that users could write to could be faked or flooded.
--
-- PRIVACY RULES FOR WHAT GOES IN HERE (enforced in src/lib/security-log.ts)
--   * no raw email addresses or IP addresses: only keyed fingerprints ("hashes"), which let us
--     count repeats ("30 failures from the same place") without storing who or where;
--   * never the value of `is_job_seeking` / `open_to_matches`;
--   * review events never say WHICH company or review (that would undo the anonymity work of
--     migration 0013 for anyone who can read the log).

-- ---------- 1. Events ----------
create table security_events (
  -- `generated always as identity`: Postgres numbers the rows itself, in order.
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  -- Which copy of the app wrote it. Development and production currently share one hosted
  -- database (audit F21), so this keeps test noise apart from real alerts.
  environment text not null default 'development'
    check (environment in ('development', 'production', 'test')),
  -- What happened, as "area.what", e.g. 'auth.signin_failed'. The list of known types lives
  -- in src/lib/security-log.ts; the CHECK only enforces the shape.
  event_type text not null check (event_type ~ '^[a-z_]+\.[a-z_]+$' and char_length(event_type) <= 60),
  severity text not null default 'info' check (severity in ('info', 'warn', 'error')),
  -- The signed-in user who caused it, if any. Deliberately NOT a foreign key: the log must
  -- survive the account being deleted (that is exactly when you may need it).
  actor_id uuid,
  -- Keyed fingerprints (HMAC-SHA256, see hashIdentifier in src/lib/security-log.ts).
  ip_hash text check (char_length(ip_hash) <= 64),
  email_hash text check (char_length(email_hash) <= 64),
  -- A short label for WHAT was involved: a budget name, an outside service, a page path...
  subject text check (char_length(subject) <= 200),
  -- A few extra facts (HTTP status, error code...). Capped so one event can't be huge.
  details jsonb not null default '{}'::jsonb check (pg_column_size(details) <= 4096)
);

-- The detector asks "events of type X in the last N minutes", and the pruner "events older
-- than 90 days"; these two indexes make both fast.
create index security_events_type_time on security_events (event_type, created_at desc);
create index security_events_time on security_events (created_at);

alter table security_events enable row level security;
revoke all on security_events from anon, authenticated;

-- Append-only: once written, an event can't be changed (only deleted by the pruner). A trigger
-- applies to EVERYONE, including the service role, which skips RLS but not triggers.
-- (Honest limit: someone holding the service-role key can still DELETE rows. Logs that must
-- survive a stolen key have to be copied somewhere else as well, e.g. the host's log
-- collection, which is why src/lib/security-events.ts also prints every event to stdout.)
create function security_events_append_only() returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'security_events is append-only';
end
$$;

create trigger security_events_no_update
  before update on security_events
  for each row execute function security_events_append_only();

-- ---------- 2. Alert rules (the tuning knobs) ----------
-- A rule says: "if at least `threshold` events of these types happen within `window_minutes`
-- for the same `group_by` value, raise an alert". Change a number with e.g.
--   update security_alert_rules set threshold = 15 where rule = 'brute_force_account';
create table security_alert_rules (
  rule text primary key check (rule ~ '^[a-z_]+$'),
  description text not null,
  enabled boolean not null default true,
  -- Which event types count towards this rule.
  event_types text[] not null check (cardinality(event_types) between 1 and 10),
  -- Optional: only count events with exactly this subject (e.g. one budget's name).
  subject_filter text,
  -- What "the same source" means for this rule. 'none' = everything counts together.
  group_by text not null check (group_by in ('ip_hash', 'email_hash', 'actor_id', 'subject', 'none')),
  threshold integer not null check (threshold >= 1),
  window_minutes integer not null check (window_minutes between 1 and 10080), -- max 1 week
  severity text not null check (severity in ('warn', 'critical'))
);

alter table security_alert_rules enable row level security;
revoke all on security_alert_rules from anon, authenticated;

-- The starting rules. The numbers are deliberately conservative (few false alarms); see the
-- "Security logging" section of CLAUDE.md for how to tune them. Several rules count the
-- "rate limited" events too: once the sign-in limits (audit F7) kick in, a guesser stops
-- producing "failed" events and produces "rate limited" ones instead.
insert into security_alert_rules
  (rule, description, event_types, subject_filter, group_by, threshold, window_minutes, severity)
values
  ('brute_force_account',
   'Many failed or refused sign-ins for ONE account: someone may be guessing its password.',
   array['auth.signin_failed', 'auth.signin_rate_limited'], null, 'email_hash', 10, 15, 'critical'),
  ('brute_force_source',
   'Many failed or refused sign-ins from ONE place, across accounts: credential stuffing.',
   array['auth.signin_failed', 'auth.signin_rate_limited'], null, 'ip_hash', 30, 15, 'critical'),
  ('signup_burst',
   'Many sign-ups from one place: fake accounts (e.g. fake companies, audit F2).',
   array['auth.signup', 'auth.signup_rate_limited'], null, 'ip_hash', 5, 60, 'warn'),
  ('budget_exhausted',
   'A SHARED outside-call budget ran out: someone may be draining a quota (audit F6).',
   array['budget.shared_exhausted'], null, 'subject', 1, 15, 'warn'),
  ('company_mapping_churn',
   'A company keeps hitting its daily limit for ticker/industry/FEC changes.',
   array['budget.account_limited'], 'company-settings', 'actor_id', 3, 1440, 'warn'),
  ('access_denied_spike',
   'One account keeps being refused: it may be probing other users'' data.',
   array['access.denied'], null, 'actor_id', 5, 60, 'warn'),
  ('candidate_harvest',
   'One company opened candidate matches for many jobs quickly: bulk listing of opted-in people.',
   array['candidates.viewed'], null, 'actor_id', 20, 60, 'warn'),
  ('server_error_spike',
   'Many server errors in a short time: something broke, or someone is triggering crashes.',
   array['app.error'], null, 'none', 20, 10, 'critical'),
  ('outside_api_failures',
   'An outside service (FEC, CNBC, Unsplash, JobYap, Claude) keeps failing: blocked or down.',
   array['external.failed'], null, 'subject', 5, 60, 'warn');

-- ---------- 3. Alerts ----------
create table security_alerts (
  id bigint generated always as identity primary key,
  rule text not null references security_alert_rules (rule) on update cascade on delete cascade,
  environment text not null,
  -- The fingerprint / account id / subject the events had in common ('' for group_by 'none').
  group_value text not null default '',
  severity text not null,
  -- The most events seen inside ONE window while this alert was open.
  peak_count integer not null,
  first_seen timestamptz not null,
  last_seen timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- A person sets these when they have looked at the alert:
  --   update security_alerts set acknowledged_at = now(), notes = 'false alarm: load test' where id = 12;
  -- Write in `notes` whether it was real; that is the data you tune the rules with.
  acknowledged_at timestamptz,
  notes text check (char_length(notes) <= 2000)
);

-- At most ONE open (unacknowledged) alert per rule + environment + source. More matching
-- events update that alert instead of creating a pile of duplicates. ("where ..." makes this
-- a PARTIAL index: acknowledged alerts don't count, so the same source can alert again later.)
create unique index security_alerts_one_open
  on security_alerts (rule, environment, group_value)
  where acknowledged_at is null;
create index security_alerts_last_seen on security_alerts (last_seen desc);

alter table security_alerts enable row level security;
revoke all on security_alerts from anon, authenticated;

-- ---------- 4. The detector ----------
-- Goes through every enabled rule, counts matching recent events per source, and creates or
-- updates an alert wherever the count reaches the threshold. Returns how many NEW alerts it
-- opened. Safe to run as often as you like (running it twice changes nothing new).
create function detect_security_alerts() returns integer
language plpgsql
volatile
set search_path = public
as $$
declare
  r security_alert_rules;
  new_alerts integer := 0;
  n integer;
begin
  for r in select * from security_alert_rules where enabled loop
    with matching as (
      -- Recent events of this rule's types, each labelled with the value we group by.
      select
        e.environment,
        case r.group_by
          when 'ip_hash' then e.ip_hash
          when 'email_hash' then e.email_hash
          when 'actor_id' then e.actor_id::text
          when 'subject' then e.subject
          else ''
        end as group_value,
        e.created_at
      from security_events e
      where e.event_type = any (r.event_types)
        and (r.subject_filter is null or e.subject = r.subject_filter)
        and e.created_at > now() - make_interval(mins => r.window_minutes)
    ),
    fresh as (
      -- Ignore events from before the last time someone acknowledged this same alert, so
      -- acknowledging it doesn't make the very same events raise it again 5 minutes later.
      select m.*
      from matching m
      where m.group_value is not null -- e.g. no IP known (local dev): can't group, skip
        and m.created_at > coalesce(
          (select max(a.acknowledged_at) from security_alerts a
            where a.rule = r.rule and a.environment = m.environment and a.group_value = m.group_value),
          '-infinity'::timestamptz)
    ),
    grouped as (
      select environment, group_value, count(*)::integer as cnt,
             min(created_at) as first_seen, max(created_at) as last_seen
      from fresh
      group by environment, group_value
      having count(*) >= r.threshold
    ),
    upserted as (
      insert into security_alerts as a
        (rule, environment, group_value, severity, peak_count, first_seen, last_seen)
      select r.rule, g.environment, g.group_value, r.severity, g.cnt, g.first_seen, g.last_seen
      from grouped g
      on conflict (rule, environment, group_value) where acknowledged_at is null
      do update set
        peak_count = greatest(a.peak_count, excluded.peak_count),
        last_seen = greatest(a.last_seen, excluded.last_seen),
        updated_at = now()
      -- xmax = 0 only for a freshly INSERTED row (a Postgres detail), so this tells new
      -- alerts apart from updated ones.
      returning (xmax = 0) as inserted
    )
    select count(*) filter (where inserted) into n from upserted;
    new_alerts := new_alerts + n;
  end loop;
  return new_alerts;
end
$$;

-- ---------- 5. Retention ----------
-- Logs are personal-ish data (account ids, fingerprints), so we don't keep them forever:
-- events 90 days, alerts a year after someone acknowledged them.
create function prune_security_events() returns void
language sql
volatile
set search_path = public
as $$
  delete from security_events where created_at < now() - interval '90 days';
  delete from security_alerts where acknowledged_at < now() - interval '365 days';
$$;

-- Only the server / dashboard may run these. New functions are executable by PUBLIC by
-- default in Postgres, so revoke that explicitly (same pattern as 0008, 0011 and 0014).
revoke execute on function detect_security_alerts() from public, anon, authenticated;
revoke execute on function prune_security_events() from public, anon, authenticated;
revoke execute on function security_events_append_only() from public, anon, authenticated;
grant execute on function detect_security_alerts() to service_role;
grant execute on function prune_security_events() to service_role;

-- ---------- 6. Log every use of the candidate list ----------
-- get_match_candidates() (migration 0006) hands a company the WHOLE list of opted-in people
-- in one call, and anyone can make a company account (audit F2). So each call is worth a log
-- line, and it has to be logged HERE, inside the database: someone harvesting the list would
-- call the function straight through the Supabase API, never through our pages.
--
-- Same function as in 0006, with two changes:
--   * a caller who isn't a company is logged as `access.denied` (before: silently got nothing);
--   * a company's call is logged as `candidates.viewed` (the `candidate_harvest` alert counts these).
-- It must now be `volatile` (it writes a row) and plpgsql (it runs several statements).
-- The database can't tell development from production by itself, so the environment comes
-- from an optional setting, e.g. `alter database postgres set app.security_log_environment = 'production';`
create or replace function get_match_candidates()
returns table (id uuid, handle text, display_name text, avatar_url text, headline text, skills text[])
language plpgsql
security definer
set search_path = public
volatile
as $$
-- The output columns (id, handle, ...) are also variables inside this function; this line
-- says "a bare name means the table column", so the query below can't be misread.
#variable_conflict use_column
declare
  env text := coalesce(nullif(current_setting('app.security_log_environment', true), ''), 'development');
begin
  if not exists (select 1 from companies c where c.account_id = auth.uid()) then
    insert into security_events (environment, event_type, severity, actor_id, subject)
    values (env, 'access.denied', 'warn', auth.uid(), 'get_match_candidates');
    return; -- returns no rows, exactly like before
  end if;

  insert into security_events (environment, event_type, severity, actor_id, subject)
  values (env, 'candidates.viewed', 'info', auth.uid(), 'get_match_candidates');

  return query
  select
    a.id, a.handle, a.display_name, a.avatar_url, p.headline,
    coalesce(array_agg(s.name) filter (where s.name is not null), '{}')
  from people p
  join accounts a on a.id = p.account_id
  left join person_skills ps on ps.person_id = p.account_id
  left join skills s on s.id = ps.skill_id
  where p.open_to_matches
  group by a.id, a.handle, a.display_name, a.avatar_url, p.headline
  limit 500;
end
$$;

-- `create or replace` keeps the existing permissions; repeated here to be explicit (0006).
revoke execute on function get_match_candidates() from public, anon;
grant execute on function get_match_candidates() to authenticated;

-- ---------- 7. Run them on a schedule (pg_cron) ----------
-- pg_cron is Postgres's built-in "run this SQL every N minutes" scheduler; Supabase ships it
-- (free tier included). `cron.schedule` with a job NAME replaces an existing job of that name,
-- so re-running this is safe. If pg_cron isn't available (some local setups), nothing is
-- scheduled and you can run `select detect_security_alerts();` by hand instead.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule('detect-security-alerts', '*/5 * * * *', 'select public.detect_security_alerts()');
    perform cron.schedule('prune-security-events', '17 3 * * *', 'select public.prune_security_events()');
  else
    raise notice 'pg_cron is not available: run select detect_security_alerts(); yourself';
  end if;
end
$$;
