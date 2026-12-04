-- Anonymous company reviews written by people who have worked at the company.
--
-- What this migration adds:
--   1. `company_reviews`: one review per person per company, with an overall rating,
--      five category ratings (each with an optional comment explaining it), a headline
--      and free-text pros / cons.
--   2. Row Level Security + column privileges that (a) only let someone review a
--      company they have a work experience at and (b) keep WHO wrote a review hidden.
--   3. Five small functions (RPCs) that are the ONLY way for users to read, edit or
--      delete reviews, so the author's identity can never leak.
--
-- Anti-abuse rule: a person can write ONE review per company (a unique constraint),
-- and may edit it afterwards.
--
-- Not built here: the review form and showing reviews on the company page (later).
-- Also planned for later: once a company has 10+ reviews, a reviewer may endorse
-- pros/cons from other reviews ("same experience") instead of writing their own. That
-- will be its own table; nothing below blocks it (pros/cons are nullable for that).
-- Pros/cons that many reviewers endorse are meant to be surfaced somewhere on the
-- company's profile (exact spot and endorsement threshold to be decided later).

-- ---------- 1. The table ----------
create table company_reviews (
  id uuid primary key default gen_random_uuid(),
  -- References `companies` (not `accounts`) so the database guarantees the review is
  -- about a COMPANY account. `on delete cascade`: delete the company, its reviews go.
  company_id uuid not null references companies (account_id) on delete cascade,
  -- References `people` (not `accounts`) so only PERSON accounts can write reviews:
  -- a company's id isn't in `people`, so such an insert fails. This column is what
  -- makes a review traceable to its author, so users get no way to read it (see 2).
  reviewer_id uuid not null references people (account_id) on delete cascade,
  -- The work experience that proves the reviewer worked at this company. We show
  -- "Current/Former employee, <job title>" by looking this row up when reading, so the
  -- title and current/former status can't be made up in the review itself.
  -- `on delete set null`: if the person later deletes that experience the review
  -- stays (just without a job title) instead of silently vanishing.
  -- Caveat: work_experiences is self-reported (people edit their own), so "worked
  -- there" is only as trustworthy as the person's own profile. Company confirmation
  -- of tenure could be added later.
  work_experience_id uuid references work_experiences (id) on delete set null,

  -- Ratings are whole numbers 1 (worst) to 5 (best). The CHECKs make the database
  -- refuse anything else, whatever code (or direct API call) tries to write it.
  -- What each category covers (the review form must show these explanations next to
  -- each rating so every reviewer means the same thing by it):
  --   overall_rating           your overall experience working at the company
  --   culture_rating           values, how colleagues treat each other, collaboration,
  --                            inclusion, trust, and how openly the company communicates
  --   compensation_rating      salary, bonuses, equity, benefits (health, retirement,
  --                            paid leave) and how fair pay and raises are
  --   work_life_balance_rating working hours, overtime and on-call, breaks, time off,
  --                            schedule and remote flexibility, being able to switch off
  --   management_rating        your direct manager and senior leadership: support,
  --                            feedback, fairness, communication and clear direction
  --   career_growth_rating     promotions, learning and training, mentoring, chances to
  --                            build new skills or move to other teams
  overall_rating smallint not null check (overall_rating between 1 and 5),
  culture_rating smallint not null check (culture_rating between 1 and 5),
  compensation_rating smallint not null check (compensation_rating between 1 and 5),
  work_life_balance_rating smallint not null check (work_life_balance_rating between 1 and 5),
  management_rating smallint not null check (management_rating between 1 and 5),
  career_growth_rating smallint not null check (career_growth_rating between 1 and 5),

  -- Optional: a reviewer may explain ANY of the five category ratings in a few words
  -- (e.g. "I regularly worked weekends" next to a low work-life balance score). Null
  -- (or never written) means no explanation. There is no comment for overall_rating:
  -- the headline, pros and cons below already explain the overall experience.
  -- Same idea as the other text columns: limited to 1-2000 characters when present.
  culture_comment text check (culture_comment is null or char_length(culture_comment) between 1 and 2000),
  compensation_comment text check (compensation_comment is null or char_length(compensation_comment) between 1 and 2000),
  work_life_balance_comment text check (work_life_balance_comment is null or char_length(work_life_balance_comment) between 1 and 2000),
  management_comment text check (management_comment is null or char_length(management_comment) between 1 and 2000),
  career_growth_comment text check (career_growth_comment is null or char_length(career_growth_comment) between 1 and 2000),

  -- Text limits are enforced here too (not just in the form) so someone calling the
  -- Supabase API directly can't store megabytes of text.
  headline text not null check (char_length(headline) between 1 and 120),
  -- Nullable on purpose: later a reviewer may endorse other people's pros/cons
  -- instead of writing their own. When present they must be 1-5000 characters.
  pros text check (pros is null or char_length(pros) between 1 and 5000),
  cons text check (cons is null or char_length(cons) between 1 and 5000),

  created_at timestamptz not null default now(),
  -- When the author last edited it, so the page can show "edited". Only
  -- update_my_company_review() (section 3) changes it; users cannot set it.
  updated_at timestamptz not null default now(),

  -- ONE review per person per company, enforced by the database (not just the form),
  -- so nobody can pile up reviews for or against a company. This is per person, not
  -- per job: someone with two stints at the same company still gets a single review.
  -- Authors may EDIT their review (update_my_company_review) or delete it, but never
  -- hold two. (Making several ACCOUNTS is a separate problem this can't solve.)
  unique (reviewer_id, company_id)
);
-- Reading a company's reviews filters on company_id, so index it.
create index on company_reviews (company_id);

-- ---------- 2. Security ----------
alter table company_reviews enable row level security;

-- Column-level privileges are what keep reviews anonymous (same idea as
-- people.is_job_seeking in 0001). First remove every default privilege, then grant
-- ONLY what a signed-in user needs:
--   - INSERT on the columns a review form fills in (id and created_at use their
--     defaults, so they need no grant and can't be chosen by the user).
--   - NO select, update or delete. With no SELECT, nobody can run
--     `select reviewer_id from company_reviews`. Reading, editing and deleting go
--     through the functions in section 3, which never return reviewer_id. (Editing
--     can't be a plain UPDATE either: Postgres requires SELECT access on any column an
--     UPDATE's WHERE clause reads, and we deliberately don't grant it for reviewer_id.)
revoke all on company_reviews from anon, authenticated;
grant insert (
  company_id, reviewer_id, work_experience_id,
  overall_rating, culture_rating, compensation_rating,
  work_life_balance_rating, management_rating, career_growth_rating,
  culture_comment, compensation_comment, work_life_balance_comment,
  management_comment, career_growth_comment,
  headline, pros, cons
) on company_reviews to authenticated;

-- The "has worked there" rule, enforced by the database itself. An insert is allowed
-- only if:
--   - the review is written as the signed-in user (they can't review as someone else),
--     AND
--   - work_experience_id points at one of THEIR OWN work experiences, AND
--   - that experience is at the company being reviewed.
-- (`company_reviews.company_id` is qualified because inside the subquery a bare
-- `company_id` would mean the work experience's column.)
create policy "reviewer adds own review" on company_reviews for insert to authenticated
  with check (
    reviewer_id = auth.uid()
    and exists (
      select 1 from work_experiences we
      where we.id = company_reviews.work_experience_id
        and we.person_id = auth.uid()
        and we.company_id = company_reviews.company_id
    )
  );

-- ---------- 3. Reading and deleting, through functions ----------
-- `security definer` = the function runs with its owner's rights, so it can read
-- company_reviews even though users can't. That makes each function's own WHERE
-- clause the only gate. `set search_path = public` stops a malicious schema from
-- shadowing our tables. New functions are executable by PUBLIC by default in
-- Postgres, so each one is explicitly revoked and then granted to signed-in users.

-- All of a company's reviews, newest first. Anyone signed in may read them (that is
-- the point of reviews), but the author is never returned: only the job title and
-- whether they still work there, both looked up from the linked work experience.
create function get_company_reviews(p_company_id uuid)
returns table (
  id uuid, overall_rating smallint, culture_rating smallint, compensation_rating smallint,
  work_life_balance_rating smallint, management_rating smallint, career_growth_rating smallint,
  culture_comment text, compensation_comment text, work_life_balance_comment text,
  management_comment text, career_growth_comment text,
  headline text, pros text, cons text, created_at timestamptz, updated_at timestamptz,
  reviewer_title text, is_current_employee boolean
)
language sql security definer set search_path = public stable as $$
  select
    r.id, r.overall_rating, r.culture_rating, r.compensation_rating,
    r.work_life_balance_rating, r.management_rating, r.career_growth_rating,
    r.culture_comment, r.compensation_comment, r.work_life_balance_comment,
    r.management_comment, r.career_growth_comment,
    r.headline, r.pros, r.cons, r.created_at, r.updated_at,
    we.title,
    -- end_date null = still works there. If the experience was deleted (left join
    -- finds nothing) we don't know, so this is null rather than a guess.
    case when we.id is null then null else we.end_date is null end
  from company_reviews r
  left join work_experiences we on we.id = r.work_experience_id
  where r.company_id = p_company_id
  order by r.created_at desc
  -- A safety cap so one call can't pull an unbounded number of rows.
  limit 200
$$;

-- Review count and average ratings for a company, for the header of its reviews.
-- Averages are null (not 0) when there are no reviews yet.
create function get_company_review_summary(p_company_id uuid)
returns table (
  review_count bigint, avg_overall numeric, avg_culture numeric, avg_compensation numeric,
  avg_work_life_balance numeric, avg_management numeric, avg_career_growth numeric
)
language sql security definer set search_path = public stable as $$
  select
    count(*),
    round(avg(overall_rating), 2), round(avg(culture_rating), 2),
    round(avg(compensation_rating), 2), round(avg(work_life_balance_rating), 2),
    round(avg(management_rating), 2), round(avg(career_growth_rating), 2)
  from company_reviews
  where company_id = p_company_id
$$;

-- The signed-in user's OWN review of a company (zero or one row), so a form can
-- pre-fill or say "you already reviewed this company". `reviewer_id = auth.uid()`
-- is the gate: you can only ever see your own.
create function get_my_company_review(p_company_id uuid)
returns table (
  id uuid, work_experience_id uuid, overall_rating smallint, culture_rating smallint,
  compensation_rating smallint, work_life_balance_rating smallint, management_rating smallint,
  career_growth_rating smallint,
  culture_comment text, compensation_comment text, work_life_balance_comment text,
  management_comment text, career_growth_comment text,
  headline text, pros text, cons text,
  created_at timestamptz, updated_at timestamptz
)
language sql security definer set search_path = public stable as $$
  select
    id, work_experience_id, overall_rating, culture_rating, compensation_rating,
    work_life_balance_rating, management_rating, career_growth_rating,
    culture_comment, compensation_comment, work_life_balance_comment,
    management_comment, career_growth_comment,
    headline, pros, cons, created_at, updated_at
  from company_reviews
  where company_id = p_company_id and reviewer_id = auth.uid()
$$;

-- Lets an author EDIT their own review of a company. It changes only the ratings and
-- text (including the optional category comments; pass null to clear one):
-- company_id, reviewer_id and work_experience_id are not parameters, so an edit
-- can never move the review to another company or hand it to another person. The same
-- CHECK constraints as on insert (ratings 1-5, text lengths) still apply to the new
-- values. `reviewer_id = auth.uid()` means you can only ever edit your own, and if you
-- have not reviewed that company yet it simply changes nothing. Volatile (the default)
-- since it writes.
create function update_my_company_review(
  p_company_id uuid,
  p_overall_rating smallint, p_culture_rating smallint, p_compensation_rating smallint,
  p_work_life_balance_rating smallint, p_management_rating smallint, p_career_growth_rating smallint,
  p_culture_comment text, p_compensation_comment text, p_work_life_balance_comment text,
  p_management_comment text, p_career_growth_comment text,
  p_headline text, p_pros text, p_cons text
)
returns void
language sql security definer set search_path = public as $$
  update company_reviews
  set overall_rating = p_overall_rating,
      culture_rating = p_culture_rating,
      compensation_rating = p_compensation_rating,
      work_life_balance_rating = p_work_life_balance_rating,
      management_rating = p_management_rating,
      career_growth_rating = p_career_growth_rating,
      culture_comment = p_culture_comment,
      compensation_comment = p_compensation_comment,
      work_life_balance_comment = p_work_life_balance_comment,
      management_comment = p_management_comment,
      career_growth_comment = p_career_growth_comment,
      headline = p_headline,
      pros = p_pros,
      cons = p_cons,
      updated_at = now()
  where company_id = p_company_id and reviewer_id = auth.uid()
$$;

-- Lets an author delete their own review of a company. A function (instead of a
-- DELETE policy) because a delete policy would need `reviewer_id` to be readable
-- by users, which we deliberately don't allow. Volatile (the default) since it writes.
create function delete_my_company_review(p_company_id uuid)
returns void
language sql security definer set search_path = public as $$
  delete from company_reviews
  where company_id = p_company_id and reviewer_id = auth.uid()
$$;

revoke execute on function get_company_reviews(uuid) from public, anon;
revoke execute on function get_company_review_summary(uuid) from public, anon;
revoke execute on function get_my_company_review(uuid) from public, anon;
revoke execute on function delete_my_company_review(uuid) from public, anon;
revoke execute on function update_my_company_review(
  uuid, smallint, smallint, smallint, smallint, smallint, smallint,
  text, text, text, text, text, text, text, text
) from public, anon;
grant execute on function get_company_reviews(uuid) to authenticated;
grant execute on function get_company_review_summary(uuid) to authenticated;
grant execute on function get_my_company_review(uuid) to authenticated;
grant execute on function delete_my_company_review(uuid) to authenticated;
grant execute on function update_my_company_review(
  uuid, smallint, smallint, smallint, smallint, smallint, smallint,
  text, text, text, text, text, text, text, text
) to authenticated;
