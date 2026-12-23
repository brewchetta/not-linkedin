"use server";

// Server Actions for the photos in the Social ad generator and the Pitch deck designer: SEARCH Unsplash, and TELL Unsplash a photo was downloaded.
// (Pictures a person adds from their own computer never come here: they are read and drawn in the browser only.)
//
// WHY SERVER ACTIONS: the Unsplash access key is a secret. It lives on the server (src/lib/unsplash.ts, `server-only`) and
// the browser only ever gets back a short, re-validated list of photos.
//
// THE RULES THESE ACTIONS FOLLOW (the same as the other Unsplash code and the other outside calls)
//   - Who is calling comes from the SESSION. Any signed-in person or company may use it, ON PURPOSE (the owner's choice,
//     Dec 23 2026): the ad generator is companies-only (Resources) but the pitch deck designer is people-only, and both use
//     these photos. Limiting them to one account type would break the other tool, and they touch nobody's data: each account
//     only spends its own Unsplash allowance below.
//   - Everything received is untrusted and re-checked (src/lib/ad-photo.ts): the search text and ad size, and the list of
//     download links, which must each be an exact `https://api.unsplash.com/photos/<id>/download` link, so a hand-made
//     request can't make our server call some other Unsplash API path with our key.
//   - The budget is taken BEFORE the outside call: this account's hourly Unsplash allowance (the SAME one the profile photo
//     picker uses: the free Unsplash tier allows only 50 calls an hour for the whole site), and `unsplashGet` takes the
//     shared one on top. Without the key nothing is called and the person is told it is unavailable (never fake results).
//   - Nothing is stored and nothing private is logged: no table, no file, no search text. A refused or failed Unsplash call
//     is already recorded by src/lib/unsplash.ts as `external.failed` (status only).
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { searchPhotosOrNull, trackDownload } from "@/lib/unsplash";
import {
  AD_PHOTO_RESULTS,
  PHOTO_ORIENTATION,
  parseAdPhoto,
  parseAdPhotoSearch,
  parseDownloadLocations,
  type AdPhoto,
  type AdPhotoSearchState,
  type AdPhotoTrackState,
} from "@/lib/ad-photo";

async function requireUserId(): Promise<string> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  // The proxy already redirects signed-out visitors, but a Server Action can be called directly, so check again.
  if (!data.user) redirect("/login");
  return data.user.id;
}

// Called by the photo finder with `{ term, format }`.
export async function searchAdPhotos(raw: unknown): Promise<AdPhotoSearchState> {
  const userId = await requireUserId();

  // 1. Cheap checks first: nothing is spent on a bad request.
  const parsed = parseAdPhotoSearch(raw);
  if (!parsed.ok) return { status: "error", error: parsed.error };

  // 2. The feature needs the Unsplash key. Without it nothing is spent and the person is told it's unavailable.
  if (!process.env.UNSPLASH_ACCESS_KEY) return { status: "error", error: "not_configured" };

  // 3. Budget BEFORE the outside call.
  if (!(await takeBudget(perAccountBudget.unsplash(userId)))) return { status: "error", error: "rate_limited" };

  // 4. Ask Unsplash for photos that suit the ad size. `null` means the request itself failed (a rate limit, the network),
  // as opposed to `[]`, which is a real "no matches".
  const found = await searchPhotosOrNull(parsed.input.term, AD_PHOTO_RESULTS, PHOTO_ORIENTATION[parsed.input.format]);
  if (found === null) return { status: "error", error: "failed" };

  // 5. Every result is re-checked: it came from a third party. Anything wrong is dropped, not shown.
  const photos = found.map(parseAdPhoto).filter((p): p is AdPhoto => p !== null);
  return { status: "done", photos };
}

// Called when the PDF is downloaded, with the `downloadLocation` of each Unsplash photo used. Unsplash's guidelines ask us to
// ping it when a photo is really used, so the photographer is counted. A failure here never matters to the person: the PDF
// is already made, so this only reports what happened.
export async function trackAdPhotoDownloads(raw: unknown): Promise<AdPhotoTrackState> {
  const userId = await requireUserId();

  const locations = parseDownloadLocations(raw);
  if (locations === null) return { status: "error", error: "bad_shape" };
  if (!process.env.UNSPLASH_ACCESS_KEY) return { status: "error", error: "not_configured" };

  // One unit of this account's allowance per photo (each ping is one Unsplash request), taken BEFORE the calls.
  if (!(await takeBudget(perAccountBudget.unsplash(userId), locations.length))) return { status: "error", error: "rate_limited" };

  for (const location of locations) await trackDownload(location);
  return { status: "done", counted: locations.length };
}
