// Tests for src/lib/avatar.ts: the rules for profile photo uploads. Run with `npm test`.
//
// These constants are a "single source of truth" that OTHER places must agree with: the Storage
// bucket in migration 0004 (so the server check and the database's own check never disagree) and the
// body-size cap in next.config.ts (so a too-big photo reaches our check and gets a friendly message).
// The comments in those files promise "the same number is used there"; the "matches" tests below read
// the SQL and config files as plain text and fail loudly the day one side changes without the other.
// (They need no database: they just read files from disk.)
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AVATAR_TYPES, MAX_AVATAR_BYTES, avatarExtension } from "./avatar.ts";

// Reads a file from the project root (this test file lives in src/lib, so the root is two levels up).
const readProjectFile = (relativePath: string) => readFileSync(new URL(`../../${relativePath}`, import.meta.url), "utf8");

// Names every ordinary object inherits from Object.prototype.
const INHERITED_NAMES = ["constructor", "toString", "valueOf", "hasOwnProperty", "isPrototypeOf", "__proto__"];

describe("MAX_AVATAR_BYTES", () => {
  it("is exactly 2 MiB", () => {
    assert.equal(MAX_AVATAR_BYTES, 2_097_152); // = 2 * 1024 * 1024
  });

  it("matches the Storage bucket's file_size_limit in migration 0004", () => {
    const sql = readProjectFile("supabase/migrations/0004_avatars_storage.sql");
    // `2097152,` sits on a line of its own in the bucket's insert statement.
    const sizes = [...sql.matchAll(/^\s*(\d+),\s*$/gm)].map((m) => Number(m[1]));
    assert.deepEqual(sizes, [MAX_AVATAR_BYTES]);
  });

  it("sits below Next's Server Action body cap, so a 2-3 MB photo gets our friendly 'too big' message", () => {
    const config = readProjectFile("next.config.ts");
    const megabytes = Number(config.match(/bodySizeLimit:\s*"(\d+)mb"/)?.[1]);
    assert.ok(Number.isFinite(megabytes), "next.config.ts should set serverActions.bodySizeLimit in mb");
    // If the cap were at or below our limit, Next would reject the upload with a generic error
    // before our own size check ever ran.
    assert.ok(megabytes * 1024 * 1024 > MAX_AVATAR_BYTES, `a ${megabytes} MB cap is not above the ${MAX_AVATAR_BYTES} byte limit`);
  });
});

describe("AVATAR_TYPES", () => {
  it("is exactly JPEG, PNG and WebP, each with its own extension", () => {
    // `{ ...AVATAR_TYPES }` copies just the object's own entries into a plain object (deepEqual also
    // compares prototypes, and AVATAR_TYPES deliberately has none: see the regression tests below).
    assert.deepEqual({ ...AVATAR_TYPES }, { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" });
  });

  it("matches the Storage bucket's allowed_mime_types in migration 0004", () => {
    const sql = readProjectFile("supabase/migrations/0004_avatars_storage.sql");
    const arrayText = sql.match(/array\[([^\]]*)\]/)?.[1] ?? ""; // array['image/jpeg', 'image/png', 'image/webp']
    const bucketTypes = [...arrayText.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
    assert.deepEqual(bucketTypes, Object.keys(AVATAR_TYPES).sort());
  });

  it("still lists exactly the three types through Object.keys (the file picker's `accept` list relies on it)", () => {
    assert.deepEqual(Object.keys(AVATAR_TYPES).sort(), ["image/jpeg", "image/png", "image/webp"]);
  });

  // REGRESSION TESTS for a bug found while writing these tests. AVATAR_TYPES used to be a plain object,
  // so it inherited names like "constructor" from Object.prototype, and a hand-built upload declaring
  // the type "constructor" got a truthy answer (a function!) from `AVATAR_TYPES[file.type]` and passed
  // the app's type check. (Storage's own allowed_mime_types check would still have refused the file,
  // so this was defence in depth, not an open door.) The table is now created with no prototype.
  it("has no inherited names: indexing and `in` are both safe", () => {
    for (const name of INHERITED_NAMES) {
      assert.equal(AVATAR_TYPES[name], undefined, `AVATAR_TYPES[${JSON.stringify(name)}] should be undefined`);
      assert.equal(name in AVATAR_TYPES, false, `${JSON.stringify(name)} in AVATAR_TYPES should be false`);
    }
  });
});

describe("avatarExtension (the one 'is this type allowed?' rule, used by uploadAvatar and the file picker)", () => {
  it("gives the extension for each allowed type", () => {
    assert.equal(avatarExtension("image/jpeg"), "jpg");
    assert.equal(avatarExtension("image/png"), "png");
    assert.equal(avatarExtension("image/webp"), "webp");
  });

  it("gives undefined for dangerous or unusual types", () => {
    // SVG can contain scripts, HTML/PDF are not photos, and "image/jpg" is a common non-standard
    // spelling that browsers never send. None may be accepted.
    for (const type of ["image/svg+xml", "image/gif", "text/html", "application/pdf", "application/octet-stream", "image/jpg", ""]) {
      assert.equal(avatarExtension(type), undefined, JSON.stringify(type));
    }
  });

  it("is case-sensitive: 'IMAGE/PNG' is not 'image/png'", () => {
    assert.equal(avatarExtension("IMAGE/PNG"), undefined);
  });

  it("gives undefined for names inherited from Object.prototype (a forged Content-Type like 'constructor')", () => {
    for (const name of INHERITED_NAMES) assert.equal(avatarExtension(name), undefined, name);
  });

  it("still refuses those names if the table were ever turned back into an ordinary object", () => {
    // Belt and braces: avatarExtension uses Object.hasOwn, so it doesn't depend on the table having no
    // prototype. Here it is handed an ORDINARY object, which is exactly what the old code had.
    const plain: Record<string, string> = { "image/png": "png" };
    assert.ok(plain["constructor"], "an ordinary object answers 'constructor' with a function (the old bug)");
    for (const name of INHERITED_NAMES) assert.equal(avatarExtension(name, plain), undefined, name);
    assert.equal(avatarExtension("image/png", plain), "png"); // and it still finds the real entry
  });
});
