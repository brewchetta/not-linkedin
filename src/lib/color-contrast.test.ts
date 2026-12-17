// Tests for src/lib/color-contrast.ts: colour parsing, translucent colours, contrast ratios and the verdict words.
//
// Every expected number below was worked out OUTSIDE this code base (a throw-away script written from the WCAG
// formula, plus the widely published anchors: #767676 on white is 4.54:1 and #777777 is 4.48:1), then written here as
// a literal. None of them is computed by the code under test.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { contrastRatio as briefContrastRatio } from "./creative-brief.ts";
import {
  AAA_RATIO,
  FLOOR_RATIO,
  SMALL_TEXT_RATIO,
  compositeOver,
  contrastBetween,
  contrastRatio,
  parseColor,
  relativeLuminance,
  verdict,
  type Rgba,
} from "./color-contrast.ts";
import { assertClose } from "./test-helpers.ts";

const rgba = (r: number, g: number, b: number, a = 1): Rgba => ({ r, g, b, a });
const WHITE = rgba(255, 255, 255);
const BLACK = rgba(0, 0, 0);
const grey = (n: number) => rgba(n, n, n);

describe("policy numbers", () => {
  it("are the project owner's rules, pinned as literals", () => {
    assert.equal(FLOOR_RATIO, 4.05); // nothing below this, not even large text
    assert.equal(SMALL_TEXT_RATIO, 4.5); // small text
    assert.equal(AAA_RATIO, 7); // the bonus level
  });
});

describe("parseColor: hex", () => {
  it("reads #rrggbb", () => {
    assert.deepEqual(parseColor("#e2241f"), rgba(226, 36, 31));
  });
  it("reads #rgb by doubling each digit", () => {
    assert.deepEqual(parseColor("#f80"), rgba(255, 136, 0));
  });
  it("reads #rgba and #rrggbbaa, with alpha as a fraction of 255", () => {
    assert.deepEqual(parseColor("#f808"), { r: 255, g: 136, b: 0, a: 136 / 255 });
    assert.deepEqual(parseColor("#11223380"), { r: 17, g: 34, b: 51, a: 128 / 255 });
    assert.equal(parseColor("#000000ff")?.a, 1);
    assert.equal(parseColor("#00000000")?.a, 0);
  });
  it("ignores case and surrounding spaces", () => {
    assert.deepEqual(parseColor("  #AbCdEf "), rgba(171, 205, 239));
  });
  it("refuses a wrong number of digits, a missing #, or non-hex characters", () => {
    for (const bad of ["#ab", "#abcde", "#abcdeff", "#abcdef012", "abcdef", "#ggg", "#12345g", "#"]) {
      assert.equal(parseColor(bad), null, bad);
    }
  });
});

describe("parseColor: rgb()", () => {
  it("reads the comma form", () => {
    assert.deepEqual(parseColor("rgb(226, 36, 31)"), rgba(226, 36, 31));
    assert.deepEqual(parseColor("rgba(226,36,31,0.32)"), rgba(226, 36, 31, 0.32));
  });
  it("reads the space-and-slash form, with alpha as a number or a percentage", () => {
    assert.deepEqual(parseColor("rgb(226 36 31)"), rgba(226, 36, 31));
    assert.deepEqual(parseColor("rgb(226 36 31 / 0.5)"), rgba(226, 36, 31, 0.5));
    assert.deepEqual(parseColor("rgb(226 36 31 / 25%)"), rgba(226, 36, 31, 0.25));
  });
  it("accepts a number that starts with the point (.5) but not one that ends with it (1.)", () => {
    assert.deepEqual(parseColor("rgba(0, 0, 0, .5)"), rgba(0, 0, 0, 0.5));
    assert.deepEqual(parseColor("rgb(0 0 0 / 12.5%)"), rgba(0, 0, 0, 0.125));
  });
  it("reads percentage channels (100% is 255, 50% is 127.5 rounded up to 128)", () => {
    assert.deepEqual(parseColor("rgb(100% 0% 50%)"), rgba(255, 0, 128));
  });
  it("rounds fractional channels and clamps out-of-range ones, as CSS does", () => {
    assert.deepEqual(parseColor("rgb(10.4, 10.6, 300)"), rgba(10, 11, 255));
    assert.deepEqual(parseColor("rgb(-5, 0, 0)"), rgba(0, 0, 0));
    assert.deepEqual(parseColor("rgb(0% 0% 150%)"), rgba(0, 0, 255));
  });
  it("clamps alpha to 0..1", () => {
    assert.equal(parseColor("rgba(0,0,0,2)")?.a, 1);
    assert.equal(parseColor("rgba(0,0,0,-1)")?.a, 0);
    assert.equal(parseColor("rgba(0,0,0,150%)")?.a, 1);
  });
  it("ignores the case of the function name", () => {
    assert.deepEqual(parseColor("RGB(1, 2, 3)"), rgba(1, 2, 3));
  });
  it("refuses a mix of commas and a slash, and the wrong number of arguments", () => {
    for (const bad of [
      "rgb(1, 2, 3 / 0.5)",
      "rgb(1, 2)",
      "rgb(1, 2, 3, 4, 5)",
      "rgb(1 2)",
      "rgb(1 2 3 4)",
      "rgb(1 2 3 / 0.5 / 0.5)",
      "rgb()",
    ]) {
      assert.equal(parseColor(bad), null, bad);
    }
  });
  it("refuses non-numeric channels or alpha, nesting, and trailing text", () => {
    for (const bad of [
      "rgb(a, 0, 0)",
      "rgb(1e2, 0, 0)",
      "rgb(1, 2, 3, x)",
      "rgb(1 2 3 /)",
      "rgb(1., 2, 3)", // "1." is not a CSS number
      "rgb(1, 2, 3, 50.%)",
      "hsl(1., 50%, 50%)",
      "rgb(var(--x), 0, 0)",
      "rgb(1, 2, 3) !important",
      "rgb(1, 2, 3",
    ]) {
      assert.equal(parseColor(bad), null, bad);
    }
  });
});

describe("parseColor: hsl()", () => {
  // hsl(240 50% 50%): chroma 0.5, so channels 0.25, 0.25, 0.75 of 255 = 63.75, 63.75, 191.25 -> 64, 64, 191.
  it("converts to rgb, in both spellings, with or without the deg unit", () => {
    assert.deepEqual(parseColor("hsl(240, 50%, 50%)"), rgba(64, 64, 191));
    assert.deepEqual(parseColor("hsl(240 50% 50%)"), rgba(64, 64, 191));
    assert.deepEqual(parseColor("hsl(240deg 50% 50%)"), rgba(64, 64, 191));
    assert.deepEqual(parseColor("HSL(240DEG 50% 50%)"), rgba(64, 64, 191));
  });
  it("gets the primaries right", () => {
    assert.deepEqual(parseColor("hsl(0, 100%, 50%)"), rgba(255, 0, 0));
    assert.deepEqual(parseColor("hsl(120, 100%, 50%)"), rgba(0, 255, 0));
    assert.deepEqual(parseColor("hsl(240, 100%, 50%)"), rgba(0, 0, 255));
    assert.deepEqual(parseColor("hsl(0, 0%, 100%)"), rgba(255, 255, 255));
    assert.deepEqual(parseColor("hsl(0, 0%, 0%)"), rgba(0, 0, 0));
  });
  it("wraps the hue around the circle (360 = 0, -120 = 240)", () => {
    assert.deepEqual(parseColor("hsl(360, 100%, 50%)"), rgba(255, 0, 0));
    assert.deepEqual(parseColor("hsl(-120, 100%, 50%)"), rgba(0, 0, 255));
    assert.deepEqual(parseColor("hsl(480, 100%, 50%)"), rgba(0, 255, 0));
  });
  it("clamps saturation and lightness to 0-100%", () => {
    assert.deepEqual(parseColor("hsl(0, 150%, 50%)"), rgba(255, 0, 0));
    assert.deepEqual(parseColor("hsl(0, 100%, 150%)"), rgba(255, 255, 255));
    assert.deepEqual(parseColor("hsl(0, 100%, -10%)"), rgba(0, 0, 0));
  });
  it("reads alpha", () => {
    assert.deepEqual(parseColor("hsla(0, 100%, 50%, 0.5)"), rgba(255, 0, 0, 0.5));
    assert.deepEqual(parseColor("hsl(0 100% 50% / 50%)"), rgba(255, 0, 0, 0.5));
  });
  it("refuses a bare saturation or lightness, other hue units and junk", () => {
    for (const bad of [
      "hsl(0, 100, 50%)",
      "hsl(0, 100%, 50)",
      "hsl(0rad, 100%, 50%)",
      "hsl(0turn 100% 50%)",
      "hsl(x, 100%, 50%)",
      "hsl(0, 100%)",
      "hsl(0, 100%, 50%, y)",
    ]) {
      assert.equal(parseColor(bad), null, bad);
    }
  });
});

describe("parseColor: everything else", () => {
  it("returns null for colours it does not support", () => {
    for (const unsupported of [
      "red",
      "transparent",
      "currentColor",
      "oklch(0.7 0.1 200)",
      "color-mix(in srgb, red, blue)",
      "var(--color-fg)",
      "light-dark(#fff, #000)",
    ]) {
      assert.equal(parseColor(unsupported), null, unsupported);
    }
  });
  it("returns null for empty, blank and over-long input", () => {
    assert.equal(parseColor(""), null);
    assert.equal(parseColor("   "), null);
    assert.equal(parseColor(`rgb(${"1,".repeat(40)} 1)`), null); // longer than 64 characters
    assert.equal(parseColor("#" + "a".repeat(64)), null);
  });
  it("accepts a colour of exactly the length limit but not one over it", () => {
    // Leading zeros are real content (surrounding spaces are trimmed first), so they build an exact length.
    const atLimit = "rgb(" + "0".repeat(53) + ", 0, 0)";
    assert.equal(atLimit.length, 64);
    assert.deepEqual(parseColor(atLimit), rgba(0, 0, 0));
    const overLimit = "rgb(" + "0".repeat(54) + ", 0, 0)";
    assert.equal(overLimit.length, 65);
    assert.equal(parseColor(overLimit), null);
  });
});

describe("compositeOver", () => {
  it("50% black over white is mid grey 128 (127.5 rounded up), and solid", () => {
    assert.deepEqual(compositeOver(rgba(0, 0, 0, 0.5), WHITE), rgba(128, 128, 128));
  });
  it("a solid colour on top hides what is under it", () => {
    assert.deepEqual(compositeOver(rgba(10, 20, 30), rgba(200, 200, 200)), rgba(10, 20, 30));
  });
  it("a fully clear colour on top leaves what is under it", () => {
    assert.deepEqual(compositeOver(rgba(10, 20, 30, 0), rgba(200, 100, 50)), rgba(200, 100, 50));
  });
  it("the highlight on the worker page: rgba(226,36,31,0.32) over #f0ece4 is (236,172,165)", () => {
    // 226*.32 + 240*.68 = 235.52 -> 236;  36*.32 + 236*.68 = 172.0;  31*.32 + 228*.68 = 164.96 -> 165
    assert.deepEqual(compositeOver(rgba(226, 36, 31, 0.32), rgba(0xf0, 0xec, 0xe4)), rgba(236, 172, 165));
  });
  it("two translucent colours: alpha combines to 0.75, channels are weighted by their share", () => {
    // alpha = .5 + .5*.5 = .75;  r = 255*.5/.75 = 170;  b = 255*.5*.5/.75 = 85
    assert.deepEqual(compositeOver(rgba(255, 0, 0, 0.5), rgba(0, 0, 255, 0.5)), rgba(170, 0, 85, 0.75));
  });
  it("two fully clear colours stay clear (no divide by zero)", () => {
    assert.deepEqual(compositeOver(rgba(9, 9, 9, 0), rgba(9, 9, 9, 0)), rgba(0, 0, 0, 0));
  });
});

describe("relativeLuminance", () => {
  it("is 0 for black and 1 for white", () => {
    assert.equal(relativeLuminance(BLACK), 0);
    assert.equal(relativeLuminance(WHITE), 1);
  });
  it("weights green most: pure red is 0.2126, pure green 0.7152, pure blue 0.0722", () => {
    assertClose(relativeLuminance(rgba(255, 0, 0)), 0.2126, "red");
    assertClose(relativeLuminance(rgba(0, 255, 0)), 0.7152, "green");
    assertClose(relativeLuminance(rgba(0, 0, 255)), 0.0722, "blue");
  });
  it("mid grey 128 is 0.21586 (gamma, not 0.5)", () => {
    assertClose(relativeLuminance(grey(128)), 0.21586, "128", 1e-5);
  });
  it("uses the linear branch for very dark channels (value 10: 10/255/12.92)", () => {
    // 10/255 = 0.0392157, which is below the 0.03928 cut-off, so the channel is divided by 12.92 (0.0030352).
    assertClose(relativeLuminance(grey(10)), 0.003035, "10", 1e-6);
  });
  it("refuses a translucent colour: it has no luminance until composited", () => {
    assert.throws(() => relativeLuminance(rgba(0, 0, 0, 0.5)), RangeError);
  });
});

describe("contrastRatio (solid colours)", () => {
  it("is 21 for black on white, in either order, and 1 for identical colours", () => {
    assertClose(contrastRatio(BLACK, WHITE), 21, "bw");
    assertClose(contrastRatio(WHITE, BLACK), 21, "wb");
    assertClose(contrastRatio(rgba(51, 102, 153), rgba(51, 102, 153)), 1, "same");
  });
  it("matches the published anchors for greys on white", () => {
    assertClose(contrastRatio(grey(0x76), WHITE), 4.54222, "#767676", 1e-5);
    assertClose(contrastRatio(grey(0x77), WHITE), 4.47809, "#777777", 1e-5);
  });
  it("straddles the project floor: #7e7e7e is 4.05975 (allowed), #7f7f7f is 4.00411 (not)", () => {
    assertClose(contrastRatio(grey(0x7e), WHITE), 4.05975, "#7e7e7e", 1e-5);
    assertClose(contrastRatio(grey(0x7f), WHITE), 4.00411, "#7f7f7f", 1e-5);
  });
  it("the worker page: ink #111111 on paper #f0ece4 is 16.0268", () => {
    assertClose(contrastRatio(rgba(0x11, 0x11, 0x11), rgba(0xf0, 0xec, 0xe4)), 16.0268, "ink on paper", 1e-4);
  });
  it("the worker red with black text is 4.5059, just over small-text AA", () => {
    assertClose(contrastRatio(BLACK, rgba(0xe2, 0x24, 0x1f)), 4.50589, "black on red", 1e-5);
  });
  it("refuses a translucent colour", () => {
    assert.throws(() => contrastRatio(rgba(0, 0, 0, 0.5), WHITE), RangeError);
    assert.throws(() => contrastRatio(WHITE, rgba(0, 0, 0, 0.5)), RangeError);
  });
  it("agrees with creative-brief.ts (the brand kit's own contrast function) on #rrggbb colours", () => {
    const pairs: [string, string][] = [
      ["#000000", "#ffffff"],
      ["#767676", "#ffffff"],
      ["#e2241f", "#0b0b0b"],
      ["#336699", "#f1ebdd"],
      ["#47698f", "#eef0f3"],
      ["#ff0000", "#00ff00"],
    ];
    for (const [a, b] of pairs) {
      const pa = parseColor(a);
      const pb = parseColor(b);
      assert.ok(pa && pb);
      assertClose(contrastRatio(pa, pb), briefContrastRatio(a, b), `${a} on ${b}`, 1e-12);
    }
  });
});

describe("contrastBetween (CSS text in, ratio out)", () => {
  it("works on any supported spelling", () => {
    assertClose(contrastBetween("#000", "rgb(255 255 255)")!, 21, "mixed spellings");
    assertClose(contrastBetween("hsl(0 0% 0%)", "#ffffff")!, 21, "hsl");
  });
  it("lays a translucent background over the ground: ink on the worker highlight is 9.9009", () => {
    const ratio = contrastBetween("#111111", "rgba(226, 36, 31, 0.32)", "#f0ece4");
    assert.ok(ratio !== null);
    assertClose(ratio, 9.90093, "highlight", 1e-5);
  });
  it("lays translucent text over its background: 50% black on white is 3.9494", () => {
    const ratio = contrastBetween("rgba(0, 0, 0, 0.5)", "#ffffff");
    assert.ok(ratio !== null);
    assertClose(ratio, 3.94944, "half black", 1e-5);
  });
  it("ignores the ground when the background is solid, even a ground it cannot read", () => {
    assertClose(contrastBetween("#000000", "#ffffff", "not a colour")!, 21, "ground ignored");
  });
  it("returns null when a colour can't be read", () => {
    assert.equal(contrastBetween("red", "#ffffff"), null);
    assert.equal(contrastBetween("#000000", "oklch(0.5 0.1 100)"), null);
  });
  it("returns null for a translucent background with no usable ground", () => {
    assert.equal(contrastBetween("#000000", "rgba(255,255,255,0.5)"), null); // no ground at all
    assert.equal(contrastBetween("#000000", "rgba(255,255,255,0.5)", "nope"), null); // unreadable ground
    assert.equal(contrastBetween("#000000", "rgba(255,255,255,0.5)", "rgba(0,0,0,0.5)"), null); // ground itself see-through
  });
});

describe("verdict", () => {
  it("passes small text at exactly 4.5 and fails it just under", () => {
    assert.deepEqual(verdict(4.5, "small"), { level: "aa", passes: true, label: "Passes" });
    const under = verdict(4.4999, "small");
    assert.equal(under.level, "floor");
    assert.equal(under.passes, false);
    assert.equal(under.label, "Fails for small text (large text only)");
  });
  it("passes large text at exactly 4.05 and fails it just under, the project's floor", () => {
    assert.deepEqual(verdict(4.05, "large"), { level: "floor", passes: true, label: "Passes for large text only" });
    assert.deepEqual(verdict(4.0499, "large"), { level: "fail", passes: false, label: "Fails" });
  });
  it("fails small text below the floor too", () => {
    assert.deepEqual(verdict(4.0499, "small"), { level: "fail", passes: false, label: "Fails" });
    assert.deepEqual(verdict(1, "small"), { level: "fail", passes: false, label: "Fails" });
  });
  it("the in-between band (4.05 to under 4.5) depends on the text size", () => {
    assert.equal(verdict(4.3, "large").passes, true);
    assert.equal(verdict(4.3, "small").passes, false);
    assert.equal(verdict(4.3, "large").level, verdict(4.3, "small").level); // same band, different outcome
  });
  it("reports AAA from exactly 7, and plain Passes just under", () => {
    assert.deepEqual(verdict(7, "small"), { level: "aaa", passes: true, label: "Passes (AAA)" });
    assert.deepEqual(verdict(21, "large"), { level: "aaa", passes: true, label: "Passes (AAA)" });
    assert.deepEqual(verdict(6.9999, "small"), { level: "aa", passes: true, label: "Passes" });
  });
  it("uses the exact ratio, not a rounded one (4.4996 displays as 4.50 but is still short of 4.5)", () => {
    assert.equal(verdict(4.4996, "small").passes, false);
  });
  it("works end to end with real colours: #7e7e7e on white clears the floor, #7f7f7f does not", () => {
    assert.equal(verdict(contrastBetween("#7e7e7e", "#ffffff")!, "large").passes, true);
    assert.equal(verdict(contrastBetween("#7f7f7f", "#ffffff")!, "large").passes, false);
    assert.equal(verdict(contrastBetween("#7e7e7e", "#ffffff")!, "small").passes, false);
  });
  it("throws on something that cannot be a ratio (below 1, NaN)", () => {
    assert.throws(() => verdict(0.5, "small"), RangeError);
    assert.throws(() => verdict(Number.NaN, "large"), RangeError);
  });
});
