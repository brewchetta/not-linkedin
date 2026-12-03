-- Cache of job postings fetched from the JobYap API (Match program).
--
-- Why a cache? The list endpoint of JobYap returns only a title, company and
-- link. The full job DESCRIPTION (the text we match a person's skills against)
-- needs one extra request per job. Without a cache, every visit to /matches
-- would repeat those requests. JobYap asks API users to keep traffic modest, so
-- we remember each description in our own database instead.

create table job_postings (
  -- JobYap's own numeric id for the posting, so the same job is never stored twice.
  jobyap_id bigint primary key,
  title text not null,
  company text not null,
  -- The posting's page on JobYap (we link to it and credit JobYap).
  url text not null,
  -- Where the employer takes applications. Nullable: not every posting has one.
  apply_url text,
  -- The job description as plain markdown text. This is what skills are matched against.
  description text not null default '',
  -- When we last asked JobYap. Old rows get refreshed (postings change or close).
  fetched_at timestamptz not null default now()
);

-- Row Level Security on, and NO policies and NO grants for normal users.
-- Only our server code touches this table, using the service-role key (which
-- bypasses RLS). That is least-privilege: a signed-in user calling the Supabase
-- API directly can neither read nor write it, so nobody can poison the cache
-- with fake job text that would then be shown to other users.
alter table job_postings enable row level security;
revoke all on job_postings from anon, authenticated;
