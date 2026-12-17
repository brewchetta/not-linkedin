-- 0044_admin_dashboard.sql: one read-only function behind the admin panel's dashboard (Overview) page.
--
-- WHAT: admin_get_dashboard() returns ONE jsonb document of COUNTS about the whole site (accounts, the board,
-- moderation queues, content, security alerts) plus a 14-day daily series and the busiest board categories.
-- WHY one function: the dashboard shows many numbers at once; one call keeps the page fast and lets every
-- number be taken from the same instant.
--
-- PRIVACY: it returns only counts and category names, never an account, a post, a report's text or a
-- reviewer (reviews are only COUNTED, as a total, never per person or per company: the anonymity rules of
-- migration 0013 are untouched). It is `security definer` (the tables have no user grants) and checks
-- is_site_admin() inside Postgres: anyone else gets NULL, so the page's own checks are not the only lock.
-- Callable by `authenticated` only (revoked from public and anon), like the other admin_* functions.
--
-- Days are New York calendar days (the same zone the calendar uses).

create function admin_get_dashboard()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  today date := (now() at time zone 'America/New_York')::date;
  result jsonb;
begin
  if not is_site_admin() then
    return null;
  end if;

  select jsonb_build_object(
    'generated_at', now(),
    'accounts', jsonb_build_object(
      'people',    (select count(*) from accounts where account_type = 'person'),
      'companies', (select count(*) from accounts where account_type = 'company'),
      'new_7d',    (select count(*) from accounts where created_at >= now() - interval '7 days'),
      'new_prev_7d', (select count(*) from accounts
                      where created_at >= now() - interval '14 days' and created_at < now() - interval '7 days'),
      'disabled',  (select count(*) from account_disables where enabled_at is null)
    ),
    'board', jsonb_build_object(
      'threads',        (select count(*) from board_threads where hidden_at is null),
      'posts',          (select count(*) from board_posts where hidden_at is null),
      'posts_24h',      (select count(*) from board_posts where hidden_at is null and created_at >= now() - interval '24 hours'),
      'posts_7d',       (select count(*) from board_posts where hidden_at is null and created_at >= now() - interval '7 days'),
      'posts_prev_7d',  (select count(*) from board_posts
                         where hidden_at is null and created_at >= now() - interval '14 days'
                           and created_at < now() - interval '7 days'),
      'chat_24h',       (select count(*) from board_chat_messages where hidden_at is null and created_at >= now() - interval '24 hours')
    ),
    'moderation', jsonb_build_object(
      'open_reports',      (select count(distinct post_id) from board_post_reports where status = 'open'),
      'open_flags',        (select count(*) from language_flags where status = 'open'),
      'open_chat_reports', (select count(distinct message_id) from board_chat_reports where status = 'open'),
      'blocked_24h',       (select count(*) from board_blocked_attempts where created_at >= now() - interval '24 hours'),
      'blocked_7d',        (select count(*) from board_blocked_attempts where created_at >= now() - interval '7 days'),
      'removed_7d',        (select count(*) from board_posts
                            where hidden_reason = 'removed_by_moderator' and hidden_at >= now() - interval '7 days')
    ),
    'content', jsonb_build_object(
      'reviews',         (select count(*) from company_reviews),
      'jobs',            (select count(*) from job_listings),
      'events_upcoming', (select count(*) from events where hidden_at is null and coalesce(ends_at, starts_at) >= now()),
      'signups_7d',      (select count(*) from event_signups where created_at >= now() - interval '7 days')
    ),
    'security', jsonb_build_object(
      'open_alerts',     (select count(*) from security_alerts where acknowledged_at is null),
      'critical_alerts', (select count(*) from security_alerts where acknowledged_at is null and severity = 'critical')
    ),
    -- Oldest first, 14 entries (today and the 13 days before it), zero-filled.
    'daily', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'day', d.day,
               'accounts', (select count(*) from accounts a where (a.created_at at time zone 'America/New_York')::date = d.day),
               'posts',    (select count(*) from board_posts p where p.hidden_at is null
                            and (p.created_at at time zone 'America/New_York')::date = d.day),
               'blocked',  (select count(*) from board_blocked_attempts b
                            where (b.created_at at time zone 'America/New_York')::date = d.day)
             ) order by d.day), '[]'::jsonb)
      from generate_series(today - 13, today, interval '1 day') as g(ts)
      cross join lateral (select g.ts::date as day) d
    ),
    'categories', (
      select coalesce(jsonb_agg(c order by c.posts_7d desc, c.name), '[]'::jsonb)
      from (
        select bc.slug, bc.name,
               (select count(*) from board_posts p join board_threads t on t.id = p.thread_id
                where t.category_id = bc.id and p.hidden_at is null and p.created_at >= now() - interval '7 days') as posts_7d
        from board_categories bc
      ) c
    )
  ) into result;

  return result;
end
$$;

revoke execute on function admin_get_dashboard() from public, anon;
grant execute on function admin_get_dashboard() to authenticated;
