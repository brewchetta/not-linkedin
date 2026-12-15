-- Company benefits and perks ("what you get besides the salary"), shown as their own section on a company's
-- public profile and edited by the company on /profile/edit.
--
-- WHO CAN DO WHAT (the same shape as `education`, migration 0026)
--   - Every signed-in user can READ every company's perks (they are public marketing facts about a company).
--   - Only the OWNING COMPANY can add or remove its own rows. Companies write with their OWN session, so
--     row level security is the whole protection and the app needs no admin client.
--   - Visitors who are not signed in can read nothing (anon has no privilege at all), like every other
--     company page.
--   - Nobody can UPDATE a row: to change a perk you remove it and add it again (that keeps the privileges
--     minimal: there is no UPDATE grant to get wrong).
--
-- THE FIXED CATEGORY LIST + A SHORT FREE-TEXT DETAIL
--   `category` is one of a fixed list (so profiles are comparable and searchable later) and `detail` is an
--   optional short line ("4% match, vests immediately"). The list is repeated in src/lib/perks.ts
--   (PERK_CATEGORIES) and a drift test (perks.test.ts) reads this file to check they agree.
--   - a category can be listed once per company, EXCEPT 'other' (a company may have several unusual perks);
--   - 'other' must have a detail (a row that says only "Other" would be meaningless).
--
-- LIMITS
--   detail 1-200 characters or NULL; at most 30 perks per company (a before-insert trigger, error 54000, like
--   the watchlist cap): the section stays a short list, not a place to dump text.

create table company_perks (
  id uuid primary key default gen_random_uuid(),
  -- Whose perk this is. Only a COMPANY account can be here (the foreign key refuses a person's id with
  -- 23503). If the company is deleted its perks go with it.
  company_id uuid not null references companies (account_id) on delete cascade,
  category text not null check (category in (
    'health_insurance', 'dental_vision', 'retirement_match', 'equity', 'bonus', 'paid_time_off',
    'parental_leave', 'remote_work', 'flexible_hours', 'learning_budget', 'tuition', 'wellness',
    'mental_health', 'childcare', 'home_office', 'commuter', 'relocation', 'free_meals', 'other'
  )),
  -- A short extra line, e.g. "4% match, vests immediately". NULL = none (a blank form box is stored as NULL).
  detail text check (detail is null or char_length(detail) between 1 and 200),
  created_at timestamptz not null default now(),
  -- "Other" is the catch-all, so it must say what it is.
  constraint company_perks_other_needs_detail check (category <> 'other' or detail is not null)
);

-- One row per category per company (listing "Health insurance" twice is refused with 23505), except 'other'.
create unique index company_perks_one_per_category on company_perks (company_id, category) where category <> 'other';
-- "Show me this company's perks" is the only lookup the app does.
create index company_perks_company on company_perks (company_id, created_at);

-- ---------- The per-company cap ----------
create function company_perks_enforce_cap() returns trigger
language plpgsql
set search_path = public
as $$
begin
  if (select count(*) from company_perks where company_id = new.company_id) >= 30 then
    -- 54000 = "program_limit_exceeded"; the app turns it into a friendly message.
    raise exception 'too many perks' using errcode = '54000';
  end if;
  return new;
end;
$$;

create trigger company_perks_cap before insert on company_perks
  for each row execute function company_perks_enforce_cap();

-- ---------- Privileges ----------
-- Supabase gives new tables broad default privileges; start from NOTHING and add only what is needed.
revoke all on company_perks from anon, authenticated;
grant select on company_perks to authenticated;
-- Only these columns can be written: `id` and `created_at` always come from the database defaults.
grant insert (company_id, category, detail) on company_perks to authenticated;
grant delete on company_perks to authenticated;

alter table company_perks enable row level security;

-- ---------- Row Level Security ----------
-- Everyone signed in may read everything...
create policy "read perks" on company_perks for select to authenticated using (true);
-- ...but a row can only be added or removed by the company it belongs to.
create policy "add own perks" on company_perks for insert to authenticated with check (company_id = auth.uid());
create policy "remove own perks" on company_perks for delete to authenticated using (company_id = auth.uid());
