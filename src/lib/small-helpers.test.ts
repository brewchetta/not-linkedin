// Tests for the three small shared helper files: src/lib/avatar.ts, src/lib/image-url.ts and
// src/lib/industries.ts. Run with `npm test`.
//
// WHY THESE ARE WORTH TESTING
// They look too simple to break, but each one is a "single source of truth" that OTHER places
// are supposed to agree with:
//   - MAX_AVATAR_BYTES / AVATAR_TYPES must match the Storage bucket in migration 0004 (so the
//     server check and the database's own check never disagree) and sit below the body-size cap in
//     next.config.ts (so a too-big photo reaches our check and gets a friendly message).
//   - MAX_INDUSTRY_LENGTH must match the CHECK constraints in migration 0014.
// The comments in those files promise "the same number is used there". A "drift test" turns that
// promise into something that fails loudly the day someone changes one side only. These tests
// read the SQL and config files as plain text to compare the numbers.
//
// (They don't need a database: they just read files from disk.)
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AVATAR_TYPES, MAX_AVATAR_BYTES } from "./avatar.ts";
import { sizedImage } from "./image-url.ts";
import { INDUSTRIES, MAX_INDUSTRY_LENGTH } from "./industries.ts";

// Reads a file from the project root (this test file lives in src/lib, so the root is two levels up).
const readProjectFile = (relativePath: string) => readFileSync(new URL(`../../${relativePath}`, import.meta.url), "utf8");

// ---------- avatar.ts ----------

test("avatar: the size limit is exactly 2 MiB", () => {
  assert.equal(MAX_AVATAR_BYTES, 2 * 1024 * 1024);
  assert.equal(MAX_AVATAR_BYTES, 2_097_152);
});

test("avatar: exactly JPEG, PNG and WebP are allowed, each with its own extension", () => {
  // `{ ...AVATAR_TYPES }` copies just the object's own entries into a plain object. (deepEqual also
  // compares prototypes, and AVATAR_TYPES deliberately has none, see the regression test below.)
  assert.deepEqual({ ...AVATAR_TYPES }, { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" });
});

test("avatar: dangerous or unusual types are NOT allowed", () => {
  // SVG can contain scripts, HTML/PDF are not photos, and "image/jpg" is a common non-standard
  // spelling that browsers never send. None may be on the list.
  for (const type of ["image/svg+xml", "image/gif", "text/html", "application/pdf", "application/octet-stream", "image/jpg", "IMAGE/PNG", ""]) {
    assert.equal(Object.hasOwn(AVATAR_TYPES, type), false, `${JSON.stringify(type)} must not be accepted`);
  }
});

test("avatar: the list matches the Storage bucket in migration 0004 (size and file types)", () => {
  const sql = readProjectFile("supabase/migrations/0004_avatars_storage.sql");

  // `2097152,` sits on a line of its own in the bucket's insert statement.
  const sizes = [...sql.matchAll(/^\s*(\d+),\s*$/gm)].map((m) => Number(m[1]));
  assert.deepEqual(sizes, [MAX_AVATAR_BYTES], "bucket file_size_limit must equal MAX_AVATAR_BYTES");

  // array['image/jpeg', 'image/png', 'image/webp']
  const arrayText = sql.match(/array\[([^\]]*)\]/)?.[1] ?? "";
  const bucketTypes = [...arrayText.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(bucketTypes, Object.keys(AVATAR_TYPES).sort(), "bucket allowed_mime_types must equal AVATAR_TYPES");
});

test("avatar: Next's Server Action body cap leaves headroom above the limit (so users get the friendly 'too big' message)", () => {
  const config = readProjectFile("next.config.ts");
  const megabytes = Number(config.match(/bodySizeLimit:\s*"(\d+)mb"/)?.[1]);
  assert.ok(Number.isFinite(megabytes), "next.config.ts should set serverActions.bodySizeLimit in mb");
  // If the cap were at or below our limit, Next would reject a 2-3 MB photo with a generic error
  // before our own size check ever ran.
  assert.ok(megabytes * 1024 * 1024 > MAX_AVATAR_BYTES);
});

// REGRESSION TEST for a bug found while writing these tests.
// AVATAR_TYPES used to be a plain object, so it inherited names like "constructor" and "toString"
// from Object.prototype. `uploadAvatar` does `const ext = AVATAR_TYPES[file.type]` and rejects the
// upload only when `ext` is falsy, but `AVATAR_TYPES["constructor"]` was a function, which is
// truthy. `file.type` is whatever Content-Type the uploader declares, so a hand-built request could
// pass the app's type check this way. (Storage's own allowed_mime_types check would still have
// refused the file, so this was defence in depth, not an open door.) The table is now created
// with no prototype. If someone "simplifies" it back to `{ ... }`, these tests fail.
const INHERITED_NAMES = ["constructor", "toString", "valueOf", "hasOwnProperty", "isPrototypeOf", "__proto__"];

test("avatar: names inherited from Object.prototype are not allowed types", () => {
  for (const name of INHERITED_NAMES) {
    assert.equal(AVATAR_TYPES[name], undefined, `AVATAR_TYPES[${JSON.stringify(name)}] should be undefined`);
    // The browser-side file picker (AvatarFileInput) uses `in`, so that must be safe too.
    assert.equal(name in AVATAR_TYPES, false, `${JSON.stringify(name)} in AVATAR_TYPES should be false`);
  }
});

test("avatar: the upload check as the server writes it (`!AVATAR_TYPES[type]`) rejects those names and accepts the real ones", () => {
  // This mirrors `const ext = AVATAR_TYPES[file.type]; if (!ext) { reject }` in uploadAvatar.
  const accepted = (declaredType: string) => Boolean(AVATAR_TYPES[declaredType]);
  for (const name of INHERITED_NAMES) assert.equal(accepted(name), false, name);
  assert.equal(accepted("image/png"), true);
  assert.equal(accepted("image/jpeg"), true);
  assert.equal(accepted("image/webp"), true);
});

test("avatar: Object.keys still lists exactly the three types (the file picker's `accept` list relies on it)", () => {
  assert.deepEqual(Object.keys(AVATAR_TYPES).sort(), ["image/jpeg", "image/png", "image/webp"]);
});

// ---------- image-url.ts (sizedImage) ----------

// Shaped like a real Unsplash URL: the `ixid` and `ixlib` parameters must survive resizing.
const unsplash = "https://images.unsplash.com/photo-1234567890?ixid=abc123&ixlib=rb-4.1.0";

test("sizedImage: adds the width, height, crop, quality and auto-format parameters", () => {
  const url = new URL(sizedImage(unsplash, 1600, 600));
  assert.equal(url.searchParams.get("w"), "1600");
  assert.equal(url.searchParams.get("h"), "600");
  assert.equal(url.searchParams.get("fit"), "crop");
  assert.equal(url.searchParams.get("q"), "80");
  assert.equal(url.searchParams.get("auto"), "format");
});

test("sizedImage: keeps the original host, path and the tracking parameters Unsplash requires", () => {
  const url = new URL(sizedImage(unsplash, 400, 260));
  assert.equal(url.origin, "https://images.unsplash.com");
  assert.equal(url.pathname, "/photo-1234567890");
  assert.equal(url.searchParams.get("ixid"), "abc123");
  assert.equal(url.searchParams.get("ixlib"), "rb-4.1.0");
});

test("sizedImage: works on a URL that has no query string yet", () => {
  const result = sizedImage("https://images.unsplash.com/photo-1", 100, 50);
  assert.equal(new URL(result).searchParams.get("w"), "100");
  assert.ok(result.startsWith("https://images.unsplash.com/photo-1?"));
});

test("sizedImage: replaces existing sizing parameters instead of repeating them", () => {
  // `set` (not `append`) means a URL that was already resized doesn't end up with two `w=` values.
  const url = new URL(sizedImage("https://images.unsplash.com/photo-1?w=100&h=100&q=10&fit=max&auto=compress", 800, 400));
  for (const [name, value] of [["w", "800"], ["h", "400"], ["q", "80"], ["fit", "crop"], ["auto", "format"]]) {
    assert.deepEqual(url.searchParams.getAll(name), [value], name);
  }
});

test("sizedImage: resizing twice gives the same URL as resizing once", () => {
  const once = sizedImage(unsplash, 1600, 600);
  assert.equal(sizedImage(once, 1600, 600), once);
});

test("sizedImage: a value that isn't an absolute URL throws, rather than producing a broken image link", () => {
  assert.throws(() => sizedImage("not a url", 1, 1), TypeError);
  assert.throws(() => sizedImage("/photo.jpg", 1, 1), TypeError);
  assert.throws(() => sizedImage("", 1, 1), TypeError);
});

// ---------- industries.ts ----------

test("industries: the suggestion list is a non-empty list of clean, non-blank strings", () => {
  assert.ok(INDUSTRIES.length > 0);
  for (const industry of INDUSTRIES) {
    assert.equal(typeof industry, "string");
    assert.notEqual(industry, "");
    assert.equal(industry, industry.trim(), `${JSON.stringify(industry)} has stray spaces`);
  }
});

test("industries: no two suggestions collapse to the same cache key", () => {
  // unsplash.ts caches photos under `industry.trim().toLowerCase()`, so "Retail" and "retail"
  // would share a photo. Listing both would be a pointless duplicate in the autocomplete.
  const keys = INDUSTRIES.map((i) => i.trim().toLowerCase());
  assert.equal(new Set(keys).size, keys.length);
});

test("industries: every suggestion fits within MAX_INDUSTRY_LENGTH, so picking one can never be refused", () => {
  assert.equal(MAX_INDUSTRY_LENGTH, 80);
  for (const industry of INDUSTRIES) {
    assert.ok(industry.length <= MAX_INDUSTRY_LENGTH, `${industry} is too long`);
  }
});

test("industries: MAX_INDUSTRY_LENGTH matches every industry CHECK constraint in migration 0014", () => {
  const sql = readProjectFile("supabase/migrations/0014_api_budgets.sql");
  // companies.industry, people.industry and industry_images.industry_key each have one.
  const limits = [...sql.matchAll(/char_length\((industry|industry_key)\)\s*<=\s*(\d+)/g)].map((m) => [m[1], Number(m[2])]);
  assert.equal(limits.length, 3, "expected three industry length constraints (companies, people, industry_images)");
  for (const [column, limit] of limits) {
    assert.equal(limit, MAX_INDUSTRY_LENGTH, `${column} limit in the database must equal MAX_INDUSTRY_LENGTH`);
  }
});
