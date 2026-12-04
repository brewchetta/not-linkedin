-- State-level campaign giving (first state: Colorado, from the TRACER bulk files).
--
-- What this migration adds:
--   1. `state_giving_summaries`: for each company, year and state, how much its employees (and
--      the company itself) gave to each recipient committee. These are small, pre-added-up
--      numbers, so a profile page can read them in one fast query.
--   2. `state_data_loads`: a log of which state file was loaded and how current it is, so the
--      profile can say "data as of <date>".
--
-- Why a table we fill ourselves, instead of calling an API on each page view like the FEC card?
-- Colorado has no API. It publishes one big CSV file per year. So a person downloads the file
-- and runs `npm run ingest:tracer` (scripts/ingest-tracer.ts), which adds the donations up and
-- writes the results here. The parsing and adding-up live in src/lib/tracer.ts. Read
-- migration 0011 first if you're new: this uses the same "service-role only" cache idea.
--
-- PRIVACY (important): this table holds AGGREGATES only: a total per recipient committee. It never
-- holds an individual donor's name or address, and it holds nothing for employers that no
-- company registered (the ingest only adds up the employer spellings that companies listed on
-- /profile/edit). Storing every employer would let a one-donor employer such as "Smith Dental"
-- point back at one person's donation.

-- ---------- 1. The summaries ----------
create table state_giving_summaries (
  -- The company profile these numbers belong to. If the company account is deleted, its
  -- numbers go with it (on delete cascade).
  company_id uuid not null references companies (account_id) on delete cascade,
  -- Two-letter state code. Only 'CO' for now; the CHECK keeps the value tidy for later states.
  state text not null check (state ~ '^[A-Z]{2}$'),
  -- The reporting year, i.e. the year in the state's file name ("2026_ContributionData").
  year int not null check (year between 1990 and 2100),
  -- Who gave: 'employee' = people who listed the company as their employer;
  --           'company'  = the company itself was the contributor.
  kind text not null check (kind in ('employee', 'company')),
  -- The RECIPIENT committee: the state's own id and name for it, and which kind of committee it
  -- is (candidate / party / political / small_donor / issue / other, see committeeBucket()).
  recipient_id text not null,
  recipient_name text not null,
  recipient_type text not null check (recipient_type in ('candidate', 'party', 'political', 'small_donor', 'issue', 'other')),
  -- Total dollars to that committee in that year (refunds already netted out), and how many
  -- donations that is. Always positive: the ingest drops recipients that net to zero or less.
  amount numeric(14, 2) not null check (amount > 0),
  donation_count int not null check (donation_count >= 0),
  -- One row per company / state / year / kind / recipient. This also makes a re-run of the ingest
  -- replace rows instead of duplicating them, and it is the index the profile query uses.
  primary key (company_id, state, year, kind, recipient_id)
);

-- ---------- 2. The load log ----------
create table state_data_loads (
  state text not null check (state ~ '^[A-Z]{2}$'),
  year int not null check (year between 1990 and 2100),
  -- The file name that was loaded (a label for humans, e.g. '2026_ContributionData.csv').
  source_file text not null,
  -- How current the file was: the date the person downloaded it (or the "as of" date the
  -- state printed on its download page). Shown to visitors as "data as of ...".
  as_of date not null,
  row_count int not null,
  loaded_at timestamptz not null default now(),
  primary key (state, year)
);

-- Row Level Security on, and NO policies and NO grants for normal users (same approach as
-- `company_political_snapshots` in 0011 and `job_postings` in 0005). Only our server code reads
-- these tables, with the service-role key, and only the ingest script writes them. So a
-- signed-in user calling the Supabase API directly can't read them or plant fake figures that
-- everyone would see.
alter table state_giving_summaries enable row level security;
alter table state_data_loads enable row level security;
revoke all on state_giving_summaries from anon, authenticated;
revoke all on state_data_loads from anon, authenticated;
