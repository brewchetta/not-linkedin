-- 0067: company social media links, and a public preview of one job posting for sharing.
--
-- PART 1: SOCIAL LINKS ON A COMPANY'S PROFILE
--   A company may list its page on five sites: Facebook, YouTube, Instagram, TikTok and X. A blank (null) column
--   means "we don't use that site right now", and the profile simply doesn't show it.
--
--   * Five columns on `companies`, not a new table: there is always at most one link per site, the links are as
--     public as the rest of the profile, and the profile page keeps reading one row.
--   * WHO MAY WRITE: `companies` keeps its default table grants and the "update own company" RLS policy
--     (0001_init.sql), so a company can set these columns DIRECTLY through the API with the public key, without our
--     form. That is why every rule lives here as a CHECK, and not only in the Server Action
--     (saveCompanyProfile in src/app/actions.ts, which runs the same rules first through src/lib/social-links.ts
--     to show a readable message). A drift test in src/lib/social-links.test.ts reads this file to keep the two
--     host lists and the length limit identical.
--   * THE RULES: the address starts with https://, its host is that site's own domain (optionally "www." or "m."),
--     there is no port, something follows the "/" (a page, not just the site's home), it has no spaces or
--     characters that could end an HTML attribute, and it is at most 300 characters. So a "Facebook" link can never
--     send a visitor to a look-alike site such as facebook.com.evil.example.
--   * LANGUAGE SCREEN: the links are member-visible text, so a trigger runs them through screen_text (0029). A
--     blocked word refuses the whole save with errcode 22023, which the Server Action shows as a fixed message.
--     The trigger is `security definer` because screen_text is closed to members (revoked in 0029).
--
-- PART 2: get_public_job(id), FOR SHARED JOB LINKS
--   Members can share a job on Facebook or X. Whoever clicks the shared link is usually NOT signed in, and the
--   sites' preview bots never are, so /jobs/<id>/share must work signed out (src/lib/supabase/proxy.ts lets
--   exactly that path through). `job_listings` stays revoked from `anon` (0006): this one function is the only
--   signed-out way in, and it returns only what a job advert shows anyway: title, description, the company's
--   name and the posting date. No account ids (not even the company's), no candidates, no other jobs.
--   Job ids are random UUIDs, so a visitor can only open a job someone shared, not walk through the list.
--   It also returns the job's pay (Part 3) and `skill_names`: the known skill names that appear in this job's own
--   title or description, so the page can work out the top required skills with the same matcher the signed-in
--   site uses (src/lib/match.ts). Only names already written in the advert can come back, so nothing new is shown.
--
-- PART 3: PAY ON A JOB POSTING
--   pay_min (required on new postings), pay_max (optional) and pay_period ('hour' or 'year'), in US dollars.
--   * The SHAPE check: no pay at all, or a period plus a minimum above zero, a maximum not below the minimum, and
--     at most $1,000 an hour or $10,000,000 a year (src/lib/job-pay.ts has the same numbers; a drift test reads
--     them from here).
--   * REQUIRED on new postings: a second CHECK, added `not valid`, so Postgres enforces it for every row
--     inserted from now on but doesn't reject the postings that existed before pay was asked for. (There is no
--     update policy on job_listings, so an old posting can't be edited into a state either check would refuse.)
--   * No new grant: `authenticated` keeps the default insert privilege and the "company adds own listing" policy
--     (0006), which now covers the pay columns too; `anon` stays revoked.

-- ---------- Part 1: the columns and their rules ----------

-- The address part after the host: at least one character, none of them whitespace, a quote, < > ` or a backslash.
-- (Written out in each CHECK below, because a CHECK can't refer to a shared constant.)
alter table companies
  add column facebook_url text
    check (char_length(facebook_url) <= 300
      and facebook_url ~ '^https://((www|m)\.)?(facebook\.com)/[^[:space:]<>"`\\]+$'),
  add column youtube_url text
    check (char_length(youtube_url) <= 300
      and youtube_url ~ '^https://((www|m)\.)?(youtube\.com)/[^[:space:]<>"`\\]+$'),
  add column instagram_url text
    check (char_length(instagram_url) <= 300
      and instagram_url ~ '^https://((www|m)\.)?(instagram\.com)/[^[:space:]<>"`\\]+$'),
  add column tiktok_url text
    check (char_length(tiktok_url) <= 300
      and tiktok_url ~ '^https://((www|m)\.)?(tiktok\.com)/[^[:space:]<>"`\\]+$'),
  add column x_url text
    check (char_length(x_url) <= 300
      and x_url ~ '^https://((www|m)\.)?(x\.com|twitter\.com)/[^[:space:]<>"`\\]+$');

-- No new grant: "read companies" (0001) already lets every signed-in account read the row, and the table's default
-- update grant plus "update own company" let only the company itself change its own links.

-- The language screen. Runs only when a social column is part of the UPDATE (saveCompanyProfile always sends all
-- five; other updates of the row skip it). Signup inserts companies without links, so INSERT needs no screen.
create function companies_screen_social_links()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if screen_text(concat_ws(E'\n', new.facebook_url, new.youtube_url, new.instagram_url, new.tiktok_url, new.x_url))
     is not null then
    -- A fixed message: never echo the link or the matched term back.
    raise exception 'a social link contains blocked words' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke execute on function companies_screen_social_links() from public, anon, authenticated;

create trigger companies_screen_social_links
  before update of facebook_url, youtube_url, instagram_url, tiktok_url, x_url on companies
  for each row execute function companies_screen_social_links();

-- ---------- Part 3: pay on a job posting (before Part 2, which returns it) ----------

alter table job_listings
  add column pay_min numeric(12, 2),
  add column pay_max numeric(12, 2),
  add column pay_period text,
  add constraint job_listings_pay_shape check (
    (pay_min is null and pay_max is null and pay_period is null)
    -- `is not null` spelled out: with a NULL period, `pay_period in (...)` is unknown, and a CHECK lets unknown pass.
    or (pay_min is not null and pay_period is not null
        and pay_period in ('hour', 'year')
        and pay_min > 0
        and (pay_max is null or pay_max >= pay_min)
        and coalesce(pay_max, pay_min) <= case pay_period when 'hour' then 1000 else 10000000 end)
  ),
  add constraint job_listings_pay_required check (pay_min is not null) not valid;

-- ---------- Part 2: the public job preview ----------

create function get_public_job(p_id uuid)
returns table (
  title text,
  description text,
  company_name text,
  created_at timestamptz,
  pay_min numeric,
  pay_max numeric,
  pay_period text,
  skill_names text[]
)
language sql
stable
security definer
set search_path = public
as $$
  select j.title, j.description, c.name, j.created_at, j.pay_min, j.pay_max, j.pay_period,
    -- A cheap, generous first pass (any known name found anywhere in the text); the TypeScript matcher then
    -- applies its own word rules and finds which ones the posting REQUIRES.
    array(
      select s.name from skills s
      where position(lower(s.name) in lower(j.title || ' ' || j.description)) > 0
      order by s.name
      limit 200
    )
  from job_listings j
  join companies c on c.account_id = j.company_id
  where j.id = p_id
$$;
revoke execute on function get_public_job(uuid) from public;
grant execute on function get_public_job(uuid) to anon, authenticated;
