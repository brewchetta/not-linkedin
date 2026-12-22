// Tests for src/lib/motion-tokens.ts: the motion tools' starting token set and the reader that turns a token set into
// the numbers the motion tool animates with (milliseconds, Bezier control points, pixels, plain numbers).
//
// Every expected number below is read off the token text by hand (250ms is 250, 1.5rem at 16 px per rem is 24,
// 0.25s is 250) and written here as a literal. None of them is computed by the code under test.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseTokenSet, type TokenSet } from "./design-tokens.ts";
import { MOTION_SAMPLE, PX_PER_REM, motionTokenValues } from "./motion-tokens.ts";

// Every set used here goes through the real gate first, exactly as the app does: motionTokenValues promises to work
// on sets that passed parseTokenSet, so testing it on a set the gate would refuse would test an impossible case.
function gate(input: unknown): TokenSet {
  const result = parseTokenSet(input);
  assert.ok(result.ok, `the test set must pass parseTokenSet: ${JSON.stringify(result)}`);
  return result.set;
}

describe("policy numbers", () => {
  // The browser default; a rem distance is converted with it, so a change here moves every rem-based animation.
  it("PX_PER_REM is 16", () => {
    assert.equal(PX_PER_REM, 16);
  });
});

// ---------- The starting set ----------

describe("MOTION_SAMPLE", () => {
  // The sample is what a person sees first and what the exporters write. If it ever failed the token gate, the tool
  // would open on a set it can't save or export.
  it("passes parseTokenSet unchanged", () => {
    const result = parseTokenSet(MOTION_SAMPLE);
    assert.ok(result.ok);
    assert.deepEqual(result.set, MOTION_SAMPLE);
  });

  // Every token in the sample is a kind the motion tool uses, and every one has a value, so all 30 must come out the
  // other side as numbers, sorted into the right map. Spot values are pinned, plus each map's size so nothing is lost.
  it("reads every token into the right map, as numbers", () => {
    const v = motionTokenValues(MOTION_SAMPLE, "base");
    assert.equal(v.durations.size, 13); // 7 durations + 6 delays (delays are durations too)
    assert.equal(v.curves.size, 7);
    assert.equal(v.distances.size, 6);
    assert.equal(v.numbers.size, 4);

    assert.equal(v.durations.get("duration-instant"), 0);
    assert.equal(v.durations.get("duration-md"), 250);
    assert.equal(v.durations.get("duration-2xl"), 1000);
    assert.equal(v.durations.get("delay-xs"), 50);
    assert.equal(v.durations.get("delay-xl"), 800);

    assert.deepEqual(v.curves.get("ease-linear"), [0, 0, 1, 1]);
    assert.deepEqual(v.curves.get("ease-standard"), [0.2, 0, 0, 1]);
    assert.deepEqual(v.curves.get("ease-overshoot"), [0.34, 1.56, 0.64, 1]);
    assert.deepEqual(v.curves.get("ease-anticipate"), [0.36, 0, 0.66, -0.56]);

    assert.deepEqual([...v.distances.values()], [4, 8, 16, 32, 64, 128]);

    assert.equal(v.numbers.get("scale-press"), 0.96);
    assert.equal(v.numbers.get("scale-pop"), 1.1);
  });

  // Common practice (Material 3, Apple) keeps UI motion between 100 and 500 ms, with "instant" for reduced motion.
  // This guards the scale's ORDER, which the picker relies on: each step is longer than the one before.
  it("has a duration scale that grows step by step", () => {
    const v = motionTokenValues(MOTION_SAMPLE, "base");
    const scale = ["duration-instant", "duration-xs", "duration-sm", "duration-md", "duration-lg", "duration-xl", "duration-2xl"].map(
      (name) => v.durations.get(name),
    );
    assert.deepEqual(scale, [0, 100, 150, 250, 400, 600, 1000]);
  });
});

// ---------- Reading any set ----------

// A hand-built set that exercises every rule: units, aliases, mode inheritance, unset tokens and ignored types.
const MIXED = gate({
  version: 1,
  name: "Mixed",
  modes: ["base", "compact"],
  tokens: [
    { name: "speed", type: "duration", values: { base: "0.25s", compact: "100ms" } },
    { name: "speed-alias", type: "duration", values: { base: "{speed}" } },
    { name: "late", type: "duration", values: { compact: "300ms" } }, // no base value: unset in base
    { name: "curve", type: "cubicBezier", values: { base: "cubic-bezier(.5, -0.5, .5, 1.5)" } },
    { name: "curve-alias", type: "cubicBezier", values: { base: "{curve}" } },
    { name: "gap-rem", type: "dimension", values: { base: "1.5rem", compact: "2rem" } },
    { name: "gap-dot-rem", type: "dimension", values: { base: ".5rem" } },
    { name: "gap-neg", type: "dimension", values: { base: "-4px" } },
    { name: "gap-zero", type: "dimension", values: { base: "0" } },
    { name: "gap-zero-px", type: "dimension", values: { base: "0px" } },
    { name: "gap-pct", type: "dimension", values: { base: "50%" } },
    { name: "gap-vw", type: "dimension", values: { base: "10vw" } },
    { name: "gap-em", type: "dimension", values: { base: "2em" } },
    { name: "gap-ch", type: "dimension", values: { base: "3ch" } },
    { name: "fade", type: "number", values: { base: ".25" } },
    { name: "flip", type: "number", values: { base: "-1" } },
    { name: "brand", type: "color", values: { base: "#e2241f" } },
    { name: "body", type: "fontFamily", values: { base: "Rubik" } },
  ],
});

describe("motionTokenValues: durations", () => {
  // Both CSS time units, read with the same helper the token gate uses, so the two can never disagree.
  it("reads ms and s into milliseconds", () => {
    const v = motionTokenValues(MIXED, "base");
    assert.equal(v.durations.get("speed"), 250);
    assert.equal(motionTokenValues(MIXED, "compact").durations.get("speed"), 100);
  });
  // The animation must get the value the alias points at, not the alias text "{speed}".
  it("follows aliases, in the mode asked for", () => {
    assert.equal(motionTokenValues(MIXED, "base").durations.get("speed-alias"), 250);
    assert.equal(motionTokenValues(MIXED, "compact").durations.get("speed-alias"), 100);
  });
  // A token with no value in a mode is left OUT (not 0, not NaN), so the picker never offers a token that has no
  // value there; in the mode that does set it, it is offered.
  it("leaves out a token that is unset in the mode", () => {
    assert.equal(motionTokenValues(MIXED, "base").durations.has("late"), false);
    assert.equal(motionTokenValues(MIXED, "compact").durations.get("late"), 300);
  });
});

describe("motionTokenValues: curves", () => {
  it("reads cubic-bezier text into four numbers, aliases included", () => {
    const v = motionTokenValues(MIXED, "base");
    assert.deepEqual(v.curves.get("curve"), [0.5, -0.5, 0.5, 1.5]);
    assert.deepEqual(v.curves.get("curve-alias"), [0.5, -0.5, 0.5, 1.5]);
  });
});

describe("motionTokenValues: distances", () => {
  it("turns rem into px at 16 px per rem", () => {
    const v = motionTokenValues(MIXED, "base");
    assert.equal(v.distances.get("gap-rem"), 24); // 1.5 * 16
    assert.equal(v.distances.get("gap-dot-rem"), 8); // 0.5 * 16
    assert.equal(motionTokenValues(MIXED, "compact").distances.get("gap-rem"), 32); // 2 * 16
  });
  it("keeps px as px, negative included (a slide in from the left)", () => {
    assert.equal(motionTokenValues(MIXED, "base").distances.get("gap-neg"), -4);
  });
  // CSS allows a bare "0" for a length (and only for zero). It must count as a distance of 0, not be dropped.
  it("reads a bare 0 and 0px as 0", () => {
    const v = motionTokenValues(MIXED, "base");
    assert.equal(v.distances.get("gap-zero"), 0);
    assert.equal(v.distances.get("gap-zero-px"), 0);
  });
  // %, vw, em and ch depend on the element or the screen, so they have no fixed pixel size to animate by. Offering
  // them with a made-up number would animate the wrong distance; leaving them out is the honest answer.
  it("leaves out units with no fixed pixel size", () => {
    const v = motionTokenValues(MIXED, "base");
    for (const name of ["gap-pct", "gap-vw", "gap-em", "gap-ch"]) assert.equal(v.distances.has(name), false, name);
    assert.equal(v.distances.size, 5); // gap-rem, gap-dot-rem, gap-neg, gap-zero, gap-zero-px
  });
});

describe("motionTokenValues: numbers and other types", () => {
  it("reads number tokens", () => {
    const v = motionTokenValues(MIXED, "base");
    assert.equal(v.numbers.get("fade"), 0.25);
    assert.equal(v.numbers.get("flip"), -1);
    assert.equal(v.numbers.size, 2);
  });
  // Colours and fonts are design tokens too, but not motion: they must not leak into any motion map.
  it("ignores token types the motion tool doesn't animate", () => {
    const v = motionTokenValues(MIXED, "base");
    for (const map of [v.durations, v.curves, v.distances, v.numbers]) {
      assert.equal(map.has("brand"), false);
      assert.equal(map.has("body"), false);
    }
  });
  // Asking for a mode the set doesn't have is a bug in the caller, so it throws (from resolveMode) instead of quietly
  // returning empty maps that would look like "this set has no motion tokens".
  it("throws a RangeError for a mode the set doesn't have", () => {
    assert.throws(() => motionTokenValues(MIXED, "dark"), RangeError);
  });
});
