-- Company stock data (price + news headlines) scraped from CNBC.
--
-- What this migration adds:
--   1. `companies.stock_ticker`: the company's stock symbol (e.g. XEL), set by the
--      company on /profile/edit. Optional: most companies aren't publicly traded.
--   2. `company_stock_snapshots`: a cache of what we last scraped for each ticker,
--      so CNBC is asked at most once every 24 hours per ticker.
--   3. `claim_stock_scrape()`: a tiny function that decides, safely, WHO gets to do
--      the next scrape when the cache is old.
--
-- The scraping code itself is in src/lib/cnbc.ts (fetch + parse) and
-- src/lib/stock-snapshot.ts (the 24-hour cache that uses this table).

-- ---------- 1. The ticker column ----------
-- A CHECK constraint makes the database itself refuse bad values, whatever code
-- writes them. The pattern allows 1-12 characters: uppercase letters, digits, and
-- `.` or `-` after the first character (real tickers like `BRK.A` use a dot).
-- The same rule lives in `normalizeTicker()` in src/lib/cnbc.ts, so users get a
-- friendly message before the database ever sees a bad value.
--
-- No new grant is needed: companies already have UPDATE on their own row (the
-- "update own company" policy from 0001), and a public stock ticker isn't private.
-- Not `unique`: we don't verify that a company really is the one behind a ticker,
-- so two accounts could enter the same one. They then simply share one cache row.
alter table companies
  add column stock_ticker text
  check (stock_ticker ~ '^[A-Z0-9][A-Z0-9.\-]{0,11}$');

-- ---------- 2. The cache table ----------
-- Keyed by TICKER, not by company: the data belongs to the stock, so if two
-- accounts share a ticker we still only scrape it once a day.
create table company_stock_snapshots (
  ticker text primary key,
  -- The price/market numbers, as the small object built by parseCnbcQuotePage().
  -- jsonb (not separate columns) because it is only ever read back whole, and the
  -- set of fields may grow without needing a new migration each time.
  -- Null until the first scrape succeeds.
  quote jsonb,
  -- Array of { title, url, publishedAt, source, premium } headlines.
  news jsonb not null default '[]',
  -- When we last TRIED to scrape (successfully or not). The 24-hour rule uses this,
  -- so a ticker that keeps failing is also only retried once a day.
  scraped_at timestamptz not null default now(),
  -- Why the last attempt failed (e.g. 'unknown ticker'), or null if it worked.
  error text
);

-- Row Level Security on, and NO policies and NO grants for normal users (the same
-- approach as `job_postings` in 0005). Only our server code reads/writes this
-- table, with the service-role key, which bypasses RLS. So a signed-in user calling
-- the Supabase API directly can't insert fake prices or news links that would then
-- be shown to everyone.
alter table company_stock_snapshots enable row level security;
revoke all on company_stock_snapshots from anon, authenticated;

-- ---------- 3. Claiming the next scrape ----------
-- The problem: if the cache is old and two people open the company page at the
-- same moment, both servers would see "old" and both would scrape CNBC. That breaks
-- the "at most once in 24 hours" rule.
--
-- The fix: before scraping, the server calls this function. It does ONE atomic
-- statement that either creates the row (first time ever) or moves `scraped_at`
-- to now, but only if the old value is more than 24 hours ago. Postgres locks the
-- row while it does this, so if two calls race, only one of them changes the row.
-- `returning` gives back a row only when we actually inserted/updated, so:
--   true  = "you won, go scrape"
--   false = "someone scraped (or tried) in the last 24 hours, use the cache"
create function claim_stock_scrape(p_ticker text)
returns boolean
language sql
-- volatile (the default) because it writes; spelled out here for clarity.
volatile
set search_path = public
as $$
  with claimed as (
    insert into company_stock_snapshots as s (ticker, scraped_at)
    values (p_ticker, now())
    on conflict (ticker) do update
      set scraped_at = now()
      where s.scraped_at < now() - interval '24 hours'
    returning 1
  )
  select exists (select 1 from claimed)
$$;

-- Only the server (service role) may call it. New functions are executable by
-- PUBLIC by default in Postgres, so we must revoke that explicitly; otherwise any
-- signed-in user could call it to block scrapes for a ticker.
revoke execute on function claim_stock_scrape(text) from public, anon, authenticated;
grant execute on function claim_stock_scrape(text) to service_role;
