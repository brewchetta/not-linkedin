-- Profile photos ("avatars") stored in Supabase Storage.
--
-- Storage in a nutshell: Supabase Storage keeps files in "buckets". Every file is
-- also described by a row in the `storage.objects` table, so we protect files the
-- exact same way we protect data: with Row Level Security (RLS) policies.
--
-- Three pieces:
--   1. A public bucket called `avatars`, with a size limit and a file-type allow-list.
--   2. RLS policies so each user can only manage files inside THEIR OWN folder.
--   3. Taking away users' direct write access to `accounts.avatar_url`, so the
--      server (which has just verified an upload) is the only one who sets it.

-- ---------- 1. The bucket ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'avatars',
  'avatars',
  -- public = true means anyone with a file's URL can VIEW it, even when logged
  -- out (a plain <img> tag can't send a login cookie to Storage). Profile pictures
  -- aren't secret, and each path starts with a random user uuid, so URLs can't
  -- be guessed. This only affects reading: writing is still locked down below.
  true,
  -- 2 MB. Storage itself rejects bigger files, as a second line of defense behind
  -- the check in our Server Action.
  2097152,
  -- Only real image formats, so nobody can park an .html or .exe file on our domain.
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do nothing; -- safe to re-run the migration

-- ---------- 2. Who may write to the bucket ----------
-- Our upload code saves each file as "<user id>/<something>.<ext>", so the FIRST
-- folder in the path is the owner's auth user id. storage.foldername(name) splits a
-- path into its folders as an array (Postgres arrays start at 1), and auth.uid() is
-- the id of the signed-in user making the request. Comparing the two means:
-- "you may only touch files in the folder named after you".
--
-- There is deliberately no select policy for strangers: because the bucket is
-- public, reading a file by its URL doesn't go through these policies at all.
-- Our own policy below lets the OWNER list/read their own files, which Storage needs
-- when deleting or replacing one.

create policy "avatars: owner can read own files" on storage.objects
  for select to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- `with check` validates the NEW row being written (the path they are uploading to).
create policy "avatars: owner can upload to own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- `using` picks which existing rows may be changed; `with check` stops them
-- from renaming a file into someone else's folder.
create policy "avatars: owner can update own files" on storage.objects
  for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "avatars: owner can delete own files" on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------- 3. Lock down accounts.avatar_url ----------
-- 0001 let users update avatar_url directly. That would let anyone store ANY url
-- there (a tracking pixel, an inappropriate image on someone else's server...) and
-- have it shown to every visitor of their profile. Same problem, same fix as the
-- bg_* photo columns in 0003: remove the privilege. The server action uploads the
-- file, then writes the resulting URL with the server-only service-role key,
-- which bypasses these grants. display_name stays user-editable.
--
-- Why we revoke the WHOLE table-level update first, not just `avatar_url`: in
-- Postgres, a table-level privilege covers every column, and revoking one column
-- from it does nothing. Supabase hands `authenticated` a table-level UPDATE on new
-- tables by default, and 0001 only revoked insert/delete, so its column grant
-- ("update (display_name, avatar_url)") was never the real limit. (Side effect:
-- users could also have edited their own `handle` and `account_type`; now they can't.)
-- Revoke the table-level privilege, then grant back just the one column users edit.
revoke update on accounts from authenticated;
grant update (display_name) on accounts to authenticated;
