-- AI synthesis of company reviews ("what reviewers say": pros, cons and what to know), step 1: the database side.
--
-- WHAT THIS ADDS
--   1. company_review_syntheses : one cached AI summary per company (the report, how many reviews it
--      was based on, which model wrote it, when). No user can read or write it directly.
--   2. claim_review_synthesis() : the atomic "may I call Claude for this company now?" gate, the same
--      idea as claim_stock_scrape (0008) and claim_company_info (0036). Only ONE caller wins, even if
--      many page views arrive at the same instant, so one change in the reviews never costs two calls.
--   3. get_review_synthesis_state() / get_review_synthesis_inputs() : the ONLY way our server reads
--      review text for the model. Service role only.
--
-- ANONYMITY (the key risk, see CLAUDE.md "Company reviews")
--   company_reviews has no user grants at all, so reviewer_id can never be read by users. The model
--   is a new reader of review text, so the function that feeds it is deliberately narrow:
--     - it returns the headline, pros, cons and the six ratings, NOTHING ELSE: no reviewer id, no
--       job title, no dates, no "current / former employee" flag, no per-category comments, no row id;
--     - it returns NO ROWS at all until the company has 10 or more reviews (the same floor as the
--       feature itself), so a handful of reviews can never be handed over for summarising;
--     - rows come back in random order, so the order says nothing about who wrote what or when;
--     - only the service role can call it (revoked from everyone else below).
--   Our server code (src/lib/review-synthesis*.ts) adds more: it asks the model to paraphrase, drops
--   themes that fewer than 3 reviews support, and refuses any output that repeats a distinctive
--   stretch of one review's words.
--
-- WHY 10
--   Individual reviews are hidden below 3 (0013) and the scoreboard needs 3 (0024). A written
--   summary of what people SAY is more revealing than an average, so the bar is higher: with 10+
--   reviews and a 3-review minimum per theme, no sentence in the summary can come from one person.
--   src/lib/review-synthesis.ts mirrors the number as MIN_REVIEWS_FOR_SYNTHESIS and a drift test
--   (review-synthesis.test.ts) reads this file to check they agree.

create table company_review_syntheses (
  company_id uuid primary key references companies (account_id) on delete cascade,

  -- 'pending'  = a generation was claimed and has not finished (or crashed);
  -- 'ready'    = `report` holds the latest good summary;
  -- 'error'    = the LAST attempt failed (`error` says why; an older `report` is kept and still shown).
  status text not null default 'pending' check (status in ('pending', 'ready', 'error')),

  -- The validated report: {"overview": "...", "pros": [{"theme","detail","support"}], "cons": [...]}.
  -- Our code validates the model's output before saving (src/lib/review-synthesis.ts); the size cap
  -- here is a second fence so a bug can't fill the table.
  report jsonb,
  check (report is null or char_length(report::text) <= 8000),
  -- A row can only say 'ready' if there is a report to show.
  check (status <> 'ready' or report is not null),

  -- How many reviews the company had when the report was written (the "based on N reviews" label,
  -- and the number the next regeneration is compared with).
  review_count integer check (review_count is null or review_count >= 0),
  -- The newest review change (max updated_at) the report already knew about. A later change means
  -- someone edited a review since.
  based_on_changed_at timestamptz,

  -- Which model wrote it, e.g. 'claude-haiku-5-5' (so a model change is visible in the data).
  model text check (model is null or char_length(model) <= 100),
  -- When the current report was generated (NULL until the first success).
  generated_at timestamptz,

  -- When we last TRIED (success or failure). This is the clock claim_review_synthesis() uses.
  attempted_at timestamptz not null default now(),
  -- A short fixed reason word such as 'http_429' or 'bad_output'. Never model output or review text.
  error text check (error is null or char_length(error) <= 100)
);

alter table company_review_syntheses enable row level security;
-- No policies and no grants: only the service role (our server) can touch it.
revoke all on company_review_syntheses from anon, authenticated;

-- The atomic claim. One statement, so two page views can't both win:
--   - no row yet: insert one (first caller wins);
--   - a row exists: take it only if the last attempt is older than the cooldown, and stamp it now.
-- The cooldown (600 seconds in practice, CLAIM_COOLDOWN_SECONDS in review-synthesis.ts) is what
-- stops a failing model from being retried on every page view, and what makes racing callers queue.
-- Whether it is WORTH regenerating (enough new reviews, ...) is decided before this in pure code
-- (shouldRegenerate); this function only makes the answer "yes" happen once.
create function claim_review_synthesis(p_company_id uuid, p_cooldown_seconds integer)
returns boolean
language sql
volatile
set search_path = public
as $$
  with claimed as (
    insert into company_review_syntheses as s (company_id, attempted_at)
    values (p_company_id, now())
    on conflict (company_id) do update
      set attempted_at = now()
      where s.attempted_at < now() - make_interval(secs => greatest(p_cooldown_seconds, 0))
    returning 1
  )
  select exists (select 1 from claimed)
$$;

revoke execute on function claim_review_synthesis(uuid, integer) from public, anon, authenticated;
grant execute on function claim_review_synthesis(uuid, integer) to service_role;

-- How many reviews a company has and when the newest change was. Counts and one timestamp: nothing
-- about any reviewer. The server compares these with the stored report to decide whether to
-- regenerate; the timestamp never reaches a page.
create function get_review_synthesis_state(p_company_id uuid)
returns table (review_count bigint, last_change timestamptz)
language sql security definer set search_path = public stable as $$
  select count(*), max(r.updated_at)
  from company_reviews r
  where r.company_id = p_company_id
$$;

revoke execute on function get_review_synthesis_state(uuid) from public, anon, authenticated;
grant execute on function get_review_synthesis_state(uuid) to service_role;

-- The review text for the model: see "ANONYMITY" at the top. p_limit is clamped to 1-100 (the server
-- asks for 40). `order by random()` picks a random sample when there are more reviews than the limit
-- and shuffles the order, so nothing about position or time is passed on.
create function get_review_synthesis_inputs(p_company_id uuid, p_limit integer default 40)
returns table (
  overall_rating smallint,
  culture_rating smallint,
  compensation_rating smallint,
  work_life_balance_rating smallint,
  management_rating smallint,
  career_growth_rating smallint,
  headline text,
  pros text,
  cons text
)
language sql security definer set search_path = public stable as $$
  select
    r.overall_rating, r.culture_rating, r.compensation_rating,
    r.work_life_balance_rating, r.management_rating, r.career_growth_rating,
    r.headline, r.pros, r.cons
  from company_reviews r
  where r.company_id = p_company_id
    -- Nothing at all below 10 reviews (the 10 is MIN_REVIEWS_FOR_SYNTHESIS in review-synthesis.ts).
    and (select count(*) from company_reviews c where c.company_id = p_company_id) >= 10
  order by random()
  limit least(greatest(p_limit, 1), 100)
$$;

revoke execute on function get_review_synthesis_inputs(uuid, integer) from public, anon, authenticated;
grant execute on function get_review_synthesis_inputs(uuid, integer) to service_role;
