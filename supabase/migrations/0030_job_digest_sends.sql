-- The job-match email ("digest"): a record of who has already been emailed today.
--
-- WHY THIS TABLE EXISTS
--   The scheduler (Vercel Schedules, see vercel.json) promises to start each run once, but its
--   own docs say it "can't rule out a duplicate delivery", does not retry a failed run, and lets
--   two runs of the same schedule overlap. Without a memory, a duplicate or overlapping run
--   would email the same person twice. So before doing any work for a person, the run CLAIMS
--   (person, day, kind) by inserting a row here. The PRIMARY KEY makes the claim atomic: when
--   two runs race, exactly one insert succeeds and the other gets unique_violation (23505), so
--   the second run knows to skip that person. No locks or extra functions are needed.
--
-- THE THREE COLUMNS THAT MATTER
--   person_id   who the email is for. `on delete cascade`: deleting an account removes its rows.
--   digest_day  the calendar date in America/New_York (see digestDay() in src/lib/job-digest.ts),
--               so "once a day" means once per New York day, not once per UTC day.
--   kind        'daily' for the real schedule and 'test' for the extra test schedule. They are
--               separate on purpose: the test job (a second schedule a little later) must not
--               be refused just because the real job already ran, and vice versa. Each kind is
--               still at most once per person per day.
--
-- WHAT STAYS AND WHAT GOES
--   A claim is KEPT only when the email was actually accepted by Resend. If the run finds no
--   jobs, hits the shared email budget or the send fails, the code deletes the claim again so a
--   manual "Run Schedule" can try again the same day. (A run that crashes between claiming and
--   releasing leaves a stale claim; for a once-a-day email that is the safe direction: it can
--   only cause a skipped email, never a double one, and the row can be deleted by hand.)
--
-- WHO MAY TOUCH IT
--   Only the service role (our server code), like api_budgets and job_postings. RLS is on and
--   every privilege is revoked from the public roles, so nobody can read who was emailed or
--   plant a row that blocks someone's email. A test proves it (tests/integration/21-...).
--
-- GROWTH
--   One row per person per day per kind. With an allowlist of one person that is nothing;
--   before the email opens to everyone, add this table to a prune job (rows older than a few
--   days are never read).

create table job_digest_sends (
  person_id uuid not null references accounts(id) on delete cascade,
  digest_day date not null,
  kind text not null check (kind in ('daily', 'test')),
  claimed_at timestamptz not null default now(),
  primary key (person_id, digest_day, kind)
);

alter table job_digest_sends enable row level security;
-- New tables in the public schema are readable and writable through the API by default in
-- Supabase, so take that away explicitly (same pattern as 0014 api_budgets).
revoke all on job_digest_sends from anon, authenticated;
