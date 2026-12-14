-- Company watchlist ("Watchlist" in the nav, /watchlist).
--
-- WHAT IT IS
--   Any signed-in account (a person OR a company) can watch companies. The watchlist page shows the
--   "top ten": the watched companies with the most recently posted job, newest first. Each watched
--   company can carry a private note. (Tracking the jobs a person has applied to at a watched company is
--   a later step: it will be a separate table that points at `watchlist_entries.id`.)
--
-- WHO MAY DO WHAT (different from `education`, which everyone can read)
--   A watchlist is PRIVATE. Only its owner can read, add, change or delete their own rows (row level
--   security: account_id = auth.uid()). Nobody else can see it, including the watched company: a company
--   must never learn who is watching it. `anon` has nothing. Users write the table with their OWN
--   session, so the policy is the whole protection (no service role is involved).
--
-- LIMITS in the database too, so a bug in the app can't store megabytes or a million rows. The numbers are
-- the same as in src/lib/watchlist.ts (a test reads this file to check that they agree).

create table watchlist_entries (
  id uuid primary key default gen_random_uuid(),
  -- Who is watching. If the account is deleted, its watchlist goes with it.
  account_id uuid not null references accounts (id) on delete cascade,
  -- Who is watched. The foreign key to `companies` means only company accounts can be watched
  -- (watching a person fails with 23503). If the company is deleted the entry goes with it.
  company_id uuid not null references companies (account_id) on delete cascade,
  -- The owner's private note. NULL = no note (an empty note is stored as NULL, never as '').
  note text check (note is null or char_length(note) between 1 and 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One entry per company per account; watching twice is refused (23505) instead of duplicating.
  constraint watchlist_one_per_company unique (account_id, company_id),
  -- A company can't watch itself.
  constraint watchlist_not_self check (account_id <> company_id)
);

-- "Show me my watchlist" is the only lookup the app does.
create index watchlist_entries_account on watchlist_entries (account_id, created_at desc);

-- "When did this company last post a job?" is what the ranking asks for every watched company.
create index job_listings_company_recent on job_listings (company_id, created_at desc);

-- ---------- Privileges ----------
-- Supabase gives new tables broad default privileges; start from NOTHING and add only what is needed.
revoke all on watchlist_entries from anon, authenticated;
grant select, insert, update, delete on watchlist_entries to authenticated;

alter table watchlist_entries enable row level security;

-- ---------- Row Level Security ----------
-- ONE policy for every command, and it only ever matches the owner's own rows. (Unlike `education`
-- there is deliberately NO "read everyone's rows" policy.) `using` picks which existing rows you may
-- touch; `with check` validates the row you write, so you can't insert a row for someone else or move
-- your row to another account.
create policy "own watchlist" on watchlist_entries for all to authenticated
  using (account_id = auth.uid()) with check (account_id = auth.uid());

-- ---------- Cap per account ----------
-- At most 100 companies per account. This is a trigger (not a CHECK, which sees only one row) so that
-- it holds even if someone calls the API directly and skips our Server Actions.
create function watchlist_enforce_cap() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Count with the definer's rights: RLS would let the owner count only their own rows anyway,
  -- and this makes the check independent of the caller's privileges.
  if (select count(*) from watchlist_entries where account_id = new.account_id) >= 100 then
    -- 54000 = "program_limit_exceeded"; the app turns it into a friendly message.
    raise exception 'watchlist is full' using errcode = '54000';
  end if;
  return new;
end;
$$;
-- Only the trigger runs it; nobody can call it directly.
revoke execute on function watchlist_enforce_cap() from public, anon, authenticated;

create trigger watchlist_cap before insert on watchlist_entries
  for each row execute function watchlist_enforce_cap();

-- Keep `updated_at` honest without trusting the app to set it.
create function watchlist_touch_updated_at() returns trigger
language plpgsql set search_path = public as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
revoke execute on function watchlist_touch_updated_at() from public, anon, authenticated;

create trigger watchlist_touch before update on watchlist_entries
  for each row execute function watchlist_touch_updated_at();

-- ---------- The ranked list ----------
-- The caller's watched companies, most recently posted job first, companies with no jobs last (then by
-- when they were watched). `security invoker` (the default, written out) means it runs with the CALLER's
-- rights: row level security then returns only the caller's own watchlist rows, and the company and job
-- tables are readable by any signed-in user. So there is nothing here for the function to leak.
create function get_my_watchlist()
returns table (
  entry_id uuid,
  company_id uuid,
  handle text,
  company_name text,
  avatar_url text,
  industry text,
  note text,
  watched_at timestamptz,
  latest_job_at timestamptz,
  open_jobs integer
)
language sql security invoker stable set search_path = public as $$
  select w.id, w.company_id, a.handle, c.name, a.avatar_url, c.industry, w.note, w.created_at,
         max(j.created_at), count(j.id)::integer
  from watchlist_entries w
  join companies c on c.account_id = w.company_id
  join accounts a on a.id = w.company_id
  left join job_listings j on j.company_id = w.company_id
  where w.account_id = auth.uid()
  group by w.id, w.company_id, a.handle, c.name, a.avatar_url, c.industry, w.note, w.created_at
  order by max(j.created_at) desc nulls last, w.created_at desc
  limit 100;
$$;
revoke execute on function get_my_watchlist() from public, anon;
grant execute on function get_my_watchlist() to authenticated;
