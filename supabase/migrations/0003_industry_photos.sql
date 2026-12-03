-- Industry background photos (from Unsplash).
--
-- Two pieces:
--   1. People get an `industry` plus the photo they picked for their profile.
--   2. `industry_images` caches one photo per industry text, used for company
--      profiles, so we call the Unsplash API once per industry instead of on
--      every page view (the free "demo" tier only allows 50 requests/hour).

-- ---------- 1. People: industry + chosen photo ----------
alter table people
  add column industry text,
  -- Unsplash photo id, e.g. "Dl6aCm3Gk2I". Lets us avoid re-fetching an unchanged photo.
  add column bg_photo_id text,
  -- The image URL Unsplash gave us. We hotlink it (Unsplash requires this).
  add column bg_image_url text,
  -- Everything needed to credit the photographer, as Unsplash requires.
  add column bg_photographer_name text,
  add column bg_photographer_url text,
  add column bg_photo_page_url text;

-- people uses column-level privileges (see 0001), so new columns are NOT readable
-- or writable by anyone until we grant them. None of these is private, so
-- signed-in users may read them all.
grant select (industry, bg_photo_id, bg_image_url, bg_photographer_name,
              bg_photographer_url, bg_photo_page_url) on people to authenticated;

-- Users may edit only the free-text `industry` directly. The bg_* photo columns
-- are deliberately NOT granted for update: otherwise a user could call the
-- Supabase API themselves and store any URL they like as their "Unsplash photo".
-- Instead the server action looks the photo up on Unsplash and writes it using
-- the server-only service-role key (which bypasses these grants).
grant update (industry) on people to authenticated;

-- ---------- 2. Cache of one photo per industry (for companies) ----------
create table industry_images (
  -- Lowercased, trimmed industry text, so "Software" and " software " share a row.
  industry_key text primary key,
  -- All photo columns are nullable on purpose: a row with no photo records
  -- "we searched and found nothing", so we don't hammer the API for odd industries.
  photo_id text,
  image_url text,
  photographer_name text,
  photographer_url text,
  photo_page_url text,
  fetched_at timestamptz not null default now()
);

alter table industry_images enable row level security;

-- Any signed-in user may read the cache (it is just public stock-photo info).
create policy "read industry_images" on industry_images for select to authenticated using (true);

-- No insert/update/delete policies and no write grants: only the server (service
-- role) fills this table. Revoking explicitly makes the intent obvious.
revoke all on industry_images from anon, authenticated;
grant select on industry_images to authenticated;
