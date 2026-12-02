-- NotLinkedIn core schema
create extension if not exists pg_trgm;

create type account_type as enum ('person', 'company');
create type preference_kind as enum ('like', 'dislike');
create type employment_type as enum ('full_time', 'part_time', 'contract', 'internship', 'freelance');

-- One row per auth user; either a person or a company.
create table accounts (
  id uuid primary key references auth.users (id) on delete cascade,
  account_type account_type not null,
  handle text not null unique check (handle ~ '^[a-z0-9][a-z0-9-]{1,38}$'),
  display_name text not null,
  avatar_url text,
  created_at timestamptz not null default now()
);

create table people (
  account_id uuid primary key references accounts (id) on delete cascade,
  headline text,
  bio text,
  looking_for text,
  location text,
  is_job_seeking boolean not null default false -- PRIVATE, see column privileges below
);

create table companies (
  account_id uuid primary key references accounts (id) on delete cascade,
  name text not null,
  industry text,
  size_range text,
  website text,
  description text,
  location text
);

create table work_experiences (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references people (account_id) on delete cascade,
  company_id uuid references companies (account_id) on delete set null,
  company_name text not null,
  title text not null,
  employment_type employment_type,
  start_date date not null,
  end_date date, -- null = current
  description text
);
create index on work_experiences (person_id);
create index on work_experiences (company_id);

create table skills (
  id uuid primary key default gen_random_uuid(),
  name text not null unique
);

create table person_skills (
  person_id uuid not null references people (account_id) on delete cascade,
  skill_id uuid not null references skills (id) on delete cascade,
  primary key (person_id, skill_id)
);

create table work_preferences (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references people (account_id) on delete cascade,
  kind preference_kind not null,
  label text not null
);
create index on work_preferences (person_id);

-- Search indexes
create index accounts_display_name_trgm on accounts using gin (display_name gin_trgm_ops);
create index accounts_handle_trgm on accounts using gin (handle gin_trgm_ops);

-- Create account + person/company row when a user signs up.
-- Signup passes account_type, handle, display_name in user metadata.
create function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  t account_type := coalesce(new.raw_user_meta_data ->> 'account_type', 'person')::account_type;
  h text := lower(new.raw_user_meta_data ->> 'handle');
  n text := coalesce(nullif(new.raw_user_meta_data ->> 'display_name', ''), h);
begin
  insert into accounts (id, account_type, handle, display_name) values (new.id, t, h, n);
  if t = 'person' then
    insert into people (account_id) values (new.id);
  else
    insert into companies (account_id, name) values (new.id, n);
  end if;
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

-- Row level security
alter table accounts enable row level security;
alter table people enable row level security;
alter table companies enable row level security;
alter table work_experiences enable row level security;
alter table skills enable row level security;
alter table person_skills enable row level security;
alter table work_preferences enable row level security;

-- Public (signed-in) read of profile data
create policy "read accounts" on accounts for select to authenticated using (true);
create policy "read people" on people for select to authenticated using (true);
create policy "read companies" on companies for select to authenticated using (true);
create policy "read experiences" on work_experiences for select to authenticated using (true);
create policy "read skills" on skills for select to authenticated using (true);
create policy "read person_skills" on person_skills for select to authenticated using (true);
create policy "read preferences" on work_preferences for select to authenticated using (true);

-- Owner-only writes
create policy "update own account" on accounts for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());
create policy "update own person" on people for update to authenticated
  using (account_id = auth.uid()) with check (account_id = auth.uid());
create policy "update own company" on companies for update to authenticated
  using (account_id = auth.uid()) with check (account_id = auth.uid());
create policy "own experiences" on work_experiences for all to authenticated
  using (person_id = auth.uid()) with check (person_id = auth.uid());
create policy "add skills" on skills for insert to authenticated with check (true);
create policy "own person_skills" on person_skills for all to authenticated
  using (person_id = auth.uid()) with check (person_id = auth.uid());
create policy "own preferences" on work_preferences for all to authenticated
  using (person_id = auth.uid()) with check (person_id = auth.uid());

-- PRIVACY: people.is_job_seeking must not be readable by anyone but its owner
-- (not by companies, coworkers, or other users). RLS is row-level only, so we use
-- column-level privileges and expose the flag through owner-only RPCs.
revoke all on people from anon, authenticated;
grant select (account_id, headline, bio, looking_for, location) on people to authenticated;
grant update (headline, bio, looking_for, location) on people to authenticated;

revoke all on accounts from anon;
grant select on accounts to authenticated;
grant update (display_name, avatar_url) on accounts to authenticated;
revoke insert, delete on accounts from authenticated;

create function get_my_job_seeking() returns boolean
language sql security definer set search_path = public stable as $$
  select is_job_seeking from people where account_id = auth.uid()
$$;

create function set_my_job_seeking(seeking boolean) returns void
language sql security definer set search_path = public as $$
  update people set is_job_seeking = seeking where account_id = auth.uid()
$$;

revoke execute on function get_my_job_seeking() from public, anon;
revoke execute on function set_my_job_seeking(boolean) from public, anon;
grant execute on function get_my_job_seeking() to authenticated;
grant execute on function set_my_job_seeking(boolean) to authenticated;
