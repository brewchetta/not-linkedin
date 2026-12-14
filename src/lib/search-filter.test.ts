// Tests for src/lib/search-filter.ts: the /search text filter (names, handles, industry ids) and the
// sort constants. Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { INDUSTRY_ORDER_COLUMN, INDUSTRY_ORDER_OPTIONS, MAX_INDUSTRY_MATCHES, buildSearchFilter } from "./search-filter.ts";

const A = "5eed0000-0000-4000-9000-000000000001";
const B = "5eed0000-0000-4000-9000-000000000002";

describe("buildSearchFilter", () => {
  it("pins the cap", () => {
    assert.equal(MAX_INDUSTRY_MATCHES, 150);
  });

  it("with no industry matches, matches only name and handle (and has no empty id.in)", () => {
    assert.equal(buildSearchFilter("shoes", []), "display_name.ilike.%shoes%,handle.ilike.%shoes%");
  });

  it("adds the industry-matched ids, in order, comma separated", () => {
    assert.equal(
      buildSearchFilter("shoes", [A, B]),
      `display_name.ilike.%shoes%,handle.ilike.%shoes%,id.in.(${A},${B})`,
    );
  });

  it("drops anything that is not a plain uuid, so filter syntax cannot get in", () => {
    const bad = ["1),id.neq.0,(2", "", "not-a-uuid", `${A}x`, ` ${A}`];
    for (const value of bad) {
      assert.equal(
        buildSearchFilter("x", [value, B]),
        `display_name.ilike.%x%,handle.ilike.%x%,id.in.(${B})`,
        `value ${JSON.stringify(value)} must be dropped`,
      );
    }
    // If every id is bad the condition disappears entirely.
    assert.equal(buildSearchFilter("x", ["a,b"]), "display_name.ilike.%x%,handle.ilike.%x%");
  });

  it("de-duplicates repeated ids (a person can match by several jobs) before applying the cap", () => {
    assert.equal(buildSearchFilter("x", [A, B, A, B, A]), `display_name.ilike.%x%,handle.ilike.%x%,id.in.(${A},${B})`);
  });

  it("accepts upper-case uuids", () => {
    assert.ok(buildSearchFilter("x", [A.toUpperCase()]).includes(`id.in.(${A.toUpperCase()})`));
  });

  it("keeps exactly MAX_INDUSTRY_MATCHES ids: all of 150, the first 150 of 151", () => {
    const make = (n: number) => `5eed0000-0000-4000-9000-${String(n).padStart(12, "0")}`;
    const at = Array.from({ length: 150 }, (_, i) => make(i));
    const over = Array.from({ length: 151 }, (_, i) => make(i));
    const inList = (f: string) => f.slice(f.indexOf("id.in.(") + 7, -1).split(",");
    assert.equal(inList(buildSearchFilter("x", at)).length, 150);
    const cut = inList(buildSearchFilter("x", over));
    assert.equal(cut.length, 150);
    assert.equal(cut[149], make(149), "the 151st id (index 150) is the one dropped");
  });
});

describe("industry sort", () => {
  it("sorts the embedded companies.industry A to Z with blanks last", () => {
    assert.equal(INDUSTRY_ORDER_COLUMN, "companies(industry)");
    assert.deepEqual(INDUSTRY_ORDER_OPTIONS, { ascending: true, nullsFirst: false });
  });
});
