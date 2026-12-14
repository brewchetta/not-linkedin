-- 0037: "Your hosted events" for the Happy Hour side panel.
--
-- ONE read-only function: the upcoming events the CALLER organizes, each with its signup COUNT,
-- capacity and whether signups are closed. It exists because the only other way to find "events I
-- organize" (get_calendar_events) returns every upcoming event with its full description and no
-- counts, which is far too heavy to load on every Happy Hour page.
--
-- PRIVACY (same rules as migration 0033):
--   * Own events only: `organizer_id = auth.uid()` is inside the function, so nobody can ask about
--     someone else's events, and a signed-out caller gets nothing.
--   * COUNTS only. Who signed up stays behind get_event_signups(), which answers only the organizer
--     and admins. Nothing here names a person.
--   * No table and no grant to a table: `security definer` is needed only because `events`,
--     `event_signups` and `event_signup_closures` have no user grants.
--
-- "Upcoming" = its end (or, with no end time, its start) is not in the past: the same rule as
-- signup_for_event and get_my_signups. Archived (hidden) events are left out. Soonest first, at most
-- 100 (the app's side panel shows 10 and links to a page with the rest).
create function get_my_hosted_events()
returns table (
  event_id uuid,
  event_type text,
  title text,
  starts_at timestamptz,
  ends_at timestamptz,
  signup_count integer,
  capacity integer,
  closed boolean
)
language sql security definer stable set search_path = public as $$
  select e.id, e.event_type, e.title, e.starts_at, e.ends_at,
         (select count(*)::integer from event_signups s where s.event_id = e.id),
         e.capacity,
         exists (select 1 from event_signup_closures c where c.event_id = e.id)
  from events e
  where e.organizer_id = auth.uid()
    and e.hidden_at is null
    and coalesce(e.ends_at, e.starts_at) >= now()
  order by e.starts_at, e.id
  limit 100
$$;
revoke execute on function get_my_hosted_events() from public, anon;
grant execute on function get_my_hosted_events() to authenticated;
