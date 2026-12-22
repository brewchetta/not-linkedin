// Tests for src/lib/motion-export-native.ts: the SwiftUI (iOS 17 keyframeAnimator) and Jetpack Compose (Animatable +
// keyframes) snippets the motion tools hand to app developers, and the helpers they share (type names, the frames and
// segments of one play, the levels of a steps easing).
//
// WHAT IS PROTECTED. We can't compile Swift or Kotlin here, so the exact text is pinned on small hand-made tracks and
// specs, one rule at a time: the delay as a hold, a jump between plays, curves (and their time-reversed mirror when a
// play runs backwards), springs, steps written as holds and jumps, repeats and their end value, and which modifiers
// show which property. The steps levels and the frames of a backwards play are checked as numbers first, because both
// platforms build on them.
//
// Every expected value was worked out by hand (or with a throw-away Python script for the steps levels) and written
// here as a literal. None is computed by the code under test.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Easing } from "./easing.ts";
import { propertyById, type MotionSpec, type PropertyInfo, type ResolvedKeyframe, type ResolvedTrack, type Track } from "./motion-spec.ts";
import { MOTION_SAMPLE, motionTokenValues } from "./motion-tokens.ts";
import { composeTrack, kotlinEasing, pascalName, playFrames, playSegments, stepLevels, swiftTrack, toCompose, toSwiftUI } from "./motion-export-native.ts";
import { assertClose } from "./test-helpers.ts";

// ---------- Fixtures ----------

const tokens = motionTokenValues(MOTION_SAMPLE, "base");

const LINEAR: Easing = { kind: "bezier", points: [0, 0, 1, 1] };
// Material 3 "standard": mirrored (played backwards) it becomes 1, 0, 0.8, 1.
const STANDARD: Easing = { kind: "bezier", points: [0.2, 0, 0, 1] };
const STEPS2: Easing = { kind: "steps", count: 2, position: "end" };
const SPRING: Easing = { kind: "spring", stiffness: 170, damping: 26, mass: 1 };

const prop = (id: string) => propertyById(id) as PropertyInfo;

/** A hand-made resolved track: two keyframes 0 -> 1 by default, 200 ms, linear, once, forwards. */
function rtrack(id: string, over: Partial<ResolvedTrack> = {}, frames?: ResolvedKeyframe[]): ResolvedTrack {
  return {
    property: prop(id),
    keyframes: frames ?? [
      { offset: 0, value: 0, easing: LINEAR },
      { offset: 1, value: 1, easing: LINEAR },
    ],
    durationMs: 200,
    delayMs: 0,
    iterations: 1,
    direction: "normal",
    fill: "both",
    ...over,
  };
}

// Three keyframes with a different easing on each (the last one's is never used: nothing follows it).
const THREE: ResolvedKeyframe[] = [
  { offset: 0, value: 0, easing: STANDARD },
  { offset: 0.25, value: 0.5, easing: STEPS2 },
  { offset: 1, value: 1, easing: SPRING },
];

function spec(over: Partial<MotionSpec> = {}): MotionSpec {
  return {
    version: 1,
    name: "Fade in",
    trigger: "load",
    origin: { x: 50, y: 50 },
    tracks: [],
    breakpoints: { tablet: { duration: 1, distance: 1 }, phone: { duration: 1, distance: 1 } },
    reduced: "keep",
    ...over,
  };
}

function track(property: string, from: Track["keyframes"][number]["value"], to: Track["keyframes"][number]["value"], over: Partial<Track> = {}): Track {
  return {
    property,
    keyframes: [
      { offset: 0, value: from },
      { offset: 1, value: to },
    ],
    duration: 200,
    delay: 0,
    easing: LINEAR,
    iterations: 1,
    direction: "normal",
    fill: "both",
    ...over,
  };
}

// The lines of `text` between the first line equal to `start` and the next line equal to `end` (exclusive).
function between(text: string, start: string, end: string): string[] {
  const lines = text.split("\n");
  const from = lines.indexOf(start);
  assert.ok(from >= 0, `no line ${JSON.stringify(start)}`);
  const to = lines.indexOf(end, from + 1);
  assert.ok(to > from, `no line ${JSON.stringify(end)} after it`);
  return lines.slice(from + 1, to);
}

// ---------- 1. Shared ----------

describe("pascalName", () => {
  it("turns a name into a type name of letters and digits", () => {
    assert.equal(pascalName("card-hover-v2"), "CardHoverV2");
    assert.equal(pascalName("Card Hover (v2)"), "CardHoverV2"); // punctuation and spaces become word breaks
    assert.equal(pascalName("Fade in"), "FadeIn");
  });

  it("prefixes 'Motion' when it would start with a digit (not a legal Swift or Kotlin name)", () => {
    assert.equal(pascalName("3d flip"), "Motion3dFlip");
    assert.equal(pascalName("9"), "Motion9");
    // A letter first needs no prefix.
    assert.equal(pascalName("v3 flip"), "V3Flip");
  });

  it("falls back to 'Motion' when nothing usable is left", () => {
    assert.equal(pascalName(""), "Motion");
    assert.equal(pascalName("()&"), "Motion");
  });
});

// A backwards play (direction reverse, or every other play of an alternate) is the keyframes in reverse order with
// offsets flipped. The subtle part: the easing of a backwards segment is the one of the ORIGINAL segment it retraces,
// which sits on the keyframe that is now its END, time-reversed (mirrored).
describe("playFrames and playSegments", () => {
  const t = rtrack("opacity", { durationMs: 1000 }, THREE);

  it("forwards: the keyframes as they are, nothing mirrored", () => {
    assert.deepEqual(playFrames(t, false), [
      { offset: 0, value: 0, easing: STANDARD, mirrored: false },
      { offset: 0.25, value: 0.5, easing: STEPS2, mirrored: false },
      { offset: 1, value: 1, easing: SPRING, mirrored: false },
    ]);
    assert.deepEqual(playSegments(t, false), [
      { to: 0.5, ms: 250, easing: STANDARD, mirrored: false },
      { to: 1, ms: 750, easing: STEPS2, mirrored: false },
    ]);
  });

  it("backwards: reversed, offsets flipped (1 - offset), each segment taking the easing of the segment it retraces", () => {
    assert.deepEqual(playFrames(t, true), [
      { offset: 0, value: 1, easing: STEPS2, mirrored: true }, // 1 -> 0.5 retraces 0.5 -> 1 (steps)
      { offset: 0.75, value: 0.5, easing: STANDARD, mirrored: true }, // 0.5 -> 0 retraces 0 -> 0.5 (standard)
      { offset: 1, value: 0, easing: STANDARD, mirrored: true }, // the last frame keeps its own: never used
    ]);
    assert.deepEqual(playSegments(t, true), [
      { to: 0.5, ms: 750, easing: STEPS2, mirrored: true },
      { to: 0, ms: 250, easing: STANDARD, mirrored: true },
    ]);
  });
});

// A steps segment is written as holds and jumps, one level per step, read at the MIDDLE of each step (so an edge,
// where floating point could land either side, is never read). Levels below are from steps(4) between 0 and 100.
describe("stepLevels", () => {
  const steps = (position: "end" | "start" | "both" | "none") => ({ kind: "steps" as const, count: 4, position });

  it("gives one level per step for each position (hand-computed)", () => {
    assert.deepEqual(stepLevels(steps("end"), false, 0, 100), [0, 25, 50, 75]); // jumps at the end of each step
    assert.deepEqual(stepLevels(steps("start"), false, 0, 100), [25, 50, 75, 100]); // jumps at the start
    assert.deepEqual(stepLevels(steps("both"), false, 0, 100), [20, 40, 60, 80]); // 5 levels, both ends jump
    const none = stepLevels(steps("none"), false, 0, 100); // 3 levels: neither end jumps
    [0, 100 / 3, 200 / 3, 100].forEach((v, i) => assertClose(none[i] as number, v, `level ${i}`));
  });

  it("works between any two values, including downwards", () => {
    assert.deepEqual(stepLevels(steps("end"), false, 100, 20), [100, 80, 60, 40]);
  });

  it("time-reverses when mirrored: end-steps played backwards look like start-steps, and the other way round", () => {
    assert.deepEqual(stepLevels(steps("end"), true, 0, 100), [25, 50, 75, 100]);
    assert.deepEqual(stepLevels(steps("start"), true, 0, 100), [0, 25, 50, 75]);
  });

  it("mixes colours channel by channel, rounding to whole channels", () => {
    // steps(2, end) from black to white: 0 then half way (127.5 rounds to 128).
    assert.deepEqual(stepLevels({ kind: "steps", count: 2, position: "end" }, false, { r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 }), [
      { r: 0, g: 0, b: 0 },
      { r: 128, g: 128, b: 128 },
    ]);
  });
});

// ---------- 2. SwiftUI ----------

describe("swiftTrack", () => {
  it("holds the start value for the delay, then plays (linear curves have no timingCurve)", () => {
    assert.deepEqual(swiftTrack(rtrack("opacity", { delayMs: 100 })), ["KeyframeTrack(\\.opacity) {", "  LinearKeyframe(0, duration: 0.1)", "  LinearKeyframe(1, duration: 0.2)", "}"]);
  });

  it("writes no hold without a delay, and jumps back to the start between plays", () => {
    assert.deepEqual(swiftTrack(rtrack("opacity", { iterations: 2 })), [
      "KeyframeTrack(\\.opacity) {",
      "  LinearKeyframe(1, duration: 0.2)",
      "  MoveKeyframe(0)", // a new play starts from the first keyframe again
      "  LinearKeyframe(1, duration: 0.2)",
      "}",
    ]);
  });

  it("writes a curve as UnitCurve.bezier, mirrored on the way back of an alternate (no jump needed)", () => {
    const frames: ResolvedKeyframe[] = [
      { offset: 0, value: 0, easing: STANDARD },
      { offset: 1, value: 1, easing: LINEAR },
    ];
    assert.deepEqual(swiftTrack(rtrack("opacity", { iterations: 2, direction: "alternate" }, frames)), [
      "KeyframeTrack(\\.opacity) {",
      "  LinearKeyframe(1, duration: 0.2, timingCurve: .bezier(startControlPoint: UnitPoint(x: 0.2, y: 0), endControlPoint: UnitPoint(x: 0, y: 1)))",
      "  LinearKeyframe(0, duration: 0.2, timingCurve: .bezier(startControlPoint: UnitPoint(x: 1, y: 0), endControlPoint: UnitPoint(x: 0.8, y: 1)))",
      "}",
    ]);
  });

  it("writes a spring as a SpringKeyframe with SwiftUI's own Spring(mass, stiffness, damping)", () => {
    const frames: ResolvedKeyframe[] = [
      { offset: 0, value: 0, easing: SPRING },
      { offset: 1, value: 1, easing: SPRING },
    ];
    assert.deepEqual(swiftTrack(rtrack("scale", { durationMs: 300 }, frames)), [
      "KeyframeTrack(\\.scale) {",
      "  SpringKeyframe(1, duration: 0.3, spring: Spring(mass: 1, stiffness: 170, damping: 26))",
      "}",
    ]);
  });

  it("writes steps as a jump and a hold per step, then a jump to the end", () => {
    const frames: ResolvedKeyframe[] = [
      { offset: 0, value: 0, easing: STEPS2 },
      { offset: 1, value: 1, easing: LINEAR },
    ];
    assert.deepEqual(swiftTrack(rtrack("opacity", { durationMs: 400 }, frames)), [
      "KeyframeTrack(\\.opacity) {",
      "  MoveKeyframe(0)",
      "  LinearKeyframe(0, duration: 0.2)", // each of the 2 steps holds for half of 400 ms
      "  MoveKeyframe(0.5)",
      "  LinearKeyframe(0.5, duration: 0.2)",
      "  MoveKeyframe(1)",
      "}",
    ]);
  });

  it("times each segment by its share of the duration", () => {
    const frames: ResolvedKeyframe[] = [
      { offset: 0, value: 0, easing: LINEAR },
      { offset: 0.25, value: 10, easing: LINEAR },
      { offset: 1, value: 40, easing: LINEAR },
    ];
    assert.deepEqual(swiftTrack(rtrack("x", { durationMs: 1000 }, frames)), ["KeyframeTrack(\\.x) {", "  LinearKeyframe(10, duration: 0.25)", "  LinearKeyframe(40, duration: 0.75)", "}"]);
  });

  it("writes a zero duration (a reduced-motion hold) as a single jump", () => {
    assert.deepEqual(swiftTrack(rtrack("x", { durationMs: 0 }, [
      { offset: 0, value: 0, easing: LINEAR },
      { offset: 1, value: 0, easing: LINEAR },
    ])), ["KeyframeTrack(\\.x) {", "  MoveKeyframe(0)", "}"]);
    assert.deepEqual(swiftTrack(rtrack("opacity", { durationMs: 0 })), ["KeyframeTrack(\\.opacity) {", "  MoveKeyframe(1)", "}"]);
  });

  // Regression test (fixed Dec 22 2026): the reduced-motion branch shares the full branch's values struct, so a held
  // track that starts somewhere else used to SLIDE there during its delay (a LinearKeyframe from -40 to 0 is motion).
  it("jumps to its start first when the values struct starts somewhere else, and only then", () => {
    const held: ResolvedKeyframe[] = [
      { offset: 0, value: 0, easing: LINEAR },
      { offset: 1, value: 0, easing: LINEAR },
    ];
    assert.deepEqual(swiftTrack(rtrack("x", { durationMs: 0, delayMs: 100 }, held), -40), [
      "KeyframeTrack(\\.x) {",
      "  MoveKeyframe(0)",
      "  LinearKeyframe(0, duration: 0.1)",
      "  MoveKeyframe(0)", // the zero-length hold itself (a jump to its value), as in every held track
      "}",
    ]);
    // Already there: no extra jump.
    assert.deepEqual(swiftTrack(rtrack("x", { durationMs: 0, delayMs: 100 }, held), 0), ["KeyframeTrack(\\.x) {", "  LinearKeyframe(0, duration: 0.1)", "  MoveKeyframe(0)", "}"]);
  });

  it("starts a reverse track from its LAST keyframe, delay hold included", () => {
    const frames: ResolvedKeyframe[] = [
      { offset: 0, value: -40, easing: LINEAR },
      { offset: 1, value: 0, easing: LINEAR },
    ];
    assert.deepEqual(swiftTrack(rtrack("x", { direction: "reverse", delayMs: 50 }, frames)), ["KeyframeTrack(\\.x) {", "  LinearKeyframe(0, duration: 0.05)", "  LinearKeyframe(-40, duration: 0.2)", "}"]);
  });

  it("writes one play of a forever loop (keyframeAnimator repeats it)", () => {
    assert.deepEqual(swiftTrack(rtrack("rotate", { iterations: Infinity }, [
      { offset: 0, value: 0, easing: LINEAR },
      { offset: 1, value: 360, easing: LINEAR },
    ])), ["KeyframeTrack(\\.rotate) {", "  LinearKeyframe(360, duration: 0.2)", "}"]);
  });

  it("writes both directions of a forever ALTERNATE loop, so each repeat goes there and back", () => {
    // Regression test (fixed Dec 22 2026): swiftTrack writes ONE play for any forever loop (plays = 1), so with `repeating: true` an alternate loop
    // plays 0 -> 1, jumps back to 0 and plays 0 -> 1 again, instead of 0 -> 1 -> 0 like the stage, CSS and Compose
    // (RepeatMode.Reverse). One repeat of an alternate loop is two plays: forwards, then backwards.
    assert.deepEqual(swiftTrack(rtrack("opacity", { iterations: Infinity, direction: "alternate" })), [
      "KeyframeTrack(\\.opacity) {",
      "  LinearKeyframe(1, duration: 0.2)",
      "  LinearKeyframe(0, duration: 0.2)",
      "}",
    ]);
  });
});

describe("toSwiftUI", () => {
  it("writes a one-track fade in full", () => {
    const out = toSwiftUI(spec({ tracks: [track("opacity", 0, 1, { easing: STANDARD })] }), tokens);
    const branch = [
      "      keyframeAnimator(initialValue: FadeInValues(), trigger: trigger) { content, value in",
      "        content",
      "          .opacity(value.opacity)",
      "      } keyframes: { _ in",
      "        KeyframeTrack(\\.opacity) {",
      "          LinearKeyframe(1, duration: 0.2, timingCurve: .bezier(startControlPoint: UnitPoint(x: 0.2, y: 0), endControlPoint: UnitPoint(x: 0, y: 1)))",
      "        }",
      "      }",
    ];
    assert.equal(
      out,
      [
        "// Fade in: SwiftUI, iOS 17 or later (keyframeAnimator).",
        "// Plays when it appears (page load, ad start). Made with the NotLinkedIn motion tools.",
        "// Uses the phone values; 1 CSS pixel is written as 1 point or dp.",
        "// Toggle `trigger` in .onAppear to play it.",
        "import SwiftUI",
        "",
        "struct FadeInValues {",
        "  var opacity: Double = 0",
        "}",
        "",
        "extension View {",
        "  /// Fade in. Pass reduceMotion from @Environment(\\.accessibilityReduceMotion).",
        "  @ViewBuilder",
        "  func fadeInMotion(trigger: Bool, reduceMotion: Bool) -> some View {",
        "    if reduceMotion {",
        ...branch,
        "    } else {",
        ...branch,
        "    }",
        "  }",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("declares each property once, typed, starting at its first track's first value (phone numbers)", () => {
    const out = toSwiftUI(
      spec({
        breakpoints: { tablet: { duration: 1, distance: 1 }, phone: { duration: 1, distance: 0.5 } },
        tracks: [
          track("opacity", 0, 1),
          track("opacity", 0.5, 1), // a second opacity track: no second var, and the first track's start wins
          track("backgroundColor", { color: "#ff8000" }, { color: "#1d4ed8" }),
          track("radius", { token: "distance-md", factor: 2 }, 0),
          track("x", -40, 0), // phone distance 0.5: -20 points
          track("y", 0, 24, { direction: "reverse" }), // plays backwards: starts at its last keyframe (24 x 0.5)
          track("scaleX", 0, 1),
        ],
      }),
      tokens,
    );
    assert.deepEqual(between(out, "struct FadeInValues {", "}"), [
      "  var opacity: Double = 0",
      // 128 / 255 = 0.50196..., written to 4 decimals.
      "  var backgroundColor: Color.Resolved = Color.Resolved(colorSpace: .sRGB, red: 1, green: 0.502, blue: 0)",
      "  var radius: CGFloat = 32",
      "  var x: CGFloat = -20",
      "  var y: CGFloat = 12",
      "  var scaleX: Double = 0",
    ]);
  });

  it("adds the InsetRect shape only when a clip edge is animated", () => {
    const clipped = toSwiftUI(spec({ tracks: [track("clipLeft", 100, 0)] }), tokens);
    assert.ok(clipped.includes("struct InsetRect: Shape {"));
    assert.ok(clipped.includes("          .clipShape(InsetRect(top: 0, right: 0, bottom: 0, left: value.clipLeft))\n"));
    assert.ok(!toSwiftUI(spec({ tracks: [track("opacity", 0, 1)] }), tokens).includes("InsetRect"));
  });

  it("applies each property with its modifier, in a fixed order, about the transform origin", () => {
    const out = toSwiftUI(
      spec({
        origin: { x: 50, y: 0 },
        tracks: [
          track("y", 0, 24),
          track("rotate", 0, 90),
          track("scaleY", 0, 1),
          track("scale", 0.5, 1),
          track("skewX", 10, 0),
          track("saturate", 0, 1),
          track("brightness", 2, 1),
          track("color", { color: "#000000" }, { color: "#ffffff" }),
        ],
      }),
      tokens,
    );
    assert.deepEqual(between(out, "      keyframeAnimator(initialValue: FadeInValues(), trigger: trigger) { content, value in", "      } keyframes: { _ in"), [
      "        content",
      "          .foregroundStyle(Color(value.color))",
      // SwiftUI's brightness ADDS (0 is no change); CSS multiplies (1 is no change).
      "          .brightness(value.brightness - 1) // SwiftUI adds brightness; CSS multiplies, so 1 means no change",
      "          .saturation(value.saturate)",
      "          .transformEffect(CGAffineTransform(a: 1, b: 0, c: tan(value.skewX * .pi / 180), d: 1, tx: 0, ty: 0)) // skews from the top-left corner",
      // scale multiplies both axes; scaleY only the y axis.
      "          .scaleEffect(x: value.scale, y: value.scale * value.scaleY, anchor: UnitPoint(x: 0.5, y: 0))",
      "          .rotationEffect(.degrees(value.rotate), anchor: UnitPoint(x: 0.5, y: 0))",
      "          .offset(x: 0, y: value.y)",
    ]);
  });

  it("applies the other properties, with 0 or 1 for the axes and edges nothing animates", () => {
    const out = toSwiftUI(
      spec({
        tracks: [
          track("x", -40, 0),
          track("scaleX", 0, 1),
          track("skewY", 10, 0),
          track("blur", 8, 0),
          track("clipTop", 100, 0),
          track("radius", 48, 0),
          track("backgroundColor", { color: "#ff8000" }, { color: "#1d4ed8" }),
          track("opacity", 0, 1),
        ],
      }),
      tokens,
    );
    assert.deepEqual(between(out, "      keyframeAnimator(initialValue: FadeInValues(), trigger: trigger) { content, value in", "      } keyframes: { _ in"), [
      "        content",
      "          .opacity(value.opacity)",
      "          .background(Color(value.backgroundColor))",
      "          .clipShape(RoundedRectangle(cornerRadius: value.radius))",
      "          .clipShape(InsetRect(top: value.clipTop, right: 0, bottom: 0, left: 0))",
      "          .blur(radius: value.blur)",
      "          .transformEffect(CGAffineTransform(a: 1, b: tan(value.skewY * .pi / 180), c: 0, d: 1, tx: 0, ty: 0)) // skews from the top-left corner",
      "          .scaleEffect(x: value.scaleX, y: 1, anchor: UnitPoint(x: 0.5, y: 0.5))",
      "          .offset(x: value.x, y: 0)",
    ]);
  });

  it("writes the reduced-motion branch from the reduced spec: movement jumps to its end", () => {
    const out = toSwiftUI(spec({ reduced: "fade", tracks: [track("x", -40, 0, { duration: 400 })] }), tokens);
    const reduced = between(out, "    if reduceMotion {", "    } else {");
    assert.ok(reduced.includes("        KeyframeTrack(\\.x) {"));
    assert.ok(reduced.includes("          MoveKeyframe(0)"));
    assert.ok(!reduced.some((line) => line.includes("LinearKeyframe")));
    // The full branch still slides.
    assert.ok(out.includes("          LinearKeyframe(0, duration: 0.4)\n"));
  });

  it("repeats on its own when a track loops forever, and says so", () => {
    const out = toSwiftUI(spec({ name: "Spin", reduced: "keep", tracks: [track("rotate", 0, 360, { iterations: "infinite" })] }), tokens);
    assert.ok(out.includes("// Toggle `trigger` in .onAppear to play it. It loops forever, so it starts on its own.\n"));
    assert.ok(out.includes("      keyframeAnimator(initialValue: SpinValues(), repeating: true) { content, value in\n"));
    assert.ok(!out.includes("trigger: trigger"));
  });

  it("does not loop the reduced-motion branch, whose forever loops play once", () => {
    // Regression test (fixed Dec 22 2026): toSwiftUI picks ONE animator line from the full spec (`loops`) and uses it in both branches. reducedSpec
    // turns every forever loop into a single play (or a zero-length hold), so the reduce-motion branch should be
    // played by the trigger, not `repeating: true` (which would replay a one-off fade, or a zero-length hold, forever
    // for exactly the people who asked for less motion).
    const out = toSwiftUI(spec({ name: "Spin", reduced: "fade", tracks: [track("rotate", 0, 360, { iterations: "infinite" })] }), tokens);
    assert.equal(between(out, "    if reduceMotion {", "    } else {")[0], "      keyframeAnimator(initialValue: SpinValues(), trigger: trigger) { content, value in");
    assert.equal(between(out, "    } else {", "    }")[0], "      keyframeAnimator(initialValue: SpinValues(), repeating: true) { content, value in");
  });

  it("names the struct and function from the name, prefixed when it starts with a digit", () => {
    const out = toSwiftUI(spec({ name: "3d flip", trigger: "hover", tracks: [track("rotate", 0, 180)] }), tokens);
    assert.ok(out.includes("struct Motion3dFlipValues {"));
    assert.ok(out.includes("  func motion3dFlipMotion(trigger: Bool, reduceMotion: Bool) -> some View {"));
    assert.ok(out.includes("// Toggle `trigger` in .onHover when the pointer enters (iPad and Mac).\n"));
  });

  it("refuses a spec that fails the gate", () => {
    assert.throws(() => toSwiftUI({ ...spec(), trigger: "click" as MotionSpec["trigger"] }, tokens), RangeError);
  });
});

// ---------- 3. Jetpack Compose ----------

describe("kotlinEasing", () => {
  it("writes a straight line as LinearEasing and a curve as CubicBezierEasing with all four numbers", () => {
    assert.equal(kotlinEasing(LINEAR, false), "LinearEasing");
    assert.equal(kotlinEasing({ kind: "bezier", points: [0.3, 0.3, 0.7, 0.7] }, false), "LinearEasing"); // still a line
    assert.equal(kotlinEasing(STANDARD, false), "CubicBezierEasing(0.2f, 0f, 0f, 1f)");
    assert.equal(kotlinEasing({ kind: "bezier", points: [0.34, 1.56, 0.64, 1] }, false), "CubicBezierEasing(0.34f, 1.56f, 0.64f, 1f)");
  });

  it("mirrors a curve by its points", () => {
    assert.equal(kotlinEasing(STANDARD, true), "CubicBezierEasing(1f, 0f, 0.8f, 1f)");
    assert.equal(kotlinEasing(LINEAR, true), "LinearEasing");
  });

  it("writes steps as an Easing lambda for each position", () => {
    const steps = (position: "end" | "start" | "both" | "none") => kotlinEasing({ kind: "steps", count: 3, position }, false);
    assert.equal(steps("end"), "Easing { f -> if (f >= 1f) 1f else floor(f * 3) / 3f }");
    assert.equal(steps("start"), "Easing { f -> if (f >= 1f) 1f else minOf(1f, (floor(f * 3) + 1f) / 3f) }");
    assert.equal(steps("both"), "Easing { f -> if (f >= 1f) 1f else (floor(f * 3) + 1f) / 4f }");
    assert.equal(steps("none"), "Easing { f -> if (f >= 1f) 1f else floor(f * 3) / 2f }");
  });

  it("writes a spring as springEasing, and wraps steps and springs in a time-reversing Easing when mirrored", () => {
    assert.equal(kotlinEasing(SPRING, false), "springEasing(170f, 26f, 1f)");
    assert.equal(kotlinEasing(SPRING, true), "Easing { f -> 1f - (springEasing(170f, 26f, 1f)).transform(1f - f) }");
    assert.equal(kotlinEasing(STEPS2, true), "Easing { f -> 1f - (Easing { f -> if (f >= 1f) 1f else floor(f * 2) / 2f }).transform(1f - f) }");
  });
});

describe("composeTrack", () => {
  it("snaps to the start, then animates one play with a keyframes spec", () => {
    assert.deepEqual(composeTrack(rtrack("opacity"), "opacity"), [
      "opacity.snapTo(0f)",
      "opacity.animateTo(",
      "  targetValue = 1f,",
      "  animationSpec = keyframes {",
      "    durationMillis = 200",
      "    0f at 0 using LinearEasing", // each keyframe but the last, with the easing of the segment it starts
      "  }",
      ")",
    ]);
  });

  it("waits for the delay in whole milliseconds and places each keyframe at its time", () => {
    const out = composeTrack(rtrack("opacity", { durationMs: 999.6, delayMs: 12.6 }, THREE), "opacity");
    assert.deepEqual(out.slice(0, 2), ["opacity.snapTo(0f)", "delay(13)"]);
    assert.deepEqual(out.slice(4, 8), [
      "  animationSpec = keyframes {",
      "    durationMillis = 1000", // 999.6 rounded
      "    0f at 0 using CubicBezierEasing(0.2f, 0f, 0f, 1f)",
      "    0.5f at 250 using Easing { f -> if (f >= 1f) 1f else floor(f * 2) / 2f }",
    ]);
  });

  it("repeats a few plays with repeatable(iterations, keyframes, Restart), trailing commas and all", () => {
    assert.deepEqual(composeTrack(rtrack("x", { durationMs: 400, iterations: 3 }, [
      { offset: 0, value: -40, easing: LINEAR },
      { offset: 1, value: 0, easing: LINEAR },
    ]), "x"), [
      "x.snapTo(-40f)",
      "x.animateTo(",
      "  targetValue = 0f,",
      "  animationSpec = repeatable(",
      "    iterations = 3,",
      "    animation = keyframes {",
      "      durationMillis = 400",
      "      -40f at 0 using LinearEasing",
      "    },",
      "    repeatMode = RepeatMode.Restart,",
      "  )",
      ")",
    ]);
  });

  it("plays alternate with RepeatMode.Reverse, and jumps back to the start after an even number of plays", () => {
    // Two plays there and back end at the START, but Compose leaves the value on the target: one extra snapTo.
    const even = composeTrack(rtrack("opacity", { iterations: 2, direction: "alternate" }), "opacity");
    assert.ok(even.includes("    repeatMode = RepeatMode.Reverse,"));
    assert.equal(even.at(-1), "opacity.snapTo(0f)");
    assert.equal(even.at(-2), ")");
    // Three plays end on the target: no extra jump.
    const odd = composeTrack(rtrack("opacity", { iterations: 3, direction: "alternate" }), "opacity");
    assert.ok(odd.includes("    iterations = 3,"));
    assert.equal(odd.at(-1), ")");
  });

  it("starts alternate-reverse backwards, and ends on the right value for an even and an odd count", () => {
    const two = composeTrack(rtrack("opacity", { iterations: 2, direction: "alternate-reverse" }), "opacity");
    assert.equal(two[0], "opacity.snapTo(1f)"); // starts at the last keyframe
    assert.ok(two.includes("  targetValue = 0f,"));
    assert.equal(two.at(-1), "opacity.snapTo(1f)"); // back then forth: ends at 1, not at the target 0
    // One backwards play ends on its target: a plain keyframes spec, no extra jump.
    const one = composeTrack(rtrack("opacity", { iterations: 1, direction: "alternate-reverse" }), "opacity");
    assert.deepEqual(one, ["opacity.snapTo(1f)", "opacity.animateTo(", "  targetValue = 0f,", "  animationSpec = keyframes {", "    durationMillis = 200", "    1f at 0 using LinearEasing", "  }", ")"]);
  });

  it("plays reverse as reversed keyframes with flipped times and mirrored easings", () => {
    assert.deepEqual(composeTrack(rtrack("opacity", { durationMs: 1000, iterations: 2, direction: "reverse" }, THREE), "opacity"), [
      "opacity.snapTo(1f)",
      "opacity.animateTo(",
      "  targetValue = 0f,",
      "  animationSpec = repeatable(",
      "    iterations = 2,",
      "    animation = keyframes {",
      "      durationMillis = 1000",
      // 1 -> 0.5 retraces the steps segment, time-reversed; 0.5 -> 0 retraces the standard curve, mirrored.
      "      1f at 0 using Easing { f -> 1f - (Easing { f -> if (f >= 1f) 1f else floor(f * 2) / 2f }).transform(1f - f) }",
      "      0.5f at 750 using CubicBezierEasing(1f, 0f, 0.8f, 1f)",
      "    },",
      "    repeatMode = RepeatMode.Restart,", // not Reverse: every play runs backwards, none forwards
      "  )",
      ")",
    ]);
  });

  it("loops forever with infiniteRepeatable (Reverse for alternate) and no jump after it", () => {
    assert.deepEqual(composeTrack(rtrack("rotate", { iterations: Infinity, direction: "alternate" }, [
      { offset: 0, value: 0, easing: LINEAR },
      { offset: 1, value: 360, easing: LINEAR },
    ]), "rotate"), [
      "rotate.snapTo(0f)",
      "rotate.animateTo(",
      "  targetValue = 360f,",
      "  animationSpec = infiniteRepeatable(",
      "    animation = keyframes {",
      "      durationMillis = 200",
      "      0f at 0 using LinearEasing",
      "    },",
      "    repeatMode = RepeatMode.Reverse,",
      "  )",
      ")",
    ]);
  });

  it("jumps straight to the end for a zero duration, without a second jump when it already starts there", () => {
    const hold: ResolvedKeyframe[] = [
      { offset: 0, value: 0, easing: LINEAR },
      { offset: 1, value: 0, easing: LINEAR },
    ];
    assert.deepEqual(composeTrack(rtrack("x", { durationMs: 0 }, hold), "x"), ["x.snapTo(0f)"]);
    assert.deepEqual(composeTrack(rtrack("x", { durationMs: 0, delayMs: 50 }, hold), "x"), ["x.snapTo(0f)", "delay(50)"]);
    assert.deepEqual(composeTrack(rtrack("opacity", { durationMs: 0 }), "opacity"), ["opacity.snapTo(0f)", "opacity.snapTo(1f)"]);
  });

  it("writes colours as Color(0xFFRRGGBB)", () => {
    const out = composeTrack(rtrack("backgroundColor", {}, [
      { offset: 0, value: { r: 255, g: 128, b: 0 }, easing: LINEAR },
      { offset: 1, value: { r: 29, g: 78, b: 216 }, easing: LINEAR },
    ]), "backgroundColor");
    assert.equal(out[0], "backgroundColor.snapTo(Color(0xFFFF8000))");
    assert.equal(out[2], "  targetValue = Color(0xFF1D4ED8),");
  });
});

describe("toCompose", () => {
  it("writes a one-track fade in full", () => {
    const out = toCompose(spec({ tracks: [track("opacity", 0, 1, { easing: STANDARD })] }), tokens);
    const launch = [
      "      launch {",
      "        opacity.snapTo(0f)",
      "        opacity.animateTo(",
      "          targetValue = 1f,",
      "          animationSpec = keyframes {",
      "            durationMillis = 200",
      "            0f at 0 using CubicBezierEasing(0.2f, 0f, 0f, 1f)",
      "          }",
      "        )",
      "      }",
    ];
    assert.equal(
      out,
      [
        "// Fade in: Jetpack Compose (androidx.compose.animation.core).",
        "// Plays when it appears (page load, ad start). Made with the NotLinkedIn motion tools.",
        "// Uses the phone values; 1 CSS pixel is written as 1 point or dp.",
        "// Change `trigger` to play it (for example a counter you increase on press, toggle or first composition).",
        "",
        "@Composable",
        "fun Modifier.fadeInMotion(trigger: Any?, reduceMotion: Boolean): Modifier {",
        "  val opacity = remember { Animatable(0f) }",
        "  LaunchedEffect(trigger, reduceMotion) {",
        "    if (reduceMotion) {",
        ...launch,
        "    } else {",
        ...launch,
        "    }",
        "  }",
        "  return this",
        "    .graphicsLayer {",
        "      transformOrigin = TransformOrigin(0.5f, 0.5f)",
        "      alpha = opacity.value",
        "    }",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("keeps one Animatable per property, starting at its first track's first value (phone numbers)", () => {
    const out = toCompose(
      spec({
        breakpoints: { tablet: { duration: 1, distance: 1 }, phone: { duration: 1, distance: 0.5 } },
        tracks: [track("x", -40, 0), track("x", 10, 0), track("backgroundColor", { color: "#ff8000" }, { color: "#1d4ed8" })],
      }),
      tokens,
    );
    assert.deepEqual(
      out.split("\n").filter((line) => line.includes("remember {")),
      ["  val x = remember { Animatable(-20f) }", "  val backgroundColor = remember { Animatable(Color(0xFFFF8000)) }"],
    );
    // But every track gets its own launch (both x tracks play).
    assert.equal(out.split("\n").filter((line) => line === "      launch {").length, 6);
  });

  it("adds the springEasing helper only when a spring is used", () => {
    const withSpring = toCompose(spec({ tracks: [track("opacity", 0, 1, { easing: SPRING })] }), tokens);
    assert.ok(withSpring.includes("\nfun springEasing(stiffness: Float, damping: Float, mass: Float): Easing {\n"));
    assert.ok(withSpring.includes("using springEasing(170f, 26f, 1f)"));
    assert.ok(!toCompose(spec({ tracks: [track("opacity", 0, 1)] }), tokens).includes("springEasing"));
  });

  it("shows the transform, alpha and clip in one graphicsLayer about the origin", () => {
    const out = toCompose(
      spec({
        origin: { x: 50, y: 0 },
        tracks: [
          track("clipTop", 100, 0),
          track("clipLeft", 100, 0),
          track("opacity", 0, 1),
          track("scaleX", 0, 1),
          track("scale", 0.5, 1),
          track("rotate", 0, 90),
          track("y", 24, 0),
          track("x", -40, 0),
        ],
      }),
      tokens,
    );
    assert.deepEqual(between(out, "  return this", "}"), [
      "    .graphicsLayer {",
      "      transformOrigin = TransformOrigin(0.5f, 0f)",
      "      translationX = x.value.dp.toPx()",
      "      translationY = y.value.dp.toPx()",
      "      rotationZ = rotate.value",
      "      scaleX = scale.value * scaleX.value",
      "      scaleY = scale.value",
      "      alpha = opacity.value",
      "      clip = true",
      // Edges nothing animates are 0f; right and bottom are measured from their own side.
      "      shape = GenericShape { size, _ -> addRect(Rect(size.width * clipLeft.value / 100f, size.height * clipTop.value / 100f, size.width * (1f - 0f / 100f), size.height * (1f - 0f / 100f))) }",
      "    }",
    ]);
  });

  it("scales only the y axis for a scaleY track", () => {
    const out = toCompose(spec({ tracks: [track("scaleY", 0, 1)] }), tokens);
    assert.ok(out.includes("      scaleY = scaleY.value\n"));
    assert.ok(!out.includes("scaleX ="));
  });

  it("uses plain modifiers for radius, blur and background, and lists what Compose has no modifier for", () => {
    const out = toCompose(
      spec({
        tracks: [
          track("color", { color: "#000000" }, { color: "#ffffff" }),
          track("saturate", 0, 1),
          track("brightness", 2, 1),
          track("skewX", 10, 0),
          track("backgroundColor", { color: "#ff8000" }, { color: "#1d4ed8" }),
          track("blur", 8, 0),
          track("radius", 48, 0),
        ],
      }),
      tokens,
    );
    assert.deepEqual(out.slice(out.indexOf("  return this\n")).split("\n"), [
      "  return this", // no graphicsLayer: nothing here belongs in one
      "    .clip(RoundedCornerShape(radius.value.dp))",
      "    .blur(blur.value.dp) // Android 12 or later",
      "    .background(backgroundColor.value)",
      "    // Not a Modifier in Compose; read the values and apply them your own way: skewX.value, brightness.value, saturate.value, color.value (color is the text colour).",
      "}",
      "",
    ]);
  });

  it("explains 'color' only when it is in the list", () => {
    const out = toCompose(spec({ tracks: [track("skewY", 10, 0)] }), tokens);
    assert.ok(out.includes("    // Not a Modifier in Compose; read the values and apply them your own way: skewY.value.\n"));
  });

  it("plays the reduced spec when reduceMotion is set: movement jumps, fades still play", () => {
    const out = toCompose(spec({ reduced: "fade", tracks: [track("x", -40, 0, { delay: 100 }), track("opacity", 0, 1)] }), tokens);
    assert.deepEqual(between(out, "    if (reduceMotion) {", "    } else {").slice(0, 4), ["      launch {", "        x.snapTo(0f)", "        delay(100)", "      }"]);
  });

  it("names the function from the name, prefixed when it starts with a digit", () => {
    assert.ok(toCompose(spec({ name: "3d flip", tracks: [track("rotate", 0, 180)] }), tokens).includes("fun Modifier.motion3dFlipMotion(trigger: Any?, reduceMotion: Boolean): Modifier {"));
  });

  it("refuses a spec that fails the gate", () => {
    assert.throws(() => toCompose({ ...spec(), tracks: [track("opacity", 0, 2)] }, tokens), RangeError);
  });
});
