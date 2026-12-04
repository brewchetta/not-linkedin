-- Test data: publicly traded companies for trying out the CNBC stock + news feature.
--
-- How to run it:
--   - Local Supabase: `supabase db reset` runs every migration and then this file
--     automatically (seed.sql is the Supabase CLI's convention).
--   - Hosted project: paste it into the SQL editor (or run it with psql). It is
--     safe to run more than once: it skips companies that already exist and just
--     re-applies their details.
--
-- Why insert into auth.users? In this app a company is not just a row in
-- `companies`: every account is a Supabase Auth user, and the `handle_new_user`
-- trigger (migration 0001) creates the matching `accounts` + `companies` rows from
-- the user's metadata. Inserting the auth user is therefore the same path a real
-- sign-up takes, so the data ends up exactly as the app expects it.
--
-- These accounts can NOT be logged into: they have no password (an empty
-- encrypted_password never matches anything). They exist only so their public
-- profiles at /p/<handle> can be viewed by any signed-in user. The emails use the
-- reserved `.test` domain, which can never receive real mail.
--
-- The tickers deliberately cover the cases the scraper handles:
--   NVDA, ADBE = plain US tickers
--   BRK-B      = share class written with a dash (CNBC calls it BRK.B; the scraper retries)
--   VOD-GB     = a foreign market (London), where CNBC itself uses the dash

-- ---------- 1. The auth users (the trigger creates accounts + companies) ----------
-- Fixed ids (instead of gen_random_uuid()) so re-running finds the same rows, and
-- `on conflict (id) do nothing` skips any that already exist.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  -- Supabase Auth expects these to be '' rather than NULL; NULLs can break
  -- listing users in the dashboard.
  confirmation_token, recovery_token, email_change_token_new, email_change
)
select
  '00000000-0000-0000-0000-000000000000', s.id::uuid, 'authenticated', 'authenticated', s.email, '',
  '{"provider": "email", "providers": ["email"]}'::jsonb,
  -- The same metadata the sign-up form sends (see signUp in src/app/actions.ts).
  jsonb_build_object('account_type', 'company', 'handle', s.handle, 'display_name', s.name),
  now(), now(),
  '', '', '', ''
from (values
  ('5eed0000-0000-4000-8000-000000000001', 'nvidia@seed.notlinkedin.test',    'nvidia',             'NVIDIA'),
  ('5eed0000-0000-4000-8000-000000000002', 'adobe@seed.notlinkedin.test',     'adobe',              'Adobe'),
  ('5eed0000-0000-4000-8000-000000000003', 'berkshire@seed.notlinkedin.test', 'berkshire-hathaway', 'Berkshire Hathaway'),
  ('5eed0000-0000-4000-8000-000000000004', 'vodafone@seed.notlinkedin.test',  'vodafone',           'Vodafone')
) as s (id, email, handle, name)
on conflict (id) do nothing;

-- ---------- 2. Company details, including the stock ticker ----------
-- An UPDATE (not part of the insert) so re-running the file also refreshes these
-- details on companies that were seeded earlier.
update companies c
set industry = d.industry,
    size_range = d.size_range,
    website = d.website,
    location = d.location,
    description = d.description,
    stock_ticker = d.stock_ticker
from (values
  ('5eed0000-0000-4000-8000-000000000001', 'Semiconductors', '10,001+', 'https://www.nvidia.com', 'Santa Clara, CA',
   'Designs GPUs and AI computing platforms.', 'NVDA'),
  ('5eed0000-0000-4000-8000-000000000002', 'Software', '10,001+', 'https://www.adobe.com', 'San Jose, CA',
   'Makes creative, document and marketing software.', 'ADBE'),
  ('5eed0000-0000-4000-8000-000000000003', 'Conglomerate', '10,001+', 'https://www.berkshirehathaway.com', 'Omaha, NE',
   'Holding company that owns insurance, rail, energy and consumer businesses.', 'BRK-B'),
  ('5eed0000-0000-4000-8000-000000000004', 'Telecommunications', '10,001+', 'https://www.vodafone.com', 'Newbury, UK',
   'Mobile and broadband network operator.', 'VOD-GB')
) as d (id, industry, size_range, website, location, description, stock_ticker)
where c.account_id = d.id::uuid;
