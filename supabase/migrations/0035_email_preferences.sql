-- 0035: email preferences (who agreed to which kind of email), the base of the unsubscribe link.
--
-- WHY A TABLE WITH A "TOPIC" COLUMN (not one boolean column per feature)
-- Several features send email (the daily job digest now; event reminders and sign-up
-- confirmations later). One row per (account, topic) lets each kind be switched on and off on its
-- own, and adding a topic later is a one-line edit of the CHECK below, not a new column. (The
-- community calendar's separate `people.notify_skill_events` flag may move in here later as the
-- topic 'skill_events'.)
--
-- OPT-IN: NO ROW = NOT SUBSCRIBED. Nobody receives a topic until they turned it on themselves.
-- An unsubscribe writes subscribed = false (the row stays as a record of the choice and when).
--
-- WHO MAY TOUCH IT
--   - Users have NO direct privileges (like job_digest_sends): RLS on, everything revoked.
--   - A signed-in user reads and changes only their OWN preferences through two `security
--     definer` functions that use auth.uid(), never an id passed in.
--   - The unsubscribe page (no login: it works from a link in an email) writes with the service
--     role after checking a signed token (src/lib/unsubscribe.ts).
--   - The digest run reads it with the service role right before sending.

create table email_preferences (
  account_id uuid not null references accounts (id) on delete cascade,
  -- The kinds of email. 'daily_digest' is in use; the other two are reserved for the calendar
  -- and sign-up features (nothing sends them yet). A drift test checks this list against
  -- EMAIL_TOPICS in src/lib/unsubscribe.ts.
  topic text not null check (topic in ('daily_digest', 'event_reminders', 'signup_confirmations')),
  subscribed boolean not null,
  changed_at timestamptz not null default now(),
  primary key (account_id, topic)
);

alter table email_preferences enable row level security;
revoke all on email_preferences from anon, authenticated;

-- The caller's own preferences: only topics they have a row for.
create function get_my_email_preferences()
returns table (topic text, subscribed boolean)
language sql security definer set search_path = public stable as $$
  select topic, subscribed from email_preferences where account_id = auth.uid()
$$;

-- Turns one topic on or off for the caller. States the WANTED value (not "toggle"), so pressing
-- twice is harmless. An unknown topic fails the CHECK (23514). A signed-out caller (auth.uid()
-- is null) is refused with 42501.
create function set_my_email_preference(p_topic text, p_subscribed boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  insert into email_preferences (account_id, topic, subscribed, changed_at)
  values (auth.uid(), p_topic, p_subscribed, now())
  on conflict (account_id, topic)
  do update set subscribed = excluded.subscribed, changed_at = now();
end;
$$;

revoke execute on function get_my_email_preferences() from public, anon;
revoke execute on function set_my_email_preference(text, boolean) from public, anon;
grant execute on function get_my_email_preferences() to authenticated;
grant execute on function set_my_email_preference(text, boolean) to authenticated;
