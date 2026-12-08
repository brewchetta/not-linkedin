// Tests for src/lib/image-url.ts (`sizedImage`, which resizes Unsplash image URLs by adding query
// parameters). Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sizedImage } from "./image-url.ts";

// Shaped like a real Unsplash URL: the `ixid` and `ixlib` parameters must survive resizing.
const unsplash = "https://images.unsplash.com/photo-1234567890?ixid=abc123&ixlib=rb-4.1.0";

describe("sizedImage", () => {
  it("adds the width, height, crop, quality and auto-format parameters", () => {
    const url = new URL(sizedImage(unsplash, 1600, 600));
    assert.equal(url.searchParams.get("w"), "1600");
    assert.equal(url.searchParams.get("h"), "600");
    assert.equal(url.searchParams.get("fit"), "crop");
    assert.equal(url.searchParams.get("q"), "80");
    assert.equal(url.searchParams.get("auto"), "format");
  });

  it("keeps the original host, path and the tracking parameters Unsplash requires", () => {
    const url = new URL(sizedImage(unsplash, 400, 260));
    assert.equal(url.origin, "https://images.unsplash.com");
    assert.equal(url.pathname, "/photo-1234567890");
    assert.equal(url.searchParams.get("ixid"), "abc123");
    assert.equal(url.searchParams.get("ixlib"), "rb-4.1.0");
  });

  it("works on a URL that has no query string yet", () => {
    const result = sizedImage("https://images.unsplash.com/photo-1", 100, 50);
    assert.equal(new URL(result).searchParams.get("w"), "100");
    assert.ok(result.startsWith("https://images.unsplash.com/photo-1?"));
  });

  it("replaces existing sizing parameters instead of repeating them", () => {
    // `set` (not `append`) means a URL that was already resized doesn't end up with two `w=` values.
    const url = new URL(sizedImage("https://images.unsplash.com/photo-1?w=100&h=100&q=10&fit=max&auto=compress", 800, 400));
    for (const [name, value] of [["w", "800"], ["h", "400"], ["q", "80"], ["fit", "crop"], ["auto", "format"]]) {
      assert.deepEqual(url.searchParams.getAll(name), [value], name);
    }
  });

  it("gives the same URL when applied twice", () => {
    const once = sizedImage(unsplash, 1600, 600);
    assert.equal(sizedImage(once, 1600, 600), once);
  });

  it("throws on a value that isn't an absolute URL, rather than producing a broken image link", () => {
    for (const bad of ["not a url", "/photo.jpg", ""]) {
      assert.throws(() => sizedImage(bad, 1, 1), TypeError, JSON.stringify(bad));
    }
  });
});
