// Tests for zip-lookup.ts. The expected points are the published Census centroids, rounded to two
// decimals (New York 10001, Beverly Hills 90210, Charleston WV 25301), written out by hand.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lookupZip, parseZip } from "./zip-lookup.ts";

describe("parseZip", () => {
  it("accepts 5 digits and ZIP+4, with spaces around", () => {
    assert.equal(parseZip("25301"), "25301");
    assert.equal(parseZip(" 25301 "), "25301");
    assert.equal(parseZip("25301-1234"), "25301");
    assert.equal(parseZip("00601"), "00601"); // leading zeros survive
  });

  it("refuses everything else", () => {
    for (const bad of ["", "2530", "253011", "ABCDE", "25301-12", "K1A 0B1", "25 301", "２５３０１", null, undefined, 25301, ["25301"]]) {
      assert.equal(parseZip(bad), null, String(bad));
    }
  });
});

describe("lookupZip", () => {
  it("finds a ZIP in the bundled table", () => {
    assert.deepEqual(lookupZip("10001"), { lat: 40.75, lng: -74.0 });
    assert.deepEqual(lookupZip("90210"), { lat: 34.1, lng: -118.41 });
    assert.deepEqual(lookupZip("25301-0001"), { lat: 38.35, lng: -81.63 });
  });

  it("answers null for a ZIP that is not in the table, or not a ZIP", () => {
    assert.equal(lookupZip("00000"), null);
    assert.equal(lookupZip("hello"), null);
    assert.equal(lookupZip(undefined), null);
  });

  it("the second call reuses the table and gives the same answer", () => {
    assert.deepEqual(lookupZip("10001"), lookupZip("10001"));
  });
});
