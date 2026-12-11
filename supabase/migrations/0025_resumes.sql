-- Resume uploads for people ("Resume" on /profile/edit).
--
-- THE FLOW
--   A person uploads ONE PDF resume (a new upload replaces the old one). For now only its owner
--   can open it, through the app's `/resume` page. Later, companies a person applies to will be
--   allowed to open it too; that will be a separate "who may view" table checked by a server
--   route, so nothing here has to change shape for it.
--
-- THE DESIGN (same ideas as the profile photos in 0004, but PRIVATE)
--   1. A PRIVATE Storage bucket `resumes`: `public = false`, so there is no URL that works for
--      strangers (unlike `avatars`, whose public URLs anyone with the link can open). Every read
--      goes through Storage RLS (the owner only) or through our server with the service role.
--   2. Storage RLS policies: a user may read, add and delete files only inside THEIR OWN folder
--      (`<user id>/...`). There is no policy for anyone else, so another person, a company or a
--      stranger gets nothing, not even a file list.
--   3. A small table `person_resumes` (one row per person) with the display name, size and date
--      of the current resume. Like `accounts.avatar_url`, it is written ONLY by our server
--      (service role) after it has checked the file, so a user can't point the row at someone
--      else's file or invent a size.
--
-- The checks that make sure the file really is a PDF (the first bytes are `%PDF-`) live in the
-- Server Action: Storage only checks the type the uploader CLAIMS.

-- ---------- 1. The bucket ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'resumes',
  'resumes',
  -- PRIVATE. A resume holds a phone number, an address and a work history: never public.
  false,
  -- 5 MB. Storage itself rejects bigger files, as a second line of defense behind the check in
  -- our Server Action (`MAX_RESUME_BYTES` in src/lib/resume.ts is the same number; a test reads
  -- this file to check they agree). next.config.ts raises Next's request-body cap just above it.
  5242880,
  -- PDF only, so nobody can park an .html or .exe file on our domain.
  array['application/pdf']
)
on conflict (id) do nothing; -- safe to re-run the migration

-- ---------- 2. Who may touch files in the bucket ----------
-- Our upload code saves each file as "<user id>/<timestamp>.pdf", so the FIRST folder in the path is
-- the owner's auth user id (see 0004 for how storage.foldername and auth.uid() work).
-- There is deliberately NO update policy: a replacement resume is a NEW file with a new name, and the
-- old one is deleted, so files are never edited in place.
create policy "resumes: owner can read own files" on storage.objects
  for select to authenticated
  using (bucket_id = 'resumes' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "resumes: owner can upload to own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'resumes' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "resumes: owner can delete own files" on storage.objects
  for delete to authenticated
  using (bucket_id = 'resumes' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------- 3. The record of the current resume ----------
create table person_resumes (
  -- One resume per person. The primary key is also the foreign key: deleting the person
  -- deletes the row. (The FILE in Storage is not removed by this cascade, the same as for
  -- profile photos: Storage is a separate system. See "Resumes" in CLAUDE.md.)
  person_id uuid primary key references people (account_id) on delete cascade,
  -- Where the file is inside the `resumes` bucket: "<user id>/<timestamp>.pdf". It starts with
  -- the person's own id (checked below), so the row can never point at someone else's file.
  storage_path text not null check (storage_path like person_id::text || '/%'),
  -- The name the person's file had, shown back to them ("Jane-Doe-CV.pdf"). Display only: it is
  -- never used in a path or a header. Cleaned and cut to 120 characters by the server
  -- (`cleanResumeFileName` in src/lib/resume.ts); the database repeats the limit.
  file_name text not null check (char_length(file_name) between 1 and 120),
  -- Same 5 MB number as the bucket above.
  size_bytes integer not null check (size_bytes between 1 and 5242880),
  uploaded_at timestamptz not null default now()
);

-- ---------- Privileges ----------
-- Supabase gives new tables broad default privileges; start from NOTHING and add only what is needed.
revoke all on person_resumes from anon, authenticated;
-- A person may READ their own row (the edit page shows the file name and date). No insert,
-- update or delete: the server writes with the service role after validating the upload.
grant select on person_resumes to authenticated;

alter table person_resumes enable row level security;

-- ---------- Row Level Security ----------
-- You see only your own row. Companies and other people see nothing: when companies get access
-- later it will go through a server route (or a security-definer function) that checks a grant,
-- not through a looser policy here.
create policy "read own resume record" on person_resumes for select to authenticated
  using (person_id = auth.uid());
