-- Makes company reviews really anonymous (security audit finding F1, Critical).
--
-- THE PROBLEM
-- Migration 0009 hid `company_reviews.reviewer_id` with column privileges, but the author
-- could still be found through OTHER data that every signed-in user can read:
--   1. `work_experiences` is readable by everyone, including `person_id` and `company_id`.
--      The review form set `work_experiences.company_id` ONLY when someone wrote a review,
--      so "experiences linked to company X" was exactly "the people who reviewed X". The
--      link even survived a failed insert and a deleted review.
--   2. `get_company_reviews()` returned each review's exact job title and current/former
--      status, looked up live from that linked experience. Joining on the title pointed at
--      one person whenever the title was unique at the company.
--   3. Exact timestamps and no minimum number of reviews made small companies worse.
--
-- THE FIX (this migration)
--   a. `company_reviews.is_current_employee`: the "current / former" label is COPIED into
--      the review when it is written (a snapshot), so it no longer needs a live look-up in
--      `work_experiences`, and editing your profile later can't change a posted review.
--      The exact job title is no longer stored with, or shown on, a review at all.
--   b. `work_experiences.company_id` is DROPPED. Nothing else in the app used it, and a
--      public column that marks "reviewed this company" is exactly the leak. Whether a job
--      counts as "at this company" is now decided inside the database, by comparing names.
--   c. New function `create_my_company_review()`: the ONLY way to write a review. It checks
--      "this is your own job at this company" and inserts in ONE step (one transaction), so
--      there is no half-finished state and nothing public changes when someone reviews.
--      Direct INSERTs on `company_reviews` are no longer allowed.
--   d. `get_company_reviews()` returns no job title, rounds dates to the month, and returns
--      nothing until a company has at least 3 reviews.
--
-- What this does NOT change: "worked there" is still self-reported (people type their own
-- work experience), as 0009 already said. A person's profile also still lists their jobs
-- publicly, which is how profiles work; reviews just no longer point at one of them.

-- ---------- 1. Snapshot the current/former status inside the review ----------
-- Nullable: null = unknown (an old review whose experience was deleted before this ran).
-- No privilege is granted on this column (company_reviews has no user privileges at all,
-- see 0009), so users only ever see it through the functions below.
alter table company_reviews add column is_current_employee boolean;

-- Fill it in for existing reviews from the experience they point at (end_date null =
-- still works there), BEFORE the link column below is dropped.
update company_reviews r
set is_current_employee = (we.end_date is null)
from work_experiences we
where we.id = r.work_experience_id;

-- ---------- 2. Remove the public "this person reviewed that company" marker ----------
-- The old insert rule looked at work_experiences.company_id, so it has to go first
-- (Postgres refuses to drop a column a policy still uses).
drop policy "reviewer adds own review" on company_reviews;
-- No more direct inserts by users: reviews are created through the function in section 4.
revoke insert on company_reviews from authenticated;

-- The marker itself. Dropping the column also drops its index. Every existing link set by
-- the old review flow disappears with it.
alter table work_experiences drop column company_id;

-- ---------- 3. A forgiving name comparison, in the database ----------
-- Work experiences are free text ("NVIDIA Corp." / "nvidia"), so "worked at this company"
-- means the names match ignoring case, spacing and punctuation. This mirrors
-- `sameCompanyName` in src/lib/reviews.ts (which the review form uses to decide which of
-- your jobs to offer); keep them in sync. Doing the check here, too, means calling the
-- function directly can't skip it. A name with no letters or digits normalizes to '' and
-- never matches anything (so names in non-Latin scripts can't be matched by accident).
-- `immutable` = same input always gives the same output, which Postgres may optimize.
create function normalize_company_name(p_name text)
returns text
language sql immutable set search_path = public as $$
  select btrim(regexp_replace(lower(coalesce(p_name, '')), '[^a-z0-9]+', ' ', 'g'))
$$;

-- ---------- 4. Writing a review: one function, one transaction ----------
-- `security definer` = runs with the owner's rights, so it may insert into company_reviews
-- (users have no privileges on it) and read work_experiences. The checks below are
-- therefore the only gate. `set search_path = public` stops a malicious schema from
-- shadowing our tables.
--
-- Error codes (the Server Action turns them into friendly messages):
--   42501  not signed in, or not a person account
--   P0002  that job isn't one of YOUR jobs at THIS company (or the company doesn't exist)
--   23505  you already reviewed this company (the unique constraint from 0009)
--   23514  a rating or text length broke a CHECK constraint
create function create_my_company_review(
  p_company_id uuid, p_work_experience_id uuid,
  p_overall_rating smallint, p_culture_rating smallint, p_compensation_rating smallint,
  p_work_life_balance_rating smallint, p_management_rating smallint, p_career_growth_rating smallint,
  p_culture_comment text, p_compensation_comment text, p_work_life_balance_comment text,
  p_management_comment text, p_career_growth_comment text,
  p_headline text, p_pros text, p_cons text
)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_job work_experiences%rowtype;   -- the person's own job row
  v_company_name text;
begin
  -- Only signed-in PEOPLE write reviews. (company_reviews.reviewer_id references people,
  -- so a company account would fail anyway, but this gives a clear error.)
  if auth.uid() is null or not exists (select 1 from people where account_id = auth.uid()) then
    raise exception 'only people can write reviews' using errcode = '42501';
  end if;

  -- The job must be the caller's OWN (person_id = auth.uid()): nobody can attach someone
  -- else's job to their review.
  select * into v_job from work_experiences
  where id = p_work_experience_id and person_id = auth.uid();
  if not found then
    raise exception 'that job is not on your profile' using errcode = 'P0002';
  end if;

  select name into v_company_name from companies where account_id = p_company_id;
  if not found then
    raise exception 'unknown company' using errcode = 'P0002';
  end if;

  -- "Has worked there": the job's company name must match this company's name.
  if normalize_company_name(v_job.company_name) = ''
     or normalize_company_name(v_job.company_name) <> normalize_company_name(v_company_name) then
    raise exception 'that job is not at this company' using errcode = 'P0002';
  end if;

  insert into company_reviews (
    company_id, reviewer_id, work_experience_id, is_current_employee,
    overall_rating, culture_rating, compensation_rating,
    work_life_balance_rating, management_rating, career_growth_rating,
    culture_comment, compensation_comment, work_life_balance_comment,
    management_comment, career_growth_comment,
    headline, pros, cons
  ) values (
    p_company_id, auth.uid(), v_job.id,
    -- The snapshot: end_date null = still works there. Copied now so later edits to the
    -- job can't change what a posted review says about its author.
    v_job.end_date is null,
    p_overall_rating, p_culture_rating, p_compensation_rating,
    p_work_life_balance_rating, p_management_rating, p_career_growth_rating,
    p_culture_comment, p_compensation_comment, p_work_life_balance_comment,
    p_management_comment, p_career_growth_comment,
    p_headline, p_pros, p_cons
  );
end
$$;

-- ---------- 5. Reading reviews: no job title, month-only dates, minimum count ----------
-- The return type changes (reviewer_title and updated_at are gone, was_edited is new), and
-- Postgres can't change a function's return type in place, so drop and re-create it.
drop function get_company_reviews(uuid);

-- What a reader may learn about each review: ratings and text, "current/former employee",
-- the MONTH it was written, and whether it was edited. Never the author, the job title,
-- or an exact time.
--   - Dates are cut to the first of the month. The page only shows month/year anyway, and
--     exact times would let someone line a review up with a person's known activity.
--   - `was_edited` is worked out here, so the exact edit time doesn't have to leave.
--   - Reviews are only returned once the company has at least 3 (keep in sync with
--     MIN_REVIEWS_TO_SHOW in src/lib/reviews.ts): with one or two, free-text details and
--     timing point too easily at a specific person. The average ratings from
--     get_company_review_summary() still show; authors can always see their own review via
--     get_my_company_review().
create function get_company_reviews(p_company_id uuid)
returns table (
  id uuid, overall_rating smallint, culture_rating smallint, compensation_rating smallint,
  work_life_balance_rating smallint, management_rating smallint, career_growth_rating smallint,
  culture_comment text, compensation_comment text, work_life_balance_comment text,
  management_comment text, career_growth_comment text,
  headline text, pros text, cons text,
  created_at timestamptz, was_edited boolean, is_current_employee boolean
)
language sql security definer set search_path = public stable as $$
  select
    r.id, r.overall_rating, r.culture_rating, r.compensation_rating,
    r.work_life_balance_rating, r.management_rating, r.career_growth_rating,
    r.culture_comment, r.compensation_comment, r.work_life_balance_comment,
    r.management_comment, r.career_growth_comment,
    r.headline, r.pros, r.cons,
    date_trunc('month', r.created_at),
    -- created_at and updated_at differ by a moment at creation, so use a small margin.
    (r.updated_at - r.created_at) > interval '1 minute',
    r.is_current_employee
  from company_reviews r
  where r.company_id = p_company_id
    and (select count(*) from company_reviews c where c.company_id = p_company_id) >= 3
  order by r.created_at desc
  -- A safety cap so one call can't pull an unbounded number of rows.
  limit 200
$$;

-- ---------- 6. Who may run the new/changed functions ----------
-- New functions are executable by PUBLIC by default in Postgres, so revoke that and grant
-- only to signed-in users (the same pattern as 0009).
revoke execute on function normalize_company_name(text) from public, anon;
revoke execute on function get_company_reviews(uuid) from public, anon;
revoke execute on function create_my_company_review(
  uuid, uuid, smallint, smallint, smallint, smallint, smallint, smallint,
  text, text, text, text, text, text, text, text
) from public, anon;
grant execute on function normalize_company_name(text) to authenticated;
grant execute on function get_company_reviews(uuid) to authenticated;
grant execute on function create_my_company_review(
  uuid, uuid, smallint, smallint, smallint, smallint, smallint, smallint,
  text, text, text, text, text, text, text, text
) to authenticated;
