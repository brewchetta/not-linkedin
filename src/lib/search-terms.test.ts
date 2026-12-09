// Tests for src/lib/search-terms.ts: the one rule that cleans free text before it goes into a
// database search (used by the search page and the chatbot's tools). Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MAX_SEARCH_TERM_LENGTH, safeSearchTerm } from "./search-terms.ts";

describe("safeSearchTerm", () => {
  it("pins the length limit", () => {
    assert.equal(MAX_SEARCH_TERM_LENGTH, 80);
  });

  it("leaves ordinary text alone", () => {
    assert.equal(safeSearchTerm("Acme Corp"), "Acme Corp");
    assert.equal(safeSearchTerm("node.js & c++"), "node.js & c++");
  });

  it("turns each filter-syntax character into a space (then tidies), one case per character", () => {
    const cases: [string, string][] = [
      ["a%b", "a b"],
      ["a_b", "a b"],
      ["a,b", "a b"],
      ["a(b", "a b"],
      ["a)b", "a b"],
      ["a*b", "a b"],
      ["a\\b", "a b"],
      ['a"b', "a b"],
    ];
    for (const [input, expected] of cases) assert.equal(safeSearchTerm(input), expected, JSON.stringify(input));
  });

  it("a would-be extra filter loses its comma and parentheses", () => {
    assert.equal(safeSearchTerm("x,id.neq.0)"), "x id.neq.0");
  });

  it("folds runs of spaces, tabs and newlines into one space and trims the ends", () => {
    assert.equal(safeSearchTerm("  a \t\n  b  "), "a b");
  });

  it("symbols only, or blank, gives an empty string", () => {
    assert.equal(safeSearchTerm("%,_()*\\\""), "");
    assert.equal(safeSearchTerm(""), "");
  });

  it("cuts at 80 characters (80 kept, 81 loses one) and leaves no trailing space after the cut", () => {
    assert.equal(safeSearchTerm("a".repeat(80)), "a".repeat(80));
    assert.equal(safeSearchTerm("a".repeat(81)), "a".repeat(80));
    // 79 letters + a space + more letters: the cut at 80 lands right after the space, which is trimmed.
    assert.equal(safeSearchTerm("a".repeat(79) + " bcd"), "a".repeat(79));
  });
});
