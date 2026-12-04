-- Company political money (campaign finance) from the FEC's OpenFEC API.
--
-- What this migration adds:
--   1. Two optional columns on `companies` that say WHICH FEC records belong to the
--      company: its political action committee(s) (PACs) and the employer names that
--      donors typed on their donation forms.
--   2. `company_political_snapshots`: a cache of what we last fetched from the FEC for
--      each company, so the API is asked at most once a week per company.
--   3. `claim_political_fetch()`: a tiny function that decides, safely, WHO gets to do
--      the next fetch when the cache is old.
--
-- The fetching code is in src/lib/fec.ts (talk to the API + parse) and
-- src/lib/political-snapshot.ts (the weekly cache that uses this table). This copies
-- the pattern of migration 0008 (CNBC stock data); read that one first if you're new.
--
-- Why does the company have to tell us the mapping? Corporations can't give to federal
-- candidates directly, so there is no "company" record to look up. Money shows up in
-- two indirect ways, and each needs its own link:
--   * the company's PAC (a committee run by the company): linked by its committee id;
--   * employees' personal donations: the FEC only records the employer as FREE TEXT
--     ("Google", "Google Inc", "Alphabet"), so the company lists the spellings to count.

-- ---------- 1. The mapping columns ----------
-- FEC committee ids look like C00227546: a letter C followed by 8 digits.
-- The CHECK joins the array into one comma-separated string and tests it against a
-- pattern (postgres can't run a regex on each array element inside a CHECK, so this
-- is the usual trick). The pattern allows an empty array, or 1-5 well-formed ids.
-- The same rule lives in `parseCommitteeIds()` in src/lib/fec.ts, so people get a
-- friendly message before the database ever has to refuse a value.
--
-- No new grant is needed: companies already have UPDATE on their own row (the
-- "update own company" policy from 0001), and a company's PAC id is public record.
alter table companies
  add column fec_committee_ids text[] not null default '{}'
    check (array_to_string(fec_committee_ids, ',') ~ '^(C[0-9]{8}(,C[0-9]{8}){0,4})?$');

-- Employer spellings, 2-80 characters each, 0-5 of them, no control characters (such
-- as newlines) and no `|` (which we use here as the separator for the check).
-- Mirrors `parseEmployerNames()` in src/lib/fec.ts.
alter table companies
  add column donation_employer_names text[] not null default '{}'
    check (array_to_string(donation_employer_names, '|') ~ '^([^|[:cntrl:]]{2,80}(\|[^|[:cntrl:]]{2,80}){0,4})?$');

-- ---------- 2. The cache table ----------
-- Keyed by COMPANY (unlike the stock cache, which is keyed by ticker) because the
-- mapping above belongs to one company account.
create table company_political_snapshots (
  company_id uuid primary key references companies (account_id) on delete cascade,
  -- Everything we fetched, as the object built by fetchPoliticalSnapshot() in
  -- src/lib/fec.ts. jsonb because it is only ever read back whole and its shape may
  -- grow. Null until the first fetch succeeds.
  data jsonb,
  -- The mapping (committee ids + employer names) the data was fetched FOR. If the
  -- company edits its mapping, the cached data no longer matches and must not be
  -- shown as if it did; the code compares this against the current mapping.
  mapping_key text not null default '',
  -- When we last TRIED to fetch (successfully or not). The weekly rule uses this, so a
  -- company whose fetch keeps failing is also only retried once a week.
  fetched_at timestamptz not null default now(),
  -- Why the last attempt failed (e.g. 'rate limited'), or null if it worked.
  error text
);

-- Row Level Security on, and NO policies and NO grants for normal users (same approach
-- as `company_stock_snapshots` in 0008 and `job_postings` in 0005). Only our server
-- code reads/writes this table, with the service-role key, so a signed-in user calling
-- the Supabase API directly can't plant fake donation figures that everyone would see.
alter table company_political_snapshots enable row level security;
revoke all on company_political_snapshots from anon, authenticated;

-- ---------- 3. Claiming the next fetch ----------
-- The problem (same as 0008): if the cache is old and two people open the company page
-- at the same moment, both servers would fetch from the FEC, wasting its rate limit.
-- The fix: before fetching, the server calls this function. It does ONE atomic
-- statement that either creates the row (first time ever) or moves `fetched_at` to
-- now, but only when a refresh is actually due. Postgres locks the row while it does
-- this, so if two calls race only one of them changes it. `returning` gives back a row
-- only when we inserted/updated, so:
--   true  = "you won, go fetch"
--   false = "someone fetched (or tried) recently, use the cache"
--
-- A refresh is due when EITHER:
--   * the last attempt was more than 7 days ago (FEC filings change slowly), OR
--   * the company has changed its mapping since (p_mapping_key differs from the stored
--     one) AND the last attempt was more than an hour ago. The one-hour floor stops a
--     company from forcing a fetch on every page view by editing its mapping in a loop.
create function claim_political_fetch(p_company uuid, p_mapping_key text)
returns boolean
language sql
-- volatile (the default) because it writes; spelled out here for clarity.
volatile
set search_path = public
as $$
  with claimed as (
    insert into company_political_snapshots as s (company_id, mapping_key, fetched_at)
    values (p_company, p_mapping_key, now())
    on conflict (company_id) do update
      set fetched_at = now(),
          mapping_key = p_mapping_key
      where s.fetched_at < now() - interval '7 days'
         or (s.mapping_key is distinct from p_mapping_key and s.fetched_at < now() - interval '1 hour')
    returning 1
  )
  select exists (select 1 from claimed)
$$;

-- Only the server (service role) may call it. New functions are executable by PUBLIC
-- by default in Postgres, so we must revoke that explicitly; otherwise any signed-in
-- user could call it to block refreshes for a company.
revoke execute on function claim_political_fetch(uuid, text) from public, anon, authenticated;
grant execute on function claim_political_fetch(uuid, text) to service_role;
