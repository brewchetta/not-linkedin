-- Employer screening chatbot: stored interviews + the employer's shortlist.
--
-- THE FLOW
--   1. A PERSON opens a company's job listing and chats with the company's AI screening
--      assistant, which asks about the skills that listing needs.
--   2. The conversation is stored (screening_sessions + screening_messages).
--   3. When the assistant has heard enough it files an assessment. The app's own code (not the
--      AI) decides whether the candidate is strong enough to FLAG, and if so adds a row to
--      shortlist_entries, which the owning COMPANY sees and can shortlist or dismiss.
--
-- WHO MAY DO WHAT (the privacy design)
--   - Nobody can INSERT or UPDATE sessions, messages or flags through the public API. Our
--     server writes them with the service-role key AFTER checking who the caller is (the same
--     pattern as accounts.avatar_url and job_postings). Otherwise a candidate could write
--     their own assessment, or a company could invent a conversation.
--   - The candidate can READ their own interview (transcript + assessment) and DELETE it
--     ("withdraw"). Deleting cascades to the messages and the flag, so withdrawing really
--     removes everything.
--   - The owning company can READ the interviews for ITS OWN job listings, and can change the
--     `status` of its own shortlist entries (column privilege: nothing else is editable).
--   - The candidate can NOT see the shortlist, so they never learn whether they were flagged
--     or dismissed.
--   - Nothing here touches people.is_job_seeking or people.open_to_matches (see CLAUDE.md).
--     Taking an interview is the candidate's explicit, per-job choice (`consented_at`); it is
--     independent of the "let companies find me" opt-in.

-- ---------- 1. Interview sessions ----------
create table screening_sessions (
  id uuid primary key default gen_random_uuid(),
  -- If the listing is deleted, its interviews go with it.
  job_id uuid not null references job_listings (id) on delete cascade,
  -- Copied from the listing by the server. References `companies` / `people` so the database
  -- itself guarantees the right kind of account is on each side.
  company_id uuid not null references companies (account_id) on delete cascade,
  candidate_id uuid not null references people (account_id) on delete cascade,
  status text not null default 'active' check (status in ('active', 'completed')),
  -- The moment the candidate ticked "I understand the company will see this conversation".
  consented_at timestamptz not null,
  -- The validated assessment (skill ratings with evidence, summary, recommendation), written
  -- by the server when the interview completes. A size cap stops runaway output.
  assessment jsonb check (assessment is null or pg_column_size(assessment) <= 20000),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  -- One interview per person per job: it keeps the cost (and the employer's inbox) bounded.
  unique (job_id, candidate_id)
);
create index screening_sessions_company on screening_sessions (company_id, created_at desc);
create index screening_sessions_candidate on screening_sessions (candidate_id);

-- ---------- 2. Messages ----------
create table screening_messages (
  id bigint generated always as identity primary key,
  session_id uuid not null references screening_sessions (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  -- Length limit in the database too, so a bug in the app can't store megabytes.
  content text not null check (char_length(content) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index screening_messages_session on screening_messages (session_id, id);

-- ---------- 3. The employer's shortlist ----------
create table shortlist_entries (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies (account_id) on delete cascade,
  candidate_id uuid not null references people (account_id) on delete cascade,
  job_id uuid not null references job_listings (id) on delete cascade,
  -- If the candidate withdraws the interview, the flag disappears with it.
  session_id uuid not null references screening_sessions (id) on delete cascade,
  -- Why the app flagged this person (the assessment summary, written by the assistant).
  reasoning text not null check (char_length(reasoning) between 1 and 2000),
  -- 'flagged' = the assistant recommended a look; the company then moves it on.
  status text not null default 'flagged' check (status in ('flagged', 'shortlisted', 'dismissed')),
  flagged_by text not null default 'assistant' check (flagged_by = 'assistant'),
  created_at timestamptz not null default now(),
  unique (job_id, candidate_id)
);
create index shortlist_entries_company on shortlist_entries (company_id, status, created_at desc);

-- ---------- Privileges ----------
-- Supabase gives new tables broad default privileges; start from NOTHING and add only what is
-- needed. (Row Level Security below then narrows each privilege to the right rows.)
revoke all on screening_sessions, screening_messages, shortlist_entries from anon, authenticated;

grant select, delete on screening_sessions to authenticated;
grant select on screening_messages to authenticated;
grant select on shortlist_entries to authenticated;
-- Column-level: a company may change ONLY the status of a flag, nothing else about it.
grant update (status) on shortlist_entries to authenticated;

alter table screening_sessions enable row level security;
alter table screening_messages enable row level security;
alter table shortlist_entries enable row level security;

-- ---------- Row Level Security ----------
-- Sessions: the candidate sees their own, the company sees the ones for its own listings.
create policy "read own or company screening sessions" on screening_sessions for select to authenticated
  using (candidate_id = auth.uid() or company_id = auth.uid());
-- Only the candidate may withdraw (delete) an interview.
create policy "candidate withdraws own session" on screening_sessions for delete to authenticated
  using (candidate_id = auth.uid());

-- Messages: visible to exactly the people who can see the session they belong to. (The
-- subquery is itself filtered by the sessions policy above.)
create policy "read messages of visible sessions" on screening_messages for select to authenticated
  using (exists (
    select 1 from screening_sessions s
    where s.id = screening_messages.session_id
      and (s.candidate_id = auth.uid() or s.company_id = auth.uid())
  ));

-- Shortlist: the owning company only. The candidate gets no policy, so they see nothing.
create policy "company reads own shortlist" on shortlist_entries for select to authenticated
  using (company_id = auth.uid());
create policy "company updates own shortlist" on shortlist_entries for update to authenticated
  using (company_id = auth.uid())
  with check (company_id = auth.uid());
