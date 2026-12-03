// A Supabase client that uses the SERVICE-ROLE key.
//
// Normal clients (server.ts / client.ts) use the public "anon" key plus the
// signed-in user's session, so Row Level Security and column privileges limit
// what they can touch. The service-role key is the opposite: it bypasses all of
// that and can do anything. We need it for these jobs:
//   - filling the cache tables `industry_images`, `job_postings` and
//     `company_news_cache` (no user should write there, or they could plant fake
//     photos, job text or headlines that other users would then see),
//   - saving a person's Unsplash photo columns after the SERVER has verified them, and
//   - saving `accounts.avatar_url` after the SERVER has stored an uploaded profile
//     photo in Supabase Storage (users can't write that column themselves).
//
// Because it is so powerful, this file:
//   - imports "server-only", so the build fails if a Client Component ever
//     imports it (which would ship the secret key to every browser), and
//   - reads a variable WITHOUT the NEXT_PUBLIC_ prefix, so Next.js never exposes
//     it to the browser.
// Only use it AFTER you have checked who the user is (e.g. via requireUser()).
import "server-only";
import { createClient } from "@supabase/supabase-js";

// Returns null instead of throwing when the key isn't configured, so the app
// keeps working (just without photos) on a machine that hasn't set it up yet.
export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    // This client never signs anyone in, so don't keep or refresh any session.
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
