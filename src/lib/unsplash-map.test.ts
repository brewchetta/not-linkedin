// Tests for src/lib/unsplash-map.ts, the pure half of the Unsplash integration. Run with `npm test`.
//
// WHY THIS FILE EXISTS
// src/lib/unsplash.ts (the part that calls the API with our secret key) can't be loaded by plain Node
// because it is "server-only". The rules that decide WHAT WE WILL ASK Unsplash live in
// unsplash-map.ts so they can be tested here. They matter for security and for our quota:
//   - a photo id and a "download location" link both end up in a request we send with our API key,
//     so they must be checked so nobody can steer that request to another address;
//   - the industry cache key decides whether two companies share a cached photo (saving a request);
//   - Unsplash's guidelines require tracking parameters on every link back to them.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MISS_RETRY_MS,
  UNSPLASH_API,
  cleanSearchTerm,
  industryCacheKey,
  industryCacheRow,
  isRecentMiss,
  isUnsplashApiUrl,
  isValidPhotoId,
  photoFromCache,
  searchPath,
  toPhoto,
  withUtm,
  type Photo,
  type UnsplashPhoto,
} from "./unsplash-map.ts";
import { MAX_INDUSTRY_LENGTH } from "./industries.ts";

const HOUR = 60 * 60 * 1000;
const UTM = "utm_source=notlinkedin&utm_medium=referral";

const apiPhoto: UnsplashPhoto & { likes: number } = {
  id: "abc123XYZ",
  urls: { raw: "https://images.unsplash.com/photo-1?ixid=tracking" },
  user: { name: "Ana Photographer", links: { html: "https://unsplash.com/@ana" } },
  links: { html: "https://unsplash.com/photos/abc123XYZ", download_location: "https://api.unsplash.com/photos/abc123XYZ/download?ixid=tracking" },
  likes: 99,
};

const photo: Photo = {
  id: "abc123XYZ",
  imageUrl: "https://images.unsplash.com/photo-1?ixid=tracking",
  photographerName: "Ana Photographer",
  photographerUrl: `https://unsplash.com/@ana?${UTM}`,
  photoPageUrl: `https://unsplash.com/photos/abc123XYZ?${UTM}`,
  downloadLocation: "https://api.unsplash.com/photos/abc123XYZ/download",
};

describe("withUtm / toPhoto", () => {

  it("withUtm: uses '?' when the link has no query string and '&' when it already has one", () => {
    assert.equal(withUtm("https://unsplash.com/@ana"), `https://unsplash.com/@ana?${UTM}`);
    assert.equal(withUtm("https://unsplash.com/photos/abc?x=1"), `https://unsplash.com/photos/abc?x=1&${UTM}`);
  });

  it("toPhoto: flattens Unsplash's nested response, adds our tracking to both credit links, and copies nothing else", () => {
    assert.deepEqual(toPhoto(apiPhoto), {
      id: "abc123XYZ",
      imageUrl: "https://images.unsplash.com/photo-1?ixid=tracking", // the image itself is NOT given utm parameters
      photographerName: "Ana Photographer",
      photographerUrl: `https://unsplash.com/@ana?${UTM}`,
      photoPageUrl: `https://unsplash.com/photos/abc123XYZ?${UTM}`,
      downloadLocation: "https://api.unsplash.com/photos/abc123XYZ/download?ixid=tracking",
    });
  });
});

describe("what we are willing to ask", () => {

  it("cleanSearchTerm: trims, caps at 60 characters, and returns '' for blank text (meaning: don't call Unsplash)", () => {
    assert.equal(cleanSearchTerm("  Healthcare  "), "Healthcare");
    assert.equal(cleanSearchTerm("   "), "");
    assert.equal(cleanSearchTerm("x".repeat(100)).length, 60);
  });

  it("searchPath: asks for landscape, content-filtered photos with the given page size", () => {
    const url = new URL(searchPath("Healthcare", 6), UNSPLASH_API);
    assert.equal(url.pathname, "/search/photos");
    assert.equal(url.searchParams.get("query"), "Healthcare");
    assert.equal(url.searchParams.get("per_page"), "6");
    assert.equal(url.searchParams.get("orientation"), "landscape");
    assert.equal(url.searchParams.get("content_filter"), "high");
  });

  it("searchPath: can ask for portrait or squarish photos (the ad generator), and anything else falls back to landscape", () => {
    assert.equal(new URL(searchPath("bread", 6, "portrait"), UNSPLASH_API).searchParams.get("orientation"), "portrait");
    assert.equal(new URL(searchPath("bread", 6, "squarish"), UNSPLASH_API).searchParams.get("orientation"), "squarish");
    assert.equal(new URL(searchPath("bread", 6, "landscape"), UNSPLASH_API).searchParams.get("orientation"), "landscape");
    // A made-up value can't add a parameter of its own.
    const evil = new URL(searchPath("bread", 6, "landscape&content_filter=low" as never), UNSPLASH_API);
    assert.equal(evil.searchParams.get("orientation"), "landscape");
    assert.equal(evil.searchParams.get("content_filter"), "high");
    assert.deepEqual([...evil.searchParams.keys()].sort(), ["content_filter", "orientation", "per_page", "query"]);
  });

  it("searchPath: the search text is encoded, so it can't add or override parameters", () => {
    const url = new URL(searchPath("R&D / tech&per_page=999&content_filter=low", 1), UNSPLASH_API);
    assert.equal(url.searchParams.get("query"), "R&D / tech&per_page=999&content_filter=low");
    assert.equal(url.searchParams.get("per_page"), "1");
    assert.equal(url.searchParams.get("content_filter"), "high");
    assert.deepEqual([...url.searchParams.keys()].sort(), ["content_filter", "orientation", "per_page", "query"]);
  });

  it("isValidPhotoId: accepts 5-20 letters, digits, '-' and '_'", () => {
    for (const id of ["abcde", "abc_DEF-123", "a".repeat(20), "Xk3-9_pLqRs"]) assert.equal(isValidPhotoId(id), true, id);
  });

  it("isValidPhotoId: refuses anything that could change the URL we request (`/photos/<id>`)", () => {
    const bad = ["", "abcd", "a".repeat(21), "../etc/passwd", "abc/def12", "abcde?x=1", "abcde#x", "abc def", "abcde\n", "ÅÅÅÅÅ", "abc.def12"];
    for (const id of bad) assert.equal(isValidPhotoId(id), false, JSON.stringify(id));
  });

  it("isUnsplashApiUrl: only addresses on Unsplash's own API may be followed", () => {
    assert.equal(isUnsplashApiUrl("https://api.unsplash.com/photos/abc123/download?ixid=1"), true);
    assert.equal(isUnsplashApiUrl(`${UNSPLASH_API}/x`), true);
  });

  it("isUnsplashApiUrl: look-alike, insecure and missing addresses are refused", () => {
    // The request carries our secret key, so sending it to the wrong host would leak it.
    const bad = [
      undefined,
      "",
      "https://api.unsplash.com", // no path
      "http://api.unsplash.com/photos/x", // not https
      "https://api.unsplash.com.evil.test/photos/x", // different host that starts the same way
      "https://api.unsplash.com@evil.test/photos/x", // "userinfo" trick: the real host is evil.test
      "https://evil.test/?u=https://api.unsplash.com/",
      "https://images.unsplash.com/photo-1",
    ];
    for (const url of bad) assert.equal(isUnsplashApiUrl(url), false, String(url));
  });
});

describe("industry cache", () => {

  it("industryCacheKey: trimmed and lower-case, so 'Software ' and 'software' share one cached photo", () => {
    assert.equal(industryCacheKey("  Software "), "software");
    assert.equal(industryCacheKey("REAL ESTATE"), "real estate");
    assert.equal(industryCacheKey("Arts and design"), industryCacheKey("arts AND design"));
  });

  it("industryCacheKey: missing or blank industries have no key (so no photo is looked up)", () => {
    for (const value of [null, undefined, "", "   ", "\n\t"]) assert.equal(industryCacheKey(value), undefined, JSON.stringify(value));
  });

  it("industryCacheKey: very long text is cut to MAX_INDUSTRY_LENGTH, so it can't create endless distinct cache rows", () => {
    assert.equal(industryCacheKey("x".repeat(500))!.length, MAX_INDUSTRY_LENGTH);
    // Two long texts that differ only AFTER the cut share a key: that is the point of the cap.
    assert.equal(industryCacheKey("a".repeat(80) + "1"), industryCacheKey("a".repeat(80) + "2"));
  });

  it("isRecentMiss: 'no photo found' is remembered for 24 hours, then we try again", () => {
    assert.equal(MISS_RETRY_MS, 24 * HOUR);
    const now = Date.parse("2026-12-08T12:00:00Z");
    const ago = (ms: number) => new Date(now - ms).toISOString();
    assert.equal(isRecentMiss(ago(HOUR), now), true);
    assert.equal(isRecentMiss(ago(24 * HOUR - 1), now), true);
    assert.equal(isRecentMiss(ago(24 * HOUR), now), false); // exactly 24 hours: time to retry
    assert.equal(isRecentMiss(ago(48 * HOUR), now), false);
  });

  it("isRecentMiss: an unreadable date counts as old, so a corrupt row can't block retries forever", () => {
    const now = Date.parse("2026-12-08T12:00:00Z");
    assert.equal(isRecentMiss("garbage", now), false);
    assert.equal(isRecentMiss("", now), false);
  });

  it("industryCacheRow: a found photo is saved column by column with the fetch time", () => {
    assert.deepEqual(industryCacheRow("software", photo, "2026-12-08T12:00:00.000Z"), {
      industry_key: "software",
      photo_id: "abc123XYZ",
      image_url: photo.imageUrl,
      photographer_name: "Ana Photographer",
      photographer_url: photo.photographerUrl,
      photo_page_url: photo.photoPageUrl,
      fetched_at: "2026-12-08T12:00:00.000Z",
    });
  });

  it("industryCacheRow: 'Unsplash had nothing' is saved as a row of nulls plus the time (that is how a miss is remembered)", () => {
    assert.deepEqual(industryCacheRow("underwater basket weaving", undefined, "2026-12-08T12:00:00.000Z"), {
      industry_key: "underwater basket weaving",
      photo_id: null,
      image_url: null,
      photographer_name: null,
      photographer_url: null,
      photo_page_url: null,
      fetched_at: "2026-12-08T12:00:00.000Z",
    });
  });

  it("photoFromCache: a cached row becomes a Photo without a downloadLocation (it was counted when first saved)", () => {
    const row = industryCacheRow("software", photo, "2026-12-08T12:00:00.000Z");
    const fromCache = photoFromCache({
      photo_id: row.photo_id!,
      image_url: row.image_url!,
      photographer_name: row.photographer_name!,
      photographer_url: row.photographer_url!,
      photo_page_url: row.photo_page_url!,
    });
    // Saving then reading back loses nothing but the download link.
    assert.deepEqual(fromCache, {
      id: "abc123XYZ",
      imageUrl: "https://images.unsplash.com/photo-1?ixid=tracking",
      photographerName: "Ana Photographer",
      photographerUrl: `https://unsplash.com/@ana?${UTM}`,
      photoPageUrl: `https://unsplash.com/photos/abc123XYZ?${UTM}`,
    });
    assert.equal("downloadLocation" in fromCache, false);
  });
});
