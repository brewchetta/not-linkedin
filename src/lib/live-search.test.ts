// Tests for src/lib/live-search.ts: how a live search form's fields become an address. Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LIVE_SEARCH_DEBOUNCE_MS, searchUrl } from "./live-search.ts";

describe("LIVE_SEARCH_DEBOUNCE_MS", () => {
  it("pins the policy number: 300 ms after the last keystroke", () => {
    assert.equal(LIVE_SEARCH_DEBOUNCE_MS, 300);
  });
});

describe("searchUrl", () => {
  it("builds the same address a plain GET form would", () => {
    assert.equal(searchUrl("/search", [["q", "ada"], ["type", "company"]]), "/search?q=ada&type=company");
  });

  it("gives the bare path when every field is empty", () => {
    assert.equal(searchUrl("/search", [["q", ""], ["type", ""]]), "/search");
    assert.equal(searchUrl("/search", []), "/search");
  });

  it("leaves out whitespace-only values and trims the rest", () => {
    assert.equal(searchUrl("/search", [["q", "   "], ["type", "  person "]]), "/search?type=person");
  });

  it("keeps repeated names (checkboxes) in order", () => {
    assert.equal(
      searchUrl("/happy-hour/calendar", [["type", "workshop"], ["type", "social"], ["skill", "SQL"]]),
      "/happy-hour/calendar?type=workshop&type=social&skill=SQL",
    );
  });

  it("encodes characters that mean something in an address", () => {
    assert.equal(searchUrl("/search", [["q", "R&D #1"]]), "/search?q=R%26D+%231");
  });

  it("skips non-text values such as files", () => {
    assert.equal(searchUrl("/search", [["q", new Blob(["x"])], ["type", "person"]]), "/search?type=person");
  });
});
