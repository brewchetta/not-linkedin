// Everything that talks to the Unsplash API lives in this one file.
//
// Why server-only? The Unsplash access key is a secret. If it were used in the
// browser, anyone could copy it from the network tab and use up our rate limit
// (the free "demo" tier allows just 50 API calls per hour). "server-only" makes
// the build fail if a Client Component ever imports this file.
//
// Unsplash API rules we follow (https://help.unsplash.com/api-guidelines):
//   - Hotlink: show the image URLs Unsplash gives us; never re-host the files.
//   - Credit: always show "Photo by <photographer> on Unsplash" with links.
//     The links carry utm_* parameters so Unsplash knows the traffic came from us.
//   - Download tracking: when a photo is actually chosen, ping its
//     `download_location` URL so the photographer gets counted.
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { takeBudget } from "@/lib/api-budget";
import { SHARED_BUDGETS } from "@/lib/api-limits";
import { MAX_INDUSTRY_LENGTH } from "@/lib/industries";
import { logSecurityEvent } from "@/lib/security-events";

const API = "https://api.unsplash.com";
const UTM = "utm_source=notlinkedin&utm_medium=referral";

// The small, flat shape the rest of our app uses. Unsplash's raw response is
// big and deeply nested; we keep only what we need.
export type Photo = {
  id: string;
  imageUrl: string; // base image URL (already contains Unsplash's tracking `ixid`)
  photographerName: string;
  photographerUrl: string; // link to the photographer's Unsplash page
  photoPageUrl: string; // link to this photo on Unsplash
  downloadLocation?: string; // only present on fresh API results
};

// The part of Unsplash's JSON response that we read.
type UnsplashPhoto = {
  id: string;
  urls: { raw: string };
  user: { name: string; links: { html: string } };
  links: { html: string; download_location: string };
};

// Adds our utm_* tracking to a link that may or may not already have a "?".
const withUtm = (url: string) => `${url}${url.includes("?") ? "&" : "?"}${UTM}`;

// Turns Unsplash's response object into our flat Photo shape.
function toPhoto(p: UnsplashPhoto): Photo {
  return {
    id: p.id,
    imageUrl: p.urls.raw,
    photographerName: p.user.name,
    photographerUrl: withUtm(p.user.links.html),
    photoPageUrl: withUtm(p.links.html),
    downloadLocation: p.links.download_location,
  };
}

// If Unsplash says "too many requests", stop calling it for a few minutes.
// Without this, every page view of a company with an uncached industry would
// make another doomed request. (Module-level variable = lives as long as the
// server process; good enough for a simple safety valve.)
let pausedUntil = 0;

// One place that makes an authenticated GET request to Unsplash.
// Returns parsed JSON, or null on any failure (so callers can just skip the photo).
async function unsplashGet<T>(urlOrPath: string): Promise<T | null> {
  const key = process.env.UNSPLASH_ACCESS_KEY;
  if (!key || Date.now() < pausedUntil) return null;
  // Every Unsplash request, whoever caused it, counts against one shared hourly budget
  // that sits below Unsplash's own 50/hour limit. Without it a few accounts changing their
  // industry (a new photo search each time) could use up the quota for everyone.
  // (Callers already treat null as "no photo this time".)
  if (!(await takeBudget(SHARED_BUDGETS.unsplashRequests))) return null;
  try {
    const res = await fetch(urlOrPath.startsWith("http") ? urlOrPath : `${API}${urlOrPath}`, {
      // Unsplash identifies our app by this header (a "Client-ID", not a login).
      headers: { Authorization: `Client-ID ${key}`, "Accept-Version": "v1" },
      // Always ask Unsplash fresh; WE decide what to cache (in our database).
      cache: "no-store",
      // Never let a slow third-party API hang our page.
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 403 || res.status === 429) {
      pausedUntil = Date.now() + 5 * 60 * 1000; // rate limited: back off 5 minutes
      // Recorded as a security event (audit F8) instead of a plain console.warn: repeated
      // rate limits mean someone may be using up our quota (alert `outside_api_failures`).
      await logSecurityEvent({ type: "external.failed", subject: "unsplash", details: { status: res.status, paused: true } });
      return null;
    }
    // A 404 is normal (e.g. a photo id that doesn't exist); other failures are worth recording.
    if (!res.ok) {
      if (res.status !== 404) await logSecurityEvent({ type: "external.failed", subject: "unsplash", details: { status: res.status } });
      return null;
    }
    return (await res.json()) as T;
  } catch {
    // network error / timeout
    await logSecurityEvent({ type: "external.failed", subject: "unsplash", details: { status: "network" } });
    return null;
  }
}

// Search Unsplash for landscape photos matching some text (e.g. "Healthcare").
// Used for the "pick one of several photos" step on a person's profile.
export async function searchPhotos(query: string, count = 6): Promise<Photo[]> {
  return (await searchPhotosOrNull(query, count)) ?? [];
}

// Same search, but returns null when the REQUEST failed (no key, rate limit,
// network error) as opposed to [] when Unsplash simply had no matches. The
// difference matters for caching: we remember "no matches" but never "failed".
async function searchPhotosOrNull(query: string, count: number): Promise<Photo[] | null> {
  const q = query.trim().slice(0, 60);
  if (!q) return [];
  const data = await unsplashGet<{ results: UnsplashPhoto[] }>(
    // content_filter=high asks Unsplash to leave out questionable images.
    `/search/photos?query=${encodeURIComponent(q)}&per_page=${count}&orientation=landscape&content_filter=high`,
  );
  return data ? data.results.map(toPhoto) : null;
}

// Look up one photo by id. We use this to VERIFY a photo the browser says the
// user picked: we never trust a URL sent from the browser, we ask Unsplash.
export async function getPhoto(id: string): Promise<Photo | null> {
  // Unsplash ids are letters, digits, "-" and "_". Reject anything else so a
  // crafted id can't change which URL we request.
  if (!/^[\w-]{5,20}$/.test(id)) return null;
  const data = await unsplashGet<UnsplashPhoto>(`/photos/${id}`);
  return data ? toPhoto(data) : null;
}

// Tell Unsplash this photo was really chosen. We don't need the response.
export async function trackDownload(downloadLocation?: string) {
  // Only follow links that point at Unsplash's own API, never an arbitrary URL.
  if (!downloadLocation?.startsWith(`${API}/`)) return;
  await unsplashGet(downloadLocation);
}

// ---------- Company photos: one cached photo per industry ----------

// How long to remember "Unsplash had no photo for this industry" before trying again.
const MISS_RETRY_MS = 24 * 60 * 60 * 1000;

// Returns the background photo for an industry like "Software", or null.
// First call for an industry asks Unsplash and saves the answer in our
// `industry_images` table; every later call (by anyone) reads our table, so
// it costs no Unsplash requests.
export async function getIndustryImage(industry: string | null | undefined): Promise<Photo | null> {
  // Capped so a very long text can't become a very long (or endless supply of) cache key.
  const key = industry?.trim().toLowerCase().slice(0, MAX_INDUSTRY_LENGTH);
  if (!key) return null;

  // The cache table can only be written with the service-role key (see
  // migration 0003), so without that key we simply show no photo.
  const admin = createAdminClient();
  if (!admin) return null;

  const { data: cached } = await admin.from("industry_images").select("*").eq("industry_key", key).maybeSingle();

  if (cached?.image_url) {
    return {
      id: cached.photo_id,
      imageUrl: cached.image_url,
      photographerName: cached.photographer_name,
      photographerUrl: cached.photographer_url,
      photoPageUrl: cached.photo_page_url,
    };
  }
  // A recent "found nothing" row: don't search again yet.
  if (cached && Date.now() - new Date(cached.fetched_at).getTime() < MISS_RETRY_MS) return null;

  const results = await searchPhotosOrNull(key, 1);
  // null = the request itself failed (missing key, rate limit, network). Don't
  // record anything: the next page view will simply try again. Only a genuinely
  // empty result list is remembered as a "miss".
  if (!results) return null;
  const photo = results[0];

  await admin.from("industry_images").upsert({
    industry_key: key,
    photo_id: photo?.id ?? null,
    image_url: photo?.imageUrl ?? null,
    photographer_name: photo?.photographerName ?? null,
    photographer_url: photo?.photographerUrl ?? null,
    photo_page_url: photo?.photoPageUrl ?? null,
    fetched_at: new Date().toISOString(),
  });
  // We're now actually using this photo, so count the download.
  if (photo) await trackDownload(photo.downloadLocation);
  return photo ?? null;
}
