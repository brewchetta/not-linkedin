-- Migration 0036: a once-a-day cache of outside "reference" information about each company
-- (today: Wikipedia; `source` lets another service share the table later).
--
-- It copies the idea of company_stock_snapshots (migration 0008, CNBC):
--   * a cache table that ONLY the server (service role) can touch: RLS on and every privilege
--     revoked from the browser-facing roles, so nobody can read, plant or change a row;
--   * a function that "claims" the right to fetch, atomically, at most once per 24 hours.
--
-- One row per (company, source). Unlike the CNBC cache (keyed by ticker) this is keyed by COMPANY,
-- because matching a company to its Wikipedia article uses its name, website and ticker.

create table company_external_info (
  company_id uuid not null references companies (account_id) on delete cascade,
  -- Which outside service this row is from. Only Wikipedia for now; the column exists so another
  -- source can be added later by changing this CHECK (AP was evaluated and skipped: paid licence).
  source text not null check (source in ('wikipedia')),
  -- 'pending'  = a fetch was claimed but has not finished (or crashed);
  -- 'found'    = we matched an entry and `data` holds it;
  -- 'none'     = we looked and there is no confident match (`data` is null);
  -- 'error'    = the last attempt failed (`error` says why; older `data` is kept).
  status text not null default 'pending' check (status in ('pending', 'found', 'none', 'error')),
  data jsonb,
  -- A short fixed reason word such as 'rate_limited' or 'status_500'. Never page text.
  error text check (error is null or char_length(error) <= 100),
  -- When we last TRIED (not only when we succeeded): this is the clock the 24-hour rule uses.
  fetched_at timestamptz not null default now(),
  primary key (company_id, source),
  -- The stored answer is small (a short extract); a cap keeps a bug or an odd page from filling the table.
  check (data is null or char_length(data::text) <= 20000)
);

alter table company_external_info enable row level security;
revoke all on company_external_info from anon, authenticated;

-- "May I fetch this company's info from this source now?" Returns true to exactly ONE caller per
-- 24 hours, even when two page views arrive at the same instant: it is a single statement, and the
-- primary key plus the WHERE on the conflict branch make the database serialise the two callers.
-- (Same trick as claim_stock_scrape.) A company that doesn't exist raises a foreign-key error
-- (23503), and an unknown source a check error (23514); the server treats any error as "no".
create function claim_company_info(p_company_id uuid, p_source text)
returns boolean
language sql
volatile
set search_path = public
as $$
  with claimed as (
    insert into company_external_info as c (company_id, source, fetched_at)
    values (p_company_id, p_source, now())
    on conflict (company_id, source) do update
      set fetched_at = now()
      where c.fetched_at < now() - interval '24 hours'
    returning 1
  )
  select exists (select 1 from claimed)
$$;

-- Only our server (the service role) may call it. A signed-in user calling it directly could
-- otherwise burn a company's daily claim and keep its card empty.
revoke execute on function claim_company_info(uuid, text) from public, anon, authenticated;
grant execute on function claim_company_info(uuid, text) to service_role;
