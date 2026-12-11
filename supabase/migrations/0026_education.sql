-- Education ("Education" on /profile/edit and on a person's public profile).
--
-- WHY A NEW TABLE
--   Until now a profile had work experience and skills but nowhere to say where someone studied. The
--   "import from my resume" feature reads education out of a resume, and without a table (and a way to
--   add and remove entries by hand) the imported rows could not be corrected afterwards.
--
-- WHO MAY DO WHAT (the same model as `work_experiences` in 0001)
--   - Any signed-in user can READ everyone's education: it is shown on profile pages, like experience.
--   - Only the owner can add, change or delete their own rows (row level security: person_id = auth.uid()).
--   - Signed-out visitors and the `anon` role can do nothing: profiles are only for signed-in users.
--   There is no server-only column here, so users write the table with their own session and the
--   policy is the whole protection (no service role needed).
--
-- LIMITS in the database too, so a bug in the app can't store megabytes. The numbers are the same as in
-- src/lib/education.ts (a test reads this file to check that they agree).

create table education (
  id uuid primary key default gen_random_uuid(),
  -- Whose education this is. If the person is deleted, their education goes with them.
  person_id uuid not null references people (account_id) on delete cascade,
  -- "University of Nebraska Omaha"
  school_name text not null check (char_length(school_name) between 1 and 120),
  -- "B.S." / "Master of Arts" (optional)
  degree text check (degree is null or char_length(degree) between 1 and 120),
  -- "Computer Science" (optional)
  field_of_study text check (field_of_study is null or char_length(field_of_study) between 1 and 120),
  -- Years only: resumes usually give years, not exact dates. A null end year means "still studying".
  start_year smallint check (start_year is null or start_year between 1950 and 2100),
  end_year smallint check (end_year is null or end_year between 1950 and 2100),
  created_at timestamptz not null default now(),
  -- A degree can't end before it started (when both years are given).
  constraint education_years_in_order check (start_year is null or end_year is null or end_year >= start_year)
);

-- "Show me this person's education" is the only lookup the app does.
create index education_person on education (person_id);

-- ---------- Privileges ----------
-- Supabase gives new tables broad default privileges; start from NOTHING and add only what is needed.
revoke all on education from anon, authenticated;
grant select, insert, update, delete on education to authenticated;

alter table education enable row level security;

-- ---------- Row Level Security ----------
create policy "read education" on education for select to authenticated using (true);
-- `using` picks which existing rows you may touch; `with check` validates the row you write, so you
-- can't insert a row for someone else or move your row to another person.
create policy "own education" on education for all to authenticated
  using (person_id = auth.uid()) with check (person_id = auth.uid());
