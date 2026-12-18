// The pure rules for PHOTOS in the Social ad generator: Unsplash search results, images a person adds from their own
// computer, and the credit / copyright line that is drawn on the ad under the picture.
//
// WHERE EACH KIND OF IMAGE COMES FROM, AND WHAT WE TRUST
//   - Unsplash: our SERVER searches (the access key never reaches the browser: src/app/ad-image-actions.ts) and hands back
//     a small list. That list is third-party data, so every field is re-checked here (`parseAdPhoto`): image links must
//     be https on Unsplash's image host, profile links https on unsplash.com, names are one cleaned line. The browser then
//     HOTLINKS the picture from Unsplash (their API guidelines require it) and draws it on a canvas.
//   - A file from the person's computer: it is read IN THE BROWSER and never uploaded anywhere. `checkUpload` looks at the
//     real bytes (not the file name or the type the browser claims), refuses anything but JPEG, PNG, WebP or GIF (no SVG: it
//     can carry script), caps the file size, and reads the picture's pixel size from its header BEFORE it is decoded, so a
//     tiny file that claims to be enormous (a "decompression bomb") is refused instead of freezing the tab.
//   - The credit line is typed by the person (or prefilled for an Unsplash photo): one cleaned line, capped.
//
// A NOTE ON LICENCES (the notices below say it in plain words): Unsplash photos are FREE to use under the Unsplash
// License; nothing is bought. They are still subject to Unsplash's terms, their API guidelines ask for a credit, and
// "Unsplash+" photos are a separate paid product. We don't check anyone's right to use a picture: we say so.
//
// Pure (no framework imports, no network, no clock): ad-photo.test.ts.
import { cleanLine } from "./clean-text.ts";
import { AD_FORMATS, adFormatById, type AdFormatId } from "./ad-formats.ts";
import { MAX_PDF_PAGES } from "./ad-formats.ts";
import { sniffInspirationKind } from "./inspiration-files.ts";
import { isValidPhotoId } from "./unsplash-map.ts";

const chars = (text: string): number => Array.from(text).length;

// ---------- 1. Limits ----------

export const MAX_AD_CREDIT = 120; // the credit / copyright line, in characters
export const MIN_PHOTO_SEARCH = 2;
export const MAX_PHOTO_SEARCH = 60; // the same cap the rest of the site puts on an Unsplash search
export const AD_PHOTO_RESULTS = 6; // how many results one search shows
export const MAX_PHOTO_NAME = 80; // a photographer's name
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // an image from the person's computer
export const MAX_UPLOAD_SIDE = 8000; // pixels, either side
export const MAX_UPLOAD_PIXELS = 36_000_000; // width x height (6000 x 6000)

// The orientation to ask Unsplash for, by ad size, so the picture fits its block without a heavy crop.
export const PHOTO_ORIENTATION = { square: "squarish", story: "portrait", wide: "landscape" } as const satisfies Record<AdFormatId, string>;
export type PhotoOrientation = (typeof PHOTO_ORIENTATION)[AdFormatId];

// ---------- 2. Unsplash photos ----------

// What the browser keeps of a chosen Unsplash photo. `imageUrl` is Unsplash's own base address (with its `ixid`
// tracking parameter); the size is added when it is drawn (sizedImage in image-url.ts). The links carry Unsplash's
// utm_* parameters already (unsplash-map.ts).
export type AdPhoto = {
  id: string;
  imageUrl: string;
  photographerName: string;
  photographerUrl: string;
  photoPageUrl: string;
  downloadLocation: string;
};

// What a person chose for one ad. The picture's pixels live in the component (they can't be stored as plain data).
export type AdImageChoice = { kind: "unsplash"; photo: AdPhoto } | { kind: "upload"; name: string };

function httpsUrlOn(value: unknown, host: string, max = 600): string | null {
  if (typeof value !== "string" || value.length > max) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === host && url.username === "" && url.password === "" ? url.toString() : null;
  } catch {
    return null;
  }
}

// The only kind of link the "download" ping may follow: Unsplash's own API, a photo id, `/download`, and (optionally) a
// plain query string such as `?ixid=...`. Anything else (another host, another path, `..`, a fragment, a port) is refused,
// so a hand-made request can't make our server call an arbitrary Unsplash API path with our key.
export function isDownloadLocation(value: unknown): value is string {
  return typeof value === "string" && /^https:\/\/api\.unsplash\.com\/photos\/[\w-]{5,20}\/download(\?[\w=&.%~-]{0,300})?$/.test(value);
}

// One search result from our server, or null if anything about it is wrong. The shape is the site's `Photo`
// (unsplash-map.ts), but this checks every field again: it came from a third party.
export function parseAdPhoto(raw: unknown): AdPhoto | null {
  if (typeof raw !== "object" || raw === null) return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.id !== "string" || !isValidPhotoId(p.id)) return null;
  const imageUrl = httpsUrlOn(p.imageUrl, "images.unsplash.com");
  const photographerUrl = httpsUrlOn(p.photographerUrl, "unsplash.com");
  const photoPageUrl = httpsUrlOn(p.photoPageUrl, "unsplash.com");
  const name = cleanLine(p.photographerName);
  if (imageUrl === null || photographerUrl === null || photoPageUrl === null) return null;
  if (name.length === 0 || chars(name) > MAX_PHOTO_NAME) return null;
  if (!isDownloadLocation(p.downloadLocation)) return null;
  return { id: p.id, imageUrl, photographerName: name, photographerUrl, photoPageUrl, downloadLocation: p.downloadLocation };
}

// The credit Unsplash's guidelines ask for, as plain text (it is drawn on the ad): "Photo by <name> on Unsplash".
export function unsplashCredit(photo: Pick<AdPhoto, "photographerName">): string {
  return `Photo by ${photo.photographerName} on Unsplash`;
}

// ---------- 3. The credit / copyright line ----------

// What is drawn on the ad: one cleaned line, cut at MAX_AD_CREDIT characters (the input also has a maxLength, so this is
// only a safety net: a credit is never refused, it is tidied).
export function cleanCredit(value: unknown): string {
  return Array.from(cleanLine(value)).slice(0, MAX_AD_CREDIT).join("");
}

// A gentle warning (never a block) for an Unsplash photo whose credit no longer names Unsplash or the photographer:
// the Unsplash License doesn't require a credit, but their API guidelines for apps like this one do ask for it.
export function creditWarning(choice: AdImageChoice | null, credit: string): string | null {
  if (choice === null || choice.kind !== "unsplash") return null;
  const lower = credit.toLowerCase();
  const named = lower.includes("unsplash") && lower.includes(choice.photo.photographerName.toLowerCase());
  return named ? null : "Unsplash asks for a credit that names the photographer and Unsplash, like the one we filled in.";
}

// ---------- 4. Searching Unsplash ----------

export type PhotoSearchError = "term_missing" | "term_too_short" | "term_too_long" | "format_unknown" | "bad_shape";
export type PhotoSearchInput = { term: string; format: AdFormatId };
export type PhotoSearchParse = { ok: true; input: PhotoSearchInput } | { ok: false; error: PhotoSearchError };

// What the browser sends to the search action (a plain value, so everything is re-checked).
export function parseAdPhotoSearch(raw: unknown): PhotoSearchParse {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "bad_shape" };
  const r = raw as Record<string, unknown>;
  const term = cleanLine(r.term);
  if (term.length === 0) return { ok: false, error: "term_missing" };
  if (chars(term) < MIN_PHOTO_SEARCH) return { ok: false, error: "term_too_short" };
  if (chars(term) > MAX_PHOTO_SEARCH) return { ok: false, error: "term_too_long" };
  const format = adFormatById(r.format);
  if (format === undefined) return { ok: false, error: "format_unknown" };
  return { ok: true, input: { term, format: format.id } };
}

// The links the "download" ping receives from the browser: a list of at most one per page of the PDF, each an exact
// Unsplash download link, no repeats. Anything else gives null (the action does nothing).
export function parseDownloadLocations(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_PDF_PAGES) return null;
  const seen = new Set<string>();
  for (const item of raw) {
    if (!isDownloadLocation(item)) return null;
    seen.add(item);
  }
  return [...seen];
}

export type AdPhotoErrorCode = PhotoSearchError | "not_configured" | "rate_limited" | "failed";

export const AD_PHOTO_ERRORS: Record<AdPhotoErrorCode, string> = Object.assign(Object.create(null), {
  bad_shape: "Type what you are looking for.",
  term_missing: "Type what you are looking for, such as “bread” or “office”.",
  term_too_short: `Use at least ${MIN_PHOTO_SEARCH} characters.`,
  term_too_long: `Keep the search to ${MAX_PHOTO_SEARCH} characters or fewer.`,
  format_unknown: "Please pick one of the ad sizes first.",
  not_configured: "Photo search isn't available on this server right now. You can still add a picture from your computer.",
  rate_limited: "You've searched for photos a lot recently. Please wait a little and try again.",
  failed: "Sorry, we couldn't search for photos just now. Please try again in a moment.",
});

// `Object.hasOwn` so a code like "constructor" finds nothing (the same habit as every other message table here).
export function adPhotoErrorMessage(code: string | undefined): string | undefined {
  return code !== undefined && Object.hasOwn(AD_PHOTO_ERRORS, code) ? AD_PHOTO_ERRORS[code as AdPhotoErrorCode] : undefined;
}

export type AdPhotoSearchState = { status: "done"; photos: AdPhoto[] } | { status: "error"; error: AdPhotoErrorCode };
export type AdPhotoTrackState = { status: "done"; counted: number } | { status: "error"; error: AdPhotoErrorCode };

// ---------- 5. Images from the person's computer ----------

export type UploadKind = "jpeg" | "png" | "webp" | "gif";
export type UploadError = "empty" | "too_big" | "not_image" | "too_many_pixels";
export type UploadResult = { ok: true; kind: UploadKind; width: number; height: number } | { ok: false; error: UploadError };

const be16 = (b: Uint8Array, i: number): number => (b[i] << 8) | b[i + 1];
const be32 = (b: Uint8Array, i: number): number => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const le16 = (b: Uint8Array, i: number): number => b[i] | (b[i + 1] << 8);
const le24 = (b: Uint8Array, i: number): number => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const tag = (b: Uint8Array, i: number, text: string): boolean => b.length >= i + text.length && Array.from(text).every((ch, k) => b[i + k] === ch.charCodeAt(0));

// The picture's width and height in pixels, read from its HEADER (no decoding). Null if the header is missing or malformed.
// PNG: the IHDR chunk. GIF: the screen size. JPEG: the first "start of frame" segment (found by hopping over the segments
// before it). WebP: one of its three formats ("VP8 " lossy, "VP8L" lossless, "VP8X" extended).
export function readImageSize(bytes: Uint8Array, kind: UploadKind): { width: number; height: number } | null {
  const ok = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
  switch (kind) {
    case "png":
      return bytes.length >= 24 && tag(bytes, 12, "IHDR") ? ok(be32(bytes, 16), be32(bytes, 20)) : null;
    case "gif":
      return bytes.length >= 10 ? ok(le16(bytes, 6), le16(bytes, 8)) : null;
    case "jpeg": {
      let i = 2; // after the FF D8 start marker
      while (i + 3 < bytes.length) {
        if (bytes[i] !== 0xff) return null;
        const marker = bytes[i + 1];
        if (marker === 0xff) {
          i += 1; // fill byte
          continue;
        }
        const standalone = marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8);
        if (standalone) {
          i += 2;
          continue;
        }
        // Start of frame: C0..CF except C4 (huffman table), C8 (reserved) and CC (arithmetic conditioning).
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return i + 8 < bytes.length ? ok(be16(bytes, i + 7), be16(bytes, i + 5)) : null;
        }
        if (marker === 0xda) return null; // the picture data starts before any frame header: malformed
        const length = be16(bytes, i + 2);
        if (length < 2) return null;
        i += 2 + length;
      }
      return null;
    }
    case "webp": {
      if (!tag(bytes, 12, "VP8 ") && !tag(bytes, 12, "VP8L") && !tag(bytes, 12, "VP8X")) return null;
      if (tag(bytes, 12, "VP8 ")) {
        // Lossy: after the 3-byte frame tag comes the start code 9D 01 2A, then two 14-bit sizes.
        if (bytes.length < 30 || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
        return ok(le16(bytes, 26) & 0x3fff, le16(bytes, 28) & 0x3fff);
      }
      if (tag(bytes, 12, "VP8L")) {
        // Lossless: signature byte 2F, then 14 bits of (width - 1) and 14 bits of (height - 1).
        if (bytes.length < 25 || bytes[20] !== 0x2f) return null;
        const width = 1 + (bytes[21] | ((bytes[22] & 0x3f) << 8));
        const height = 1 + ((bytes[22] >> 6) | (bytes[23] << 2) | ((bytes[24] & 0x0f) << 10));
        return ok(width, height);
      }
      // Extended: 24-bit (width - 1) and (height - 1) after the flags.
      return bytes.length >= 30 ? ok(1 + le24(bytes, 24), 1 + le24(bytes, 27)) : null;
    }
  }
}

// Checks a file the person chose. `bytes` are the file's real contents; `size` its byte length. The FIRST problem wins:
// empty -> too big -> not an image we accept (by the real bytes) or a damaged header -> too many pixels.
export function checkUpload(input: { size: number; bytes: Uint8Array }): UploadResult {
  if (input.size === 0 || input.bytes.length === 0) return { ok: false, error: "empty" };
  if (input.size > MAX_UPLOAD_BYTES) return { ok: false, error: "too_big" };
  const sniffed = sniffInspirationKind(input.bytes);
  if (sniffed === null || sniffed === "pdf") return { ok: false, error: "not_image" };
  const size = readImageSize(input.bytes, sniffed);
  if (size === null) return { ok: false, error: "not_image" };
  if (size.width > MAX_UPLOAD_SIDE || size.height > MAX_UPLOAD_SIDE || size.width * size.height > MAX_UPLOAD_PIXELS) {
    return { ok: false, error: "too_many_pixels" };
  }
  return { ok: true, kind: sniffed, ...size };
}

export const UPLOAD_ERRORS: Record<UploadError, string> = Object.assign(Object.create(null), {
  empty: "That file is empty.",
  too_big: `That picture is over ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB. Choose a smaller one.`,
  not_image: "Choose a JPG, PNG, WebP or GIF picture. (Other file types, such as SVG or PDF, aren't accepted.)",
  too_many_pixels: `That picture is larger than ${MAX_UPLOAD_SIDE} pixels on a side or ${MAX_UPLOAD_PIXELS / 1_000_000} megapixels. Choose a smaller one.`,
});

export function uploadErrorMessage(code: string): string | undefined {
  return Object.hasOwn(UPLOAD_ERRORS, code) ? UPLOAD_ERRORS[code as UploadError] : undefined;
}

// A file name for display next to the picture: one cleaned line, cut at 60 characters. (It is only shown, never used
// as a path, and the ad itself never prints it: only the credit line is drawn.)
export function displayFileName(name: unknown): string {
  return Array.from(cleanLine(name)).slice(0, 60).join("");
}

// What the file picker is told to offer (a convenience only: `checkUpload` decides from the real bytes).
export const UPLOAD_ACCEPT = "image/jpeg,image/png,image/webp,image/gif";

// ---------- 6. How the picture sits in the ad ----------

// The part of a picture (in ITS pixels) that fills a block of `dw x dh` without stretching: "cover". The block is filled
// completely and the picture is cropped evenly on the sides that overflow. Returns whole-number source pixels.
export function coverCrop(sw: number, sh: number, dw: number, dh: number): { sx: number; sy: number; sw: number; sh: number } {
  if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return { sx: 0, sy: 0, sw: Math.max(1, sw), sh: Math.max(1, sh) };
  const sourceRatio = sw / sh;
  const blockRatio = dw / dh;
  if (sourceRatio > blockRatio) {
    // Too wide: use the full height and crop the sides.
    const w = Math.max(1, Math.round(sh * blockRatio));
    return { sx: Math.round((sw - w) / 2), sy: 0, sw: w, sh };
  }
  // Too tall (or exactly right): use the full width and crop the top and bottom.
  const h = Math.max(1, Math.round(sw / blockRatio));
  return { sx: 0, sy: Math.round((sh - h) / 2), sw, sh: h };
}

// ---------- 7. What the person is told ----------

export const UNSPLASH_LICENSE_URL = "https://unsplash.com/license";
export const UNSPLASH_API_TERMS_URL = "https://unsplash.com/api-terms";

// Shown with the search, with a chosen Unsplash photo and beside the download button. Plain words, and honest about what
// the licence is: free, but not a free-for-all.
export const UNSPLASH_NOTE =
  "Photos from Unsplash are free to use under the Unsplash License, and nothing needs to be bought. They are still subject to Unsplash's terms: you can't sell a photo on its own, and Unsplash asks you to credit the photographer and Unsplash, so keep the credit line. Photos that Unsplash marks as Unsplash+ are a separate paid product with their own terms. We don't check whether you may use a photo: that is up to you.";

export const UPLOAD_NOTE =
  "Pictures you add from your computer stay in your browser: we don't upload or save them, and they are not sent to Anthropic. Only use pictures you own or have permission to use, and put the copyright line below.";

export const CREDIT_HELP = "Shown on the ad, in a line under the picture. Leave it empty to show no line.";

// Kept so a test can pin that every ad size has an orientation.
export const PHOTO_FORMAT_IDS: readonly string[] = AD_FORMATS.map((f) => f.id);
