// Tests for src/lib/motion-spec.ts: the animation model of the motion tools (/resources/motion-tools).
//
// What is protected here, and why it matters:
//   - THE GATE (`parseMotionSpec`). A spec ends up in a `style` attribute and in code people paste into their own
//     projects, and it can be imported from a file somebody else wrote. Every rejection is tested on BOTH sides of its
//     boundary and with the exact error code (and the index of the bad track), so a loosened limit or a swapped code
//     fails loudly.
//   - RESOLVING (`resolveSpec`): tokens become numbers, breakpoints scale times and ONLY on-screen distances.
//   - SAMPLING (`sampleTrack`, `sampleSpec`): the stage draws from these, and the exported CSS must do the same thing,
//     so they follow CSS animation semantics (delay, fill, direction, iteration boundaries, zero durations).
//   - DRAWING (`frameStyle`): the exact CSS text for one frame, in the same transform order as the export.
//   - REDUCED MOTION (`reducedSpec`): people who ask their system for less motion must not get the movement.
//
// Every expected number is HAND-COMPUTED and written as a literal. Most sampling tests use the linear curve
// [0, 0, 1, 1], where "value at progress p" is simply a + (b - a) * p. The few curved values (ease-in, an overshooting
// curve) were worked out by a throw-away Python script that solves the Bezier by bisection, independently of easing.ts.
// None of them is produced by the code under test.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Easing } from "./easing.ts";
import { MOTION_SAMPLE, motionTokenValues } from "./motion-tokens.ts";
import {
  BREAKPOINT_DISTANCE_FACTOR,
  BREAKPOINT_DURATION_FACTOR,
  BREAKPOINTS,
  DIRECTIONS,
  FILLS,
  MAX_DELAY_MS,
  MAX_DURATION_MS,
  MAX_ITERATIONS,
  MAX_KEYFRAMES,
  MAX_SPEC_NAME_LENGTH,
  MAX_TOKEN_FACTOR,
  MAX_TRACKS,
  MOTION_SPEC_VERSION,
  PROPERTIES,
  REDUCED_STRATEGIES,
  SPEC_ERRORS,
  TRIGGERS,
  activeMs,
  blankSpec,
  blankTrack,
  endValue,
  factorsFor,
  frameStyle,
  hexToRgb,
  parseMotionSpec,
  propertyById,
  reducedSpec,
  resolveSpec,
  sampleSpec,
  sampleTrack,
  specErrorMessage,
  totalMs,
  valueAtProgress,
  type MotionSpec,
  type PropertyInfo,
  type ResolvedSpec,
  type ResolvedTrack,
  type ResolvedValue,
  type SpecErrorCode,
  type Track,
} from "./motion-spec.ts";
import { assertClose } from "./test-helpers.ts";

// ---------- Fixtures ----------

// The straight-line curve: progress out equals time in, so expected values are plain arithmetic.
const LINEAR: Easing = { kind: "bezier", points: [0, 0, 1, 1] };
// CSS `ease-in`. Hand value (bisection script): y(0.5) = 0.31535681257253945.
const EASE_IN: Easing = { kind: "bezier", points: [0.42, 0, 1, 1] };
// The token set's ease-overshoot curve. Hand value: y(0.5) = 1.087400670218698 (goes past 1).
const OVERSHOOT: Easing = { kind: "bezier", points: [0.34, 1.56, 0.64, 1] };
// CSS steps(2, jump-end): 0 for the first half of the segment, 0.5 for the second half, 1 at the very end.
const TWO_STEPS: Easing = { kind: "steps", count: 2, position: "end" };

// The property's info, failing the test (not silently) if the id is unknown.
function prop(id: string): PropertyInfo {
  const info = propertyById(id);
  if (info === undefined) throw new Error(`no property ${id}`);
  return info;
}

// A resolved track built BY HAND (no resolveSpec involved), so the sampler is tested on its own. Defaults: one play of
// 1000 ms, no delay, normal direction, fill both, linear easing on every keyframe.
type Frame = [offset: number, value: ResolvedValue, easing?: Easing];
function track(id: string, frames: Frame[], over: Partial<Omit<ResolvedTrack, "property" | "keyframes">> = {}): ResolvedTrack {
  return {
    property: prop(id),
    keyframes: frames.map(([offset, value, easing]) => ({ offset, value, easing: easing ?? LINEAR })),
    durationMs: 1000,
    delayMs: 0,
    iterations: 1,
    direction: "normal",
    fill: "both",
    ...over,
  };
}
// The usual opacity 0 -> 1 track.
const fade = (over: Partial<Omit<ResolvedTrack, "property" | "keyframes">> = {}) =>
  track("opacity", [
    [0, 0],
    [1, 1],
  ], over);

// A sampled value that must be a number (and not null or a colour).
function num(value: ResolvedValue | null): number {
  assert.equal(typeof value, "number", `expected a number, got ${JSON.stringify(value)}`);
  return value as number;
}

// A raw (not yet gated) track and spec that pass the gate; each test changes ONE thing.
function rawTrack(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    property: "opacity",
    keyframes: [
      { offset: 0, value: 0 },
      { offset: 1, value: 1 },
    ],
    duration: 250,
    delay: 0,
    easing: { kind: "bezier", points: [0.2, 0, 0, 1] },
    iterations: 1,
    direction: "normal",
    fill: "both",
    ...over,
  };
}
function rawSpec(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    name: "Card pop",
    trigger: "load",
    origin: { x: 50, y: 50 },
    tracks: [rawTrack()],
    breakpoints: { tablet: { duration: 1, distance: 1 }, phone: { duration: 0.8, distance: 0.5 } },
    reduced: "fade",
    ...over,
  };
}
// A spec with one track whose keyframe values are `values` (offsets spread evenly from 0 to 1).
function withValues(property: string, values: unknown[]): Record<string, unknown> {
  const keyframes = values.map((value, i) => ({ offset: i / (values.length - 1), value }));
  return rawSpec({ tracks: [rawTrack({ property, keyframes })] });
}

function passes(input: unknown): MotionSpec {
  const result = parseMotionSpec(input);
  assert.ok(result.ok, `expected the spec to pass, got ${JSON.stringify(result)}`);
  return result.spec;
}
function fails(input: unknown, error: SpecErrorCode, track?: number): void {
  assert.deepEqual(parseMotionSpec(input), track === undefined ? { ok: false, error } : { ok: false, error, track });
}

// ---------- Policy numbers and fixed lists ----------

describe("policy numbers", () => {
  it("are pinned as literals (changing one is a decision, not a refactor)", () => {
    assert.equal(MOTION_SPEC_VERSION, 1);
    assert.equal(MAX_TRACKS, 12);
    assert.equal(MAX_KEYFRAMES, 10);
    assert.equal(MAX_DURATION_MS, 10000); // one play: 10 s
    assert.equal(MAX_DELAY_MS, 10000);
    assert.equal(MAX_ITERATIONS, 20);
    assert.equal(MAX_SPEC_NAME_LENGTH, 40);
    assert.equal(MAX_TOKEN_FACTOR, 10);
    assert.deepEqual(BREAKPOINT_DURATION_FACTOR, { min: 0.25, max: 2 });
    assert.deepEqual(BREAKPOINT_DISTANCE_FACTOR, { min: 0, max: 2 });
  });

  it("lists the triggers, directions, fills and reduced-motion choices the exporters understand", () => {
    assert.deepEqual(
      TRIGGERS.map((t) => t.id),
      ["load", "hover", "press", "focus", "toggle", "in-view"],
    );
    assert.deepEqual([...DIRECTIONS], ["normal", "reverse", "alternate", "alternate-reverse"]);
    assert.deepEqual([...FILLS], ["none", "forwards", "backwards", "both"]);
    assert.deepEqual(
      REDUCED_STRATEGIES.map((r) => r.id),
      ["fade", "static", "keep"],
    );
  });

  it("matches Tailwind's sm (640) and lg (1024) breakpoints", () => {
    assert.deepEqual(
      BREAKPOINTS.map((b) => [b.id, b.maxWidth]),
      [
        ["desktop", null],
        ["tablet", 1023],
        ["phone", 639],
      ],
    );
  });
});

// The per-property ranges, token kinds and flags, written out by hand. The gate, reduced motion and the safety checks
// all read these, so they are pinned here: a range that silently widens would let a typo throw an element off screen.
const RANGES: Record<string, [min: number, max: number]> = {
  opacity: [0, 1],
  x: [-2000, 2000],
  y: [-2000, 2000],
  scale: [0, 5],
  scaleX: [-5, 5],
  scaleY: [-5, 5],
  rotate: [-1080, 1080],
  skewX: [-80, 80],
  skewY: [-80, 80],
  blur: [0, 100],
  brightness: [0, 3],
  saturate: [0, 3],
  clipLeft: [0, 100],
  clipRight: [0, 100],
  clipTop: [0, 100],
  clipBottom: [0, 100],
  radius: [0, 500],
};

describe("PROPERTIES", () => {
  it("are exactly the known ids, in order (the drift check for every table below)", () => {
    assert.deepEqual(
      PROPERTIES.map((p) => p.id),
      [...Object.keys(RANGES), "backgroundColor", "color"],
    );
  });

  it("mark only slides, zooms, spins and skews as movement, and only x and y as on-screen distance", () => {
    assert.deepEqual(
      PROPERTIES.filter((p) => p.movement).map((p) => p.id),
      ["x", "y", "scale", "scaleX", "scaleY", "rotate", "skewX", "skewY"],
    );
    assert.deepEqual(
      PROPERTIES.filter((p) => p.distance).map((p) => p.id),
      ["x", "y"],
    );
  });

  it("allow tokens only where a token kind fits (distances for lengths, numbers for plain numbers)", () => {
    assert.deepEqual(
      PROPERTIES.filter((p) => p.tokens !== undefined).map((p) => [p.id, p.tokens]),
      [
        ["opacity", "numbers"],
        ["x", "distances"],
        ["y", "distances"],
        ["scale", "numbers"],
        ["scaleX", "numbers"],
        ["scaleY", "numbers"],
        ["blur", "distances"],
        ["brightness", "numbers"],
        ["saturate", "numbers"],
        ["radius", "distances"],
      ],
    );
  });

  it("propertyById finds own ids only (never an Object.prototype name or a non-string)", () => {
    assert.equal(propertyById("rotate")?.unit, "deg");
    assert.equal(propertyById("constructor"), undefined);
    assert.equal(propertyById("toString"), undefined);
    assert.equal(propertyById(5), undefined);
    assert.equal(propertyById(undefined), undefined);
  });
});

// ---------- The gate ----------

describe("parseMotionSpec: the whole spec", () => {
  it("passes a well-formed spec", () => {
    passes(rawSpec());
  });

  it("rejects anything that is not a plain object as not-a-spec", () => {
    for (const input of [null, undefined, [], "spec", 5, true]) fails(input, "not-a-spec");
  });

  it("reads version 1 only", () => {
    fails(rawSpec({ version: 2 }), "bad-version");
    fails(rawSpec({ version: "1" }), "bad-version");
    fails(rawSpec({ version: undefined }), "bad-version");
  });

  it("reports the FIRST problem (a bad name is found before a bad trigger)", () => {
    fails(rawSpec({ name: "", trigger: "click" }), "bad-name");
  });

  it("returns a clean copy: unknown fields at every level are dropped", () => {
    const input = rawSpec({
      extra: "<script>",
      origin: { x: 10, y: 90, z: 3 },
      tracks: [
        rawTrack({
          note: "drop me",
          keyframes: [
            { offset: 0, value: { token: "scale-enter", factor: 1, unit: "px" }, easing: { token: "ease-enter", x: 1 }, note: 1 },
            { offset: 1, value: 1 },
          ],
          duration: { token: "duration-md", factor: 3 },
          delay: { token: "delay-md", extra: true },
          easing: { kind: "bezier", points: [0.2, 0, 0, 1], label: "standard" },
        }),
      ],
      breakpoints: { tablet: { duration: 1, distance: 1, speed: 9 }, phone: { duration: 0.5, distance: 0 }, watch: {} },
    });
    const spec = passes(input);
    assert.deepEqual(spec, {
      version: 1,
      name: "Card pop",
      trigger: "load",
      origin: { x: 10, y: 90 },
      tracks: [
        {
          property: "opacity",
          keyframes: [
            { offset: 0, value: { token: "scale-enter", factor: 1 }, easing: { token: "ease-enter" } },
            { offset: 1, value: 1 },
          ],
          // A time token never carries a factor (only values do).
          duration: { token: "duration-md" },
          delay: { token: "delay-md" },
          easing: { kind: "bezier", points: [0.2, 0, 0, 1] },
          iterations: 1,
          direction: "normal",
          fill: "both",
        },
      ],
      breakpoints: { tablet: { duration: 1, distance: 1 }, phone: { duration: 0.5, distance: 0 } },
      reduced: "fade",
    });
    // A keyframe with no easing of its own has no `easing` key at all (it uses the track's).
    assert.equal("easing" in spec.tracks[0].keyframes[1], false);
  });

  it("returns a copy, not the input (later edits to the input don't leak into the spec)", () => {
    const input = rawSpec();
    const spec = passes(input);
    (input.origin as { x: number }).x = 99;
    ((input.tracks as Record<string, unknown>[])[0].keyframes as { value: number }[])[1].value = 0.5;
    assert.equal(spec.origin.x, 50);
    assert.equal(spec.tracks[0].keyframes[1].value, 1);
  });
});

describe("parseMotionSpec: name", () => {
  it("accepts 1 to 40 characters of letters, digits, spaces and . _ , & ( ) ' -", () => {
    passes(rawSpec({ name: "a" }));
    passes(rawSpec({ name: "a".repeat(40) }));
    passes(rawSpec({ name: "Café & co. (v2), Tom's_pop-in" }));
  });

  it("rejects an empty, too long, untrimmed or non-text name", () => {
    fails(rawSpec({ name: "" }), "bad-name");
    fails(rawSpec({ name: "a".repeat(41) }), "bad-name");
    fails(rawSpec({ name: " Card" }), "bad-name");
    fails(rawSpec({ name: "Card " }), "bad-name");
    fails(rawSpec({ name: 42 }), "bad-name");
  });

  it("rejects characters that could break out of a CSS comment or a code string", () => {
    for (const name of ["Card */ pop", "Card <b>", 'Card "pop"', "Card\npop", "a/b", "back`tick", "semi;colon"]) {
      fails(rawSpec({ name }), "bad-name");
    }
  });
});

describe("parseMotionSpec: trigger and origin", () => {
  it("accepts every listed trigger and nothing else", () => {
    for (const trigger of ["load", "hover", "press", "focus", "toggle", "in-view"]) passes(rawSpec({ trigger }));
    fails(rawSpec({ trigger: "click" }), "bad-trigger");
    fails(rawSpec({ trigger: "constructor" }), "bad-trigger");
    fails(rawSpec({ trigger: undefined }), "bad-trigger");
  });

  it("accepts an origin of two percentages from 0 to 100, both ends included", () => {
    passes(rawSpec({ origin: { x: 0, y: 100 } }));
    passes(rawSpec({ origin: { x: 100, y: 0 } }));
  });

  it("rejects an origin just outside the range, missing, not a number or not an object", () => {
    fails(rawSpec({ origin: { x: -0.01, y: 50 } }), "bad-origin");
    fails(rawSpec({ origin: { x: 50, y: 100.01 } }), "bad-origin");
    fails(rawSpec({ origin: { x: 50 } }), "bad-origin");
    fails(rawSpec({ origin: { x: "50", y: 50 } }), "bad-origin");
    fails(rawSpec({ origin: { x: NaN, y: 50 } }), "bad-origin");
    fails(rawSpec({ origin: [50, 50] }), "bad-origin");
    fails(rawSpec({ origin: null }), "bad-origin");
  });
});

describe("parseMotionSpec: the track list", () => {
  it("allows an empty list (an element that does not animate)", () => {
    assert.deepEqual(passes(rawSpec({ tracks: [] })).tracks, []);
  });

  it("rejects a track list that is not a list", () => {
    fails(rawSpec({ tracks: undefined }), "bad-tracks");
    fails(rawSpec({ tracks: {} }), "bad-tracks");
    fails(rawSpec({ tracks: "opacity" }), "bad-tracks");
  });

  it("allows 12 tracks and refuses 13, before looking inside any of them", () => {
    assert.equal(passes(rawSpec({ tracks: Array.from({ length: 12 }, () => rawTrack()) })).tracks.length, 12);
    fails(rawSpec({ tracks: Array.from({ length: 13 }, () => rawTrack()) }), "too-many-tracks");
    // 13 broken tracks: still "too many", so the count is checked first (no work is done on an oversized list).
    fails(rawSpec({ tracks: Array.from({ length: 13 }, () => null) }), "too-many-tracks");
  });

  it("names the index of the first bad track", () => {
    fails(rawSpec({ tracks: [rawTrack(), rawTrack(), rawTrack({ fill: "auto" }), rawTrack({ property: "width" })] }), "bad-fill", 2);
    fails(rawSpec({ tracks: [rawTrack({ direction: "up" })] }), "bad-direction", 0);
  });
});

describe("parseMotionSpec: a track's property", () => {
  it("rejects a track that is not an object, or animates an unknown property", () => {
    fails(rawSpec({ tracks: [null] }), "bad-property", 0);
    fails(rawSpec({ tracks: [[]] }), "bad-property", 0);
    fails(rawSpec({ tracks: [rawTrack({ property: "width" })] }), "bad-property", 0);
    fails(rawSpec({ tracks: [rawTrack({ property: "constructor" })] }), "bad-property", 0);
    fails(rawSpec({ tracks: [rawTrack({ property: undefined })] }), "bad-property", 0);
  });
});

describe("parseMotionSpec: keyframes", () => {
  const frames = (offsets: unknown[]) => offsets.map((offset) => ({ offset, value: 0.5 }));
  const withFrames = (keyframes: unknown) => rawSpec({ tracks: [rawTrack({ keyframes })] });

  it("accepts 2 to 10 keyframes", () => {
    passes(withFrames(frames([0, 1])));
    passes(withFrames(frames(Array.from({ length: 10 }, (_, i) => i / 9))));
  });

  it("rejects fewer than 2 or more than 10, or a non-list", () => {
    fails(withFrames(frames([0])), "bad-keyframes", 0);
    fails(withFrames(frames(Array.from({ length: 11 }, (_, i) => i / 10))), "bad-keyframes", 0);
    fails(withFrames([]), "bad-keyframes", 0);
    fails(withFrames({ 0: { offset: 0, value: 0 } }), "bad-keyframes", 0);
  });

  it("needs the first keyframe at 0 and the last at 1", () => {
    fails(withFrames(frames([0.01, 1])), "bad-keyframes", 0);
    fails(withFrames(frames([0, 0.99])), "bad-keyframes", 0);
  });

  it("needs each offset strictly later than the one before (equal or going back is refused)", () => {
    passes(withFrames(frames([0, 0.4, 0.6, 1])));
    fails(withFrames(frames([0, 0.5, 0.5, 1])), "bad-keyframes", 0);
    fails(withFrames(frames([0, 0.6, 0.4, 1])), "bad-keyframes", 0);
  });

  it("rejects an offset outside 0 to 1, not a number, or a keyframe that is not an object", () => {
    fails(withFrames(frames([0, 1.5, 1])), "bad-keyframes", 0);
    fails(withFrames(frames([0, -0.1, 1])), "bad-keyframes", 0);
    fails(withFrames(frames(["0", 1])), "bad-keyframes", 0);
    fails(withFrames([{ offset: 0, value: 0 }, null]), "bad-keyframes", 0);
  });

  it("keeps a valid per-keyframe easing and refuses an invalid one", () => {
    const keyframes = [
      { offset: 0, value: 0, easing: { kind: "steps", count: 4, position: "end" } },
      { offset: 1, value: 1 },
    ];
    assert.deepEqual(passes(withFrames(keyframes)).tracks[0].keyframes[0].easing, { kind: "steps", count: 4, position: "end" });
    fails(withFrames([{ offset: 0, value: 0, easing: { kind: "bezier", points: [2, 0, 1, 1] } }, { offset: 1, value: 1 }]), "bad-easing", 0);
    fails(withFrames([{ offset: 0, value: 0, easing: null }, { offset: 1, value: 1 }]), "bad-easing", 0);
    fails(withFrames([{ offset: 0, value: 0, easing: { token: "Ease Standard" } }, { offset: 1, value: 1 }]), "bad-easing", 0);
  });
});

describe("parseMotionSpec: keyframe values per property", () => {
  // Both ends of every number property's range pass; a hair outside either end fails as bad-value.
  for (const [id, [min, max]] of Object.entries(RANGES)) {
    it(`${id}: ${min} and ${max} pass, ${min - 0.01} and ${max + 0.01} fail`, () => {
      passes(withValues(id, [min, max]));
      fails(withValues(id, [min - 0.01, max]), "bad-value", 0);
      fails(withValues(id, [min, max + 0.01]), "bad-value", 0);
    });
  }

  it("rejects numbers that are not finite, and numbers written as text", () => {
    fails(withValues("x", [0, NaN]), "bad-value", 0);
    fails(withValues("x", [0, Infinity]), "bad-value", 0);
    fails(withValues("x", [0, "10"]), "bad-value", 0);
  });

  it("takes colours as lower-case #rrggbb only", () => {
    passes(withValues("backgroundColor", [{ color: "#1d4ed8" }, { color: "#ffffff" }]));
    passes(withValues("color", [{ color: "#000000" }, { color: "#0a0b0c" }]));
    for (const color of ["#1D4ED8", "#fff", "#1d4ed8ff", "red", "rgb(0, 0, 0)", "#1d4ed8\n", " #1d4ed8", "#gggggg"]) {
      fails(withValues("color", [{ color: "#000000" }, { color }]), "bad-value", 0);
    }
  });

  it("rejects the wrong kind of value: a number for a colour, a colour for a number", () => {
    fails(withValues("color", [0, 1]), "bad-value", 0);
    fails(withValues("opacity", [{ color: "#000000" }, 1]), "bad-value", 0);
  });

  it("allows a token (times a factor from -10 to 10) only for a property with a token kind", () => {
    passes(withValues("opacity", [{ token: "scale-press", factor: 1 }, 1]));
    passes(withValues("x", [{ token: "distance-md", factor: -10 }, { token: "distance-md", factor: 10 }]));
    // rotate and the clip edges have no token kind; colours never take tokens.
    fails(withValues("rotate", [{ token: "distance-md", factor: 1 }, 0]), "bad-value", 0);
    fails(withValues("clipLeft", [{ token: "distance-md", factor: 1 }, 0]), "bad-value", 0);
    fails(withValues("color", [{ token: "brand", factor: 1 }, { color: "#000000" }]), "bad-value", 0);
  });

  it("rejects a token factor past ±10, a missing factor, or a badly shaped token name", () => {
    fails(withValues("x", [{ token: "distance-md", factor: 10.01 }, 0]), "bad-value", 0);
    fails(withValues("x", [{ token: "distance-md", factor: -10.01 }, 0]), "bad-value", 0);
    fails(withValues("x", [{ token: "distance-md" }, 0]), "bad-value", 0);
    fails(withValues("x", [{ token: "Distance_MD", factor: 1 }, 0]), "bad-value", 0);
    fails(withValues("x", [{ token: "", factor: 1 }, 0]), "bad-value", 0);
  });

  it("checks the value before the keyframe's easing (the first problem wins)", () => {
    const keyframes = [{ offset: 0, value: 7, easing: { kind: "nope" } }, { offset: 1, value: 1 }];
    fails(rawSpec({ tracks: [rawTrack({ keyframes })] }), "bad-value", 0);
  });
});

describe("parseMotionSpec: duration, delay and easing", () => {
  const one = (over: Record<string, unknown>) => rawSpec({ tracks: [rawTrack(over)] });

  it("takes a duration of 0 to 10000 ms, or a duration token", () => {
    passes(one({ duration: 0 }));
    passes(one({ duration: 10000 }));
    assert.deepEqual(passes(one({ duration: { token: "duration-md" } })).tracks[0].duration, { token: "duration-md" });
    fails(one({ duration: -1 }), "bad-duration", 0);
    fails(one({ duration: 10001 }), "bad-duration", 0);
    fails(one({ duration: "250" }), "bad-duration", 0);
    fails(one({ duration: { token: "Duration MD" } }), "bad-duration", 0);
    fails(one({ duration: undefined }), "bad-duration", 0);
  });

  it("takes a delay of 0 to 10000 ms, or a duration token", () => {
    passes(one({ delay: 10000 }));
    passes(one({ delay: { token: "delay-md" } }));
    fails(one({ delay: -1 }), "bad-delay", 0);
    fails(one({ delay: 10001 }), "bad-delay", 0);
    fails(one({ delay: null }), "bad-delay", 0);
  });

  it("takes a bezier, steps or spring easing, or a curve token", () => {
    passes(one({ easing: { kind: "steps", count: 3, position: "start" } }));
    passes(one({ easing: { kind: "spring", stiffness: 300, damping: 10, mass: 1 } }));
    assert.deepEqual(passes(one({ easing: { token: "ease-standard" } })).tracks[0].easing, { token: "ease-standard" });
    fails(one({ easing: undefined }), "bad-easing", 0);
    fails(one({ easing: "ease-in" }), "bad-easing", 0);
    fails(one({ easing: { kind: "bezier", points: [0, 0, 1] } }), "bad-easing", 0);
  });
});

describe("parseMotionSpec: iterations, direction and fill", () => {
  const one = (over: Record<string, unknown>) => rawSpec({ tracks: [rawTrack(over)] });

  it("plays 1 to 20 whole times, or forever", () => {
    passes(one({ iterations: 1 }));
    passes(one({ iterations: 20 }));
    assert.equal(passes(one({ iterations: "infinite" })).tracks[0].iterations, "infinite");
    for (const iterations of [0, 21, 1.5, "forever", Infinity, "2", undefined]) fails(one({ iterations }), "bad-iterations", 0);
  });

  it("knows the four CSS directions and four fills", () => {
    for (const direction of ["normal", "reverse", "alternate", "alternate-reverse"]) passes(one({ direction }));
    for (const fill of ["none", "forwards", "backwards", "both"]) passes(one({ fill }));
    fails(one({ direction: "backwards" }), "bad-direction", 0);
    fails(one({ fill: "auto" }), "bad-fill", 0);
  });
});

describe("parseMotionSpec: breakpoints and reduced motion", () => {
  const bp = (tablet: unknown, phone: unknown = { duration: 1, distance: 1 }) => rawSpec({ breakpoints: { tablet, phone } });

  it("accepts speed factors from 0.25 to 2 and distance factors from 0 to 2, both ends included", () => {
    passes(bp({ duration: 0.25, distance: 0 }));
    passes(bp({ duration: 2, distance: 2 }));
  });

  it("rejects factors just outside, or missing breakpoints", () => {
    fails(bp({ duration: 0.24, distance: 1 }), "bad-breakpoints");
    fails(bp({ duration: 2.01, distance: 1 }), "bad-breakpoints");
    fails(bp({ duration: 1, distance: -0.01 }), "bad-breakpoints");
    fails(bp({ duration: 1, distance: 2.01 }), "bad-breakpoints");
    fails(bp({ duration: 1, distance: 1 }, { duration: 3, distance: 1 }), "bad-breakpoints");
    fails(rawSpec({ breakpoints: { tablet: { duration: 1, distance: 1 } } }), "bad-breakpoints"); // no phone
    fails(bp(null), "bad-breakpoints");
    fails(rawSpec({ breakpoints: undefined }), "bad-breakpoints");
  });

  it("knows the three reduced-motion choices only", () => {
    for (const reduced of ["fade", "static", "keep"]) passes(rawSpec({ reduced }));
    fails(rawSpec({ reduced: "none" }), "bad-reduced");
    fails(rawSpec({ reduced: undefined }), "bad-reduced");
  });
});

describe("specErrorMessage", () => {
  const CODES = [
    "not-a-spec",
    "bad-version",
    "bad-name",
    "bad-trigger",
    "bad-origin",
    "bad-tracks",
    "too-many-tracks",
    "bad-property",
    "bad-keyframes",
    "bad-value",
    "bad-easing",
    "bad-duration",
    "bad-delay",
    "bad-iterations",
    "bad-direction",
    "bad-fill",
    "bad-breakpoints",
    "bad-reduced",
  ];

  it("has one sentence for every code the gate can return, and no others", () => {
    assert.deepEqual(Object.keys(SPEC_ERRORS).sort(), [...CODES].sort());
    for (const code of CODES) assert.equal(typeof specErrorMessage(code), "string", code);
  });

  it("writes the limits into the wording", () => {
    assert.match(specErrorMessage("too-many-tracks") as string, /at most 12 tracks/);
    assert.match(specErrorMessage("bad-keyframes") as string, /2 to 10 keyframes/);
    assert.match(specErrorMessage("bad-duration") as string, /0 to 10000 milliseconds/);
    assert.match(specErrorMessage("bad-iterations") as string, /1 to 20 times/);
    assert.match(specErrorMessage("bad-name") as string, /1 to 40/);
    assert.match(specErrorMessage("bad-breakpoints") as string, /0\.25 to 2 times, distance 0 to 2 times/);
  });

  it("looks codes up with Object.hasOwn, so prototype names and unknown codes find nothing", () => {
    assert.equal(specErrorMessage("constructor"), undefined);
    assert.equal(specErrorMessage("toString"), undefined);
    assert.equal(specErrorMessage("__proto__"), undefined);
    assert.equal(specErrorMessage("bad-colour"), undefined);
  });
});

// ---------- Resolving ----------

describe("resolveSpec", () => {
  // The sample token set as numbers. Hand values from motion-tokens.ts MOTION_SAMPLE: duration-md 250 ms, delay-md
  // 200 ms, ease-standard (0.2, 0, 0, 1), ease-enter (0, 0, 0.2, 1), distance-md 16 px, distance-xs 4 px,
  // scale-press 0.96, scale-enter 0.8, scale-pop 1.1.
  const TOKENS = motionTokenValues(MOTION_SAMPLE, "base");

  const spec = (): MotionSpec =>
    passes(
      rawSpec({
        name: "Resolve me",
        trigger: "hover",
        origin: { x: 25, y: 75 },
        tracks: [
          rawTrack({
            property: "opacity",
            keyframes: [
              { offset: 0, value: { token: "scale-press", factor: 1 } },
              { offset: 1, value: 1 },
            ],
            duration: { token: "duration-md" },
            delay: { token: "delay-md" },
            easing: { token: "ease-standard" },
            iterations: "infinite",
            direction: "alternate",
            fill: "forwards",
          }),
          rawTrack({
            property: "x",
            keyframes: [
              { offset: 0, value: { token: "distance-md", factor: -2 }, easing: { token: "ease-enter" } },
              { offset: 1, value: 40 },
            ],
            duration: 400,
            delay: 60,
            easing: { kind: "steps", count: 3, position: "end" },
          }),
          rawTrack({
            property: "blur",
            keyframes: [
              { offset: 0, value: { token: "distance-xs", factor: 2 } },
              { offset: 1, value: 0 },
            ],
          }),
          rawTrack({
            property: "backgroundColor",
            keyframes: [
              { offset: 0, value: { color: "#1d4ed8" } },
              { offset: 1, value: { color: "#ffffff" } },
            ],
          }),
        ],
        breakpoints: { tablet: { duration: 2, distance: 2 }, phone: { duration: 0.5, distance: 0.25 } },
      }),
    );

  // The parts of a resolved track worth comparing (the PropertyInfo object is compared by id).
  const shape = (t: ResolvedTrack) => ({ ...t, property: t.property.id });

  it("turns tokens into numbers and curves, and colours into channels (desktop by default)", () => {
    const result = resolveSpec(spec(), TOKENS);
    assert.ok(result.ok);
    const STANDARD: Easing = { kind: "bezier", points: [0.2, 0, 0, 1] };
    const STEPS: Easing = { kind: "steps", count: 3, position: "end" };
    assert.equal(result.spec.name, "Resolve me");
    assert.equal(result.spec.trigger, "hover");
    assert.deepEqual(result.spec.origin, { x: 25, y: 75 });
    assert.deepEqual(result.spec.tracks.map(shape), [
      {
        property: "opacity",
        keyframes: [
          { offset: 0, value: 0.96, easing: STANDARD },
          { offset: 1, value: 1, easing: STANDARD },
        ],
        durationMs: 250,
        delayMs: 200,
        iterations: Infinity, // "infinite" becomes a number the maths can use
        direction: "alternate",
        fill: "forwards",
      },
      {
        property: "x",
        keyframes: [
          // A keyframe's own easing token wins over the track's; -2 x 16 = -32.
          { offset: 0, value: -32, easing: { kind: "bezier", points: [0, 0, 0.2, 1] } },
          { offset: 1, value: 40, easing: STEPS },
        ],
        durationMs: 400,
        delayMs: 60,
        iterations: 1,
        direction: "normal",
        fill: "both",
      },
      {
        property: "blur",
        keyframes: [
          { offset: 0, value: 8, easing: STANDARD }, // 2 x 4 px
          { offset: 1, value: 0, easing: STANDARD },
        ],
        durationMs: 250,
        delayMs: 0,
        iterations: 1,
        direction: "normal",
        fill: "both",
      },
      {
        property: "backgroundColor",
        keyframes: [
          { offset: 0, value: { r: 29, g: 78, b: 216 }, easing: STANDARD },
          { offset: 1, value: { r: 255, g: 255, b: 255 }, easing: STANDARD },
        ],
        durationMs: 250,
        delayMs: 0,
        iterations: 1,
        direction: "normal",
        fill: "both",
      },
    ]);
  });

  it("on a phone, scales durations and delays by the speed factor, and ONLY x/y by the distance factor", () => {
    const result = resolveSpec(spec(), TOKENS, "phone");
    assert.ok(result.ok);
    const [opacity, x, blur, colour] = result.spec.tracks;
    assert.equal(opacity.durationMs, 125); // 250 x 0.5
    assert.equal(opacity.delayMs, 100); // 200 x 0.5
    assert.equal(x.durationMs, 200);
    assert.equal(x.delayMs, 30);
    assert.deepEqual(
      x.keyframes.map((k) => k.value),
      [-8, 10], // -32 x 0.25 and 40 x 0.25
    );
    // Opacity and blur are not on-screen distances: unchanged.
    assert.deepEqual(
      opacity.keyframes.map((k) => k.value),
      [0.96, 1],
    );
    assert.deepEqual(
      blur.keyframes.map((k) => k.value),
      [8, 0],
    );
    assert.deepEqual(colour.keyframes[0].value, { r: 29, g: 78, b: 216 });
  });

  it("on a phone, leaves zooms and spins alone (they are movement, but not on-screen distance)", () => {
    const zoomAndSpin = passes(
      rawSpec({
        tracks: [rawTrack({ property: "scale", keyframes: [{ offset: 0, value: 0.5 }, { offset: 1, value: 2 }] }), rawTrack({ property: "rotate", keyframes: [{ offset: 0, value: 0 }, { offset: 1, value: 360 }] })],
        breakpoints: { tablet: { duration: 1, distance: 1 }, phone: { duration: 1, distance: 0.25 } },
      }),
    );
    const result = resolveSpec(zoomAndSpin, TOKENS, "phone");
    assert.ok(result.ok);
    assert.deepEqual(
      result.spec.tracks.map((t) => t.keyframes.map((k) => k.value)),
      [
        [0.5, 2],
        [0, 360],
      ],
    );
  });

  it("on a tablet, uses the tablet's factors", () => {
    const result = resolveSpec(spec(), TOKENS, "tablet");
    assert.ok(result.ok);
    assert.equal(result.spec.tracks[0].durationMs, 500);
    assert.deepEqual(
      result.spec.tracks[1].keyframes.map((k) => k.value),
      [-64, 80],
    );
  });

  // One track that refers to a token, resolved; the problem names the track and the token.
  const resolveOne = (over: Record<string, unknown>) =>
    resolveSpec(passes(rawSpec({ tracks: [rawTrack(), rawTrack(over)] })), TOKENS);

  it("reports a missing token wherever it is used, with the track index and the token name", () => {
    const missing = (token: string) => ({ ok: false, problem: { code: "missing-token", track: 1, token } });
    assert.deepEqual(resolveOne({ duration: { token: "duration-huge" } }), missing("duration-huge"));
    assert.deepEqual(resolveOne({ delay: { token: "delay-huge" } }), missing("delay-huge"));
    assert.deepEqual(resolveOne({ easing: { token: "ease-wobble" } }), missing("ease-wobble"));
    assert.deepEqual(
      resolveOne({ keyframes: [{ offset: 0, value: 0, easing: { token: "ease-wobble" } }, { offset: 1, value: 1 }] }),
      missing("ease-wobble"),
    );
    assert.deepEqual(resolveOne({ keyframes: [{ offset: 0, value: { token: "scale-huge", factor: 1 } }, { offset: 1, value: 1 }] }), missing("scale-huge"));
  });

  it("treats a token of the wrong kind as missing (a curve is not a duration, a distance is not a number)", () => {
    const missing = (token: string) => ({ ok: false, problem: { code: "missing-token", track: 1, token } });
    assert.deepEqual(resolveOne({ duration: { token: "ease-standard" } }), missing("ease-standard"));
    assert.deepEqual(resolveOne({ easing: { token: "duration-md" } }), missing("duration-md"));
    // opacity reads NUMBER tokens: distance-md exists, but as a distance.
    assert.deepEqual(resolveOne({ keyframes: [{ offset: 0, value: { token: "distance-md", factor: 0 } }, { offset: 1, value: 1 }] }), missing("distance-md"));
    // x reads DISTANCE tokens: scale-pop exists, but as a number.
    assert.deepEqual(
      resolveOne({ property: "x", keyframes: [{ offset: 0, value: { token: "scale-pop", factor: 1 } }, { offset: 1, value: 1 }] }),
      missing("scale-pop"),
    );
  });

  it("reports a token value that lands outside the property's range, on both sides of the limit", () => {
    const frames = (token: string, factor: number) => ({ keyframes: [{ offset: 0, value: { token, factor } }, { offset: 1, value: 1 }] });
    // opacity max 1: 0.8 x 1.25 = 1 (allowed), 0.8 x 1.3 = 1.04 (not), 1.1 x 1 = 1.1 (not).
    assert.ok(resolveOne(frames("scale-enter", 1.25)).ok);
    assert.deepEqual(resolveOne(frames("scale-enter", 1.3)), { ok: false, problem: { code: "out-of-range", track: 1, token: "scale-enter" } });
    assert.deepEqual(resolveOne(frames("scale-pop", 1)), { ok: false, problem: { code: "out-of-range", track: 1, token: "scale-pop" } });
    // blur min 0: 16 x -1 = -16 (not).
    assert.deepEqual(resolveOne({ property: "blur", ...frames("distance-md", -1) }), {
      ok: false,
      problem: { code: "out-of-range", track: 1, token: "distance-md" },
    });
  });

  it("resolves an empty spec to no tracks", () => {
    assert.deepEqual(resolveSpec(passes(rawSpec({ tracks: [] })), TOKENS), {
      ok: true,
      spec: { name: "Card pop", trigger: "load", origin: { x: 50, y: 50 }, tracks: [] },
    });
  });
});

describe("factorsFor and hexToRgb", () => {
  it("desktop is always the base (1 and 1); tablet and phone are the spec's own", () => {
    const spec = passes(rawSpec({ breakpoints: { tablet: { duration: 1.5, distance: 0.5 }, phone: { duration: 0.25, distance: 0 } } }));
    assert.deepEqual(factorsFor(spec, "desktop"), { duration: 1, distance: 1 });
    assert.deepEqual(factorsFor(spec, "tablet"), { duration: 1.5, distance: 0.5 });
    assert.deepEqual(factorsFor(spec, "phone"), { duration: 0.25, distance: 0 });
  });

  it("reads #rrggbb into channels", () => {
    assert.deepEqual(hexToRgb("#1d4ed8"), { r: 29, g: 78, b: 216 });
    assert.deepEqual(hexToRgb("#000000"), { r: 0, g: 0, b: 0 });
    assert.deepEqual(hexToRgb("#ffffff"), { r: 255, g: 255, b: 255 });
    assert.deepEqual(hexToRgb("#0a0b0c"), { r: 10, g: 11, b: 12 });
  });
});

// ---------- Sampling ----------

describe("sampleTrack: delay and fill (opacity 0 -> 1, 1000 ms, delay 500 ms, linear)", () => {
  // CSS: before the delay only a BACKWARDS fill shows the first frame; after the end only a FORWARDS fill keeps the
  // last frame; otherwise the track has no effect (null) and the element shows its own style.
  const at = (fill: ResolvedTrack["fill"], ms: number) => sampleTrack(fade({ delayMs: 500, fill }), ms);

  it("plays between the delay and the end, whatever the fill", () => {
    for (const fill of ["none", "forwards", "backwards", "both"] as const) {
      assertClose(num(at(fill, 500)), 0, fill);
      assertClose(num(at(fill, 750)), 0.25, fill);
      assertClose(num(at(fill, 1499)), 0.999, fill);
    }
  });

  it("fill none: no effect before the delay or after the end", () => {
    assert.equal(at("none", 499), null);
    assert.equal(at("none", 1500), null);
  });

  it("fill forwards: keeps the end, but has no effect before the delay", () => {
    assert.equal(at("forwards", 499), null);
    assertClose(num(at("forwards", 1500)), 1);
    assertClose(num(at("forwards", 60000)), 1);
  });

  it("fill backwards: shows the start during the delay, nothing after the end", () => {
    assertClose(num(at("backwards", 0)), 0);
    assertClose(num(at("backwards", 499)), 0);
    assert.equal(at("backwards", 1500), null);
  });

  it("fill both: start during the delay, end afterwards", () => {
    assertClose(num(at("both", 0)), 0);
    assertClose(num(at("both", 1500)), 1);
  });
});

describe("sampleTrack: direction and iterations (opacity 0 -> 1, 1000 ms per play, linear, fill both)", () => {
  it("reverse plays 1 -> 0, and its backwards fill shows the value it STARTS at (1)", () => {
    const t = fade({ direction: "reverse", delayMs: 100 });
    assertClose(num(sampleTrack(t, 0)), 1);
    assertClose(num(sampleTrack(t, 350)), 0.75);
    assertClose(num(sampleTrack(t, 1100)), 0);
  });

  it("normal with 2 plays: a mid-way boundary starts the next play (CSS), the very end holds the last frame", () => {
    const t = fade({ iterations: 2 });
    assertClose(num(sampleTrack(t, 999)), 0.999);
    assertClose(num(sampleTrack(t, 1000)), 0); // play 2 begins
    assertClose(num(sampleTrack(t, 1250)), 0.25);
    assertClose(num(sampleTrack(t, 2000)), 1); // finished: the end of the last play
  });

  it("alternate: even plays forwards, odd plays backwards; ends at 0 after 2 plays, at 1 after 3", () => {
    const two = fade({ direction: "alternate", iterations: 2 });
    assertClose(num(sampleTrack(two, 250)), 0.25);
    assertClose(num(sampleTrack(two, 1000)), 1);
    assertClose(num(sampleTrack(two, 1250)), 0.75);
    assertClose(num(sampleTrack(two, 2000)), 0);
    assertClose(num(sampleTrack(fade({ direction: "alternate", iterations: 3 }), 3000)), 1);
    assertClose(num(sampleTrack(fade({ direction: "alternate", iterations: 3 }), 2250)), 0.25);
  });

  it("alternate-reverse: even plays backwards, odd plays forwards; its backwards fill shows 1", () => {
    const two = fade({ direction: "alternate-reverse", iterations: 2, delayMs: 100 });
    assertClose(num(sampleTrack(two, 0)), 1);
    assertClose(num(sampleTrack(two, 350)), 0.75);
    assertClose(num(sampleTrack(two, 1350)), 0.25);
    assertClose(num(sampleTrack(two, 2100)), 1);
    assertClose(num(sampleTrack(fade({ direction: "alternate-reverse", iterations: 1 }), 1000)), 0);
  });

  it("a forever loop keeps playing, even with fill none (it never reaches an end)", () => {
    const t = fade({ iterations: Infinity, fill: "none" });
    assertClose(num(sampleTrack(t, 1_000_000_250)), 0.25);
    const alt = fade({ iterations: Infinity, direction: "alternate", fill: "none" });
    assertClose(num(sampleTrack(alt, 3250)), 0.75); // play 4 (index 3) runs backwards
  });
});

describe("sampleTrack: a zero duration jumps straight to the end", () => {
  it("shows the start during the delay (backwards fill) and the end from the delay on (forwards fill)", () => {
    const t = fade({ durationMs: 0, delayMs: 100 });
    assertClose(num(sampleTrack(t, 50)), 0);
    assertClose(num(sampleTrack(t, 100)), 1);
    assertClose(num(sampleTrack(t, 5000)), 1);
  });

  it("with fill none has no effect at any time", () => {
    const t = fade({ durationMs: 0, delayMs: 100, fill: "none" });
    assert.equal(sampleTrack(t, 50), null);
    assert.equal(sampleTrack(t, 100), null);
  });

  it("honours the direction: a reversed zero-duration track ends on its first frame", () => {
    assertClose(num(sampleTrack(fade({ durationMs: 0, direction: "reverse" }), 0)), 0);
    assertClose(num(sampleTrack(fade({ durationMs: 0, direction: "alternate", iterations: 2 }), 0)), 0);
  });

  it("with infinite plays: still an instant jump (no NaN from 0 x Infinity)", () => {
    const t = fade({ durationMs: 0, iterations: Infinity, delayMs: 100 });
    assert.equal(activeMs(t), 0);
    assertClose(num(sampleTrack(t, 100)), 1);
    assertClose(num(sampleTrack(t, 50)), 0);
    assert.equal(totalMs({ name: "z", trigger: "load", origin: { x: 50, y: 50 }, tracks: [t] }), 100);
  });
});

describe("valueAtProgress: easing applies per segment, as in CSS", () => {
  // opacity 0 -> 1 -> 0.5 over offsets 0, 0.5, 1. The first segment eases with steps(2, end), the second linearly.
  // A curve stretches over ONE segment, not the whole track.
  const t = track("opacity", [
    [0, 0, TWO_STEPS],
    [0.5, 1, LINEAR],
    [1, 0.5, OVERSHOOT], // the last keyframe's easing is never used
  ]);

  it("finds the right segment and eases within it", () => {
    assertClose(num(valueAtProgress(t, 0)), 0);
    assertClose(num(valueAtProgress(t, 0.1)), 0); // segment 1, local 0.2: first step
    assertClose(num(valueAtProgress(t, 0.3)), 0.5); // local 0.6: second step
    assertClose(num(valueAtProgress(t, 0.5)), 1); // exactly on a keyframe: its value
    assertClose(num(valueAtProgress(t, 0.75)), 0.75); // segment 2, local 0.5: 1 + (0.5 - 1) x 0.5
    assertClose(num(valueAtProgress(t, 1)), 0.5);
  });

  it("uses a curve's shape within its segment (ease-in at half way is 0.31536, hand-computed)", () => {
    const eased = track("x", [
      [0, 0, EASE_IN],
      [0.5, 100],
      [1, 0],
    ]);
    assertClose(num(valueAtProgress(eased, 0.25)), 31.535681257253945, "", 1e-6);
  });

  it("works with the most keyframes (10): the last segment is reached", () => {
    const frames: Frame[] = Array.from({ length: 10 }, (_, i) => [i / 9, i * 10] as Frame);
    // Every segment is linear and the values rise 10 per ninth, so the whole track is a straight line 0 -> 90.
    assertClose(num(valueAtProgress(track("x", frames), 0.95)), 85.5);
  });
});

describe("colour interpolation", () => {
  it("interpolates channel by channel and rounds to whole numbers", () => {
    const t = track("color", [
      [0, { r: 0, g: 0, b: 0 }],
      [1, { r: 255, g: 128, b: 10 }],
    ]);
    // half way: 127.5 -> 128, 64, 5
    assert.deepEqual(valueAtProgress(t, 0.5), { r: 128, g: 64, b: 5 });
    assert.deepEqual(sampleTrack(t, 1000), { r: 255, g: 128, b: 10 });
  });

  it("clamps channels to 0..255 when an overshooting curve swings past the end", () => {
    // ease-overshoot at half way is 1.087400670218698 (hand-computed):
    //   r 0 -> 250: 271.85 -> clamped to 255;  g 0 -> 100: 108.74 -> 109;  b 250 -> 0: -21.85 -> clamped to 0.
    const t = track("backgroundColor", [
      [0, { r: 0, g: 0, b: 250 }, OVERSHOOT],
      [1, { r: 250, g: 100, b: 0 }],
    ]);
    assert.deepEqual(valueAtProgress(t, 0.5), { r: 255, g: 109, b: 0 });
  });
});

describe("endValue, activeMs, totalMs", () => {
  it("endValue is the last frame, or the first when the final play runs backwards", () => {
    assertClose(num(endValue(fade({ iterations: 3 }))), 1);
    assertClose(num(endValue(fade({ direction: "reverse", iterations: 3 }))), 0);
    assertClose(num(endValue(fade({ direction: "alternate", iterations: 2 }))), 0);
    assertClose(num(endValue(fade({ direction: "alternate", iterations: 3 }))), 1);
    assertClose(num(endValue(fade({ direction: "alternate-reverse", iterations: 1 }))), 0);
    assertClose(num(endValue(fade({ direction: "alternate-reverse", iterations: 2 }))), 1);
  });

  it("endValue of a forever loop counts it as ending after its first play", () => {
    assertClose(num(endValue(fade({ iterations: Infinity }))), 1);
    assertClose(num(endValue(fade({ iterations: Infinity, direction: "alternate" }))), 1);
    assertClose(num(endValue(fade({ iterations: Infinity, direction: "reverse" }))), 0);
  });

  it("activeMs is duration x plays (not counting the delay)", () => {
    assert.equal(activeMs(fade({ durationMs: 400, iterations: 3, delayMs: 999 })), 1200);
    assert.equal(activeMs(fade({ iterations: Infinity })), Infinity);
    assert.equal(activeMs(fade({ durationMs: 0, iterations: 20 })), 0);
  });

  it("totalMs is when the last track ends (delay + active), Infinity if any track loops forever, 0 for none", () => {
    const spec = (tracks: ResolvedTrack[]): ResolvedSpec => ({ name: "t", trigger: "load", origin: { x: 50, y: 50 }, tracks });
    assert.equal(totalMs(spec([])), 0);
    // 100 + 1000 x 2 = 2100  vs  1500 + 300 = 1800
    assert.equal(totalMs(spec([fade({ delayMs: 100, iterations: 2 }), fade({ delayMs: 1500, durationMs: 300 })])), 2100);
    assert.equal(totalMs(spec([fade(), fade({ iterations: Infinity })])), Infinity);
  });
});

describe("sampleSpec: a later track wins on the same property, but only while it is in effect", () => {
  const spec: ResolvedSpec = {
    name: "t",
    trigger: "load",
    origin: { x: 50, y: 50 },
    tracks: [
      fade(), // opacity 0 -> 1 over 0..1000 ms, fill both
      track(
        "opacity",
        [
          [0, 0.2],
          [1, 0.2],
        ],
        { delayMs: 500, durationMs: 100, fill: "none" },
      ),
      track(
        "x",
        [
          [0, 0],
          [1, 100],
        ],
        { delayMs: 200, fill: "none" },
      ),
    ],
  };

  it("before the later track starts, the earlier one shows", () => {
    assert.deepEqual([...sampleSpec(spec, 100).entries()], [["opacity", 0.1]]); // x has no effect yet (fill none)
  });

  it("while the later track runs, it wins", () => {
    const values = sampleSpec(spec, 550);
    assertClose(num(values.get("opacity") ?? null), 0.2);
    assertClose(num(values.get("x") ?? null), 35); // (550 - 200) / 1000 x 100
  });

  it("after the later track ends with fill none, the earlier one shows again", () => {
    assertClose(num(sampleSpec(spec, 700).get("opacity") ?? null), 0.7);
  });

  it("an empty spec samples to an empty map", () => {
    assert.equal(sampleSpec({ ...spec, tracks: [] }, 0).size, 0);
  });
});

// ---------- Drawing ----------

describe("frameStyle", () => {
  const style = (entries: [string, ResolvedValue][], origin = { x: 50, y: 50 }) => frameStyle(new Map(entries), origin);

  it("with nothing animated, sets only the transform origin (the element keeps its own styles)", () => {
    assert.deepEqual(style([]), { transformOrigin: "50% 50%" });
    assert.deepEqual(style([], { x: 33.33333, y: 0 }), { transformOrigin: "33.333% 0%" });
  });

  it("writes opacity to 3 decimals", () => {
    assert.deepEqual(style([["opacity", 0.12345]]), { transformOrigin: "50% 50%", opacity: "0.123" });
  });

  it("orders the transform translate, rotate, scale, skew (as the exported CSS does)", () => {
    const s = style([
      ["skewY", -5],
      ["skewX", 10],
      ["scaleY", 1.5],
      ["scaleX", 0.5],
      ["scale", 2],
      ["rotate", 45],
      ["y", -20],
      ["x", 10],
    ]);
    // scale x = 2 x 0.5 = 1, scale y = 2 x 1.5 = 3
    assert.equal(s.transform, "translate(10px, -20px) rotate(45deg) scale(1, 3) skew(10deg, -5deg)");
  });

  it("fills the missing half of a pair with its rest value", () => {
    assert.equal(style([["y", 7]]).transform, "translate(0px, 7px)");
    assert.equal(style([["scaleY", 0.5]]).transform, "scale(1, 0.5)");
    assert.equal(style([["scale", 0.8]]).transform, "scale(0.8, 0.8)");
    assert.equal(style([["skewY", 7]]).transform, "skew(0deg, 7deg)");
    assert.equal(style([["rotate", -90]]).transform, "rotate(-90deg)");
  });

  it("rounds lengths and angles to 2 decimals, scales to 3, and never prints -0", () => {
    assert.equal(style([["x", 12.346], ["rotate", 1.004]]).transform, "translate(12.35px, 0px) rotate(1deg)");
    assert.equal(style([["scaleX", 1.23456]]).transform, "scale(1.235, 1)");
    assert.equal(style([["x", -0.001]]).transform, "translate(0px, 0px)");
  });

  it("writes filters in a fixed order, clamping an overshoot below 0", () => {
    assert.equal(style([["saturate", 0], ["brightness", 1.5], ["blur", 4]]).filter, "blur(4px) brightness(1.5) saturate(0)");
    assert.equal(style([["blur", -3], ["brightness", -0.2], ["saturate", -1]]).filter, "blur(0px) brightness(0) saturate(0)");
    assert.equal(style([["opacity", 1]]).filter, undefined);
  });

  it("writes the clip edges as inset(top right bottom left), clamped to 0..100%", () => {
    assert.equal(style([["clipLeft", 30]]).clipPath, "inset(0% 0% 0% 30%)");
    assert.equal(style([["clipTop", 120], ["clipRight", -5], ["clipBottom", 12.5], ["clipLeft", 1]]).clipPath, "inset(100% 0% 12.5% 1%)");
  });

  it("writes the radius in px (never negative) and colours as rgb()", () => {
    assert.equal(style([["radius", 12]]).borderRadius, "12px");
    assert.equal(style([["radius", -4]]).borderRadius, "0px");
    const s = style([
      ["backgroundColor", { r: 29, g: 78, b: 216 }],
      ["color", { r: 255, g: 255, b: 255 }],
    ]);
    assert.equal(s.backgroundColor, "rgb(29, 78, 216)");
    assert.equal(s.color, "rgb(255, 255, 255)");
    assert.equal(s.transform, undefined);
    assert.equal(s.opacity, undefined);
  });
});

// ---------- Reduced motion ----------

describe("reducedSpec", () => {
  // Written-out tracks (as the gate would return them). Each one checks a different rule.
  const T = (over: Partial<Track>): Track => ({
    property: "opacity",
    keyframes: [
      { offset: 0, value: 0 },
      { offset: 1, value: 1 },
    ],
    duration: 300,
    delay: 0,
    easing: { kind: "bezier", points: [0.2, 0, 0, 1] },
    iterations: 1,
    direction: "normal",
    fill: "both",
    ...over,
  });
  const loopingFade = T({ iterations: "infinite", direction: "alternate" });
  const colour = T({
    property: "backgroundColor",
    keyframes: [
      { offset: 0, value: { color: "#ffffff" } },
      { offset: 1, value: { color: "#1d4ed8" } },
    ],
  });
  const slide = T({
    property: "x",
    keyframes: [
      { offset: 0, value: { token: "distance-md", factor: -2 } },
      { offset: 0.5, value: 10 },
      { offset: 1, value: 0 },
    ],
    delay: 120,
    duration: { token: "duration-md" },
  });
  // alternate, 2 plays: the second play runs backwards, so it ENDS on the first keyframe (0).
  const spin = T({
    property: "rotate",
    keyframes: [
      { offset: 0, value: 0 },
      { offset: 1, value: 90 },
    ],
    iterations: 2,
    direction: "alternate",
  });
  // alternate-reverse forever: counts as ending after its first play, which runs backwards: first keyframe (0.8).
  const pulse = T({
    property: "scale",
    keyframes: [
      { offset: 0, value: 0.8 },
      { offset: 1, value: 1 },
    ],
    iterations: "infinite",
    direction: "alternate-reverse",
  });
  const base = (reduced: MotionSpec["reduced"]): MotionSpec => ({ ...blankSpec("Reduce me"), tracks: [loopingFade, colour, slide, spin, pulse], reduced });
  // The "hold" a movement track becomes: two equal keyframes, zero duration, one normal play. Delay, easing and fill
  // stay, so the held value appears exactly when the movement would have started.
  const held = (t: Track, value: Track["keyframes"][number]["value"]): Track => ({
    ...t,
    keyframes: [
      { offset: 0, value },
      { offset: 1, value },
    ],
    duration: 0,
    iterations: 1,
    direction: "normal",
  });

  it("keep: returns the spec unchanged (the same object)", () => {
    const spec = base("keep");
    assert.equal(reducedSpec(spec), spec);
  });

  it("fade: movement holds its END value; fades and colours stay, but a forever loop plays once", () => {
    const out = reducedSpec(base("fade"));
    assert.deepEqual(out.tracks, [
      { ...loopingFade, iterations: 1 },
      colour,
      held(slide, 0),
      held(spin, 0),
      held(pulse, 0.8),
    ]);
    assert.equal(out.reduced, "fade");
    assert.equal(out.name, "Reduce me");
  });

  it("fade: a movement track that ends on its last frame holds that one (direction normal, reverse)", () => {
    const forward = T({ property: "y", keyframes: [{ offset: 0, value: 24 }, { offset: 1, value: -6 }] });
    const backward = { ...forward, direction: "reverse" as const, iterations: 3 };
    const out = reducedSpec({ ...base("fade"), tracks: [forward, backward] });
    assert.deepEqual(out.tracks, [held(forward, -6), held(backward, 24)]);
  });

  it("static: every track holds its end value, tokens kept as written", () => {
    const tokenFade = T({ keyframes: [{ offset: 0, value: 0 }, { offset: 1, value: { token: "scale-press", factor: 1 } }] });
    const out = reducedSpec({ ...base("static"), tracks: [loopingFade, colour, tokenFade, slide] });
    assert.deepEqual(out.tracks, [
      held(loopingFade, 1), // alternate forever: first play runs forwards, ends on 1
      held(colour, { color: "#1d4ed8" }),
      held(tokenFade, { token: "scale-press", factor: 1 }),
      held(slide, 0),
    ]);
  });

  it("does not change the spec it was given", () => {
    const spec = base("fade");
    const before = structuredClone(spec);
    reducedSpec(spec);
    assert.deepEqual(spec, before);
  });

  it("produces a spec that still passes the gate, and the held track shows its end from its delay on", () => {
    const out = reducedSpec(base("fade"));
    passes(out);
    const resolved = resolveSpec(out, motionTokenValues(MOTION_SAMPLE, "base"));
    assert.ok(resolved.ok);
    const slideTrack = resolved.spec.tracks[2];
    assertClose(num(sampleTrack(slideTrack, 119)), 0); // backwards fill: the held value already
    assertClose(num(sampleTrack(slideTrack, 120)), 0);
    assertClose(num(sampleTrack(slideTrack, 99999)), 0);
    // The looping fade now ends: 300 ms (it was forever).
    assert.equal(totalMs(resolved.spec), 300);
  });
});

// ---------- A new spec ----------

describe("blankSpec and blankTrack", () => {
  it("blankSpec is a 250 ms opacity fade on load that passes the gate unchanged", () => {
    const spec = blankSpec();
    assert.equal(spec.name, "New animation");
    assert.deepEqual(passes(spec), spec);
    assert.deepEqual(spec.tracks, [
      {
        property: "opacity",
        keyframes: [
          { offset: 0, value: 0 },
          { offset: 1, value: 1 },
        ],
        duration: 250,
        delay: 0,
        easing: { kind: "bezier", points: [0.2, 0, 0, 1] },
        iterations: 1,
        direction: "normal",
        fill: "both",
      },
    ]);
    assert.equal(spec.trigger, "load");
    assert.equal(spec.reduced, "fade");
    assert.deepEqual(spec.breakpoints, { tablet: { duration: 1, distance: 1 }, phone: { duration: 1, distance: 1 } });
    assert.equal(blankSpec("Card pop").name, "Card pop");
  });

  // Every property in the list must have a starting track that passes the gate; otherwise "add a track" in the editor
  // would produce a spec the tool itself refuses.
  for (const id of [...Object.keys(RANGES), "backgroundColor", "color"]) {
    it(`blankTrack("${id}") passes the gate and actually changes something`, () => {
      const t = blankTrack(id);
      const spec = passes({ ...blankSpec(), tracks: [t] });
      assert.deepEqual(spec.tracks[0], t);
      assert.notDeepEqual(t.keyframes[0].value, t.keyframes[1].value);
    });
  }

  it("number tracks end at the property's rest value (hand-listed), colours at a fixed pair", () => {
    const REST: Record<string, number> = { opacity: 1, x: 0, scale: 1, scaleX: 1, rotate: 0, blur: 0, brightness: 1, saturate: 1, clipTop: 0, radius: 0 };
    for (const [id, rest] of Object.entries(REST)) assert.equal(blankTrack(id).keyframes[1].value, rest, id);
    assert.deepEqual(
      blankTrack("color").keyframes.map((k) => k.value),
      [{ color: "#000000" }, { color: "#ffffff" }],
    );
    assert.deepEqual(
      blankTrack("backgroundColor").keyframes.map((k) => k.value),
      [{ color: "#ffffff" }, { color: "#1d4ed8" }],
    );
  });
});

