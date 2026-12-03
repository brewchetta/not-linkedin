-- Company job listings + "top candidate matches" for them.
--
-- Two pieces:
--   1. `job_listings`: jobs a COMPANY posts on NotLinkedIn itself (as opposed to the
--      JobYap postings people browse on /matches).
--   2. An explicit, off-by-default opt-in for PEOPLE ("let companies find me"),
--      and a database function that lets a company see only the opted-in people.

-- ---------- 1. Job listings ----------
create table job_listings (
  id uuid primary key default gen_random_uuid(),
  -- References `companies`, not `accounts`, on purpose: the database itself then
  -- guarantees only a COMPANY account can own a listing (a person's id isn't in
  -- `companies`, so an insert with their id fails). `on delete cascade` removes the
  -- listings if the company is deleted.
  company_id uuid not null references companies (account_id) on delete cascade,
  -- Length limits are enforced here too (not just in the form), so someone calling
  -- the Supabase API directly can't store megabytes of text.
  title text not null check (char_length(title) between 1 and 120),
  description text not null check (char_length(description) between 1 and 10000),
  created_at timestamptz not null default now()
);
create index on job_listings (company_id);

alter table job_listings enable row level security;

-- Listings are public (to signed-in users): that's the point of posting a job.
create policy "read job_listings" on job_listings for select to authenticated using (true);
-- Only the owning company may add or remove ITS OWN listings.
create policy "company adds own listing" on job_listings for insert to authenticated
  with check (company_id = auth.uid());
create policy "company deletes own listing" on job_listings for delete to authenticated
  using (company_id = auth.uid());
-- No update policy yet: to change a listing, delete it and add it again.
revoke all on job_listings from anon;

-- ---------- 2. Candidate opt-in ----------
-- A SEPARATE flag from `is_job_seeking` (which must stay private to its owner, see
-- 0001). This one means exactly "companies may see me in their candidate matches".
-- Off by default: nobody appears to recruiters unless they choose to.
alter table people add column open_to_matches boolean not null default false;
-- Deliberately NO column grants for it. `people` rows are readable by every signed-in
-- user, so a column grant would let anyone list who is opted in. Like
-- is_job_seeking, it is read and written only through owner-only functions below.

create function get_my_open_to_matches() returns boolean
language sql security definer set search_path = public stable as $$
  select open_to_matches from people where account_id = auth.uid()
$$;

create function set_my_open_to_matches(opt_in boolean) returns void
language sql security definer set search_path = public as $$
  update people set open_to_matches = opt_in where account_id = auth.uid()
$$;

revoke execute on function get_my_open_to_matches() from public, anon;
revoke execute on function set_my_open_to_matches(boolean) from public, anon;
grant execute on function get_my_open_to_matches() to authenticated;
grant execute on function set_my_open_to_matches(boolean) to authenticated;

-- ---------- 3. What a company may see ----------
-- Returns ONLY people who opted in, and ONLY fields that are already on their public
-- profile (name, handle, photo, headline, skill names). It never returns
-- is_job_seeking or open_to_matches itself.
--
-- `security definer` = runs with the function owner's rights, so it can read `people`
-- even though normal users can't read every column. That makes the WHERE clause below
-- the only gate, so it must be right:
--   - `p.open_to_matches`  : only opted-in people
--   - the `exists (...)`   : only if the CALLER is a company account (otherwise: no rows)
create function get_match_candidates()
returns table (id uuid, handle text, display_name text, avatar_url text, headline text, skills text[])
language sql security definer set search_path = public stable as $$
  select
    a.id, a.handle, a.display_name, a.avatar_url, p.headline,
    -- All of the person's skill names as one array. coalesce: no skills -> empty array.
    coalesce(array_agg(s.name) filter (where s.name is not null), '{}')
  from people p
  join accounts a on a.id = p.account_id
  left join person_skills ps on ps.person_id = p.account_id
  left join skills s on s.id = ps.skill_id
  where p.open_to_matches
    and exists (select 1 from companies c where c.account_id = auth.uid())
  group by a.id, a.handle, a.display_name, a.avatar_url, p.headline
  -- A simple safety cap so one call can't pull an unbounded number of people.
  limit 500
$$;

revoke execute on function get_match_candidates() from public, anon;
grant execute on function get_match_candidates() to authenticated;
