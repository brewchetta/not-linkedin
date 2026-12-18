// The PURE half of the Unsplash integration: types and small functions with no network,
// database or environment access.
//
// WHY A SEPARATE FILE
// src/lib/unsplash.ts starts with `import "server-only"` (it uses the secret API key) and
// imports through the `@/` alias, so plain Node (which runs our unit tests) can't load it. The
// rules that decide what we are willing to ask Unsplash, and how we reshape what it answers, need
// no secrets, so they live here and unsplash-map.test.ts tests them directly. unsplash.ts imports
// these and re-exports `Photo`, so the rest of the app still imports it from "@/lib/unsplash".
import { MAX_INDUSTRY_LENGTH } from "./industries.ts";

// The base address of the Unsplash API. Exported because the "is this a download link we may
// follow?" check below compares against it.
export const UNSPLASH_API = "https://api.unsplash.com";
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
export type UnsplashPhoto = {
  id: string;
  urls: { raw: string };
  user: { name: string; links: { html: string } };
  links: { html: string; download_location: string };
};

// A row of the `industry_images` cache table (migration 0003) as we read it back.
export type CachedIndustryImage = {
  photo_id: string;
  image_url: string;
  photographer_name: string;
  photographer_url: string;
  photo_page_url: string;
};

// ---------- Reshaping what Unsplash sends ----------

// Adds our utm_* tracking to a link that may or may not already have a "?".
// (Unsplash's API guidelines ask for these on every link back to them.)
export const withUtm = (url: string) => `${url}${url.includes("?") ? "&" : "?"}${UTM}`;

// Turns Unsplash's response object into our flat Photo shape.
export function toPhoto(p: UnsplashPhoto): Photo {
  return {
    id: p.id,
    imageUrl: p.urls.raw,
    photographerName: p.user.name,
    photographerUrl: withUtm(p.user.links.html),
    photoPageUrl: withUtm(p.links.html),
    downloadLocation: p.links.download_location,
  };
}

// ---------- What we are willing to ask ----------

// Search text comes from a form a user typed into: trim it and cap it at 60 characters.
// An empty result means "don't call Unsplash at all".
export function cleanSearchTerm(query: string): string {
  return query.trim().slice(0, 60);
}

// The path (and query string) of a photo search. `content_filter=high` asks Unsplash to leave out
// questionable images. The term is URL-encoded so it can't add parameters of its own.
// `orientation` is one of Unsplash's three words; it defaults to landscape (the profile banner). The social ad generator
// asks for squarish or portrait photos to suit a square or a Story. Anything else falls back to landscape, so a stray value
// can never add a parameter of its own.
export const PHOTO_ORIENTATIONS = ["landscape", "portrait", "squarish"] as const;
export type SearchOrientation = (typeof PHOTO_ORIENTATIONS)[number];

export function searchPath(term: string, count: number, orientation: SearchOrientation = "landscape"): string {
  const safe = PHOTO_ORIENTATIONS.includes(orientation) ? orientation : "landscape";
  return `/search/photos?query=${encodeURIComponent(term)}&per_page=${count}&orientation=${safe}&content_filter=high`;
}

// Unsplash ids are letters, digits, "-" and "_". Anything else is refused so a crafted id can't
// change which URL we request (`/photos/<id>`).
export function isValidPhotoId(id: string): boolean {
  return /^[\w-]{5,20}$/.test(id);
}

// Only links that point at Unsplash's own API may be followed as a "download location"; never an
// arbitrary URL that arrived from somewhere else.
export function isUnsplashApiUrl(url: string | undefined): url is string {
  return url?.startsWith(`${UNSPLASH_API}/`) === true;
}

// ---------- The per-industry photo cache ----------

// The key a company's industry is cached under: trimmed, lower-case ("Software " and "software"
// share one photo) and capped, so a very long text can't become a very long cache key.
// Returns undefined for a missing or blank industry.
export function industryCacheKey(industry: string | null | undefined): string | undefined {
  const key = industry?.trim().toLowerCase().slice(0, MAX_INDUSTRY_LENGTH);
  return key || undefined;
}

// How long to remember "Unsplash had no photo for this industry" before trying again.
export const MISS_RETRY_MS = 24 * 60 * 60 * 1000;

// Was the "found nothing" row written recently enough that we should NOT search again yet?
// An unreadable date counts as old, so a corrupt row can't block retries forever.
export function isRecentMiss(fetchedAt: string, now: number = Date.now()): boolean {
  return now - new Date(fetchedAt).getTime() < MISS_RETRY_MS;
}

// A cached row -> the Photo the page shows. (`downloadLocation` is deliberately absent: cached
// photos were already counted as a download when first saved.)
export function photoFromCache(row: CachedIndustryImage): Photo {
  return {
    id: row.photo_id,
    imageUrl: row.image_url,
    photographerName: row.photographer_name,
    photographerUrl: row.photographer_url,
    photoPageUrl: row.photo_page_url,
  };
}

// The row we save for an industry. `photo` is undefined when Unsplash genuinely had no match: all
// columns are null and only the time is set, which is how a "miss" is remembered.
export function industryCacheRow(key: string, photo: Photo | undefined, fetchedAt: string) {
  return {
    industry_key: key,
    photo_id: photo?.id ?? null,
    image_url: photo?.imageUrl ?? null,
    photographer_name: photo?.photographerName ?? null,
    photographer_url: photo?.photographerUrl ?? null,
    photo_page_url: photo?.photoPageUrl ?? null,
    fetched_at: fetchedAt,
  };
}
