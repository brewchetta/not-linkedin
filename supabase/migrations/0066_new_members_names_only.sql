-- "New members" strip, names only (owner, Dec 23 2026): the strip on /search now shows just each member's name as a
-- link to their profile, so get_new_members() (0065) returns only what that needs: the HANDLE (for the /p/<handle>
-- link) and the DISPLAY NAME. The photo, the person/company type and the company's industry are no longer returned:
-- a function should not hand out more than the page shows, because anyone with the public API key can call it
-- directly and read every column it returns.
--
-- EVERYTHING ELSE IS UNCHANGED from 0065, on purpose: `security definer` with an empty search_path; nothing for a
-- caller with no account or a disabled one; new companies always, new people only when they opted in AND the viewer
-- is a company; never the caller, never a disabled account; joined in the last 14 days (computed on read); the daily
-- shuffle (never newest first); at most 8 rows whatever is asked; signed-in users only.
--
-- WHY DROP AND CREATE (not just `create or replace`): Postgres can't change the columns a function returns in
-- place ("cannot change return type of existing function"). Dropping it also drops its grants, so they are given
-- again at the end, and the default EXECUTE for PUBLIC/anon is taken away again.
--
-- 0065 is already applied to the hosted project, so this is a NEW migration rather than an edit to 0065. Apply it to
-- hosted before, or together with, merging the code that reads two columns (src/app/_components/NewMembersStrip.tsx).
-- No released page calls the 0065 version yet (the strip arrives in the same pull request), so nothing breaks while
-- the two are applied a little apart.

drop function public.get_new_members(integer);

create function public.get_new_members(p_limit integer default 8)
returns table (handle text, display_name text)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_me public.account_type;
begin
  -- Who is asking? No account (a visitor, or an auth user whose account row is gone) = nothing.
  select a.account_type into v_me from public.accounts a where a.id = auth.uid();
  if v_me is null then return; end if;
  -- A disabled account sees nothing either (still disabled = enabled_at is null, as in 0028).
  if exists (select 1 from public.account_disables d where d.account_id = auth.uid() and d.enabled_at is null) then
    return;
  end if;

  return query
  select a.handle, a.display_name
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

-- Signed-in users only, as before. Functions are executable by PUBLIC by default, so take that away first.
revoke execute on function public.get_new_members(integer) from public, anon;
grant execute on function public.get_new_members(integer) to authenticated;
