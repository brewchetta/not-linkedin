// Tests for src/lib/easing.ts: the maths behind the motion tools' easing curves (cubic Bezier, CSS steps, damped
// springs), the CSS text each one is exported as, the validator that turns untrusted data into an `Easing`, the
// ready-made presets and the SVG preview polyline.
//
// Every expected number below was worked out OUTSIDE this code base, then written here as a literal:
//   - Bezier anchors by hand from x(t) = 3(1-t)^2 t x1 + 3(1-t) t^2 x2 + t^3 at a chosen parameter t (for example
//     cubic-bezier(0.42, 0, 0.58, 1) at t = 0.25 is the point (0.274375, 0.15625)), checked with a throw-away script
//     that inverts the curve by plain bisection.
//   - Springs from the textbook damped-oscillator solutions AND, as a second opinion, a throw-away script that steps
//     the equation m x'' = -k (x - 1) - c x' forward numerically (Runge-Kutta). Both agree to 1e-12.
//   - Steps from the algorithm in the CSS Easing spec (current step = floor(x * count), +1 for jump-start/both,
//     divided by the number of jumps).
// None of them is computed by the code under test. If one of these tests fails, the code changed behaviour: check
// the maths before "fixing" the number.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bezierPoints } from "./design-tokens.ts";
import {
  EASING_PRESETS,
  MAX_SPRING_MS,
  MAX_STEPS,
  SPRING_LIMITS,
  SPRING_PRESETS,
  SPRING_SAMPLES,
  SPRING_SETTLE,
  STEP_POSITIONS,
  bezierAt,
  bezierPointAt,
  curvePoints,
  dampingRatio,
  easingAt,
  easingCss,
  parseEasing,
  round,
  solveBezierT,
  springAt,
  springLinear,
  springSettleMs,
  stepsAt,
  type Easing,
} from "./easing.ts";
import { assertClose } from "./test-helpers.ts";

// The CSS keyword curves, spelled out here (not read from EASING_PRESETS) so a typo in the presets can't hide.
const EASE: [number, number, number, number] = [0.25, 0.1, 0.25, 1];
const EASE_IN_OUT: [number, number, number, number] = [0.42, 0, 0.58, 1];
const BACK_OUT: [number, number, number, number] = [0.34, 1.56, 0.64, 1];

// ---------- Policy numbers ----------

// These limits decide what the tool accepts and how its exports look. Pinning them as literals means changing one
// is a deliberate act that shows up in review, not a side effect of a refactor.
describe("policy numbers", () => {
  it("are pinned as literals", () => {
    assert.equal(MAX_STEPS, 60); // a 60-frame sprite sheet; more is not an easing any more
    assert.deepEqual(SPRING_LIMITS, {
      stiffness: { min: 1, max: 1000 },
      damping: { min: 1, max: 100 },
      mass: { min: 0.1, max: 10 },
    });
    assert.equal(SPRING_SETTLE, 0.001); // "at rest" = within 0.1% of the end
    assert.equal(MAX_SPRING_MS, 10_000); // longer than 10 s is not a UI animation
    assert.equal(SPRING_SAMPLES, 40); // points in the exported CSS linear() curve
    // The order is the order the picker shows: "end" (the CSS default) first.
    assert.deepEqual(STEP_POSITIONS, ["end", "start", "both", "none"]);
  });
});

// ---------- Cubic Bezier ----------

// bezierPointAt is the raw polynomial. Testing it against hand-worked points proves the formula itself, so the
// solver tests below only have to prove the SEARCH.
describe("bezierPointAt", () => {
  it("gives the hand-worked point on ease-in-out at t = 0.25", () => {
    const p = bezierPointAt(EASE_IN_OUT, 0.25);
    assertClose(p.x, 0.274375);
    assertClose(p.y, 0.15625);
  });
  it("gives the hand-worked point on ease at t = 0.5", () => {
    const p = bezierPointAt(EASE, 0.5);
    assertClose(p.x, 0.3125);
    assertClose(p.y, 0.5375);
  });
  it("starts at (0, 0) and ends at (1, 1) whatever the control points", () => {
    assert.deepEqual(bezierPointAt(BACK_OUT, 0), { x: 0, y: 0 });
    assert.deepEqual(bezierPointAt(BACK_OUT, 1), { x: 1, y: 1 });
  });
});

// The solver turns "how much time has passed" (x) back into the hidden parameter t. It has two halves: Newton's
// method (fast) and bisection (the safety net). Both halves need a test that actually reaches them.
describe("solveBezierT", () => {
  it("finds the t that the hand-worked point came from (Newton's path)", () => {
    assertClose(solveBezierT(0.42, 0.58, 0.274375), 0.25, "t", 1e-6);
    assertClose(solveBezierT(0.25, 0.25, 0.3125), 0.5, "t", 1e-6);
  });

  // With x1 = 1 and x2 = 0 the curve is x(t) = 0.5 + (2t - 1)^3 / 2 (expand the polynomial to check), whose slope
  // 3(1 - 2t)^2 is zero at t = 0.5. Newton starts at t = x, so x = 0.5001 starts it on the flat spot, where a Newton
  // step would divide by almost zero and fly off. The code must notice and fall back to bisection.
  // Exact answer: t = (1 + cbrt(2x - 1)) / 2.
  it("falls back to bisection when Newton starts on a flat spot", () => {
    const t = solveBezierT(1, 0, 0.5001);
    assertClose(t, 0.5292401773821276, "t", 1e-4); // t is loosely pinned: x barely moves with t near the flat spot
    assertClose(bezierPointAt([1, 0, 0, 1], t).x, 0.5001, "x(t)", 1e-7); // ...but x(t) must hit the target
  });
  it("still lands on the right answer just off the flat spot", () => {
    const t = solveBezierT(1, 0, 0.49);
    assertClose(t, 0.36427911917025463, "t", 1e-5);
    assertClose(bezierPointAt([1, 0, 0, 1], t).x, 0.49, "x(t)", 1e-7);
  });
  // bezierAt never asks for x outside 0..1, but solveBezierT is exported. With x1 = 0, x2 = 1 the curve's x never
  // passes 1 on 0..1, so asking for x = 1.5 can't be met: bisection keeps moving its lower bound up and, after its
  // fixed number of rounds, must STOP (not loop forever) at the top of the range.
  it("gives up at the edge of the range, rather than looping, when x is unreachable", () => {
    assertClose(solveBezierT(0, 1, 1.5), 1, "t", 1e-12);
  });
});

describe("bezierAt", () => {
  it("reads y for a given x on the CSS ease curve", () => {
    assertClose(bezierAt(EASE, 0.3125), 0.5375, "ease", 1e-6);
    assertClose(bezierAt(EASE_IN_OUT, 0.274375), 0.15625, "ease-in-out", 1e-6);
  });
  it("is symmetric for a symmetric curve: ease-in-out passes through (0.5, 0.5) and mirrors itself", () => {
    assertClose(bezierAt(EASE_IN_OUT, 0.5), 0.5, "middle", 1e-6);
    assertClose(bezierAt(EASE_IN_OUT, 1 - 0.274375), 1 - 0.15625, "mirror", 1e-6);
  });
  it("goes above 1 for an overshooting curve (back-out at t = 0.5 is the point (0.4925, 1.085))", () => {
    assertClose(bezierAt(BACK_OUT, 0.4925), 1.085, "overshoot", 1e-6);
  });
  // The ends are returned exactly, not solved, so an animation always starts at exactly 0 and lands at exactly 1.
  it("is exactly 0 at and before the start, and exactly 1 at and after the end", () => {
    assert.equal(bezierAt(BACK_OUT, 0), 0);
    assert.equal(bezierAt(BACK_OUT, -0.5), 0);
    assert.equal(bezierAt(BACK_OUT, 1), 1);
    assert.equal(bezierAt(BACK_OUT, 1.5), 1);
  });
  // A curve whose control points lie on the diagonal IS the straight line y = x; the shortcut returns x unchanged.
  it("returns x itself for a straight line, exactly", () => {
    assert.equal(bezierAt([0, 0, 1, 1], 0.37), 0.37);
    assert.equal(bezierAt([0.3, 0.3, 0.7, 0.7], 0.37), 0.37);
  });
});

// ---------- Steps ----------

// CSS Easing spec: current step = floor(x * count), plus one for jump-start and jump-both; the output is that step
// divided by the number of jumps (count for start/end, count + 1 for both, count - 1 for none), and x = 1 is 1.
// Every case uses count = 4 so the four positions can be compared side by side. Both sides of each jump are tested.
describe("stepsAt", () => {
  it("jump-end: holds 0 for the first quarter and jumps at the END of each quarter", () => {
    assert.equal(stepsAt(4, "end", 0), 0);
    assert.equal(stepsAt(4, "end", 0.24), 0);
    assert.equal(stepsAt(4, "end", 0.25), 0.25);
    assert.equal(stepsAt(4, "end", 0.5), 0.5);
    assert.equal(stepsAt(4, "end", 0.99), 0.75);
    assert.equal(stepsAt(4, "end", 1), 1);
  });
  it("jump-start: has already jumped once at x = 0", () => {
    assert.equal(stepsAt(4, "start", 0), 0.25);
    assert.equal(stepsAt(4, "start", 0.24), 0.25);
    assert.equal(stepsAt(4, "start", 0.25), 0.5);
    assert.equal(stepsAt(4, "start", 0.99), 1);
    assert.equal(stepsAt(4, "start", 1), 1);
  });
  it("jump-both: five levels (a jump at each end), so the output moves in fifths", () => {
    assert.equal(stepsAt(4, "both", 0), 0.2);
    assert.equal(stepsAt(4, "both", 0.24), 0.2);
    assert.equal(stepsAt(4, "both", 0.25), 0.4);
    assert.equal(stepsAt(4, "both", 0.99), 0.8);
    assert.equal(stepsAt(4, "both", 1), 1);
  });
  it("jump-none: three jumps, so it holds 0 first and reaches 1 for the whole last quarter", () => {
    assert.equal(stepsAt(4, "none", 0), 0);
    assert.equal(stepsAt(4, "none", 0.24), 0);
    assertClose(stepsAt(4, "none", 0.25), 1 / 3);
    assertClose(stepsAt(4, "none", 0.5), 2 / 3);
    assert.equal(stepsAt(4, "none", 0.74), 2 / 3);
    assert.equal(stepsAt(4, "none", 0.75), 1);
    assert.equal(stepsAt(4, "none", 1), 1);
  });
  it("clamps before the start and after the end", () => {
    assert.equal(stepsAt(4, "end", -0.5), 0);
    assert.equal(stepsAt(4, "none", -0.5), 0);
    assert.equal(stepsAt(4, "start", -0.5), 0.25);
    assert.equal(stepsAt(4, "both", -0.5), 0.2);
    assert.equal(stepsAt(4, "end", 1.5), 1);
    assert.equal(stepsAt(4, "both", 1.5), 1);
  });
  it("steps(1, end) is a single jump at the very end", () => {
    assert.equal(stepsAt(1, "end", 0.999), 0);
    assert.equal(stepsAt(1, "end", 1), 1);
  });
});

// ---------- Springs ----------

// The three damping regimes use three different formulas, so each needs its own hand-checked value. The damping
// ratio zeta = c / (2 sqrt(k m)) picks the branch: below 1 underdamped, exactly 1 critical, above 1 overdamped.
describe("dampingRatio", () => {
  it("is c / (2 sqrt(k m))", () => {
    assert.equal(dampingRatio(100, 20, 1), 1); // 20 / (2 * 10)
    assert.equal(dampingRatio(100, 10, 1), 0.5); // 10 / (2 * 10)
    assert.equal(dampingRatio(200, 20, 2), 0.5); // 20 / (2 * sqrt(400))
    assert.equal(dampingRatio(100, 50, 1), 2.5);
  });
});

describe("springAt", () => {
  it("is 0 at (and before) the moment it is released", () => {
    assert.equal(springAt(100, 10, 1, 0), 0);
    assert.equal(springAt(100, 10, 1, -1), 0);
  });
  // zeta = 1, w0 = 10: u(t) = e^(-10t) (1 + 10t), so at 0.1 s the spring has travelled 1 - 2/e.
  it("critically damped (k 100, c 20, m 1): 1 - 2e^-1 at 0.1 s", () => {
    assertClose(springAt(100, 20, 1, 0.1), 0.26424111765711533, "0.1 s", 1e-12);
  });
  // zeta = 0.5, w0 = 10, wd = 5 sqrt(3). At 0.3 s it has OVERSHOT the end: the wobble a designer wants from a bounce.
  it("underdamped (k 100, c 10, m 1): partway at 0.1 s, past the end at 0.3 s", () => {
    assertClose(springAt(100, 10, 1, 0.1), 0.34029984660829954, "0.1 s", 1e-12);
    assertClose(springAt(100, 10, 1, 0.3), 1.1243547674084118, "0.3 s", 1e-12);
  });
  // zeta = 2.5: roots of s^2 + 50s + 100 = 0. Creeps in with no overshoot.
  it("overdamped (k 100, c 50, m 1): creeps in slowly", () => {
    assertClose(springAt(100, 50, 1, 0.1), 0.15178386178471606, "0.1 s", 1e-12);
    assertClose(springAt(100, 50, 1, 0.5), 0.6317608708981428, "0.5 s", 1e-12);
  });
  // Doubling stiffness and mass keeps w0 = sqrt(k / m) at 10, and damping 20 with k m = 400 gives zeta 0.5: the same
  // w0 and zeta as k 100, c 10, m 1, so the same motion. This proves mass is used, and used in the right places.
  it("uses mass: k 200, c 20, m 2 moves exactly like k 100, c 10, m 1", () => {
    assertClose(springAt(200, 20, 2, 0.1), 0.34029984660829954, "0.1 s", 1e-12);
  });
});

// The settle time is the spring's duration in the exported CSS and on the stage. Expected values come from scanning
// the textbook solution every millisecond for the last moment it is still 0.001 or more from the end, then rounding
// (that millisecond + 1) up to the next 10.
describe("springSettleMs", () => {
  it("critical spring: the band is crossed at about 923.3 ms, so 930", () => {
    assert.equal(springSettleMs(100, 20, 1), 930);
  });
  // Last moment outside the band is 1270 ms: (1270 + 1) rounds UP to 1280, not down to 1270. Pins the "+ 1".
  it("underdamped spring: last wobble outside the band at 1270 ms, so 1280", () => {
    assert.equal(springSettleMs(100, 10, 1), 1280);
  });
  it("overdamped spring: 3340", () => {
    assert.equal(springSettleMs(100, 50, 1), 3340);
  });
  // A floppy spring (k 1, c 1, m 10: it decays at only 5% per second) is still 60% short of the end at 10 s. It must
  // be capped at MAX_SPRING_MS rather than reported as 10010 (which (10000 + 1) rounded up to 10 would give).
  it("is capped at 10 000 ms for a spring that never settles in time", () => {
    assert.equal(springSettleMs(1, 1, 10), 10_000);
  });
  // The result is cached by (k, c, m). Asking again must give the same answer; and once the bounded cache has been
  // emptied (after 200 different springs), answers must still be right, not stale or missing.
  it("gives the same answer from its cache, and after the cache is emptied", () => {
    assert.equal(springSettleMs(100, 20, 1), 930);
    assert.equal(springSettleMs(100, 20, 1), 930);
    for (let i = 0; i < 205; i += 1) springSettleMs(1000, 100, 1 + i / 1000);
    assert.equal(springSettleMs(100, 20, 1), 930);
    assert.equal(springSettleMs(100, 10, 1), 1280);
  });
  // The cache key must include ALL three numbers: springs that differ in only one of them must not share an answer.
  // Each call below changes exactly one number from (100, 20, 1), right after that spring has been cached.
  it("tells springs apart by stiffness, damping and mass in its cache", () => {
    assert.equal(springSettleMs(100, 20, 1), 930);
    assert.equal(springSettleMs(200, 20, 1), 730); // stiffness changed
    assert.equal(springSettleMs(100, 10, 1), 1280); // damping changed
    assert.equal(springSettleMs(100, 20, 2), 1450); // mass changed
    assert.equal(springSettleMs(100, 20, 1.5), 1060); // mass changed to a fraction (the key must not round it)
  });
});

describe("springLinear", () => {
  // The critical spring's settle time is 0.93 s, sampled at 41 evenly spaced moments and rounded to 4 decimals. The
  // whole string is pinned: it is exactly what a developer pastes into their CSS.
  it("writes the spring as a CSS linear() curve sampled over its settle time", () => {
    assert.equal(
      springLinear(100, 20, 1),
      "linear(0, 0.0232, 0.0798, 0.1549, 0.2385, 0.3238, 0.4064, 0.4839, 0.5548, 0.6185, 0.6749, 0.7243, 0.7672, " +
        "0.8042, 0.8358, 0.8628, 0.8856, 0.9049, 0.9211, 0.9346, 0.946, 0.9554, 0.9633, 0.9698, 0.9752, 0.9796, " +
        "0.9833, 0.9863, 0.9888, 0.9909, 0.9925, 0.9939, 0.995, 0.996, 0.9967, 0.9973, 0.9978, 0.9982, 0.9986, " +
        "0.9988, 1)",
    );
  });
  // Without the forced final 1, the curve would end at 0.999something and the element would stop a hair short.
  it("always has SPRING_SAMPLES + 1 points, starting at exactly 0 and ending at exactly 1", () => {
    const inner = springLinear(300, 10, 1).slice("linear(".length, -1).split(", ");
    assert.equal(inner.length, 41);
    assert.equal(inner[0], "0");
    assert.equal(inner[40], "1");
  });
  it("lets an underdamped spring overshoot past 1 in the middle", () => {
    const inner = springLinear(300, 10, 1).slice("linear(".length, -1).split(", ").map(Number);
    assert.ok(Math.max(...inner) > 1);
  });
});

// ---------- One entry point for every kind ----------

describe("easingAt", () => {
  it("routes a bezier to the bezier maths", () => {
    assertClose(easingAt({ kind: "bezier", points: EASE }, 0.3125), 0.5375, "ease", 1e-6);
  });
  it("routes steps to the steps maths", () => {
    assert.equal(easingAt({ kind: "steps", count: 4, position: "start" }, 0), 0.25);
  });
  // A spring's x is a share of its OWN settle time (0.93 s here): x = 0.5 is 0.465 s, where the critical spring
  // has travelled 1 - e^-4.65 (1 + 4.65).
  it("maps a spring's x onto its settle time", () => {
    const spring: Easing = { kind: "spring", stiffness: 100, damping: 20, mass: 1 };
    assert.equal(easingAt(spring, 0), 0);
    assertClose(easingAt(spring, 0.5), 0.9459769490924292, "halfway", 1e-12);
  });
  // At x = 1 the physics is only within 0.1% of the end; the animation must land EXACTLY on its final value.
  it("lands a spring on exactly 1 at (and after) the end", () => {
    const spring: Easing = { kind: "spring", stiffness: 100, damping: 20, mass: 1 };
    assert.equal(easingAt(spring, 1), 1);
    assert.equal(easingAt(spring, 1.2), 1);
  });
});

describe("easingCss", () => {
  // Rounded to 4 decimals, and a tiny negative rounds to "0", never "-0" (which would look like a bug in a stylesheet).
  it("writes a bezier as cubic-bezier(...), rounded to 4 decimals with no -0", () => {
    assert.equal(easingCss({ kind: "bezier", points: [0.123456, 1.56, 0.5, -0.00001] }), "cubic-bezier(0.1235, 1.56, 0.5, 0)");
  });
  it("writes steps with the jump- prefix CSS uses for positions", () => {
    assert.equal(easingCss({ kind: "steps", count: 4, position: "end" }), "steps(4, jump-end)");
    assert.equal(easingCss({ kind: "steps", count: 2, position: "none" }), "steps(2, jump-none)");
  });
  it("writes a spring as its linear() curve", () => {
    assert.equal(easingCss({ kind: "spring", stiffness: 100, damping: 20, mass: 1 }), springLinear(100, 20, 1));
    assert.ok(easingCss({ kind: "spring", stiffness: 100, damping: 20, mass: 1 }).startsWith("linear(0, 0.0232, "));
  });
});

describe("round", () => {
  it("rounds to the given number of decimals", () => {
    assert.equal(round(3.14159, 2), 3.14);
    assert.equal(round(3.14159, 4), 3.1416);
    assert.equal(round(2.5, 0), 3);
  });
  // Object.is tells 0 and -0 apart (=== does not), so this is the only honest way to check the "-0" rule.
  it("never returns -0", () => {
    assert.ok(Object.is(round(-0.00001, 2), 0));
    assert.ok(Object.is(round(-0.4, 0), 0));
  });
});

// ---------- Validation ----------

// parseEasing is the ONLY way data from outside (a slider, an imported spec file) becomes an Easing. Each rejection
// test starts from a valid value and breaks exactly one thing, so a null can only mean that one thing was refused.
// Every limit is tested on both sides: the last legal value is accepted and the first illegal one refused.
describe("parseEasing: shape", () => {
  it("refuses anything that is not a plain object with a known kind", () => {
    for (const input of [null, undefined, 42, "bezier", [], [0, 0, 1, 1], {}, { kind: "linear" }, { kind: "BEZIER", points: [0, 0, 1, 1] }]) {
      assert.equal(parseEasing(input), null, JSON.stringify(input));
    }
  });
});

describe("parseEasing: bezier", () => {
  const bez = (points: unknown) => parseEasing({ kind: "bezier", points });
  it("accepts a valid curve and returns a clean copy (no extra fields, a new array)", () => {
    const points = [0.42, 0, 0.58, 1];
    const result = parseEasing({ kind: "bezier", points, extra: "<script>" });
    assert.deepEqual(result, { kind: "bezier", points: [0.42, 0, 0.58, 1] });
    assert.notEqual((result as { points: unknown }).points, points);
  });
  it("needs exactly four numbers in an array", () => {
    assert.equal(bez([0.42, 0, 0.58]), null);
    assert.equal(bez([0.42, 0, 0.58, 1, 0]), null);
    assert.equal(bez("0.42, 0, 0.58, 1"), null);
    assert.equal(bez(undefined), null);
  });
  // x values are time: CSS itself rejects a curve whose x goes outside 0..1 (time can't run backwards).
  it("x1 and x2: 0 and 1 accepted, just outside refused", () => {
    assert.notEqual(bez([0, 0, 1, 1]), null);
    assert.equal(bez([-0.0001, 0, 0.58, 1]), null);
    assert.equal(bez([1.0001, 0, 0.58, 1]), null);
    assert.equal(bez([0.42, 0, -0.0001, 1]), null);
    assert.equal(bez([0.42, 0, 1.0001, 1]), null);
  });
  // y values may overshoot (back curves), but only from -2 to 3 (the token rules in design-tokens.ts).
  it("y1 and y2: -2 and 3 accepted, just outside refused", () => {
    assert.notEqual(bez([0.5, -2, 0.5, 3]), null);
    assert.notEqual(bez([0.5, 3, 0.5, -2]), null);
    assert.equal(bez([0.5, -2.0001, 0.5, 1]), null);
    assert.equal(bez([0.5, 3.0001, 0.5, 1]), null);
    assert.equal(bez([0.5, 0, 0.5, -2.0001]), null);
    assert.equal(bez([0.5, 0, 0.5, 3.0001]), null);
  });
  it("refuses non-numbers and non-finite numbers", () => {
    assert.equal(bez(["0.42", 0, 0.58, 1]), null);
    assert.equal(bez([0.42, NaN, 0.58, 1]), null);
    assert.equal(bez([0.42, 0, 0.58, Infinity]), null);
    assert.equal(bez([0.42, null, 0.58, 1]), null);
  });
});

describe("parseEasing: steps", () => {
  const steps = (count: unknown, position: unknown) => parseEasing({ kind: "steps", count, position });
  it("accepts every CSS position and returns a clean copy", () => {
    for (const position of ["end", "start", "both", "none"]) {
      assert.deepEqual(parseEasing({ kind: "steps", count: 4, position, extra: 1 }), { kind: "steps", count: 4, position });
    }
  });
  it("count: 1 and 60 accepted, 0 and 61 refused", () => {
    assert.notEqual(steps(1, "end"), null);
    assert.notEqual(steps(60, "end"), null);
    assert.equal(steps(0, "end"), null);
    assert.equal(steps(61, "end"), null);
  });
  it("count must be a whole number", () => {
    assert.equal(steps(2.5, "end"), null);
    assert.equal(steps("4", "end"), null);
    assert.equal(steps(NaN, "end"), null);
  });
  // steps(1, jump-none) would divide by zero jumps; CSS refuses it, and so must we.
  it("jump-none needs at least 2 steps", () => {
    assert.equal(steps(1, "none"), null);
    assert.notEqual(steps(2, "none"), null);
    assert.equal(steps(61, "none"), null);
  });
  it("refuses an unknown position (including CSS's own spelling, which the copy adds on export)", () => {
    assert.equal(steps(4, "jump-end"), null);
    assert.equal(steps(4, "middle"), null);
    assert.equal(steps(4, undefined), null);
  });
});

describe("parseEasing: spring", () => {
  const spring = (stiffness: unknown, damping: unknown, mass: unknown) => parseEasing({ kind: "spring", stiffness, damping, mass });
  it("accepts a valid spring and returns a clean copy", () => {
    assert.deepEqual(parseEasing({ kind: "spring", stiffness: 100, damping: 10, mass: 1, velocity: 9 }), {
      kind: "spring",
      stiffness: 100,
      damping: 10,
      mass: 1,
    });
  });
  it("stiffness: 1 and 1000 accepted, just outside refused", () => {
    assert.notEqual(spring(1, 10, 1), null);
    assert.notEqual(spring(1000, 10, 1), null);
    assert.equal(spring(0.999, 10, 1), null);
    assert.equal(spring(1000.001, 10, 1), null);
  });
  it("damping: 1 and 100 accepted, just outside refused", () => {
    assert.notEqual(spring(100, 1, 1), null);
    assert.notEqual(spring(100, 100, 1), null);
    assert.equal(spring(100, 0.999, 1), null);
    assert.equal(spring(100, 100.001, 1), null);
  });
  it("mass: 0.1 and 10 accepted, just outside refused", () => {
    assert.notEqual(spring(100, 10, 0.1), null);
    assert.notEqual(spring(100, 10, 10), null);
    assert.equal(spring(100, 10, 0.0999), null);
    assert.equal(spring(100, 10, 10.001), null);
  });
  it("refuses non-numbers and non-finite numbers", () => {
    assert.equal(spring("100", 10, 1), null);
    assert.equal(spring(100, NaN, 1), null);
    assert.equal(spring(100, 10, Infinity), null);
  });
});

// ---------- Presets ----------

describe("EASING_PRESETS", () => {
  // The five CSS keywords must carry the exact numbers the CSS Easing spec defines, or "ease" in our export would not
  // match the browser's own `ease`.
  it("carry the CSS spec's numbers for the five keywords", () => {
    const byId = new Map(EASING_PRESETS.map((p) => [p.id, p.points]));
    assert.deepEqual(byId.get("linear"), [0, 0, 1, 1]);
    assert.deepEqual(byId.get("ease"), [0.25, 0.1, 0.25, 1]);
    assert.deepEqual(byId.get("ease-in"), [0.42, 0, 1, 1]);
    assert.deepEqual(byId.get("ease-out"), [0, 0, 0.58, 1]);
    assert.deepEqual(byId.get("ease-in-out"), [0.42, 0, 0.58, 1]);
  });
  it("have unique ids (they are picker values)", () => {
    assert.equal(new Set(EASING_PRESETS.map((p) => p.id)).size, EASING_PRESETS.length);
  });
  // A preset the validator refused, or that the token gate refused, would break the moment it was picked or saved.
  it("every one passes parseEasing and is a legal cubicBezier token value", () => {
    for (const preset of EASING_PRESETS) {
      assert.deepEqual(parseEasing({ kind: "bezier", points: preset.points }), { kind: "bezier", points: preset.points }, preset.id);
      assert.deepEqual(bezierPoints(`cubic-bezier(${preset.points.join(", ")})`), preset.points, preset.id);
    }
  });
});

describe("SPRING_PRESETS", () => {
  it("have unique ids and every one passes parseEasing", () => {
    assert.equal(new Set(SPRING_PRESETS.map((p) => p.id)).size, SPRING_PRESETS.length);
    for (const { id, stiffness, damping, mass } of SPRING_PRESETS) {
      assert.deepEqual(parseEasing({ kind: "spring", stiffness, damping, mass }), { kind: "spring", stiffness, damping, mass }, id);
    }
  });
  // Each preset's feel matches its name: "Stiff, no bounce" is exactly critically damped (no overshoot), "Bouncy"
  // and "Wobbly" are well below 1. And every preset settles well inside the 10 s cap, at the hand-scanned times.
  it("feel like their names and settle at the hand-scanned times", () => {
    const byId = new Map(SPRING_PRESETS.map((p) => [p.id, p]));
    const settle = (id: string) => {
      const p = byId.get(id)!;
      return springSettleMs(p.stiffness, p.damping, p.mass);
    };
    const zeta = (id: string) => {
      const p = byId.get(id)!;
      return dampingRatio(p.stiffness, p.damping, p.mass);
    };
    assert.equal(zeta("stiff"), 1);
    assert.ok(zeta("bouncy") < 0.3);
    assert.ok(zeta("wobbly") < 0.3);
    assert.equal(settle("gentle"), 950);
    assert.equal(settle("snappy"), 400);
    assert.equal(settle("bouncy"), 1380);
    assert.equal(settle("wobbly"), 2240);
    assert.equal(settle("stiff"), 470);
    assert.equal(settle("slow"), 1900);
  });
});

// ---------- Drawing ----------

// The curve editor draws these points as an SVG polyline. SVG's y grows DOWNWARDS, so progress 0 sits at the bottom
// (size - pad) and progress 1 at the top (pad).
describe("curvePoints", () => {
  it("draws a straight line corner to corner inside the padding", () => {
    assert.equal(curvePoints({ kind: "bezier", points: [0, 0, 1, 1] }, 100, 10, 4), "10,90 30,70 50,50 70,30 90,10");
  });
  it("draws steps as flat runs and jumps", () => {
    // steps(2, end) at x = 0, 0.25, 0.5, 0.75, 1 is 0, 0, 0.5, 0.5, 1.
    assert.equal(curvePoints({ kind: "steps", count: 2, position: "end" }, 100, 0, 4), "0,100 25,100 50,50 75,50 100,0");
  });
  it("uses 64 samples (65 points) by default and ends a spring at the top corner", () => {
    const pts = curvePoints({ kind: "spring", stiffness: 100, damping: 20, mass: 1 }, 100, 10).split(" ");
    assert.equal(pts.length, 65);
    assert.equal(pts[0], "10,90");
    assert.equal(pts[64], "90,10");
  });
  // An overshooting curve leaves the 0..1 square and goes into the top padding: that is what the padding is FOR.
  it("lets an overshooting curve rise into the top padding", () => {
    const ys = curvePoints({ kind: "bezier", points: BACK_OUT }, 100, 20).split(" ").map((p) => Number(p.split(",")[1]));
    assert.ok(Math.min(...ys) < 20);
    assert.ok(Math.min(...ys) >= 0);
  });
});
