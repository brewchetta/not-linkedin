// Tests for src/lib/motion-safety.ts: the accessibility warnings shown next to an animation in the motion tools.
//
// What is protected here, and why it matters:
//   - FLASHING (WCAG 2.3.1) is the one check that guards against physical harm (seizures), so both of its conditions
//     are tested on both sides: more than 3 flashes in total AND more than 3 per second.
//   - LARGE MOVEMENT (WCAG 2.3.3, vestibular disorders): each kind of movement has its own threshold, tested one step
//     below and exactly at it.
//   - THE WHOLE-ANIMATION CHECKS (autoplay longer than 5 s, a reduced-motion choice that keeps movement, slow
//     feedback) and the fixed ORDER the flags come out in (the page lists them as given).
//
// Every track below is written out BY HAND as a resolved track (no resolveSpec), with the linear curve, so each
// expected count is plain arithmetic shown in a comment. The two colour luminances near the 10% threshold (#595959 is
// 0.09990, #5a5a5a is 0.10224) were computed by a throw-away Python script from the WCAG formula, not by this code.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Easing } from "./easing.ts";
import { blankSpec, propertyById, type MotionSpec, type PropertyInfo, type ResolvedSpec, type ResolvedTrack, type ResolvedValue } from "./motion-spec.ts";
import {
  AUTOPLAY_LIMIT_MS,
  FLASH_CHANGE,
  FLASH_LUMINANCE_CHANGE,
  LARGE_DISTANCE_PX,
  LARGE_ROTATE_DEG,
  LARGE_SCALE_RATIO,
  LARGE_SKEW_DEG,
  MAX_FLASHES_PER_SECOND,
  SAFETY_MESSAGES,
  SLOW_FEEDBACK_MS,
  changesPerPlay,
  flashes,
  isLargeMovement,
  safetyFlags,
  safetyMessage,
} from "./motion-safety.ts";

// ---------- Fixtures ----------

const LINEAR: Easing = { kind: "bezier", points: [0, 0, 1, 1] };

function prop(id: string): PropertyInfo {
  const info = propertyById(id);
  if (info === undefined) throw new Error(`no property ${id}`);
  return info;
}

// A resolved track with its values spread evenly from offset 0 to 1. Defaults: one 1000 ms play, normal, fill both.
function track(id: string, values: ResolvedValue[], over: Partial<Omit<ResolvedTrack, "property" | "keyframes">> = {}): ResolvedTrack {
  return {
    property: prop(id),
    keyframes: values.map((value, i) => ({ offset: i / (values.length - 1), value, easing: LINEAR })),
    durationMs: 1000,
    delayMs: 0,
    iterations: 1,
    direction: "normal",
    fill: "both",
    ...over,
  };
}
const grey = (n: number) => ({ r: n, g: n, b: n });
const BLACK = grey(0);
const WHITE = grey(255);

// A resolved spec around some tracks, with a trigger.
const resolved = (tracks: ResolvedTrack[], trigger: ResolvedSpec["trigger"] = "load"): ResolvedSpec => ({
  name: "Check me",
  trigger,
  origin: { x: 50, y: 50 },
  tracks,
});
// The spec as written only matters for its reduced-motion choice.
const written = (reduced: MotionSpec["reduced"] = "fade"): MotionSpec => ({ ...blankSpec("Check me"), reduced });

// ---------- Policy numbers ----------

describe("thresholds", () => {
  it("are pinned as literals (WCAG's numbers and the project's choices)", () => {
    assert.equal(MAX_FLASHES_PER_SECOND, 3); // WCAG 2.3.1
    assert.equal(FLASH_CHANGE, 0.1);
    assert.equal(FLASH_LUMINANCE_CHANGE, 0.1); // WCAG's 10%
    assert.equal(LARGE_DISTANCE_PX, 250);
    assert.equal(LARGE_SCALE_RATIO, 2);
    assert.equal(LARGE_ROTATE_DEG, 180);
    assert.equal(LARGE_SKEW_DEG, 30);
    assert.equal(AUTOPLAY_LIMIT_MS, 5000); // WCAG 2.2.2
    assert.equal(SLOW_FEEDBACK_MS, 500);
  });
});

describe("safetyMessage", () => {
  it("has one fixed sentence per code, with the numbers in it", () => {
    assert.deepEqual(Object.keys(SAFETY_MESSAGES).sort(), ["autoplay-long", "flashing", "large-movement", "reduced-keeps-movement", "slow-feedback"]);
    assert.match(safetyMessage("flashing") as string, /more than 3 times a second/);
    assert.match(safetyMessage("autoplay-long") as string, /more than 5 seconds/);
    assert.match(safetyMessage("slow-feedback") as string, /more than 500 ms/);
    assert.equal(typeof safetyMessage("large-movement"), "string");
    assert.equal(typeof safetyMessage("reduced-keeps-movement"), "string");
  });

  it("looks codes up with Object.hasOwn (prototype names and unknown codes find nothing)", () => {
    assert.equal(safetyMessage("constructor"), undefined);
    assert.equal(safetyMessage("toString"), undefined);
    assert.equal(safetyMessage("strobe"), undefined);
  });
});

// ---------- Flashing ----------

describe("changesPerPlay", () => {
  it("counts one-way swings, merging moves in the same direction", () => {
    assert.equal(changesPerPlay(track("opacity", [0, 1])), 1);
    assert.equal(changesPerPlay(track("opacity", [0, 0.5, 1])), 1); // one swing up, not two
    assert.equal(changesPerPlay(track("opacity", [0, 1, 0])), 2);
    assert.equal(changesPerPlay(track("opacity", [1, 0.6, 0.2, 0.9])), 2); // down 0.8 (merged), up 0.7
  });

  it("counts a swing of 0.1 or more, not one of 0.09", () => {
    assert.equal(changesPerPlay(track("opacity", [0, 0.1])), 1);
    assert.equal(changesPerPlay(track("opacity", [0, 0.09])), 0);
    assert.equal(changesPerPlay(track("brightness", [1, 1.05, 1, 1.05, 1])), 0); // a shimmer too small to count
  });

  it("adds the jump back to the start for a loop that does not alternate", () => {
    assert.equal(changesPerPlay(track("opacity", [0, 1], { iterations: 2 })), 2); // up, then the jump back down
    assert.equal(changesPerPlay(track("opacity", [0, 1], { iterations: 2, direction: "reverse" })), 2);
    assert.equal(changesPerPlay(track("opacity", [0, 1], { iterations: Infinity })), 2);
  });

  it("adds no jump for a single play, or for alternating loops (they swing back smoothly)", () => {
    assert.equal(changesPerPlay(track("opacity", [0, 1], { iterations: 1 })), 1);
    assert.equal(changesPerPlay(track("opacity", [0, 1], { iterations: 2, direction: "alternate" })), 1);
    assert.equal(changesPerPlay(track("opacity", [0, 1], { iterations: Infinity, direction: "alternate-reverse" })), 1);
  });

  it("merges the jump back with a small last move in the same direction", () => {
    // 0 -> 0.5 -> 1 -> 0.95, looping: up 1, then down 0.05 + the jump 0.95 = one swing down of 1.
    assert.equal(changesPerPlay(track("opacity", [0, 0.5, 1, 0.95], { iterations: 3 })), 2);
    // The same, alternating: no jump, and the last 0.05 is too small to count.
    assert.equal(changesPerPlay(track("opacity", [0, 0.5, 1, 0.95], { iterations: 3, direction: "alternate" })), 1);
  });

  it("measures colours by relative luminance, with WCAG's 10% threshold", () => {
    // Black is 0; #595959 is 0.09990 (under 0.1); #5a5a5a is 0.10224 (over).
    assert.equal(changesPerPlay(track("color", [BLACK, grey(0x59)])), 0);
    assert.equal(changesPerPlay(track("color", [BLACK, grey(0x5a)])), 1);
    assert.equal(changesPerPlay(track("backgroundColor", [WHITE, BLACK, WHITE])), 2);
  });

  // Regression test (a hold used to end a swing; fixed Dec 22 2026): a keyframe that HOLDS a value (two equal keyframes in a row) splits one swing into two. The source's own
  // comment says only "a move in a new direction (or the end)" closes a run, but the code used to close
  // it on `delta === 0` too. A hold is not an opposing change (WCAG counts PAIRS of opposing changes), so these are
  // one swing each. Getting this wrong both over-counts (0 -> 0.5 -> 0.5 -> 1 counted as 2 swings) and, worse for a
  // seizure check, under-counts a stepped flash (0 -> 0.06 -> 0.06 -> 0.12 counted as 0 swings).
  it("treats a held value as part of the swing, not the end of it (no over-count)", () => {
    assert.equal(changesPerPlay(track("opacity", [0, 0.5, 0.5, 1])), 1); // (it used to return the wrong count)
  });
  it("treats a held value as part of the swing, not the end of it (no under-count)", () => {
    assert.equal(changesPerPlay(track("opacity", [0, 0.06, 0.06, 0.12])), 1); // (it used to return the wrong count)
  });
});

describe("flashes", () => {
  it("never for properties that cannot flash (movement, blur, clips), however wild", () => {
    for (const id of ["x", "scale", "rotate", "blur", "clipLeft", "radius"]) {
      assert.equal(flashes(track(id, [0, 5, 0, 5, 0, 5, 0, 5, 0], { durationMs: 100, iterations: Infinity })), false, id);
    }
  });

  it("never for a zero duration (an instant jump is one change, not a flicker)", () => {
    assert.equal(flashes(track("opacity", [0, 1, 0, 1, 0, 1, 0, 1, 0], { durationMs: 0, iterations: Infinity })), false);
  });

  it("needs MORE than 3 flashes per second: alternating forever, 166 ms per play flashes, 167 ms does not", () => {
    // Alternating 0 <-> 1: 1 change per play = half a flash. Per second: 0.5 / (d / 1000).
    //   d = 166: 0.5 / 0.166 = 3.012 > 3      d = 167: 0.5 / 0.167 = 2.994
    assert.equal(flashes(track("opacity", [0, 1], { durationMs: 166, iterations: Infinity, direction: "alternate" })), true);
    assert.equal(flashes(track("opacity", [0, 1], { durationMs: 167, iterations: Infinity, direction: "alternate" })), false);
  });

  it("needs MORE than 3 flashes per second: exactly 3 per second is allowed", () => {
    // 0,1,0,1,0,1,0 = 6 changes = 3 flashes per play; looping twice gives 6 flashes in total.
    //   d = 1000: 3 per second (not more)      d = 999: 3.003 per second
    const strobe = [0, 1, 0, 1, 0, 1, 0];
    assert.equal(flashes(track("opacity", strobe, { durationMs: 1000, iterations: 2 })), false);
    assert.equal(flashes(track("opacity", strobe, { durationMs: 999, iterations: 2 })), true);
  });

  it("needs MORE than 3 flashes in total: 3 fast flashes once are allowed, 4 are not", () => {
    // Looping 0 -> 1 with the jump back: 2 changes = 1 flash per play, 250 ms each = 4 per second.
    assert.equal(flashes(track("opacity", [0, 1], { durationMs: 250, iterations: 3 })), false); // 3 in total
    assert.equal(flashes(track("opacity", [0, 1], { durationMs: 250, iterations: 4 })), true); // 4 in total
    assert.equal(flashes(track("opacity", [0, 1], { durationMs: 250, iterations: Infinity })), true);
    // One play of 3 flashes (6 changes) in half a second: 6 per second, but only 3 in total.
    assert.equal(flashes(track("opacity", [0, 1, 0, 1, 0, 1, 0], { durationMs: 500 })), false);
    // One play of 4 flashes (8 changes) in a second: 4 in total and 4 per second.
    assert.equal(flashes(track("opacity", [0, 1, 0, 1, 0, 1, 0, 1, 0], { durationMs: 1000 })), true);
  });

  it("checks brightness and both colour properties too, by the size of the change", () => {
    const fast = { durationMs: 100, iterations: Infinity, direction: "alternate" as const };
    assert.equal(flashes(track("brightness", [1, 2], fast)), true);
    assert.equal(flashes(track("brightness", [1, 1.09], fast)), false); // too small to count
    assert.equal(flashes(track("backgroundColor", [BLACK, WHITE], fast)), true);
    assert.equal(flashes(track("color", [BLACK, grey(0x59)], fast)), false); // luminance change under 10%
  });

  // BUG (see changesPerPlay above): a strobe drawn in small held steps is missed. Up 0.12 and down 0.12 per play is 2
  // changes = 1 flash per 100 ms play = 10 flashes a second, forever; the source counts 0 changes and says "safe".
  it("catches a strobe drawn in small held steps", () => {
    const stepped = [0, 0.06, 0.06, 0.12, 0.12, 0.06, 0.06, 0];
    assert.equal(flashes(track("opacity", stepped, { durationMs: 100, iterations: Infinity })), true); // (it used to return the wrong count)
  });
});

// ---------- Large movement ----------

describe("isLargeMovement", () => {
  const large = (id: string, values: number[], over: Partial<ResolvedTrack> = {}) => isLargeMovement(track(id, values, over));

  it("slides: 250 px or more, measured from the lowest to the highest value", () => {
    assert.equal(large("x", [0, 249]), false);
    assert.equal(large("x", [0, 250]), true);
    assert.equal(large("x", [-125, 125]), true); // 250 in all
    assert.equal(large("y", [0, -250]), true);
    assert.equal(large("y", [0, 200, 100]), false); // span 200
  });

  it("rotation: 180 degrees or more, or any turn that loops forever", () => {
    assert.equal(large("rotate", [0, 179]), false);
    assert.equal(large("rotate", [0, 180]), true);
    assert.equal(large("rotate", [0, 10], { iterations: Infinity }), true); // an endless spin
    assert.equal(large("rotate", [0, 10], { iterations: 20 }), false); // a wiggle that stops
    assert.equal(large("rotate", [5, 5], { iterations: Infinity }), false); // no turn at all
  });

  it("skew: 30 degrees or more", () => {
    assert.equal(large("skewX", [0, 29]), false);
    assert.equal(large("skewX", [0, 30]), true);
    assert.equal(large("skewY", [-15, 15]), true);
  });

  it("scale: growing or shrinking to twice the smallest size or more", () => {
    assert.equal(large("scale", [1, 1.99]), false);
    assert.equal(large("scale", [1, 2]), true);
    assert.equal(large("scale", [0.5, 1]), true);
    assert.equal(large("scale", [0.6, 1]), false); // 1.67 times
    assert.equal(large("scaleY", [1, 0.9, 2.5]), true); // 2.5 / 0.9 = 2.78
  });

  it("scale: growing from nothing is always large; staying at nothing is not", () => {
    assert.equal(large("scale", [0, 0.1]), true);
    assert.equal(large("scaleX", [0, 1]), true);
    assert.equal(large("scale", [0, 0]), false);
  });

  it("scale: a flip is measured by size, ignoring the sign", () => {
    assert.equal(large("scaleX", [-1, 1]), false); // same size, mirrored
    assert.equal(large("scaleX", [-2, 1]), true); // twice the size
  });

  it("never for properties that are not movement", () => {
    assert.equal(large("opacity", [0, 1]), false);
    assert.equal(large("blur", [0, 100]), false);
    assert.equal(large("clipLeft", [0, 100]), false);
    assert.equal(large("radius", [0, 500]), false);
  });
});

// ---------- All checks ----------

describe("safetyFlags", () => {
  const strobe = () => track("opacity", [0, 1], { durationMs: 100, iterations: Infinity, direction: "alternate" });
  const bigSlide = (over: Partial<ResolvedTrack> = {}) => track("x", [0, 300], { durationMs: 400, ...over });
  const gentleFade = (over: Partial<ResolvedTrack> = {}) => track("opacity", [0, 1], { durationMs: 300, ...over });

  it("finds nothing in a short, gentle animation, or in no animation", () => {
    assert.deepEqual(safetyFlags(written(), resolved([gentleFade()])), []);
    assert.deepEqual(safetyFlags(written(), resolved([])), []);
  });

  it("lists flags in a fixed order: flashing tracks, large-movement tracks, then whole-animation checks", () => {
    // Track 0 slides far, track 1 strobes forever (which also makes the load animation endless).
    assert.deepEqual(safetyFlags(written("keep"), resolved([bigSlide(), strobe()], "load")), [
      { code: "flashing", level: "danger", track: 1 },
      { code: "large-movement", level: "warning", track: 0 },
      { code: "autoplay-long", level: "warning" },
      { code: "reduced-keeps-movement", level: "warning" },
    ]);
    // On hover, the slow-feedback check comes last (it can't happen together with autoplay-long). The strobe here
    // ends (4 flashes in one second), so the whole animation has a finite length of 1000 ms, over the 500 ms limit.
    const finiteStrobe = track("opacity", [0, 1, 0, 1, 0, 1, 0, 1, 0], { durationMs: 1000 });
    assert.deepEqual(safetyFlags(written("keep"), resolved([bigSlide({ durationMs: 600 }), finiteStrobe, bigSlide()], "hover")), [
      { code: "flashing", level: "danger", track: 1 },
      { code: "large-movement", level: "warning", track: 0 },
      { code: "large-movement", level: "warning", track: 2 },
      { code: "reduced-keeps-movement", level: "warning" },
      { code: "slow-feedback", level: "info" },
    ]);
  });

  it("lists several flagged tracks of one kind in track order", () => {
    assert.deepEqual(safetyFlags(written(), resolved([strobe(), gentleFade(), strobe()], "hover")), [
      { code: "flashing", level: "danger", track: 0 },
      { code: "flashing", level: "danger", track: 2 },
    ]);
    assert.deepEqual(safetyFlags(written(), resolved([bigSlide(), gentleFade(), bigSlide()], "hover")), [
      { code: "large-movement", level: "warning", track: 0 },
      { code: "large-movement", level: "warning", track: 2 },
    ]);
  });

  it("autoplay-long: more than 5000 ms on load or in view, counting the delay", () => {
    const codes = (tracks: ResolvedTrack[], trigger: ResolvedSpec["trigger"]) => safetyFlags(written(), resolved(tracks, trigger)).map((f) => f.code);
    assert.deepEqual(codes([gentleFade({ durationMs: 5000 })], "load"), []);
    assert.deepEqual(codes([gentleFade({ durationMs: 5001 })], "load"), ["autoplay-long"]);
    assert.deepEqual(codes([gentleFade({ durationMs: 1001, delayMs: 4000 })], "in-view"), ["autoplay-long"]);
    assert.deepEqual(codes([gentleFade({ durationMs: 1000, delayMs: 4000 })], "in-view"), []);
    // Forever counts as more than five seconds.
    assert.deepEqual(codes([gentleFade({ iterations: Infinity, direction: "alternate" })], "load"), ["autoplay-long"]);
  });

  it("autoplay-long: never for an animation a person starts (hover, press, focus, toggle)", () => {
    for (const trigger of ["hover", "press", "focus", "toggle"] as const) {
      const codes = safetyFlags(written(), resolved([gentleFade({ iterations: Infinity, direction: "alternate" })], trigger)).map((f) => f.code);
      assert.deepEqual(codes, [], trigger);
    }
  });

  it("reduced-keeps-movement: only with the 'keep' choice and a movement track that really runs", () => {
    const codes = (reduced: MotionSpec["reduced"], tracks: ResolvedTrack[]) => safetyFlags(written(reduced), resolved(tracks)).map((f) => f.code);
    const smallMove = track("y", [8, 0], { durationMs: 200 }); // movement, but not large
    assert.deepEqual(codes("keep", [smallMove]), ["reduced-keeps-movement"]);
    assert.deepEqual(codes("fade", [smallMove]), []);
    assert.deepEqual(codes("static", [smallMove]), []);
    assert.deepEqual(codes("keep", [gentleFade()]), []); // no movement to keep
    assert.deepEqual(codes("keep", [track("y", [8, 0], { durationMs: 0 })]), []); // an instant jump does not move
  });

  it("slow-feedback: more than 500 ms after a hover, press, focus or toggle", () => {
    for (const trigger of ["hover", "press", "focus", "toggle"] as const) {
      assert.deepEqual(safetyFlags(written(), resolved([gentleFade({ durationMs: 500 })], trigger)), [], trigger);
      assert.deepEqual(safetyFlags(written(), resolved([gentleFade({ durationMs: 400, delayMs: 101 })], trigger)), [{ code: "slow-feedback", level: "info" }], trigger);
    }
  });

  it("slow-feedback: never on load or in view, and never for a forever loop (a spinner is not a response)", () => {
    assert.deepEqual(safetyFlags(written(), resolved([gentleFade({ durationMs: 501 })], "load")), []);
    assert.deepEqual(safetyFlags(written(), resolved([gentleFade({ durationMs: 501 })], "in-view")), []);
    assert.deepEqual(safetyFlags(written(), resolved([gentleFade({ durationMs: 600, iterations: Infinity, direction: "alternate" })], "hover")), []);
  });
});
