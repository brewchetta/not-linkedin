// Helper for sizing Unsplash image URLs.
//
// This is deliberately NOT in src/lib/unsplash.ts: that file is "server-only"
// (it uses the secret API key), but resizing a URL is harmless and is needed
// by Client Components too (the photo picker). Keeping it separate lets both
// server and browser code import it.

// Build a resized version of an Unsplash image URL. Unsplash serves images
// through imgix, so we resize by adding query parameters instead of
// downloading and re-encoding the file ourselves. The existing `ixid`
// parameter is kept, which Unsplash requires.
export function sizedImage(imageUrl: string, width: number, height: number) {
  const url = new URL(imageUrl);
  url.searchParams.set("w", String(width));
  url.searchParams.set("h", String(height));
  url.searchParams.set("fit", "crop"); // crop to exactly w x h instead of squashing
  url.searchParams.set("q", "80"); // JPEG quality: good-looking but small
  url.searchParams.set("auto", "format"); // let Unsplash send WebP/AVIF when supported
  return url.toString();
}
