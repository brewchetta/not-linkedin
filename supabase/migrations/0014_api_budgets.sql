-- Limits on calls to paid / rate-limited outside services (security audit finding F6).
--
-- THE PROBLEM
-- Our caches (0005, 0008) stop us asking for the SAME thing twice, but nothing stopped
-- anyone from asking for NEW things. A company can keep changing its stock ticker or
-- industry, and every new value costs a real request to CNBC, Unsplash or the paid Anthropic
-- API. Accounts are free, so a handful of them could use up a shared quota (Unsplash's demo
-- tier allows 50 requests per hour in total) and switch those cards off for every company.
--
-- WHAT THIS MIGRATION DOES
--   1. `api_budgets` + `take_api_budget()`: atomic counters ("at most N uses per window")
--      used for shared limits (the whole app) and per-account limits (see
--      src/lib/api-limits.ts for the actual numbers, which can change without a migration).
--   2. Length limits on `industry` (free text that becomes an Unsplash search and a cache row).
--
-- (On branch feature/colorado-tracer this migration also changed claim_political_fetch() so
-- a failed FEC fetch is retried after an hour; that part needs the FEC tables from 0011, which
-- aren't on this branch.)

-- ---------- 1. Budgets ----------
-- One row per counter. `key` names it ('cnbc-scrapes', 'unsplash:<user id>', ...).
-- `window_start` is when the current time window began; `used` is how much of the budget
-- this window has used so far.
create table api_budgets (
  key text primary key check (char_length(key) between 1 and 200),
  window_start timestamptz not null default now(),
  used integer not null default 0 check (used >= 0)
);

-- Same approach as the other cache tables (0005, 0008, 0011): Row Level Security on, and NO
-- policies and NO grants for normal users. Only our server code touches it, with the
-- service-role key, so nobody can read, reset or fill up someone else's counter by calling
-- the Supabase API directly.
alter table api_budgets enable row level security;
revoke all on api_budgets from anon, authenticated;

-- "May I use `p_cost` units of budget `p_key`? The budget is `p_limit` per `p_window_seconds`."
-- ONE atomic statement, so two requests arriving at the same instant can't both squeeze
-- through the last unit (Postgres locks the row while it updates it):
--   - no counter yet            -> create it, if the cost fits the limit
--   - its window has ended      -> start a new window with this cost, if it fits
--   - window still running      -> add the cost, but only if the total stays within the limit
-- `returning` gives a row back only when we inserted/updated, so the answer is
--   true  = "go ahead (and it is counted)"
--   false = "over budget: skip the call"
-- A cost that can never fit (zero, negative, or bigger than the whole limit) is always refused.
create function take_api_budget(p_key text, p_cost integer, p_limit integer, p_window_seconds integer)
returns boolean
language sql
volatile
set search_path = public
as $$
  with taken as (
    insert into api_budgets as b (key, window_start, used)
    select p_key, now(), p_cost
    where p_cost > 0 and p_cost <= p_limit and p_window_seconds > 0
    on conflict (key) do update
      set window_start = case
            when b.window_start <= now() - make_interval(secs => p_window_seconds) then now()
            else b.window_start end,
          used = case
            when b.window_start <= now() - make_interval(secs => p_window_seconds) then p_cost
            else b.used + p_cost end
      where p_cost > 0 and p_cost <= p_limit and p_window_seconds > 0
        and (b.window_start <= now() - make_interval(secs => p_window_seconds)
             or b.used + p_cost <= p_limit)
    returning 1
  )
  select exists (select 1 from taken)
$$;

-- Only the server (service role) may call it. New functions are executable by PUBLIC by
-- default in Postgres, so revoke that explicitly (same pattern as 0008 and 0011).
revoke execute on function take_api_budget(text, integer, integer, integer) from public, anon, authenticated;
grant execute on function take_api_budget(text, integer, integer, integer) to service_role;

-- ---------- 2. Length limits on `industry` ----------
-- `industry` is free text. For a company it becomes an Unsplash search AND a row in
-- `industry_images`, so unlimited length meant unlimited junk rows. 80 characters is far
-- more than any real industry name (the longest value today is 18).
-- (src/lib/industries.ts MAX_INDUSTRY_LENGTH mirrors this number.)
alter table companies add constraint companies_industry_length
  check (industry is null or char_length(industry) <= 80);
alter table people add constraint people_industry_length
  check (industry is null or char_length(industry) <= 80);
alter table industry_images add constraint industry_images_key_length
  check (char_length(industry_key) <= 80);
