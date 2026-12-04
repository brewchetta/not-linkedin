-- Two additions for the company score (reviews + stock trend + headline sentiment):
--   1. `company_stock_history`: one closing price per ticker per day, so we can
--      measure a REAL trend (e.g. the last 30 days) instead of only today's snapshot.
--   2. `company_stock_snapshots.sentiment`: how positive or negative each cached
--      headline is, scored once when the headlines are refreshed.
--
-- Both are written only by our server code (src/lib/stock-snapshot.ts), the same way
-- as the snapshot cache in 0008.

-- ---------- 1. Daily price history ----------
-- `company_stock_snapshots` keeps ONE row per ticker and overwrites it on every
-- scrape, so by itself it can't say whether a stock went up or down over a month.
-- This table is append-only: each daily scrape adds (or refreshes) that day's row.
create table company_stock_history (
  -- Same ticker text as the snapshot table and companies.stock_ticker.
  ticker text not null check (ticker ~ '^[A-Z0-9][A-Z0-9.\-]{0,11}$'),
  -- The market day the price belongs to (the date CNBC says the price is from, not
  -- necessarily the day we scraped it: a weekend scrape still shows Friday's close).
  day date not null,
  -- The latest price on that day, as a number we can do maths on. (The snapshot
  -- keeps CNBC's display strings like "1,234.50"; here we store a clean number.)
  -- `numeric` is exact, unlike float, and the check rejects zero/negative prices.
  last numeric not null check (last > 0),
  -- One row per ticker per day: scraping twice on the same market day just updates it.
  primary key (ticker, day)
);

-- Row Level Security on, NO policies and NO grants for normal users: only the server
-- (service role, which bypasses RLS) reads and writes it. Otherwise a signed-in user
-- calling the Supabase API directly could insert fake prices and skew a company's score.
alter table company_stock_history enable row level security;
revoke all on company_stock_history from anon, authenticated;

-- ---------- 2. Headline sentiment ----------
-- jsonb like the other cached fields. Shape (written by the server):
--   { "method": "claude" | "word-list",
--     "scoredAt": "<ISO time>",
--     "scores": { "<headline url>": <number from -1 (negative) to 1 (positive)>, ... } }
-- Null until a refresh has scored the headlines. The table already has RLS on and
-- no user grants (0008), so this new column is automatically server-only too.
alter table company_stock_snapshots add column sentiment jsonb;
