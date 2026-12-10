// Tests for src/lib/pagination.ts: the page-number rules behind the search page. Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PAGE_SIZE, clampPage, pageRange, parsePage, searchHref, totalPages } from "./pagination.ts";

describe("PAGE_SIZE", () => {
  it("pins the policy number: 10 results per page", () => {
    assert.equal(PAGE_SIZE, 10);
  });
});

describe("parsePage", () => {
  it("reads ordinary page numbers", () => {
    assert.equal(parsePage("1"), 1);
    assert.equal(parsePage("2"), 2);
    assert.equal(parsePage("37"), 37);
  });

  it("falls back to page 1 for anything that is not one run of digits, one case each", () => {
    const cases: [string | string[] | undefined, string][] = [
      [undefined, "missing"],
      ["", "empty"],
      ["abc", "letters"],
      ["-3", "negative"],
      ["2.5", "decimal"],
      ["1e3", "exponent"],
      [" 2", "leading space"],
      ["2 ", "trailing space"],
      ["+2", "plus sign"],
      ["0", "zero"],
      ["000", "all zeros"],
      [["2", "3"], "repeated parameter (an array)"],
    ];
    for (const [input, name] of cases) assert.equal(parsePage(input), 1, name);
  });

  it("accepts 6 digits and refuses 7 (both sides of the limit)", () => {
    assert.equal(parsePage("999999"), 999999);
    assert.equal(parsePage("1000000"), 1);
  });

  it("is not fooled by an absurdly long number", () => {
    assert.equal(parsePage("9".repeat(30)), 1);
  });

  it("accepts leading zeros as the same page", () => {
    assert.equal(parsePage("007"), 7);
  });
});

describe("totalPages", () => {
  it("is at least 1 even with no results", () => {
    assert.equal(totalPages(0), 1);
  });

  it("both sides of a page boundary: 10 results fit one page, 11 need two", () => {
    assert.equal(totalPages(9), 1);
    assert.equal(totalPages(10), 1);
    assert.equal(totalPages(11), 2);
    assert.equal(totalPages(20), 2);
    assert.equal(totalPages(21), 3);
  });

  it("honours a custom page size", () => {
    assert.equal(totalPages(25, 5), 5);
    assert.equal(totalPages(26, 5), 6);
  });
});

describe("clampPage", () => {
  it("leaves a page inside the range alone", () => {
    assert.equal(clampPage(1, 3), 1);
    assert.equal(clampPage(3, 3), 3);
  });

  it("pulls a page past the end back to the last page", () => {
    assert.equal(clampPage(4, 3), 3);
    assert.equal(clampPage(500, 3), 3);
  });

  it("pulls a page below 1 up to 1", () => {
    assert.equal(clampPage(0, 3), 1);
    assert.equal(clampPage(-2, 3), 1);
  });
});

describe("pageRange", () => {
  // Hand-computed: from = (page - 1) * 10, to = from + 9 (Supabase's range end is inclusive).
  it("page 1 is rows 0-9", () => {
    assert.deepEqual(pageRange(1), { from: 0, to: 9 });
  });

  it("page 2 is rows 10-19 (no overlap, no gap)", () => {
    assert.deepEqual(pageRange(2), { from: 10, to: 19 });
  });

  it("page 7 is rows 60-69", () => {
    assert.deepEqual(pageRange(7), { from: 60, to: 69 });
  });

  it("honours a custom page size: page 3 of size 5 is rows 10-14", () => {
    assert.deepEqual(pageRange(3, 5), { from: 10, to: 14 });
  });

  it("each page holds exactly PAGE_SIZE rows", () => {
    for (const page of [1, 2, 9]) {
      const { from, to } = pageRange(page);
      assert.equal(to - from + 1, 10, `page ${page}`);
    }
  });
});

describe("searchHref", () => {
  it("is plain /search with nothing set", () => {
    assert.equal(searchHref({}), "/search");
  });

  it("leaves page 1 out of the address (and refuses nonsense pages)", () => {
    assert.equal(searchHref({ q: "acme", page: 1 }), "/search?q=acme");
    assert.equal(searchHref({ q: "acme", page: 0 }), "/search?q=acme");
  });

  it("includes the page from 2 up", () => {
    assert.equal(searchHref({ q: "acme", page: 2 }), "/search?q=acme&page=2");
  });

  it("keeps the type filter and leaves out empty values", () => {
    assert.equal(searchHref({ q: "", type: "company", page: 3 }), "/search?type=company&page=3");
    assert.equal(searchHref({ q: "x", type: "" }), "/search?q=x");
  });

  it("escapes the visitor's text so it can't add parameters", () => {
    // `&` becomes %26 and a space becomes `+`, so this stays ONE q value.
    assert.equal(searchHref({ q: "a&page=9 b" }), "/search?q=a%26page%3D9+b");
  });
});
