// Tests for src/lib/ad-photo.ts: Unsplash results, images from the person's computer, the credit line, and how a picture is
// cropped into its block. Also checks the SOURCE of the Server Actions (src/app/ad-image-actions.ts) for the order of their steps.
//
// HOW THE NUMBERS ARE CHECKED: image files are built BYTE BY BYTE in this file (a PNG header, a JPEG with segments before its
// frame, three kinds of WebP, a GIF), with sizes chosen here, so the size reader is tested against bytes it did not write.
// Crop numbers are worked out on paper in the comments.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  AD_PHOTO_ERRORS,
  AD_PHOTO_RESULTS,
  CREDIT_HELP,
  MAX_AD_CREDIT,
  MAX_PHOTO_NAME,
  MAX_PHOTO_SEARCH,
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_PIXELS,
  MAX_UPLOAD_SIDE,
  MIN_PHOTO_SEARCH,
  PHOTO_FORMAT_IDS,
  PHOTO_ORIENTATION,
  UNSPLASH_API_TERMS_URL,
  UNSPLASH_LICENSE_URL,
  UNSPLASH_NOTE,
  UPLOAD_ACCEPT,
  UPLOAD_ERRORS,
  UPLOAD_NOTE,
  adPhotoErrorMessage,
  checkUpload,
  cleanCredit,
  coverCrop,
  creditWarning,
  displayFileName,
  isDownloadLocation,
  parseAdPhoto,
  parseAdPhotoSearch,
  parseDownloadLocations,
  readImageSize,
  unsplashCredit,
  uploadErrorMessage,
  type AdImageChoice,
  type AdPhoto,
} from "./ad-photo.ts";
import { AD_FORMAT_IDS } from "./ad-formats.ts";

// ---------- fixtures ----------

const PHOTO: AdPhoto = {
  id: "Xk3-9_pLqRs",
  imageUrl: "https://images.unsplash.com/photo-1506744038136-46273834b3fb?ixid=abc123",
  photographerName: "Jane Doe",
  photographerUrl: "https://unsplash.com/@janedoe?utm_source=notlinkedin&utm_medium=referral",
  photoPageUrl: "https://unsplash.com/photos/Xk3-9_pLqRs?utm_source=notlinkedin&utm_medium=referral",
  downloadLocation: "https://api.unsplash.com/photos/Xk3-9_pLqRs/download?ixid=abc123",
};
const unsplashChoice: AdImageChoice = { kind: "unsplash", photo: PHOTO };

// Image files, built by hand.
const text = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));
const be16 = (n: number): number[] => [(n >> 8) & 0xff, n & 0xff];
const be32 = (n: number): number[] => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const le16 = (n: number): number[] => [n & 0xff, (n >> 8) & 0xff];
const le24 = (n: number): number[] => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff];
const bytes = (...parts: number[][]): Uint8Array => Uint8Array.from(parts.flat());

const png = (w: number, h: number) => bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], be32(13), text("IHDR"), be32(w), be32(h), [8, 6, 0, 0, 0], [0, 0, 0, 0]);
const gif = (w: number, h: number) => bytes(text("GIF89a"), le16(w), le16(h), [0, 0, 0]);
// A JPEG: start marker, an APP0 segment, a comment segment (so the reader has to HOP over segments), then the frame header.
const jpeg = (w: number, h: number, extra: number[][] = []) =>
  bytes([0xff, 0xd8], [0xff, 0xe0, 0x00, 0x10], new Array(14).fill(0), [0xff, 0xfe, 0x00, 0x05, 0x61, 0x62, 0x63], ...extra, [0xff, 0xc0, 0x00, 0x11, 0x08], be16(h), be16(w), [0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1], [0xff, 0xda]);
const webpLossy = (w: number, h: number) => bytes(text("RIFF"), [0, 0, 0, 0], text("WEBP"), text("VP8 "), [0, 0, 0, 0], [0, 0, 0], [0x9d, 0x01, 0x2a], le16(w), le16(h));
const webpLossless = (w: number, h: number) => {
  const W = w - 1;
  const H = h - 1;
  return bytes(text("RIFF"), [0, 0, 0, 0], text("WEBP"), text("VP8L"), [0, 0, 0, 0], [0x2f], [W & 0xff, ((W >> 8) & 0x3f) | ((H & 0x3) << 6), (H >> 2) & 0xff, (H >> 10) & 0x0f]);
};
const webpExtended = (w: number, h: number) => bytes(text("RIFF"), [0, 0, 0, 0], text("WEBP"), text("VP8X"), [10, 0, 0, 0], [0, 0, 0, 0], le24(w - 1), le24(h - 1));

// ---------- limits ----------

describe("the limits (policy numbers, pinned)", () => {
  it("credit, search, results, names and uploads", () => {
    assert.equal(MAX_AD_CREDIT, 120);
    assert.equal(MIN_PHOTO_SEARCH, 2);
    assert.equal(MAX_PHOTO_SEARCH, 60);
    assert.equal(AD_PHOTO_RESULTS, 6);
    assert.equal(MAX_PHOTO_NAME, 80);
    assert.equal(MAX_UPLOAD_BYTES, 5 * 1024 * 1024);
    assert.equal(MAX_UPLOAD_SIDE, 8000);
    assert.equal(MAX_UPLOAD_PIXELS, 36_000_000);
    assert.equal(UPLOAD_ACCEPT, "image/jpeg,image/png,image/webp,image/gif"); // no SVG, no PDF
  });

  it("every ad size has a photo orientation, and the three Unsplash words are used", () => {
    assert.deepEqual(PHOTO_ORIENTATION, { square: "squarish", story: "portrait", wide: "landscape" });
    assert.deepEqual([...PHOTO_FORMAT_IDS], [...AD_FORMAT_IDS]);
    assert.deepEqual(Object.keys(PHOTO_ORIENTATION).sort(), [...AD_FORMAT_IDS].sort());
  });
});

// ---------- Unsplash download links ----------

describe("isDownloadLocation: the only links the download ping may follow", () => {
  it("accepts an exact Unsplash download link, with or without a plain query string", () => {
    for (const ok of [
      "https://api.unsplash.com/photos/Xk3-9_pLqRs/download",
      "https://api.unsplash.com/photos/abcde/download",
      `https://api.unsplash.com/photos/${"a".repeat(20)}/download`,
      "https://api.unsplash.com/photos/Xk3-9_pLqRs/download?ixid=M3wxMjA3fDB8MHxzZWFyY2h8.1",
      "https://api.unsplash.com/photos/Xk3-9_pLqRs/download?ixid=abc&force=true",
    ]) {
      assert.equal(isDownloadLocation(ok), true, ok);
    }
  });

  it("refuses another host, scheme, path, id length, or anything that could change where it goes", () => {
    for (const bad of [
      "http://api.unsplash.com/photos/Xk3-9_pLqRs/download", // not https
      "https://api.unsplash.com.evil.com/photos/Xk3-9_pLqRs/download", // look-alike host
      "https://evil.com/https://api.unsplash.com/photos/Xk3-9_pLqRs/download",
      "https://api.unsplash.com@evil.com/photos/Xk3-9_pLqRs/download", // user-info trick
      "https://api.unsplash.com:8443/photos/Xk3-9_pLqRs/download", // a port
      "https://api.unsplash.com/me", // another API path
      "https://api.unsplash.com/photos/random",
      "https://api.unsplash.com/photos/Xk3-9_pLqRs", // not /download
      "https://api.unsplash.com/photos/Xk3-9_pLqRs/download/extra",
      "https://api.unsplash.com/photos/../me/download",
      "https://api.unsplash.com/photos/abcd/download", // id 4 long
      `https://api.unsplash.com/photos/${"a".repeat(21)}/download`, // id 21 long
      "https://api.unsplash.com/photos/Xk3-9_pLqRs/download#frag",
      "https://api.unsplash.com/photos/Xk3-9_pLqRs/download?a=b c", // a space
      "https://api.unsplash.com/photos/Xk3-9_pLqRs/download?a=/b", // a slash in the query
      "https://api.unsplash.com/photos/Xk3-9_pLqRs/download/",
      "https://api.unsplash.com/photos/Xk3-9_pLqRs/download?" + "a".repeat(301),
      "",
      " https://api.unsplash.com/photos/Xk3-9_pLqRs/download",
    ]) {
      assert.equal(isDownloadLocation(bad), false, bad.slice(0, 70));
    }
    for (const notText of [undefined, null, 5, {}, [], true]) assert.equal(isDownloadLocation(notText), false, String(notText));
  });

  it("a query string of exactly 300 characters passes, 301 does not", () => {
    const base = "https://api.unsplash.com/photos/Xk3-9_pLqRs/download";
    assert.equal(isDownloadLocation(`${base}?${"a".repeat(300)}`), true);
    assert.equal(isDownloadLocation(`${base}?${"a".repeat(301)}`), false);
  });
});

describe("parseDownloadLocations", () => {
  const a = "https://api.unsplash.com/photos/aaaaa/download";
  const b = "https://api.unsplash.com/photos/bbbbb/download";
  const c = "https://api.unsplash.com/photos/ccccc/download";
  const d = "https://api.unsplash.com/photos/ddddd/download";

  it("accepts one to three links (one per page of the PDF) and merges repeats", () => {
    assert.deepEqual(parseDownloadLocations([a]), [a]);
    assert.deepEqual(parseDownloadLocations([a, b, c]), [a, b, c]);
    assert.deepEqual(parseDownloadLocations([a, a, b]), [a, b]);
  });

  it("refuses none, a fourth, a bad link anywhere, or something that is not a list", () => {
    assert.equal(parseDownloadLocations([]), null);
    assert.equal(parseDownloadLocations([a, b, c, d]), null);
    assert.equal(parseDownloadLocations([a, "https://evil.com/x"]), null);
    assert.equal(parseDownloadLocations([a, 5]), null);
    for (const bad of [undefined, null, "x", a, {}, 3]) assert.equal(parseDownloadLocations(bad), null, String(bad));
  });
});

// ---------- Unsplash results ----------

describe("parseAdPhoto: a result from a third party, checked again", () => {
  it("accepts a good one and returns exactly the six fields", () => {
    assert.deepEqual(parseAdPhoto({ ...PHOTO, extra: "dropped", script: "<script>" }), PHOTO);
  });

  it("cleans the photographer's name to one line; 80 characters pass, 81 and empty are refused", () => {
    assert.equal(parseAdPhoto({ ...PHOTO, photographerName: " Jane\nDoe‮ " })?.photographerName, "Jane Doe");
    assert.equal(parseAdPhoto({ ...PHOTO, photographerName: "a".repeat(80) })?.photographerName.length, 80);
    assert.equal(parseAdPhoto({ ...PHOTO, photographerName: "a".repeat(81) }), null);
    assert.equal(parseAdPhoto({ ...PHOTO, photographerName: "" }), null);
    assert.equal(parseAdPhoto({ ...PHOTO, photographerName: "   " }), null);
    assert.equal(parseAdPhoto({ ...PHOTO, photographerName: 5 }), null);
  });

  it("the id must look like an Unsplash id", () => {
    for (const bad of ["", "abcd", "a".repeat(21), "has space1", "a/b/c/d/e", "../etc", 5, undefined]) assert.equal(parseAdPhoto({ ...PHOTO, id: bad }), null, String(bad));
  });

  it("the picture must be https on Unsplash's image host and nothing else", () => {
    for (const bad of [
      "http://images.unsplash.com/photo-1",
      "https://images.unsplash.com.evil.com/photo-1",
      "https://evil.com/images.unsplash.com/photo-1",
      "https://unsplash.com/photo-1", // the page host, not the image host
      "https://user:pass@images.unsplash.com/photo-1",
      "javascript:alert(1)",
      "data:image/png;base64,AAAA",
      "//images.unsplash.com/photo-1",
      "not a url",
      "",
      "https://images.unsplash.com/" + "a".repeat(600), // over the length cap
      5,
      null,
    ]) {
      assert.equal(parseAdPhoto({ ...PHOTO, imageUrl: bad }), null, String(bad).slice(0, 50));
    }
  });

  it("the profile and page links must be https on unsplash.com", () => {
    for (const field of ["photographerUrl", "photoPageUrl"] as const) {
      for (const bad of ["http://unsplash.com/@a", "https://evil.com/@a", "https://unsplash.com.evil.com/@a", "javascript:alert(1)", "https://images.unsplash.com/@a", "", 5]) {
        assert.equal(parseAdPhoto({ ...PHOTO, [field]: bad }), null, `${field} ${String(bad)}`);
      }
    }
  });

  it("the download link must be an exact Unsplash download link", () => {
    assert.equal(parseAdPhoto({ ...PHOTO, downloadLocation: "https://api.unsplash.com/me" }), null);
    assert.equal(parseAdPhoto({ ...PHOTO, downloadLocation: undefined }), null);
  });

  it("anything that is not an object is refused", () => {
    for (const bad of [null, undefined, "photo", 5, true]) assert.equal(parseAdPhoto(bad), null, String(bad));
  });
});

describe("unsplashCredit and creditWarning", () => {
  it("the credit Unsplash asks for, as plain text", () => {
    assert.equal(unsplashCredit(PHOTO), "Photo by Jane Doe on Unsplash");
  });

  it("the longest credit we make fits the credit line (an 80-character name: 22 + 80 = 102 <= 120)", () => {
    assert.ok(Array.from(unsplashCredit({ photographerName: "a".repeat(80) })).length <= MAX_AD_CREDIT);
  });

  it("no warning for no picture, for a picture from the computer, or for a credit that names both", () => {
    assert.equal(creditWarning(null, ""), null);
    assert.equal(creditWarning({ kind: "upload", name: "x.png" }, ""), null);
    assert.equal(creditWarning(unsplashChoice, "Photo by Jane Doe on Unsplash"), null);
    assert.equal(creditWarning(unsplashChoice, "jane doe / UNSPLASH"), null, "capitals don't matter");
  });

  it("warns (gently) when an Unsplash photo's credit lost the photographer or Unsplash", () => {
    assert.match(creditWarning(unsplashChoice, "")!, /names the photographer and Unsplash/);
    assert.ok(creditWarning(unsplashChoice, "Photo by Jane Doe") !== null, "no Unsplash");
    assert.ok(creditWarning(unsplashChoice, "Photo on Unsplash") !== null, "no photographer");
    assert.ok(creditWarning(unsplashChoice, "© me") !== null);
  });
});

// ---------- the credit line ----------

describe("cleanCredit", () => {
  it("makes one tidy line and keeps the © sign and other text", () => {
    assert.equal(cleanCredit("  © Jane\nDoe\t2026\u0000‮ "), "© Jane Doe 2026");
  });

  it("cuts at 120 characters (120 stay, 121 become 120), counting an emoji as one", () => {
    assert.equal(Array.from(cleanCredit("a".repeat(120))).length, 120);
    assert.equal(Array.from(cleanCredit("a".repeat(121))).length, 120);
    assert.equal(Array.from(cleanCredit("🍞".repeat(121))).length, 120);
  });

  it("anything that is not text becomes an empty line, never '[object Object]'", () => {
    for (const bad of [undefined, null, 5, {}, [], true]) assert.equal(cleanCredit(bad), "", String(bad));
  });

  it("the help text says what an empty line does", () => {
    assert.match(CREDIT_HELP, /Leave it empty to show no line/);
  });
});

// ---------- searching ----------

describe("parseAdPhotoSearch", () => {
  it("accepts a term and an ad size", () => {
    assert.deepEqual(parseAdPhotoSearch({ term: "fresh bread", format: "square" }), { ok: true, input: { term: "fresh bread", format: "square" } });
  });

  it("cleans the term to one line", () => {
    assert.deepEqual(parseAdPhotoSearch({ term: "  fresh\nbread\u0000 ", format: "wide" }), { ok: true, input: { term: "fresh bread", format: "wide" } });
  });

  it("the term: 2 to 60 characters (1 and 61 are refused; empty is its own error)", () => {
    assert.deepEqual(parseAdPhotoSearch({ term: "", format: "square" }), { ok: false, error: "term_missing" });
    assert.deepEqual(parseAdPhotoSearch({ term: "   ", format: "square" }), { ok: false, error: "term_missing" });
    assert.deepEqual(parseAdPhotoSearch({ term: "a", format: "square" }), { ok: false, error: "term_too_short" });
    assert.equal(parseAdPhotoSearch({ term: "ab", format: "square" }).ok, true);
    assert.equal(parseAdPhotoSearch({ term: "a".repeat(60), format: "square" }).ok, true);
    assert.deepEqual(parseAdPhotoSearch({ term: "a".repeat(61), format: "square" }), { ok: false, error: "term_too_long" });
    assert.equal(parseAdPhotoSearch({ term: "🍞".repeat(60), format: "square" }).ok, true, "emoji count once");
  });

  it("the ad size must be one of ours", () => {
    for (const id of AD_FORMAT_IDS) assert.equal(parseAdPhotoSearch({ term: "bread", format: id }).ok, true, id);
    for (const bad of ["", "Square", "huge", "constructor", undefined, 3]) assert.deepEqual(parseAdPhotoSearch({ term: "bread", format: bad }), { ok: false, error: "format_unknown" }, String(bad));
  });

  it("anything that is not an object is refused; the first problem is the term", () => {
    for (const bad of [null, undefined, "bread", 5, [], [{ term: "bread" }]]) assert.deepEqual(parseAdPhotoSearch(bad), { ok: false, error: "bad_shape" }, String(bad));
    assert.deepEqual(parseAdPhotoSearch({ format: "nope" }), { ok: false, error: "term_missing" });
  });
});

describe("the photo messages", () => {
  it("every code has a plain sentence, with the real limits in it", () => {
    for (const code of ["bad_shape", "term_missing", "term_too_short", "term_too_long", "format_unknown", "not_configured", "rate_limited", "failed"]) assert.ok(adPhotoErrorMessage(code), code);
    assert.match(AD_PHOTO_ERRORS.term_too_short, /2/);
    assert.match(AD_PHOTO_ERRORS.term_too_long, /60/);
  });

  it("when search is off, the person is told they can still add a picture from their computer", () => {
    assert.match(AD_PHOTO_ERRORS.not_configured, /from your computer/);
  });

  it("a prototype-chain code, an unknown code or undefined finds nothing", () => {
    for (const code of ["constructor", "__proto__", "toString", "nope", undefined]) assert.equal(adPhotoErrorMessage(code), undefined, String(code));
  });

  it("no message shows a status code or technical word", () => {
    for (const message of Object.values(AD_PHOTO_ERRORS)) assert.ok(!/http|status|429|500|api key|unsplash_access/i.test(message), message);
  });
});

// ---------- images from the person's computer ----------

describe("readImageSize: the picture's size from its header (no decoding)", () => {
  it("PNG: the width and height in the IHDR chunk", () => {
    assert.deepEqual(readImageSize(png(1200, 800), "png"), { width: 1200, height: 800 });
    assert.deepEqual(readImageSize(png(1, 1), "png"), { width: 1, height: 1 });
    assert.deepEqual(readImageSize(png(70000, 3), "png"), { width: 70000, height: 3 }, "larger than 16 bits");
  });

  it("GIF: the screen size, little-endian", () => {
    assert.deepEqual(readImageSize(gif(640, 480), "gif"), { width: 640, height: 480 });
    assert.deepEqual(readImageSize(gif(300, 1), "gif"), { width: 300, height: 1 });
  });

  it("JPEG: the frame header, found by hopping over the segments before it", () => {
    assert.deepEqual(readImageSize(jpeg(1920, 1080), "jpeg"), { width: 1920, height: 1080 });
    assert.deepEqual(readImageSize(jpeg(4000, 3000), "jpeg"), { width: 4000, height: 3000 });
    // More segments in front (a quantisation table and a restart interval), and fill bytes (FF FF) between segments.
    const more = [[0xff, 0xdb, 0x00, 0x04, 0x00, 0x00], [0xff, 0xdd, 0x00, 0x04, 0x00, 0x10], [0xff, 0xff]];
    assert.deepEqual(readImageSize(jpeg(800, 600, more), "jpeg"), { width: 800, height: 600 });
  });

  it("JPEG: other frame types count (progressive, FF C2), but a Huffman table (FF C4) is not a frame", () => {
    const progressive = bytes([0xff, 0xd8], [0xff, 0xc2, 0x00, 0x11, 0x08], be16(333), be16(444), [3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
    assert.deepEqual(readImageSize(progressive, "jpeg"), { width: 444, height: 333 });
    const huffmanFirst = bytes([0xff, 0xd8], [0xff, 0xc4, 0x00, 0x04, 0x00, 0x00], [0xff, 0xc0, 0x00, 0x11, 0x08], be16(10), be16(20), [3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
    assert.deepEqual(readImageSize(huffmanFirst, "jpeg"), { width: 20, height: 10 });
  });

  it("JPEG: picture data before any frame header, a broken segment, or a truncated file give null", () => {
    assert.equal(readImageSize(bytes([0xff, 0xd8], [0xff, 0xda, 0x00, 0x02], [0, 0, 0, 0]), "jpeg"), null);
    assert.equal(readImageSize(bytes([0xff, 0xd8], [0xff, 0xe0, 0x00, 0x01], [0, 0, 0, 0]), "jpeg"), null, "a segment length under 2");
    assert.equal(readImageSize(bytes([0xff, 0xd8], [0xff, 0xc0, 0x00, 0x11, 0x08, 0x00]), "jpeg"), null, "cut short");
    assert.equal(readImageSize(bytes([0xff, 0xd8], [0x12, 0x34, 0x56, 0x78]), "jpeg"), null, "not a marker");
  });

  it("WebP: all three kinds (lossy, lossless, extended)", () => {
    assert.deepEqual(readImageSize(webpLossy(1024, 768), "webp"), { width: 1024, height: 768 });
    assert.deepEqual(readImageSize(webpLossless(1000, 700), "webp"), { width: 1000, height: 700 });
    assert.deepEqual(readImageSize(webpLossless(16384, 1), "webp"), { width: 16384, height: 1 }, "the largest lossless size, 14 bits");
    assert.deepEqual(readImageSize(webpLossless(1, 16384), "webp"), { width: 1, height: 16384 });
    assert.deepEqual(readImageSize(webpExtended(5000, 4000), "webp"), { width: 5000, height: 4000 });
    assert.deepEqual(readImageSize(webpExtended(70000, 2), "webp"), { width: 70000, height: 2 }, "24-bit sizes");
  });

  it("WebP: an unknown chunk, a missing start code or a truncated header give null", () => {
    assert.equal(readImageSize(bytes(text("RIFF"), [0, 0, 0, 0], text("WEBP"), text("XXXX"), new Array(20).fill(0)), "webp"), null);
    const noStartCode = Uint8Array.from(webpLossy(10, 10));
    noStartCode[23] = 0;
    assert.equal(readImageSize(noStartCode, "webp"), null);
    assert.equal(readImageSize(webpLossy(10, 10).slice(0, 27), "webp"), null);
    const noSignature = Uint8Array.from(webpLossless(10, 10));
    noSignature[20] = 0;
    assert.equal(readImageSize(noSignature, "webp"), null);
    assert.equal(readImageSize(webpExtended(10, 10).slice(0, 28), "webp"), null);
  });

  it("a zero size or a header too short is null for every kind", () => {
    assert.equal(readImageSize(png(0, 10), "png"), null);
    assert.equal(readImageSize(png(10, 0), "png"), null);
    assert.equal(readImageSize(png(10, 10).slice(0, 20), "png"), null);
    assert.equal(readImageSize(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], be32(13), text("XXXX"), be32(5), be32(5)), "png"), null, "no IHDR");
    assert.equal(readImageSize(gif(0, 5), "gif"), null);
    assert.equal(readImageSize(gif(5, 5).slice(0, 9), "gif"), null);
  });
});

describe("checkUpload", () => {
  const ok = (data: Uint8Array) => checkUpload({ size: data.length, bytes: data });

  it("accepts each of the four kinds and returns the kind and the size", () => {
    assert.deepEqual(ok(png(1200, 800)), { ok: true, kind: "png", width: 1200, height: 800 });
    assert.deepEqual(ok(jpeg(4000, 3000)), { ok: true, kind: "jpeg", width: 4000, height: 3000 });
    assert.deepEqual(ok(gif(640, 480)), { ok: true, kind: "gif", width: 640, height: 480 });
    assert.deepEqual(ok(webpLossy(1024, 768)), { ok: true, kind: "webp", width: 1024, height: 768 });
  });

  it("an empty file is refused first, whatever else is wrong", () => {
    assert.deepEqual(checkUpload({ size: 0, bytes: new Uint8Array(0) }), { ok: false, error: "empty" });
    assert.deepEqual(checkUpload({ size: 0, bytes: png(10, 10) }), { ok: false, error: "empty" });
    assert.deepEqual(checkUpload({ size: 10, bytes: new Uint8Array(0) }), { ok: false, error: "empty" });
  });

  it("the size limit is exact: 5 MiB passes, one byte more is refused (before the bytes are looked at)", () => {
    const data = png(100, 100);
    assert.equal(checkUpload({ size: MAX_UPLOAD_BYTES, bytes: data }).ok, true);
    assert.deepEqual(checkUpload({ size: MAX_UPLOAD_BYTES + 1, bytes: data }), { ok: false, error: "too_big" });
    assert.deepEqual(checkUpload({ size: MAX_UPLOAD_BYTES + 1, bytes: new Uint8Array([1, 2, 3]) }), { ok: false, error: "too_big" });
  });

  it("decides from the real bytes: a PDF, an SVG, HTML, text and random bytes are not pictures", () => {
    for (const [name, data] of [
      ["pdf", Uint8Array.from(text("%PDF-1.7 ..."))],
      ["svg", Uint8Array.from(text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))],
      ["html", Uint8Array.from(text("<html><body>hi</body></html>"))],
      ["text", Uint8Array.from(text("just some words"))],
      ["random", Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])],
    ] as const) {
      assert.deepEqual(ok(data), { ok: false, error: "not_image" }, name);
    }
  });

  it("a picture whose header is damaged (right start, no readable size) is not accepted", () => {
    assert.deepEqual(ok(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0, 0, 0])), { ok: false, error: "not_image" });
    assert.deepEqual(ok(png(0, 0)), { ok: false, error: "not_image" });
    assert.deepEqual(ok(bytes([0xff, 0xd8, 0xff, 0xd9])), { ok: false, error: "not_image" });
  });

  it("the pixel limits are exact: 8000 on a side and 36 million in all pass, one more is refused", () => {
    assert.equal(ok(png(6000, 6000)).ok, true, "6000 x 6000 = 36,000,000");
    assert.deepEqual(ok(png(6001, 6000)), { ok: false, error: "too_many_pixels" });
    assert.equal(ok(png(8000, 4500)).ok, true, "8000 x 4500 = 36,000,000");
    assert.deepEqual(ok(png(8000, 4501)), { ok: false, error: "too_many_pixels" });
    assert.equal(ok(png(8000, 100)).ok, true, "the side limit itself");
    assert.deepEqual(ok(png(8001, 1)), { ok: false, error: "too_many_pixels" });
    assert.deepEqual(ok(png(1, 8001)), { ok: false, error: "too_many_pixels" });
  });

  it("a tiny file that claims to be enormous (a decompression bomb) is refused from its header alone", () => {
    const bomb = png(60000, 60000);
    assert.ok(bomb.length < 100);
    assert.deepEqual(ok(bomb), { ok: false, error: "too_many_pixels" });
    assert.deepEqual(ok(webpExtended(16_000_000, 16_000_000)), { ok: false, error: "too_many_pixels" });
    assert.deepEqual(ok(jpeg(65535, 65535)), { ok: false, error: "too_many_pixels" });
  });

  it("every error has a sentence with the real limits; prototype-chain codes find nothing", () => {
    for (const code of ["empty", "too_big", "not_image", "too_many_pixels"]) assert.ok(uploadErrorMessage(code), code);
    assert.match(UPLOAD_ERRORS.too_big, /5 MB/);
    assert.match(UPLOAD_ERRORS.too_many_pixels, /8000/);
    assert.match(UPLOAD_ERRORS.too_many_pixels, /36 megapixels/);
    assert.match(UPLOAD_ERRORS.not_image, /JPG, PNG, WebP or GIF/);
    for (const code of ["constructor", "__proto__", "nope"]) assert.equal(uploadErrorMessage(code), undefined, code);
  });
});

describe("displayFileName", () => {
  it("one tidy line, cut at 60 characters, never '[object Object]'", () => {
    assert.equal(displayFileName("  my\nphoto.png "), "my photo.png");
    assert.equal(Array.from(displayFileName("a".repeat(61))).length, 60);
    assert.equal(displayFileName("a".repeat(60)), "a".repeat(60));
    for (const bad of [undefined, null, {}, 5]) assert.equal(displayFileName(bad), "", String(bad));
  });
});

// ---------- cropping ----------

describe("coverCrop: the part of a picture that fills a block without stretching", () => {
  it("a picture wider than the block is cropped on the sides (2000 x 1000 into a square: use the middle 1000 x 1000)", () => {
    // Ratios: 2 > 1, so keep the full height 1000, width 1000 x 1 = 1000, starting at (2000 - 1000) / 2 = 500.
    assert.deepEqual(coverCrop(2000, 1000, 500, 500), { sx: 500, sy: 0, sw: 1000, sh: 1000 });
  });

  it("a picture taller than the block is cropped top and bottom (1000 x 2000 into a 2:1 block: the middle 1000 x 500)", () => {
    // Ratios: 0.5 < 2, so keep the full width 1000, height 1000 / 2 = 500, starting at (2000 - 500) / 2 = 750.
    assert.deepEqual(coverCrop(1000, 2000, 500, 250), { sx: 0, sy: 750, sw: 1000, sh: 500 });
  });

  it("a picture with the same shape as the block is used whole, at any scale", () => {
    assert.deepEqual(coverCrop(1200, 600, 600, 300), { sx: 0, sy: 0, sw: 1200, sh: 600 });
    assert.deepEqual(coverCrop(100, 100, 1080, 1080), { sx: 0, sy: 0, sw: 100, sh: 100 });
  });

  it("works in whole pixels (1001 x 1000 into a square: 1000 wide, starting at round(0.5) = 1)", () => {
    assert.deepEqual(coverCrop(1001, 1000, 10, 10), { sx: 1, sy: 0, sw: 1000, sh: 1000 });
    assert.deepEqual(coverCrop(1000, 1001, 10, 10), { sx: 0, sy: 1, sw: 1000, sh: 1000 });
  });

  it("the crop always fits inside the picture, and has the block's shape", () => {
    for (const [sw, sh] of [[4000, 3000], [3000, 4000], [1, 1], [10, 1], [1, 10], [1200, 628], [1080, 1920]]) {
      for (const [dw, dh] of [[1080, 486], [1080, 691], [600, 593], [500, 500], [7, 3]]) {
        const c = coverCrop(sw, sh, dw, dh);
        assert.ok(c.sx >= 0 && c.sy >= 0 && c.sw >= 1 && c.sh >= 1, `${sw}x${sh} -> ${dw}x${dh}`);
        assert.ok(c.sx + c.sw <= sw && c.sy + c.sh <= sh, `inside ${sw}x${sh}`);
        // Same shape as the block, within one pixel of rounding.
        assert.ok(Math.abs(c.sw / c.sh - dw / dh) <= (1 / Math.min(c.sw, c.sh)) * (dw / dh) + 1e-9 + 1 / c.sh, `shape ${sw}x${sh} -> ${dw}x${dh}`);
      }
    }
  });

  it("nonsense sizes (zero or negative) fall back to the whole picture instead of dividing by zero", () => {
    assert.deepEqual(coverCrop(100, 50, 0, 10), { sx: 0, sy: 0, sw: 100, sh: 50 });
    assert.deepEqual(coverCrop(100, 50, 10, -1), { sx: 0, sy: 0, sw: 100, sh: 50 });
    assert.deepEqual(coverCrop(0, 50, 10, 10), { sx: 0, sy: 0, sw: 1, sh: 50 });
  });
});

// ---------- the notices ----------

describe("the notices say what is true about the licences", () => {
  it("the Unsplash note: free, nothing to buy, still subject to terms, credit asked for, Unsplash+ is separate, your responsibility", () => {
    assert.match(UNSPLASH_NOTE, /free to use under the Unsplash License/);
    assert.match(UNSPLASH_NOTE, /nothing needs to be bought/);
    assert.match(UNSPLASH_NOTE, /subject to Unsplash's terms/);
    assert.match(UNSPLASH_NOTE, /can't sell a photo on its own/);
    assert.match(UNSPLASH_NOTE, /credit the photographer and Unsplash/);
    assert.match(UNSPLASH_NOTE, /Unsplash\+ are a separate paid product/);
    assert.match(UNSPLASH_NOTE, /We don't check whether you may use a photo/);
  });

  it("the upload note: stays in the browser, not uploaded or saved, not sent to Anthropic, own the rights, copyright line", () => {
    assert.match(UPLOAD_NOTE, /stay in your browser/);
    assert.match(UPLOAD_NOTE, /don't upload or save them/);
    assert.match(UPLOAD_NOTE, /not sent to Anthropic/);
    assert.match(UPLOAD_NOTE, /own or have permission to use/);
    assert.match(UPLOAD_NOTE, /copyright line/);
  });

  it("the links go to Unsplash's own pages over https", () => {
    assert.equal(UNSPLASH_LICENSE_URL, "https://unsplash.com/license");
    assert.equal(UNSPLASH_API_TERMS_URL, "https://unsplash.com/api-terms");
  });
});

// ---------- the Server Actions' source ----------

describe("the Server Actions source (src/app/ad-image-actions.ts)", () => {
  const source = readFileSync(new URL("../app/ad-image-actions.ts", import.meta.url), "utf8");
  const search = source.slice(source.indexOf("export async function searchAdPhotos"), source.indexOf("export async function trackAdPhotoDownloads"));
  const track = source.slice(source.indexOf("export async function trackAdPhotoDownloads"));
  const at = (body: string, needle: string) => {
    const i = body.indexOf(needle);
    assert.ok(i >= 0, `${needle} is there`);
    return i;
  };

  it("search: session, request check, key, budget, Unsplash, then every result re-checked", () => {
    const order = ["requireUserId()", "parseAdPhotoSearch(raw)", "UNSPLASH_ACCESS_KEY", "takeBudget(perAccountBudget.unsplash(userId))", "searchPhotosOrNull(", "found.map(parseAdPhoto)"];
    for (let i = 1; i < order.length; i++) assert.ok(at(search, order[i - 1]) < at(search, order[i]), `${order[i - 1]} before ${order[i]}`);
  });

  it("track: session, link check, key, budget for every link, THEN the pings", () => {
    const order = ["requireUserId()", "parseDownloadLocations(raw)", "UNSPLASH_ACCESS_KEY", "takeBudget(perAccountBudget.unsplash(userId), locations.length)", "trackDownload(location)"];
    for (let i = 1; i < order.length; i++) assert.ok(at(track, order[i - 1]) < at(track, order[i]), `${order[i - 1]} before ${order[i]}`);
  });

  it("never fakes results: without the key both actions say it is not configured", () => {
    assert.equal((source.match(/error: "not_configured"/g) ?? []).length, 2);
  });

  it("asks Unsplash for photos that suit the ad size, a fixed number of them", () => {
    assert.match(search, /searchPhotosOrNull\(parsed\.input\.term, AD_PHOTO_RESULTS, PHOTO_ORIENTATION\[parsed\.input\.format\]\)/);
  });

  it("stores nothing and logs nothing: no admin client, no database call, no log call, no storage", () => {
    assert.ok(!source.includes("createAdminClient"));
    assert.ok(!/\.(from|insert|update|upsert|delete|rpc)\(/.test(source.replace(/supabase\.auth\.getUser\(\)/, "")));
    assert.ok(!source.includes("logSecurityEvent("));
    assert.ok(!source.includes("localStorage"));
  });

  it("the key is read only to know whether it is set (never returned or passed on)", () => {
    for (const match of source.matchAll(/process\.env\.UNSPLASH_ACCESS_KEY/g)) {
      const around = source.slice(Math.max(0, match.index - 4), match.index + 60);
      assert.match(around, /!process\.env\.UNSPLASH_ACCESS_KEY\)/);
    }
  });
});
