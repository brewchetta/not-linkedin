import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CHAR_GAP_UNITS, NARROW_UNITS, WIDE_UNITS, canEncode, code39 } from "./code39.ts";

// Draws bars as a string of modules: "1" = black, "0" = white, one character per drawing unit.
// Because a narrow stripe is 1 unit and a wide one is 3, this is exactly the notation barcode
// libraries use, so the result can be compared with an independent implementation.
function modules(text: string): string {
  const result = code39(text);
  assert.ok(result, `"${text}" should be encodable`);
  const cells = new Array<string>(result.width).fill("0");
  for (const [x, w] of result.bars) for (let i = 0; i < w; i++) cells[x + i] = "1";
  return cells.join("");
}

describe("code39: pinned numbers", () => {
  it("uses the standard 1:3 stripe ratio and a 1 unit gap between characters", () => {
    assert.equal(NARROW_UNITS, 1);
    assert.equal(WIDE_UNITS, 3);
    assert.equal(CHAR_GAP_UNITS, 1);
  });
});

describe("code39: the picture matches an independent library", () => {
  it("draws CHECK OUT exactly like the reference", () => {
    // Reference value: the module string the Python `python-barcode` library (Code39, no checksum)
    // produces for "CHECK OUT". Copied in as a literal, NOT built with the code under test.
    const reference =
      "1000101110111010111011101000101011101010001110101110101110001010111011101000101011101010100011101000111010111010111010111010001011100010101011101010111011100010100010111011101";
    assert.equal(modules("CHECK OUT"), reference);
  });

  it("draws every other character like the reference too", () => {
    // Each of these is `*`, the character, `*` from the same library, joined with 1-unit gaps.
    // `*` = 100010111011101. The characters are the library's patterns for 0, Z, -, ., space, $, /, +, %.
    const star = "100010111011101";
    const cases: Record<string, string> = {
      "0": "101000111011101",
      Z: "100011101110101",
      "-": "100010101110111",
      ".": "111000101011101",
      " ": "100011101011101",
      $: "100010001000101",
      "/": "100010001010001",
      "+": "100010100010001",
      "%": "101000100010001",
    };
    for (const [ch, pattern] of Object.entries(cases)) {
      assert.equal(modules(ch), `${star}0${pattern}0${star}`, `character "${ch}"`);
    }
  });
});

describe("code39: geometry", () => {
  it("lays out the start character * as five bars (hand-worked)", () => {
    // * is n w n n w n w n n: bar(1) gap(3) bar(1) gap(1) bar(3) gap(1) bar(3) gap(1) bar(1).
    // x: 0, then 0+1+3 = 4, then 4+1+1 = 6, then 6+3+1 = 10, then 10+3+1 = 14; total 15 units.
    const result = code39("A");
    assert.ok(result);
    assert.deepEqual(result.bars.slice(0, 5), [[0, 1], [4, 1], [6, 3], [10, 3], [14, 1]]);
  });

  it("puts one gap unit between characters, and no gap after the last bar", () => {
    // Three 15 unit characters (* A *) and two 1 unit gaps: 15 + 1 + 15 + 1 + 15 = 47.
    const one = code39("A");
    assert.ok(one);
    assert.equal(one.width, 47);
    // CHECK OUT is 9 characters plus the two stars: 11 * 15 + 10 gaps = 175.
    const checkOut = code39("CHECK OUT");
    assert.ok(checkOut);
    assert.equal(checkOut.width, 175);
    // The picture ends with the last bar (the stop character ends with a bar).
    const last = checkOut.bars[checkOut.bars.length - 1];
    assert.equal(last[0] + last[1], 175);
    // The next character starts 16 units after the first (15 wide + 1 gap): its first bar.
    assert.equal(one.bars[5][0], 16, "A starts at x = 16");
  });
});

describe("code39: what can be encoded", () => {
  it("accepts digits, capitals and the allowed symbols", () => {
    assert.equal(canEncode("CHECK OUT"), true);
    assert.equal(canEncode("0123456789"), true);
    assert.equal(canEncode("-. $/+%"), true);
  });
  it("refuses lower case, the reserved star, other symbols and empty text", () => {
    assert.equal(canEncode("check out"), false, "lower case is not in Code 39");
    assert.equal(canEncode("A*B"), false, "* is the reserved start/stop character");
    assert.equal(canEncode("A,B"), false, "a comma is not in Code 39");
    assert.equal(canEncode(""), false, "nothing to draw");
    assert.equal(code39("nope"), null);
  });
});
