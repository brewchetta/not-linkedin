// Tests for src/lib/clean-text.ts. Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cleanLine, cleanParagraphs, truncateText } from "./clean-text.ts";

describe("cleanLine", () => {
  it("keeps ordinary text and trims the ends", () => {
    assert.equal(cleanLine("Brightwave Analytics"), "Brightwave Analytics");
    assert.equal(cleanLine("  padded  "), "padded");
  });

  it("collapses runs of spaces (and other whitespace) to one space", () => {
    assert.equal(cleanLine("a    b"), "a b");
    assert.equal(cleanLine(`a${String.fromCharCode(0xa0)}${String.fromCharCode(0xa0)}b`), "a b"); // non-breaking spaces
  });

  it("turns tabs and line breaks into spaces, so words from separate lines don't glue together", () => {
    assert.equal(cleanLine("end\nstart"), "end start");
    assert.equal(cleanLine("a\tb"), "a b");
    assert.equal(cleanLine("a\r\nb"), "a b"); // a Windows line break is ONE space, not two
    assert.equal(cleanLine("a\u000bb"), "a b"); // vertical tab
    assert.equal(cleanLine("a\u000cb"), "a b"); // form feed
    assert.equal(cleanLine("line one\n\n\nline two"), "line one line two");
  });

  it("removes the other control characters entirely", () => {
    assert.equal(cleanLine("a\u0000b"), "ab");
    assert.equal(cleanLine("a\u0007b"), "ab"); // bell
    assert.equal(cleanLine("a\u007fb"), "ab"); // DEL
    assert.equal(cleanLine("a\u001fb"), "ab"); // last control character
    assert.equal(cleanLine("a\u0001b"), "ab"); // first one after NUL
  });

  it("removes the direction-override characters at both ends of both ranges, but not their neighbours", () => {
    for (const code of [0x202a, 0x202e, 0x2066, 0x2069]) {
      assert.equal(cleanLine(`a${String.fromCharCode(code)}b`), "ab", `U+${code.toString(16)} must be removed`);
    }
    // U+2029 and U+206A sit just outside the two ranges. U+2029 (paragraph separator) is whitespace and
    // collapses to a space; U+206A is a different formatting character that this helper leaves alone.
    assert.equal(cleanLine(`a${String.fromCharCode(0x2029)}b`), "a b");
    const neighbour = `a${String.fromCharCode(0x206a)}b`;
    assert.equal(cleanLine(neighbour), neighbour);
  });

  it("returns '' for anything that is not a string, never the text of an object", () => {
    for (const value of [null, undefined, 42, true, {}, [], { toString: () => "x" }, ["a"]]) {
      assert.equal(cleanLine(value), "", `${JSON.stringify(value)} must give ''`);
    }
  });
});

describe("truncateText", () => {
  it("leaves text of exactly `max` characters alone and cuts at max+1, ending with an ellipsis", () => {
    assert.equal(truncateText("abcde", 5), "abcde");
    // 6 characters, max 5: keep 4 and add "…" = 5 characters in total.
    assert.equal(truncateText("abcdef", 5), "abcd…");
  });

  it("never returns more than `max` characters", () => {
    assert.equal(Array.from(truncateText("x".repeat(1000), 120)).length, 120);
  });

  it("counts whole characters: an emoji is one character and is never cut in half", () => {
    assert.equal(truncateText("😀😀😀", 3), "😀😀😀");
    // 4 emoji, max 3: keep 2 and add "…".
    assert.equal(truncateText("😀😀😀😀", 3), "😀😀…");
  });

  it("copes with a max of 1 or 0", () => {
    assert.equal(truncateText("abc", 1), "…");
    assert.equal(truncateText("abc", 0), "…"); // nothing fits; the ellipsis alone is the least bad answer
  });
});

describe("cleanParagraphs", () => {
  it("keeps line breaks and blank lines between paragraphs", () => {
    assert.equal(cleanParagraphs("one\ntwo"), "one\ntwo");
    assert.equal(cleanParagraphs("para one\n\npara two"), "para one\n\npara two");
  });

  it("treats Windows (\\r\\n) and old-Mac (\\r) line breaks as ONE line break each", () => {
    assert.equal(cleanParagraphs("a\r\nb"), "a\nb");
    assert.equal(cleanParagraphs("a\rb"), "a\nb");
    assert.equal(cleanParagraphs("a\r\n\r\nb"), "a\n\nb");
  });

  it("shrinks three or more line breaks to one blank line (exactly two is kept)", () => {
    assert.equal(cleanParagraphs("a\n\nb"), "a\n\nb"); // two line breaks: unchanged
    assert.equal(cleanParagraphs("a\n\n\nb"), "a\n\nb"); // three: shrunk
    assert.equal(cleanParagraphs("a\n\n\n\n\n\nb"), "a\n\nb");
  });

  it("cleans every line like cleanLine: spaces collapsed, tabs to spaces, controls and overrides removed", () => {
    assert.equal(cleanParagraphs("  a    b  \n\tc\u0000d  "), "a b\ncd");
    assert.equal(cleanParagraphs("x\u202ey\nz\u2066w"), "xy\nzw");
  });

  it("trims the ends of the whole text, including leading and trailing blank lines", () => {
    assert.equal(cleanParagraphs("\n\n  hello  \n\n"), "hello");
    assert.equal(cleanParagraphs("   \n  \n "), "");
  });

  it("returns '' for anything that is not a string", () => {
    for (const bad of [null, undefined, 5, {}, ["a"], true]) {
      assert.equal(cleanParagraphs(bad), "", `input ${JSON.stringify(bad)}`);
    }
  });
});
