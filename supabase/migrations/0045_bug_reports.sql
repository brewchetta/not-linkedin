-- "Report a bug": signed-in people and companies can report problems with the site; staff read and
-- triage the reports in the admin panel; the reporter can follow the status of their own reports.
-- Plan: docs/plans/report-a-bug.md.
--
-- What this migration adds
--   1. `bug_reports`: one row per report (the text, a reporter-chosen severity, a few automatic
--      facts about where it happened, and the staff side: status, severity, private note, message
--      to the reporter, "duplicate of").
--   2. `create_bug_report`: the ONLY way to file one. It checks the account (signed in, not banned or
--      disabled), the lengths, a rate limit (5 an hour, 15 a day, at most 20 open) and runs the
--      language screen as a SOFT flag (the report is saved either way, see below).
--   3. `get_my_bug_reports` / `get_my_bug_report`: a reporter reads ONLY their own reports, and only
--      the columns meant for them (never the staff note, staff severity, GitHub link or language flag).
--   4. `admin_*` functions: the queue, one report with similar ones, counts, and the single writer
--      `admin_update_bug_report`. Each checks `site_admins` INSIDE the database.
--   5. `prune_bug_reports`: closed reports are deleted a year after they were closed (spam after 30
--      days), daily via pg_cron.
--   6. Three alert-rule rows for the security log (a flood of reports, a security-flagged report).
--
-- Decisions (see the plan)
--   - Same privacy approach as 0022 / 0027 / 0028: RLS on, no policy, no grants for users; everything
--     goes through `security definer` functions with a pinned search_path.
--   - What is attached automatically is deliberately small: a NORMALISED page route (no query string,
--     ids replaced by `:id`), the site version, the environment, a coarse browser class, which site
--     look the account sees. Never an email, an IP address, the raw user agent or any form body.
--   - The language screen does NOT block a report (people file bugs when they are angry, and only
--     staff read these): it stores the category in `screen_category` so staff see a tag.
--   - A duplicate does not copy the root's outcome into its own row: the reporter-facing function
--     returns the ROOT's status and message next to it, so reopening a root is reflected at once.
--
-- Error codes of the user-callable functions
--   42501  not signed in
--   NL001  banned or disabled account
--   NL020  filing too fast (5 an hour or 15 a day)
--   NL021  too many open reports (20)
--   23514  a field broke a rule (empty, too long, unknown severity)
--   23505  the very same report was already sent

-- ---------- 1. The table ----------
create table bug_reports (
  id bigint generated always as identity primary key,
  -- Reports go with the account when it is deleted (privacy over history).
  reporter_id uuid not null references accounts (id) on delete cascade,
  -- The words. The limits are the same numbers as MAX_* in src/lib/bug-report.ts (a drift test reads
  -- this file). `expected` and `steps` are optional (NULL = left empty).
  title text not null check (char_length(title) between 1 and 120),
  actual text not null check (char_length(actual) between 1 and 2000),
  expected text check (char_length(expected) between 1 and 500),
  steps text check (char_length(steps) between 1 and 1500),
  reporter_severity text not null check (reporter_severity in ('cosmetic', 'annoying', 'blocked')),
  -- "This might be a security or privacy problem". Such a report is never forwarded anywhere.
  is_security boolean not null default false,
  -- Where it happened, normalised (a path only; ids and handles replaced by :id / :handle).
  page_route text check (char_length(page_route) <= 120 and page_route ~ '^/[A-Za-z0-9/_:.-]*$'),
  app_version text check (char_length(app_version) <= 40),
  client_class text check (char_length(client_class) <= 60),
  site_look text not null check (site_look in ('worker', 'corporate')),
  -- Development and production share the hosted project, so every row says which it came from.
  environment text not null check (environment in ('development', 'production', 'test')),
  -- The soft language flag (a category of blocked_terms) or NULL. Staff only.
  screen_category text check (screen_category in ('slur', 'hate', 'threat', 'profanity', 'sexual')),
  -- The staff side.
  status text not null default 'new' check (status in
    ('new', 'triaged', 'in_progress', 'fixed', 'wont_fix', 'cannot_reproduce', 'duplicate', 'spam')),
  admin_severity text check (admin_severity in ('low', 'medium', 'high', 'critical')),
  admin_note text check (char_length(admin_note) between 1 and 1000),
  reporter_message text check (char_length(reporter_message) between 1 and 1000),
  -- Always the ROOT report (the function collapses chains). SET NULL so deleting a root (its
  -- reporter's account, or the prune job) never blocks anything; a duplicate with no root left is
  -- simply shown as "merged with another report".
  duplicate_of bigint references bug_reports (id) on delete set null,
  github_issue_url text check (github_issue_url ~ '^https://github\.com/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/issues/[0-9]+$'
                               and char_length(github_issue_url) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references accounts (id) on delete set null,
  check (duplicate_of is null or status = 'duplicate'),
  check (duplicate_of is distinct from id),
  -- Open = new, triaged, in_progress. Anything else is closed and has a closing time.
  check ((status in ('new', 'triaged', 'in_progress')) = (resolved_at is null))
);
create index bug_reports_queue on bug_reports (status, created_at);
create index bug_reports_reporter on bug_reports (reporter_id, created_at desc);
create index bug_reports_route on bug_reports (page_route, created_at);
create index bug_reports_duplicates on bug_reports (duplicate_of) where duplicate_of is not null;
-- The same text from the same person twice (a double click, a script) is refused, not stored twice.
create unique index bug_reports_no_resend on bug_reports (reporter_id, md5(title || '|' || actual));

alter table bug_reports enable row level security;
revoke all on bug_reports from anon, authenticated;

-- ---------- 2. Filing a report ----------
create function create_bug_report(
  p_title text,
  p_actual text,
  p_expected text,
  p_steps text,
  p_severity text,
  p_is_security boolean,
  p_page_route text,
  p_app_version text,
  p_client_class text,
  p_environment text
)
returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_type text;
  v_title text := regexp_replace(coalesce(p_title, ''), '^\s+|\s+$', '', 'g');
  v_actual text := regexp_replace(coalesce(p_actual, ''), '^\s+|\s+$', '', 'g');
  v_expected text := nullif(regexp_replace(coalesce(p_expected, ''), '^\s+|\s+$', '', 'g'), '');
  v_steps text := nullif(regexp_replace(coalesce(p_steps, ''), '^\s+|\s+$', '', 'g'), '');
  v_route text := nullif(btrim(coalesce(p_page_route, '')), '');
  v_screen text;
  v_id bigint;
begin
  if v_uid is null then
    raise exception 'sign in to report a bug' using errcode = '42501';
  end if;
  select account_type::text into v_type from accounts where id = v_uid;
  if v_type is null then
    raise exception 'sign in to report a bug' using errcode = '42501';
  end if;
  perform assert_can_take_part(v_uid);

  if v_title = '' or char_length(v_title) > 120
     or v_actual = '' or char_length(v_actual) > 2000
     or char_length(coalesce(v_expected, '')) > 500
     or char_length(coalesce(v_steps, '')) > 1500
     or p_severity is null or p_severity not in ('cosmetic', 'annoying', 'blocked')
     or p_environment is null or p_environment not in ('development', 'production', 'test') then
    raise exception 'the report breaks a rule' using errcode = '23514';
  end if;
  -- A route that doesn't look like one is dropped, never an error: it is only context.
  if v_route is not null and (char_length(v_route) > 120 or v_route !~ '^/[A-Za-z0-9/_:.-]*$' or v_route like '//%') then
    v_route := null;
  end if;

  -- Rate limit, enforced HERE because anyone holding the public API key can call this function
  -- directly. Serialise one account's filings so two parallel requests can't both slip under it.
  perform pg_advisory_xact_lock(hashtextextended('bug-report:' || v_uid::text, 0));
  if (select count(*) from bug_reports where reporter_id = v_uid and created_at > now() - interval '1 hour') >= 5
     or (select count(*) from bug_reports where reporter_id = v_uid and created_at > now() - interval '1 day') >= 15 then
    raise exception 'filing reports too fast' using errcode = 'NL020';
  end if;
  if (select count(*) from bug_reports where reporter_id = v_uid and status in ('new', 'triaged', 'in_progress')) >= 20 then
    raise exception 'too many open reports' using errcode = 'NL021';
  end if;

  -- The language screen as a SOFT flag: the report is saved either way (see the header).
  v_screen := screen_text(v_title || E'\n' || v_actual || E'\n' || coalesce(v_steps, '') || E'\n' || coalesce(v_expected, ''));

  insert into bug_reports (reporter_id, title, actual, expected, steps, reporter_severity, is_security,
                           page_route, app_version, client_class, site_look, environment, screen_category)
  values (v_uid, v_title, v_actual, v_expected, v_steps, p_severity, coalesce(p_is_security, false),
          v_route, left(nullif(btrim(coalesce(p_app_version, '')), ''), 40),
          left(nullif(btrim(coalesce(p_client_class, '')), ''), 60),
          case when v_type = 'company' then 'corporate' else 'worker' end,
          p_environment, v_screen)
  returning id into v_id;
  return v_id;
end
$$;

-- ---------- 3. A reporter reads their own reports ----------
-- Only the caller's rows, only the columns meant for them. For a duplicate, `root_status` and
-- `root_message` are the ROOT report's, so the reporter sees how the problem they hit ended up.
create function get_my_bug_reports(p_limit int, p_offset int)
returns table (
  id bigint, total_count bigint, title text, reporter_severity text, is_security boolean,
  page_route text, status text, reporter_message text, root_status text, root_message text,
  created_at timestamptz, updated_at timestamptz
)
language sql stable security definer set search_path = public as $$
  select b.id, count(*) over () as total_count, b.title, b.reporter_severity, b.is_security,
         b.page_route, b.status, b.reporter_message, r.status, r.reporter_message,
         b.created_at, b.updated_at
  from bug_reports b
  left join bug_reports r on r.id = b.duplicate_of
  where b.reporter_id = auth.uid()
  order by b.created_at desc, b.id desc
  limit greatest(least(coalesce(p_limit, 20), 50), 1)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

create function get_my_bug_report(p_id bigint)
returns table (
  id bigint, title text, actual text, expected text, steps text, reporter_severity text, is_security boolean,
  page_route text, status text, reporter_message text, root_status text, root_message text,
  created_at timestamptz, updated_at timestamptz
)
language sql stable security definer set search_path = public as $$
  select b.id, b.title, b.actual, b.expected, b.steps, b.reporter_severity, b.is_security,
         b.page_route, b.status, b.reporter_message, r.status, r.reporter_message,
         b.created_at, b.updated_at
  from bug_reports b
  left join bug_reports r on r.id = b.duplicate_of
  where b.id = p_id and b.reporter_id = auth.uid()
$$;

-- ---------- 4. Staff ----------
-- The queue. Tabs: open (new, triaged, in_progress), security (open and flagged as a security
-- problem), closed (fixed, won't fix, can't reproduce, duplicate), spam.
create function admin_get_bug_reports(p_tab text, p_limit int, p_offset int)
returns table (
  id bigint, total_count bigint, title text, page_route text, status text, reporter_severity text,
  admin_severity text, is_security boolean, screen_category text, environment text,
  created_at timestamptz, updated_at timestamptz,
  reporter_id uuid, reporter_handle text, reporter_name text, reporter_type text
)
language sql stable security definer set search_path = public as $$
  with matching as (
    select b.*
    from bug_reports b
    where is_site_admin()
      and case coalesce(p_tab, 'open')
            when 'open' then b.status in ('new', 'triaged', 'in_progress')
            when 'security' then b.is_security and b.status in ('new', 'triaged', 'in_progress')
            when 'closed' then b.status in ('fixed', 'wont_fix', 'cannot_reproduce', 'duplicate')
            when 'spam' then b.status = 'spam'
            else false
          end
  )
  -- ONE select does the join, the count, the order and the page: ordering in a sub-query and joining
  -- afterwards may shuffle the rows (the window function runs before ORDER BY and LIMIT, so
  -- `total_count` is the whole list's size, not the page's).
  select m.id, count(*) over () as total_count, m.title, m.page_route, m.status, m.reporter_severity,
         m.admin_severity, m.is_security, m.screen_category, m.environment, m.created_at, m.updated_at,
         m.reporter_id, a.handle, a.display_name, a.account_type::text
    from matching m join accounts a on a.id = m.reporter_id
    order by
      -- open lists: security first, then staff severity, then what the reporter said, then oldest
      case when m.status in ('new', 'triaged', 'in_progress') and m.is_security then 0 else 1 end,
      case when m.status in ('new', 'triaged', 'in_progress')
           then coalesce(array_position(array['critical', 'high', 'medium', 'low'], m.admin_severity), 5) else 0 end,
      case when m.status in ('new', 'triaged', 'in_progress')
           then array_position(array['blocked', 'annoying', 'cosmetic'], m.reporter_severity) else 0 end,
      case when m.status in ('new', 'triaged', 'in_progress') then m.created_at else '-infinity'::timestamptz end,
      m.updated_at desc, m.id
    limit greatest(least(coalesce(p_limit, 20), 50), 1)
    offset greatest(coalesce(p_offset, 0), 0)
$$;

-- One report in full, with who filed it (no email: the account page has what staff need) and the
-- other reports on the same page route from the last 90 days.
create function admin_get_bug_report(p_id bigint)
returns table (
  id bigint, title text, actual text, expected text, steps text, reporter_severity text, is_security boolean,
  page_route text, app_version text, client_class text, site_look text, environment text,
  screen_category text, status text, admin_severity text, admin_note text, reporter_message text,
  duplicate_of bigint, github_issue_url text,
  created_at timestamptz, updated_at timestamptz, resolved_at timestamptz,
  reporter_id uuid, reporter_handle text, reporter_name text, reporter_type text,
  reporter_total bigint, reporter_spam bigint, duplicate_count bigint, similar jsonb
)
language sql stable security definer set search_path = public as $$
  select b.id, b.title, b.actual, b.expected, b.steps, b.reporter_severity, b.is_security,
         b.page_route, b.app_version, b.client_class, b.site_look, b.environment,
         b.screen_category, b.status, b.admin_severity, b.admin_note, b.reporter_message,
         b.duplicate_of, b.github_issue_url,
         b.created_at, b.updated_at, b.resolved_at,
         a.id, a.handle, a.display_name, a.account_type::text,
         (select count(*) from bug_reports x where x.reporter_id = b.reporter_id),
         (select count(*) from bug_reports x where x.reporter_id = b.reporter_id and x.status = 'spam'),
         (select count(*) from bug_reports x where x.duplicate_of = b.id),
         coalesce((
           select jsonb_agg(jsonb_build_object('id', s.id, 'title', s.title, 'status', s.status,
                                               'created_at', s.created_at) order by s.created_at desc)
           from (
             select x.id, x.title, x.status, x.created_at
             from bug_reports x
             where b.page_route is not null and x.page_route = b.page_route and x.id <> b.id
               and x.created_at > now() - interval '90 days'
             order by x.created_at desc
             limit 10
           ) s
         ), '[]'::jsonb)
  from bug_reports b join accounts a on a.id = b.reporter_id
  where is_site_admin() and b.id = p_id
$$;

-- Numbers for the tabs and the dashboard tile. One row; zeros for a non-admin.
create function admin_bug_report_counts()
returns table (open_count bigint, new_count bigint, security_count bigint, closed_count bigint, spam_count bigint)
language sql stable security definer set search_path = public as $$
  select count(*) filter (where b.status in ('new', 'triaged', 'in_progress')),
         count(*) filter (where b.status = 'new'),
         count(*) filter (where b.is_security and b.status in ('new', 'triaged', 'in_progress')),
         count(*) filter (where b.status in ('fixed', 'wont_fix', 'cannot_reproduce', 'duplicate')),
         count(*) filter (where b.status = 'spam')
  from bug_reports b
  where is_site_admin()
$$;

-- The one staff writer. Everything about a report that staff can change goes through here.
--   p_status       any of the eight statuses
--   p_severity     NULL or low / medium / high / critical
--   p_note         private note (NULL or empty = none)
--   p_message      what the reporter sees (NULL or empty = the page's default sentence)
--   p_duplicate_of the report this duplicates (required for status 'duplicate', ignored otherwise);
--                  it is resolved to the ROOT, so there are never chains
--   p_github_url   NULL/empty or an https://github.com/<owner>/<repo>/issues/<n> link
-- Errors: 42501 not staff, P0002 unknown report, 23514 a rule was broken.
create function admin_update_bug_report(
  p_id bigint, p_status text, p_severity text, p_note text, p_message text,
  p_duplicate_of bigint, p_github_url text
)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := assert_site_admin();
  v_old text;
  v_note text := nullif(regexp_replace(coalesce(p_note, ''), '^\s+|\s+$', '', 'g'), '');
  v_message text := nullif(regexp_replace(coalesce(p_message, ''), '^\s+|\s+$', '', 'g'), '');
  v_url text := nullif(btrim(coalesce(p_github_url, '')), '');
  v_root bigint;
  v_open constant text[] := array['new', 'triaged', 'in_progress'];
begin
  select status into v_old from bug_reports where id = p_id for update;
  if not found then
    raise exception 'no such report' using errcode = 'P0002';
  end if;
  if p_status is null or p_status not in
       ('new', 'triaged', 'in_progress', 'fixed', 'wont_fix', 'cannot_reproduce', 'duplicate', 'spam')
     or (p_severity is not null and p_severity not in ('low', 'medium', 'high', 'critical'))
     or char_length(coalesce(v_note, '')) > 1000
     or char_length(coalesce(v_message, '')) > 1000
     or (v_url is not null and (char_length(v_url) > 200
         or v_url !~ '^https://github\.com/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/issues/[0-9]+$')) then
    raise exception 'the update breaks a rule' using errcode = '23514';
  end if;

  if p_status = 'duplicate' then
    -- Resolve to the root: the report it points at, or that report's own root.
    select coalesce(x.duplicate_of, x.id) into v_root from bug_reports x where x.id = p_duplicate_of;
    if v_root is null then
      raise exception 'no such report to link to' using errcode = 'P0002';
    end if;
    if v_root = p_id or exists (select 1 from bug_reports x where x.id = v_root and x.status = 'spam') then
      raise exception 'cannot link a report to itself or to spam' using errcode = '23514';
    end if;
    -- Anything that was a duplicate OF this report now points at the new root.
    update bug_reports set duplicate_of = v_root, updated_at = now() where duplicate_of = p_id;
  else
    v_root := null;
  end if;

  update bug_reports set
    status = p_status,
    admin_severity = p_severity,
    admin_note = v_note,
    reporter_message = v_message,
    duplicate_of = v_root,
    github_issue_url = v_url,
    updated_at = now(),
    -- A report that stays closed keeps its first closing time; a reopened one has none.
    resolved_at = case
      when p_status = any (v_open) then null
      else coalesce(resolved_at, now()) end,
    resolved_by = case when p_status = any (v_open) then null else v_uid end
  where id = p_id;
end
$$;

-- ---------- 5. Retention ----------
-- Closed reports are deleted 365 days after they were closed, spam after 30. A root that still has
-- duplicates waits for them (they go on their own clock). Service role / cron only.
create function prune_bug_reports()
returns bigint
language plpgsql security definer set search_path = public as $$
declare v_n bigint;
begin
  delete from bug_reports b
  where ((b.status in ('fixed', 'wont_fix', 'cannot_reproduce', 'duplicate') and b.resolved_at < now() - interval '365 days')
      or (b.status = 'spam' and b.resolved_at < now() - interval '30 days'))
    and not exists (select 1 from bug_reports d where d.duplicate_of = b.id);
  get diagnostics v_n = row_count;
  return v_n;
end
$$;
revoke execute on function prune_bug_reports() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('prune-bug-reports', '37 4 * * *', 'select public.prune_bug_reports()');
  end if;
end
$$;

-- ---------- 6. Who may call what ----------
revoke execute on function create_bug_report(text, text, text, text, text, boolean, text, text, text, text) from public, anon;
revoke execute on function get_my_bug_reports(int, int) from public, anon;
revoke execute on function get_my_bug_report(bigint) from public, anon;
revoke execute on function admin_get_bug_reports(text, int, int) from public, anon;
revoke execute on function admin_get_bug_report(bigint) from public, anon;
revoke execute on function admin_bug_report_counts() from public, anon;
revoke execute on function admin_update_bug_report(bigint, text, text, text, text, bigint, text) from public, anon;
grant execute on function create_bug_report(text, text, text, text, text, boolean, text, text, text, text) to authenticated;
grant execute on function get_my_bug_reports(int, int) to authenticated;
grant execute on function get_my_bug_report(bigint) to authenticated;
grant execute on function admin_get_bug_reports(text, int, int) to authenticated;
grant execute on function admin_get_bug_report(bigint) to authenticated;
grant execute on function admin_bug_report_counts() to authenticated;
grant execute on function admin_update_bug_report(bigint, text, text, text, text, bigint, text) to authenticated;

-- ---------- 7. Alert rules (tunable with an UPDATE, no deploy) ----------
insert into security_alert_rules
  (rule, description, event_types, subject_filter, group_by, threshold, window_minutes, severity)
values
  ('bug_report_flood',
   'One account filed or tried to file many bug reports: spam, or a script.',
   array['bug_report.created', 'bug_report.rate_limited'], null, 'actor_id', 10, 60, 'warn'),
  ('bug_report_source_flood',
   'Many bug reports from ONE place, across accounts.',
   array['bug_report.created', 'bug_report.rate_limited'], null, 'ip_hash', 20, 60, 'warn'),
  ('security_bug_reported',
   'A member says a bug report is a security or privacy problem: read it today.',
   array['bug_report.security_flagged'], null, 'none', 1, 60, 'warn');
