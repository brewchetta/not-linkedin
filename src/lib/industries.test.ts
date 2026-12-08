// Tests for src/lib/industries.ts: the suggestion list and the maximum industry length.
// Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { INDUSTRIES, MAX_INDUSTRY_LENGTH } from "./industries.ts";

describe("INDUSTRIES", () => {
  it("is a non-empty list of clean, non-blank strings", () => {
    assert.ok(INDUSTRIES.length > 0);
    for (const industry of INDUSTRIES) {
      assert.equal(typeof industry, "string");
      assert.notEqual(industry, "");
      assert.equal(industry, industry.trim(), `${JSON.stringify(industry)} has stray spaces`);
    }
  });

  it("has no two suggestions that collapse to the same cache key", () => {
    // unsplash.ts caches photos under `industry.trim().toLowerCase()`, so "Retail" and "retail"
    // would share a photo. Listing both would be a pointless duplicate in the autocomplete.
    const keys = INDUSTRIES.map((i) => i.trim().toLowerCase());
    assert.equal(new Set(keys).size, keys.length);
  });

  it("fits within MAX_INDUSTRY_LENGTH, so picking a suggestion can never be refused", () => {
    for (const industry of INDUSTRIES) assert.ok(industry.length <= MAX_INDUSTRY_LENGTH, `${industry} is too long`);
  });
});

describe("MAX_INDUSTRY_LENGTH", () => {
  it("is 80 characters", () => {
    assert.equal(MAX_INDUSTRY_LENGTH, 80);
  });

  it("matches every industry CHECK constraint in migration 0014", () => {
    const sql = readFileSync(new URL("../../supabase/migrations/0014_api_budgets.sql", import.meta.url), "utf8");
    // companies.industry, people.industry and industry_images.industry_key each have one.
    const limits = [...sql.matchAll(/char_length\((industry|industry_key)\)\s*<=\s*(\d+)/g)].map((m) => [m[1], Number(m[2])]);
    assert.deepEqual(limits, [["industry", 80], ["industry", 80], ["industry_key", 80]]);
    for (const [column, limit] of limits) {
      assert.equal(limit, MAX_INDUSTRY_LENGTH, `${column} limit in the database must equal MAX_INDUSTRY_LENGTH`);
    }
  });
});
