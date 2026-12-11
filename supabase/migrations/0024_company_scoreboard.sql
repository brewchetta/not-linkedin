-- The front-page scoreboard ("top companies by score"), step 1: the data it reads.
--
-- WHY A NEW FUNCTION
--   The scoreboard sits on /login, which is only ever seen by SIGNED-OUT visitors. They can
--   read nothing through the normal API: `company_reviews` has no grants at all (anonymity,
--   migration 0013), `get_company_review_summary` is for signed-in users only, and the
--   `companies` / `accounts` policies are for signed-in users too. So the page's server code
--   asks for the numbers with the service-role key, and this function is what it calls.
--
-- WHAT IT RETURNS
--   One row per company with AT LEAST 3 REVIEWS: who the company is (public profile fields)
--   plus the review count and the SAME six rounded averages as get_company_review_summary(),
--   so the scoreboard's number equals the number on the company's profile card.
--   Nothing else leaves the database: no reviewer id, no job, no review text, no date.
--   An aggregate over 3 or more reviews gives away no more than the profile page already
--   shows every signed-in user.
--
-- WHY 3
--   That is the floor get_company_reviews() uses before it shows any single review, and
--   MIN_REVIEWS_TO_SHOW in src/lib/reviews.ts. A public chart must never rank a company on
--   one or two people's opinions. (Profile pages still show a score from a single review;
--   the board is deliberately stricter.) src/lib/scoreboard.ts mirrors the number as
--   MIN_SCOREBOARD_REVIEWS and a drift test (scoreboard.test.ts) reads this file to check
--   they agree.
--
-- WHO MAY CALL IT
--   Only the service role (our server code). New functions are executable by PUBLIC by
--   default in Postgres, so we revoke that explicitly. If a user could call it directly it
--   would still only return aggregates, but there is no reason to widen who can, and the
--   server caches the answer for an hour so the database isn't asked on every page view.

create function get_scoreboard_inputs()
returns table (
  company_id uuid,
  handle text,
  display_name text,
  avatar_url text,
  industry text,
  stock_ticker text,
  review_count bigint,
  avg_overall numeric,
  avg_culture numeric,
  avg_compensation numeric,
  avg_work_life_balance numeric,
  avg_management numeric,
  avg_career_growth numeric
)
-- `security definer`: runs with the owner's rights, so it can read company_reviews even
-- though nobody else can. `search_path = public`: pinned so nobody can swap in look-alike
-- tables (the standard rule for security-definer functions).
language sql security definer set search_path = public stable as $$
  select
    a.id,
    a.handle,
    a.display_name,
    a.avatar_url,
    c.industry,
    c.stock_ticker,
    count(*),
    -- The same rounding as get_company_review_summary(), on purpose.
    round(avg(r.overall_rating), 2),
    round(avg(r.culture_rating), 2),
    round(avg(r.compensation_rating), 2),
    round(avg(r.work_life_balance_rating), 2),
    round(avg(r.management_rating), 2),
    round(avg(r.career_growth_rating), 2)
  from company_reviews r
  join accounts a on a.id = r.company_id
  join companies c on c.account_id = a.id
  group by a.id, a.handle, a.display_name, a.avatar_url, c.industry, c.stock_ticker
  -- Only companies with 3 or more reviews (see "WHY 3" above).
  having count(*) >= 3
  -- A safety cap so one call can't pull an unbounded number of rows.
  limit 1000
$$;

revoke execute on function get_scoreboard_inputs() from public, anon, authenticated;
grant execute on function get_scoreboard_inputs() to service_role;
