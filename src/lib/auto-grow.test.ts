// Tests for src/lib/auto-grow.ts: the growing message box's height arithmetic.
// Expected numbers are worked out by hand: 24px lines, 8px + 8px padding (16), 2px + 2px border (4).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { growHeight, lineHeightPx } from "./auto-grow.ts";

const box = { lineHeight: 24, padding: 16, border: 4, maxLines: 5 };

describe("growHeight", () => {
  it("an empty box is one line tall (24 + 16 + 4 = 44)", () => {
    assert.deepEqual(growHeight({ ...box, contentHeight: 0 }), { height: 44, scrolls: false });
  });
  it("one line of text is one line tall", () => {
    assert.deepEqual(growHeight({ ...box, contentHeight: 24 }), { height: 44, scrolls: false });
  });
  it("grows with the text: three lines = 72 + 20 = 92", () => {
    assert.deepEqual(growHeight({ ...box, contentHeight: 72 }), { height: 92, scrolls: false });
  });
  it("exactly five lines fits without scrolling (120 + 20 = 140)", () => {
    assert.deepEqual(growHeight({ ...box, contentHeight: 120 }), { height: 140, scrolls: false });
  });
  it("half a pixel over the cap is a rounding error, not a sixth line", () => {
    assert.deepEqual(growHeight({ ...box, contentHeight: 120.5 }), { height: 140, scrolls: false });
  });
  it("past five lines it stops growing and scrolls", () => {
    assert.deepEqual(growHeight({ ...box, contentHeight: 121 }), { height: 140, scrolls: true });
    assert.deepEqual(growHeight({ ...box, contentHeight: 480 }), { height: 140, scrolls: true });
  });
  it("a cap below one line is treated as one line", () => {
    assert.deepEqual(growHeight({ ...box, maxLines: 0, contentHeight: 72 }), { height: 44, scrolls: true });
  });
});

describe("lineHeightPx", () => {
  it("reads a px line-height", () => {
    assert.equal(lineHeightPx("24.8px", "16px"), 24.8);
  });
  it('treats "normal" as 1.2 times the font size', () => {
    assert.equal(lineHeightPx("normal", "20px"), 24);
  });
  it("falls back to a 16px font when the font size is unreadable too", () => {
    assert.equal(lineHeightPx("normal", ""), 19.2);
    assert.equal(lineHeightPx("0px", "0px"), 19.2);
  });
});
