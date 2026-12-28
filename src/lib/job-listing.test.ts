// Tests for src/lib/job-listing.ts (title + description rules of the "Post job" form). Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LISTING_ERRORS, MAX_LISTING_TITLE, listingErrorMessage, parseListing } from "./job-listing.ts";

describe("policy numbers", () => {
  it("titles are at most 120 characters (the database CHECK)", () => {
    assert.equal(MAX_LISTING_TITLE, 120);
    const sql = readFileSync(new URL("../../supabase/migrations/0006_job_listings_and_candidate_matches.sql", import.meta.url), "utf8");
    assert.ok(sql.includes("char_length(title) between 1 and 120"), "the title CHECK in migration 0006 changed");
  });
});

describe("parseListing", () => {
  it("returns the cleaned title and description", () => {
    assert.deepEqual(parseListing("  Welder \n II ", "## Requirements\r\n- Welding  "), {
      ok: true,
      // The title becomes ONE line with single spaces; the description keeps its line breaks.
      value: { title: "Welder II", description: "## Requirements\n- Welding" },
    });
  });

  it("a missing, blank or non-text title is 'empty'", () => {
    for (const t of ["", "   ", "\n\t", null, undefined, 5]) {
      assert.deepEqual(parseListing(t, "text"), { ok: false, error: "empty" }, String(t));
    }
  });

  it("a missing description is 'empty'", () => {
    assert.deepEqual(parseListing("Welder", ""), { ok: false, error: "empty" });
  });

  it("allows a 120-character title and refuses 121 (counted in whole characters)", () => {
    assert.equal(parseListing("a".repeat(120), "x").ok, true);
    assert.deepEqual(parseListing("a".repeat(121), "x"), { ok: false, error: "title_too_long" });
    assert.equal(parseListing("😀".repeat(120), "x").ok, true);
    assert.deepEqual(parseListing("😀".repeat(121), "x"), { ok: false, error: "title_too_long" });
  });

  it("passes the description's own problems through, with the same code", () => {
    assert.deepEqual(parseListing("Welder", "<b>hi</b>"), { ok: false, error: "html" });
    assert.deepEqual(parseListing("Welder", "[x](http://a.co)"), { ok: false, error: "bad_link" });
    assert.deepEqual(parseListing("Welder", "a".repeat(10001)), { ok: false, error: "too_long" });
  });

  it("reports the title first when both are wrong", () => {
    assert.deepEqual(parseListing("a".repeat(121), "<b>"), { ok: false, error: "title_too_long" });
    assert.deepEqual(parseListing("", "<b>"), { ok: false, error: "empty" });
  });
});

describe("listingErrorMessage", () => {
  it("has a message for every description problem, every pay problem and the two listing ones", () => {
    assert.deepEqual(Object.keys(LISTING_ERRORS).sort(), [
      "bad_link",
      "company_only",
      "empty",
      "html",
      "image",
      "misleading_link",
      "pay_invalid",
      "pay_missing",
      "pay_range",
      "pay_too_high",
      "title_too_long",
      "too_long",
      "too_many_links",
    ]);
    assert.match(listingErrorMessage("title_too_long"), /at most 120 characters/);
    assert.equal(listingErrorMessage("company_only"), "Only company accounts can post jobs.");
    assert.match(listingErrorMessage("html"), /HTML/);
    // Pay problems are shown in the same alert as the other posting problems.
    assert.equal(listingErrorMessage("pay_range"), "The top of the pay range can't be lower than the starting amount.");
  });

  it("an unknown code (or one named like an Object.prototype member) gets the generic message", () => {
    for (const code of ["nope", "constructor", "__proto__", ""]) {
      assert.equal(listingErrorMessage(code), "That job posting couldn't be saved.", code);
    }
  });
});
