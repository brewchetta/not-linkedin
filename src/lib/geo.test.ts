// Tests for geo.ts. Expected distances are worked by hand, never computed with the code under
// test: one degree of arc on a sphere of radius 3958.8 miles is 3958.8 * pi / 180 = 69.0934 miles,
// and a degree of longitude shrinks with cos(latitude) (cos 60 degrees = 0.5, so 34.5467 miles).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  BANDS,
  DEFAULT_RADIUS,
  GRID_DEGREES,
  RADIUS_OPTIONS,
  bandForMiles,
  bandLabel,
  bandsWithinRadius,
  countByBand,
  haversineMiles,
  parseRadius,
  roundToGrid,
} from "./geo.ts";
import { assertClose } from "./test-helpers.ts";

describe("haversineMiles", () => {
  it("is 0 for the same point", () => {
    assert.equal(haversineMiles(40.7, -74, 40.7, -74), 0);
  });

  it("one degree of latitude is 69.0934 miles", () => {
    assertClose(haversineMiles(10, 20, 11, 20), 69.0934, "north-south", 0.001);
  });

  it("one degree of longitude is 69.0934 miles on the equator and half that at 60 degrees north", () => {
    assertClose(haversineMiles(0, 0, 0, 1), 69.0934, "equator", 0.001);
    assertClose(haversineMiles(60, 0, 60, 1), 34.5467, "60 north", 0.05);
  });

  it("is the same in both directions", () => {
    assertClose(haversineMiles(40.7, -74, 34.05, -118.24), haversineMiles(34.05, -118.24, 40.7, -74), "symmetry", 1e-9);
  });

  it("opposite points on the globe are half the circumference, not NaN", () => {
    // pi * 3958.8 = 12436.94 (3958.8 * 3.14159265 = 12436.9...)
    assertClose(haversineMiles(0, 0, 0, 180), 12436.94, "antipodes", 0.05);
    assert.ok(!Number.isNaN(haversineMiles(90, 0, -90, 0)));
  });
});

describe("roundToGrid", () => {
  it("snaps to multiples of 0.05 and prints cleanly", () => {
    assert.equal(roundToGrid(40.7128), 40.7);
    assert.equal(roundToGrid(40.7300), 40.75);
    assert.equal(roundToGrid(-74.006), -74);
    assert.equal(roundToGrid(-73.99), -74);
  });

  it("keeps a point already on the grid", () => {
    assert.equal(roundToGrid(38.35), 38.35);
  });

  it("the grid size equals the one in migration 0051", () => {
    const sql = readFileSync(new URL("../../supabase/migrations/0051_barter_matching.sql", import.meta.url), "utf8");
    assert.match(sql, new RegExp(`g constant double precision := ${GRID_DEGREES};`));
  });
});

describe("bands", () => {
  it("put each edge in the upper band, like barter_search's `< 5`, `< 10` ...", () => {
    assert.equal(bandForMiles(0), 1);
    assert.equal(bandForMiles(4.99), 1);
    assert.equal(bandForMiles(5), 2);
    assert.equal(bandForMiles(9.99), 2);
    assert.equal(bandForMiles(10), 3);
    assert.equal(bandForMiles(24.9), 3);
    assert.equal(bandForMiles(25), 4);
    assert.equal(bandForMiles(49.9), 4);
    assert.equal(bandForMiles(50), 5);
    assert.equal(bandForMiles(5000), 5);
    assert.equal(bandForMiles(Number.NaN), 5); // not a number: farthest band, no crash
  });

  it("the edges equal the ones in the SQL", () => {
    const sql = readFileSync(new URL("../../supabase/migrations/0051_barter_matching.sql", import.meta.url), "utf8");
    assert.match(sql, /case when sc\.miles < 5 then 1 when sc\.miles < 10 then 2 when sc\.miles < 25 then 3\s+when sc\.miles < 50 then 4 else 5 end/);
    assert.deepEqual(BANDS.map((b) => b.max), [5, 10, 25, 50, Infinity]);
  });

  it("label lookup falls back to the farthest band for an unknown number", () => {
    assert.equal(bandLabel(1), "Under 5 mi");
    assert.equal(bandLabel(3), "10 to 25 mi");
    assert.equal(bandLabel(99), "50 mi and over");
  });

  it("countByBand always returns all five bands in order", () => {
    const counts = countByBand([{ band: 1 }, { band: 1 }, { band: 3 }]);
    assert.deepEqual(counts.map((c) => c.count), [2, 0, 1, 0, 0]);
    assert.deepEqual(counts.map((c) => c.band), [1, 2, 3, 4, 5]);
    assert.deepEqual(countByBand([]).map((c) => c.count), [0, 0, 0, 0, 0]);
  });

  it("bandsWithinRadius lists only the rings a search can reach", () => {
    assert.deepEqual(bandsWithinRadius(5), [1]);
    assert.deepEqual(bandsWithinRadius(10), [1, 2]);
    assert.deepEqual(bandsWithinRadius(25), [1, 2, 3]);
    assert.deepEqual(bandsWithinRadius(50), [1, 2, 3, 4]);
    assert.deepEqual(bandsWithinRadius(100), [1, 2, 3, 4, 5]);
  });
});

describe("parseRadius", () => {
  it("accepts exactly the five choices (as number, string or first of a list)", () => {
    for (const r of RADIUS_OPTIONS) assert.equal(parseRadius(r), r);
    assert.equal(parseRadius("50"), 50);
    assert.equal(parseRadius(["10", "99"]), 10);
  });

  it("anything else becomes the default", () => {
    for (const bad of [undefined, "", "abc", "7", "-5", 0, 101, null, "25; drop table"]) {
      assert.equal(parseRadius(bad), DEFAULT_RADIUS, String(bad));
    }
  });

  it("the choices equal the snap points in barter_search", () => {
    const sql = readFileSync(new URL("../../supabase/migrations/0051_barter_matching.sql", import.meta.url), "utf8");
    assert.match(sql, /when radius_mi >= 100 then 100 when radius_mi >= 50 then 50 when radius_mi >= 25 then 25\s+when radius_mi >= 10 then 10 else 5 end/);
    assert.deepEqual([...RADIUS_OPTIONS], [5, 10, 25, 50, 100]);
  });
});
