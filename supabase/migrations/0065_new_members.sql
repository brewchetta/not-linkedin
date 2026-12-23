-- "New members" spotlight: a small strip on /search showing accounts that joined recently.
--
-- WHAT A VIEWER SEES (decided with the owner, Dec 23 2026)
--   * New COMPANIES appear automatically. A company is a public organisation, and it can't write a
--     company review (reviews need a `people` row, see 0009/0013), so its join date can't help unmask
--     an anonymous review author.
--   * New PEOPLE appear only if they opted in (`people.spotlight_opt_in`, off by default), and only to
--     COMPANY viewers. A person's search is companies only (src/lib/search-scope.ts), so a person
--     viewer sees new companies only. This rule is enforced HERE, inside the function, not just in the
--     page: anyone with the public API key can call an RPC directly.
--   * "New" = joined in the last 14 days (NEW_MEMBER_WINDOW_DAYS in src/lib/new-members.ts, tied to
--     this file by a drift test). It is computed on read, so nothing has to expire.
--   * At most 8 cards, in a SHUFFLED order (a hash of the account and today's date, so it changes daily
--     but stays put while someone types in the search box), and NO join date and NO account id in the
--     result. The strip says "joined in the last two weeks" and nothing more precise, so it can't rank
--     members by join time or be joined with other readable data by id.
--   * Disabled accounts never appear, the viewer never sees themselves, and a disabled viewer gets
--     nothing.
--
-- CLOSING AN OLDER LEAK (the same privacy question, found while planning this)
--   Migration 0001 granted SELECT on the whole `accounts` table to every signed-in user, so anyone with
--   the public key could read every account's exact `created_at`. The app never showed it, but an exact
--   join time plus a profile's job list plus a review dated to the month (0013) can point at the one
--   person who joined from a small company and reviewed it. This migration replaces the table-wide grant
--   with a COLUMN grant that leaves `created_at` out. Every user-session read of `accounts` in src/ and
--   tests/ was checked first: none selects `created_at` or `*` (the only `select("*")` is the service
--   role in a test fixture, which column privileges don't affect). Admin functions that show a join
--   date (admin_get_account, 0028; the dashboard, 0044) are `security definer` and keep working.

-- ---------- 1. The opt-in ----------
-- A PRIVATE column: no privilege is granted on it to `authenticated` (people has no table-wide grant,
-- see 0001), so it is read and written only through the two owner functions below. Why private: who
-- chose to be spotlighted is the person's own choice, and a public flag would itself say "this person
-- joined recently" even after the 14 days.
alter table public.people add column spotlight_opt_in boolean not null default false;

-- Owner-only: is my spotlight on? Answers for auth.uid() alone; null for a company or a visitor.
create function public.get_my_spotlight()
returns boolean
language sql stable security definer set search_path = '' as $$
  select p.spotlight_opt_in from public.people p where p.account_id = auth.uid()
$$;

-- Owner-only: switch my spotlight on or off. Returns false for anyone who isn't a person (a company has
-- no `people` row, so the UPDATE finds nothing). Logged with the actor and the new value only.
create function public.set_my_spotlight(p_on boolean)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  env text := coalesce(nullif(current_setting('app.security_log_environment', true), ''), 'development');
begin
  if auth.uid() is null then return false; end if;
  update public.people set spotlight_opt_in = coalesce(p_on, false) where account_id = auth.uid();
  if not found then
    insert into public.security_events (environment, event_type, severity, actor_id, subject, details)
    values (env, 'access.denied', 'warn', auth.uid(), 'set_my_spotlight', '{}'::jsonb);
    return false;
  end if;
  insert into public.security_events (environment, event_type, severity, actor_id, subject, details)
  values (env, 'spotlight.setting', 'info', auth.uid(), 'set_my_spotlight', jsonb_build_object('on', coalesce(p_on, false)));
  return true;
end
$$;

-- ---------- 2. The strip ----------
-- `security definer` because it reads `accounts.created_at` (no longer readable by users, section 3)
-- and the private opt-in. Everything it returns is already public profile data (handle, name, photo,
-- a company's industry); what it adds is only "this account is new", for the accounts allowed above.
-- STABLE: the same answer within one statement (the shuffle depends only on the date). `search_path = ''`
-- so every name is schema-qualified and a caller can't shadow a table or function.
create function public.get_new_members(p_limit integer default 8)
returns table (handle text, display_name text, account_type text, avatar_url text, industry text)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_me public.account_type;
begin
  -- Who is asking? No account (a visitor, or an auth user whose account row is gone) = nothing.
  select a.account_type into v_me from public.accounts a where a.id = auth.uid();
  if v_me is null then return; end if;
  -- A disabled account sees nothing either (the same "still disabled" test as 0028: enabled_at is null).
  if exists (select 1 from public.account_disables d where d.account_id = auth.uid() and d.enabled_at is null) then
    return;
  end if;

  return query
  select a.handle, a.display_name, a.account_type::text, a.avatar_url,
         nullif(btrim(c.industry), '')  -- a blank industry is stored as null or ''; send null for both
  from public.accounts a
  left join public.companies c on c.account_id = a.id
  left join public.people p on p.account_id = a.id
  where a.created_at > now() - interval '14 days'
    and a.id <> auth.uid()
    and not exists (select 1 from public.account_disables d where d.account_id = a.id and d.enabled_at is null)
    and (
      -- Companies: always (with a companies row, so a half-made account never shows).
      (a.account_type = 'company' and c.account_id is not null)
      -- People: only opted-in ones, and only to a company viewer.
      or (a.account_type = 'person' and v_me = 'company' and p.spotlight_opt_in)
    )
  -- The daily shuffle. Not newest first: an order by join time would rank members by when they joined.
  order by md5(a.id::text || current_date::text)
  -- Clamp to 1..8 whatever the caller sends (null = 8), so the RPC can't be used to list every new account.
  limit greatest(1, least(coalesce(p_limit, 8), 8));
end
$$;

-- ---------- 3. Stop users reading accounts.created_at ----------
-- Replace the table-wide SELECT with the columns the app reads. `created_at` is left out on purpose.
-- (The column UPDATE on display_name from 0004 is untouched.) `anon` already had no privilege (0001).
revoke select on public.accounts from authenticated;
grant select (id, account_type, handle, display_name, avatar_url) on public.accounts to authenticated;

-- ---------- 4. Who may call what ----------
-- Signed-in users only. Functions are executable by PUBLIC by default, so take that away first.
revoke execute on function public.get_my_spotlight() from public, anon;
revoke execute on function public.set_my_spotlight(boolean) from public, anon;
revoke execute on function public.get_new_members(integer) from public, anon;
grant execute on function public.get_my_spotlight() to authenticated;
grant execute on function public.set_my_spotlight(boolean) to authenticated;
grant execute on function public.get_new_members(integer) to authenticated;
