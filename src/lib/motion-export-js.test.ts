// Tests for src/lib/motion-export-js.ts: the Web Animations API and GSAP 3 snippets the motion tools hand to a
// developer, and the small helpers they share (hex colours, values with units, the breakpoint variants, mirrored
// curves, GSAP eases).
//
// TWO KINDS OF CHECK. Exact-text checks pin what a person pastes into their project (a changed comma is a changed
// handoff). Behaviour checks go further: the JavaScript the exporter WRITES (the spring ease, the steps eases and a
// whole Web Animations snippet) is run here with `new Function` against stubbed browser globals, and its answers are
// compared with the maths the tool's own stage uses (easing.ts) and with hand-written expectations. So a snippet that
// reads right but plays wrong still fails a test.
//
// Every expected number was worked out OUTSIDE this code base (by hand, or with a throw-away Python script that
// re-implements the spring formula and the 1 ms settle walk from the easing.ts comments) and written here as a
// literal. None of them is computed by the code under test.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { springAt, stepsAt, type Easing, type StepPosition } from "./easing.ts";
import { propertyById, type MotionSpec, type PropertyInfo, type ResolvedTrack, type Track } from "./motion-spec.ts";
import { MOTION_SAMPLE, motionTokenValues } from "./motion-tokens.ts";
import { SPRING_EASE_JS, gsapEase, mirrorPoints, resolvedCss, rgbHex, toGsap, toWaapi, variantsOf } from "./motion-export-js.ts";
import { assertClose } from "./test-helpers.ts";

// ---------- Fixtures ----------

const tokens = motionTokenValues(MOTION_SAMPLE, "base");

const LINEAR: Easing = { kind: "bezier", points: [0, 0, 1, 1] };
// Material 3 "standard": an easy-to-mirror curve (mirrored it is 1, 0, 0.8, 1).
const STANDARD: Easing = { kind: "bezier", points: [0.2, 0, 0, 1] };

/** A small spec: a load trigger, centred origin, no breakpoint changes, reduced motion "keep" (so only desktop). */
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

/** A two-keyframe track from `from` to `to`, 200 ms, linear, once, fill both; override anything. */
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

const prop = (id: string) => propertyById(id) as PropertyInfo;

/** A hand-made resolved track (for the helpers that take one directly). */
function resolved(id: string, values: ResolvedTrack["keyframes"][number]["value"][]): ResolvedTrack {
  return {
    property: prop(id),
    keyframes: values.map((value, i) => ({ offset: i / (values.length - 1), value, easing: LINEAR })),
    durationMs: 200,
    delayMs: 0,
    iterations: 1,
    direction: "normal",
    fill: "both",
  };
}

// Runs a piece of exported JavaScript that defines a function and returns it, e.g. "(p) => ...".
function evalJs<T>(source: string): T {
  return new Function(`return (${source});`)() as T;
}

// ---------- 1. Shared helpers ----------

describe("rgbHex", () => {
  it("writes two lower-case hex digits per channel, padding small channels with a zero", () => {
    // 0 -> "00" and 15 -> "0f" are the padding cases; 255 -> "ff" is the top of the range.
    assert.equal(rgbHex({ r: 0, g: 15, b: 255 }), "#000fff");
    assert.equal(rgbHex({ r: 29, g: 78, b: 216 }), "#1d4ed8");
    assert.equal(rgbHex({ r: 16, g: 16, b: 16 }), "#101010"); // 16 is the first two-digit value: no extra padding
  });
});

describe("resolvedCss", () => {
  it("writes a number with the property's unit, at most 4 decimals, never -0", () => {
    assert.equal(resolvedCss(resolved("x", [0, 0]), -12.5), "-12.5px");
    assert.equal(resolvedCss(resolved("rotate", [0, 0]), 90), "90deg");
    assert.equal(resolvedCss(resolved("clipTop", [0, 0]), 25), "25%");
    // Opacity has no unit; 0.123456 rounds to 4 decimals.
    assert.equal(resolvedCss(resolved("opacity", [0, 1]), 0.123456), "0.1235");
    // -0 (for example -1 times a zero distance) must not print as "-0px".
    assert.equal(resolvedCss(resolved("x", [0, 0]), -0), "0px");
  });

  it("writes a colour as #rrggbb (no unit)", () => {
    const red = { r: 255, g: 0, b: 0 };
    assert.equal(resolvedCss(resolved("backgroundColor", [red, red]), { r: 255, g: 128, b: 0 }), "#ff8000");
  });
});

// The variants decide which numbers a phone, a tablet and "reduce motion" get. The ORDER matters: the snippet checks
// them top to bottom when it plays, so reduced motion must come first (it wins on any screen) and phone before tablet
// (a tablet's max-width query also matches a phone).
describe("variantsOf", () => {
  const ids = (s: MotionSpec) => variantsOf(s, tokens).map((v) => v.id);
  const move = track("x", -40, 0);
  const fade = track("opacity", 0, 1);

  it("is desktop alone when nothing changes and reduced motion keeps the animation", () => {
    assert.deepEqual(ids(spec({ tracks: [fade] })), ["desktop"]);
  });

  it("adds the reduced variant first for 'fade' and 'static', never for 'keep'", () => {
    assert.deepEqual(ids(spec({ tracks: [fade], reduced: "fade" })), ["reduced", "desktop"]);
    assert.deepEqual(ids(spec({ tracks: [fade], reduced: "static" })), ["reduced", "desktop"]);
    assert.deepEqual(ids(spec({ tracks: [fade], reduced: "keep" })), ["desktop"]);
  });

  it("adds phone only when the phone factors change something this spec can show", () => {
    const phoneHalfDistance = { tablet: { duration: 1, distance: 1 }, phone: { duration: 1, distance: 0.5 } };
    // A distance factor only matters when a track moves on screen: an opacity-only spec has nothing to shrink...
    assert.deepEqual(ids(spec({ tracks: [fade], breakpoints: phoneHalfDistance })), ["desktop"]);
    // ...while an x track does.
    assert.deepEqual(ids(spec({ tracks: [move], breakpoints: phoneHalfDistance })), ["phone", "desktop"]);
  });

  it("leaves phone out when it matches the tablet (the tablet query covers phones too)", () => {
    const same = { tablet: { duration: 0.5, distance: 1 }, phone: { duration: 0.5, distance: 1 } };
    assert.deepEqual(ids(spec({ tracks: [fade], breakpoints: same, reduced: "fade" })), ["reduced", "tablet", "desktop"]);
  });

  it("lists all four, in the order they are checked, when each differs", () => {
    // The phone matches DESKTOP here but differs from the tablet, so it still needs its own variant.
    const all = { tablet: { duration: 0.5, distance: 1 }, phone: { duration: 1, distance: 1 } };
    assert.deepEqual(ids(spec({ tracks: [fade], breakpoints: all, reduced: "fade" })), ["reduced", "phone", "tablet", "desktop"]);
  });

  it("resolves each variant with its own numbers", () => {
    const s = spec({ tracks: [track("x", -40, 0, { duration: 400, delay: 100 })], breakpoints: { tablet: { duration: 1, distance: 1 }, phone: { duration: 0.5, distance: 0.5 } }, reduced: "fade" });
    const [reduced, phone, desktop] = variantsOf(s, tokens);
    // Reduced: x is movement, so it holds its end value (0) with a zero duration; the delay stays.
    assert.deepEqual(reduced.spec.tracks[0].keyframes.map((k) => k.value), [0, 0]);
    assert.equal(reduced.spec.tracks[0].durationMs, 0);
    // Phone: half the time and half the distance.
    assert.deepEqual(phone.spec.tracks[0].keyframes.map((k) => k.value), [-20, 0]);
    assert.equal(phone.spec.tracks[0].durationMs, 200);
    assert.equal(phone.spec.tracks[0].delayMs, 50);
    // Desktop: the numbers as written.
    assert.deepEqual(desktop.spec.tracks[0].keyframes.map((k) => k.value), [-40, 0]);
    assert.equal(desktop.spec.tracks[0].durationMs, 400);
  });
});

describe("mirrorPoints", () => {
  // Playing a curve backwards in time: the point (x, y) becomes (1 - x, 1 - y) and the two control points swap.
  it("time-reverses a curve (hand-computed)", () => {
    assert.deepEqual(mirrorPoints([0.2, 0, 0, 1]), [1, 0, 0.8, 1]);
    assert.deepEqual(mirrorPoints([0.25, 0.1, 0.25, 1]), [0.75, 0, 0.75, 0.9]);
    // An overshooting curve: y values outside 0..1 survive.
    assert.deepEqual(mirrorPoints([0.5, 1.5, 0.75, 1]), [0.25, 0, 0.5, -0.5]);
  });

  it("leaves a symmetric curve as it is and is its own inverse", () => {
    const back = mirrorPoints([0.25, 0, 0.75, 1]);
    assert.deepEqual(back, [0.25, 0, 0.75, 1]);
    // Twice gives the curve back (give or take floating point: 1 - 0.8 is 0.19999999999999996).
    mirrorPoints(mirrorPoints([0.2, 0, 0, 1])).forEach((n, i) => assertClose(n, [0.2, 0, 0, 1][i], `point ${i}`));
  });
});

// ---------- 2. GSAP eases ----------

describe("gsapEase", () => {
  it('writes a straight line as "none" (GSAP\'s linear), forwards or mirrored', () => {
    assert.equal(gsapEase(LINEAR, false, "a"), '"none"');
    assert.equal(gsapEase(LINEAR, true, "a"), '"none"');
    // Any curve with both control points ON the diagonal is a straight line too.
    assert.equal(gsapEase({ kind: "bezier", points: [0.3, 0.3, 0.7, 0.7] }, false, "a"), '"none"');
  });

  it("writes a curve as a CustomEase path with its id, mirrored when played backwards", () => {
    assert.equal(gsapEase(STANDARD, false, "motion-a-desktop-1-1"), 'CustomEase.create("motion-a-desktop-1-1", "M0,0 C0.2,0 0,1 1,1")');
    assert.equal(gsapEase(STANDARD, true, "id"), 'CustomEase.create("id", "M0,0 C1,0 0.8,1 1,1")');
    // An overshooting curve keeps its y above 1.
    assert.equal(gsapEase({ kind: "bezier", points: [0.34, 1.56, 0.64, 1] }, false, "pop"), 'CustomEase.create("pop", "M0,0 C0.34,1.56 0.64,1 1,1")');
  });

  it("writes steps as the CSS Easing spec's function for each of the four positions", () => {
    const steps = (position: StepPosition) => gsapEase({ kind: "steps", count: 3, position }, false, "unused");
    assert.equal(steps("end"), "(p) => (p >= 1 ? 1 : Math.floor(p * 3) / 3)");
    assert.equal(steps("start"), "(p) => (p <= 0 ? 1 / 3 : Math.min(1, (Math.floor(p * 3) + 1) / 3))");
    assert.equal(steps("both"), "(p) => (p >= 1 ? 1 : (Math.floor(p * 3) + 1) / 4)"); // both: count + 1 levels
    assert.equal(steps("none"), "(p) => (p >= 1 ? 1 : Math.floor(p * 3) / 2)"); // none: count - 1 levels
  });

  it("writes a spring as springEase with its settle time in seconds", () => {
    // Settle times from the Python script (1 ms walk back from 10 s, rounded up to the next 10 ms).
    assert.equal(gsapEase({ kind: "spring", stiffness: 100, damping: 20, mass: 1 }, false, "x"), "springEase(100, 20, 1, 0.93)");
    assert.equal(gsapEase({ kind: "spring", stiffness: 100, damping: 5, mass: 1 }, false, "x"), "springEase(100, 5, 1, 2.69)");
  });

  it("wraps steps and springs in a time-reversing function when mirrored (a curve is mirrored by its points instead)", () => {
    assert.equal(gsapEase({ kind: "steps", count: 3, position: "end" }, true, "x"), "((ease) => (p) => 1 - ease(1 - p))((p) => (p >= 1 ? 1 : Math.floor(p * 3) / 3))");
    assert.equal(gsapEase({ kind: "spring", stiffness: 100, damping: 20, mass: 1 }, true, "x"), "((ease) => (p) => 1 - ease(1 - p))(springEase(100, 20, 1, 0.93))");
  });
});

// The emitted steps functions are run and compared with easing.ts `stepsAt`, the function the stage draws with, at
// the ends, at every step edge (where an off-by-one would show) and inside each step.
describe("the steps functions GSAP is given behave like the stage's stepsAt", () => {
  const samples = [0, 0.1, 0.25, 1 / 3, 0.5, 0.6, 2 / 3, 0.75, 0.9, 0.999, 1];
  for (const position of ["end", "start", "both", "none"] as const) {
    it(`steps(3, ${position})`, () => {
      const ease = evalJs<(p: number) => number>(gsapEase({ kind: "steps", count: 3, position }, false, "x"));
      for (const p of samples) assertClose(ease(p), stepsAt(3, position, p), `p = ${p}`);
    });
  }

  it("matches hand-worked levels at p = 0.5 and at both ends", () => {
    const at = (position: StepPosition, p: number) => evalJs<(p: number) => number>(gsapEase({ kind: "steps", count: 3, position }, false, "x"))(p);
    assertClose(at("end", 0.5), 1 / 3); // floor(1.5) = 1 of 3 levels
    assertClose(at("start", 0.5), 2 / 3); // one jump earlier
    assertClose(at("both", 0.5), 2 / 4); // 4 levels
    assertClose(at("none", 0.5), 1 / 2); // 2 levels
    assertClose(at("start", 0), 1 / 3); // start jumps at once
    assertClose(at("both", 0), 1 / 4);
    assertClose(at("end", 0), 0);
    for (const position of ["end", "start", "both", "none"] as const) assertClose(at(position, 1), 1, position);
  });

  it("time-reverses a mirrored ease: 1 - ease(1 - p)", () => {
    const back = evalJs<(p: number) => number>(gsapEase({ kind: "steps", count: 3, position: "end" }, true, "x"));
    assertClose(back(0), 0); // 1 - end(1)
    assertClose(back(0.5), 2 / 3); // 1 - end(0.5) = 1 - 1/3
    assertClose(back(0.9), 1); // 1 - end(0.1) = 1 - 0
    assertClose(back(1), 1); // 1 - end(0)
  });
});

// SPRING_EASE_JS is text, but it must be the same physics as easing.ts `springAt` (the stage) for under-, critically
// and over-damped springs (three different branches of the formula). It is run here and compared at several points.
describe("SPRING_EASE_JS runs the same spring maths as springAt", () => {
  const springEase = new Function(`${SPRING_EASE_JS.join("\n")}\nreturn springEase;`)() as (k: number, c: number, m: number, settle: number) => (p: number) => number;
  const cases = [
    { name: "under-damped (zeta 0.25)", k: 100, c: 5, m: 1, settle: 2.69 },
    { name: "critically damped (zeta exactly 1)", k: 100, c: 20, m: 1, settle: 0.93 },
    { name: "over-damped (zeta 2)", k: 100, c: 40, m: 1, settle: 2.61 },
    { name: "a heavier mass", k: 170, c: 26, m: 2, settle: 1.3 },
  ];
  for (const { name, k, c, m, settle } of cases) {
    it(name, () => {
      const ease = springEase(k, c, m, settle);
      for (const p of [0, 0.05, 0.1, 0.25, 0.4, 0.5, 0.75, 0.99]) assertClose(ease(p), springAt(k, c, m, p * settle), `p = ${p}`, 1e-12);
      // It ends exactly at 1 (springAt only gets within 0.1% at the settle time).
      assert.equal(ease(1), 1);
    });
  }

  it("matches values from the independent Python script", () => {
    // The under-damped spring overshoots past 1 early on; the others never do.
    assertClose(springEase(100, 5, 1, 2.69)(0.1), 1.3711621457, "under, p 0.1", 1e-9);
    assertClose(springEase(100, 5, 1, 2.69)(0.25), 0.8078115253, "under, p 0.25", 1e-9);
    assertClose(springEase(100, 20, 1, 0.93)(0.5), 0.9459769491, "critical, p 0.5", 1e-9);
    assertClose(springEase(100, 40, 1, 2.61)(0.5), 0.9673605105, "over, p 0.5", 1e-9);
    assertClose(springEase(100, 20, 1, 0.93)(0), 0, "starts at rest", 1e-12);
  });
});

// ---------- 3. Web Animations: exact text ----------

describe("toWaapi: exact text", () => {
  it("writes a one-track fade in full", () => {
    const out = toWaapi(spec({ tracks: [track("opacity", 0, 1, { easing: STANDARD })] }), tokens);
    assert.equal(
      out,
      [
        "// Fade in: Web Animations API (built into every current browser, no library needed).",
        "// Plays when it appears (page load, ad start). Made with the NotLinkedIn motion tools.",
        "",
        'const element = document.querySelector(".motion");',
        'element.style.transformOrigin = "50% 50%";',
        "",
        "const TRACKS = {",
        "  desktop: [",
        "    {",
        "      // Opacity",
        "      keyframes: [",
        '        { offset: 0, opacity: "0", easing: "cubic-bezier(0.2, 0, 0, 1)" },',
        '        { offset: 1, opacity: "1" },',
        "      ],",
        '      options: { duration: 200, delay: 0, iterations: 1, direction: "normal", fill: "both" },',
        "    },",
        "  ],",
        "};",
        "",
        "// Picks the version for this screen and the person's motion setting, each time it plays.",
        "function tracksNow() {",
        "  return TRACKS.desktop;",
        "}",
        "",
        "let running = [];",
        "function play() {",
        "  for (const animation of running) animation.cancel();",
        "  running = tracksNow().map(({ keyframes, options }) => element.animate(keyframes, options));",
        "}",
        "",
        "play();",
        "",
      ].join("\n"),
    );
  });

  it("registers every custom property the spec animates, then builds transform, filter and clip from them", () => {
    const out = toWaapi(
      spec({
        origin: { x: 25, y: 0 },
        tracks: [track("scale", 0.5, 1), track("scaleX", 2, 1), track("brightness", 2, 1), track("clipLeft", 100, 0)],
      }),
      tokens,
      "hero-card",
    );
    assert.ok(out.includes('const element = document.querySelector(".hero-card");'));
    assert.ok(
      out.includes(
        [
          "for (const property of [",
          '  { name: "--mt-scale", syntax: "<number>", inherits: false, initialValue: "1" },',
          '  { name: "--mt-scale-x", syntax: "<number>", inherits: false, initialValue: "1" },',
          '  { name: "--mt-brightness", syntax: "<number>", inherits: false, initialValue: "1" },',
          '  { name: "--mt-clip-left", syntax: "<percentage>", inherits: false, initialValue: "0%" },',
          "]) {",
          "  try {",
          "    CSS.registerProperty(property);",
          "  } catch {",
          "    // Already registered (for example by the CSS export's @property rules).",
          "  }",
          "}",
          // scale and scaleX multiply on the x axis; y only has scale.
          'element.style.transform = "scale(calc(var(--mt-scale) * var(--mt-scale-x)), var(--mt-scale))";',
          'element.style.filter = "brightness(var(--mt-brightness))";',
          'element.style.clipPath = "inset(0% 0% 0% var(--mt-clip-left))";',
          'element.style.transformOrigin = "25% 0%";',
        ].join("\n"),
      ),
    );
    // The keyframes write the custom property by its quoted name, with its unit.
    assert.ok(out.includes('{ offset: 0, "--mt-clip-left": "100%", easing: "cubic-bezier(0, 0, 1, 1)" },'));
  });

  it("registers nothing for properties animated directly (opacity, radius, colours), which keep their camelCase names", () => {
    const out = toWaapi(spec({ tracks: [track("radius", 0, 8), track("backgroundColor", { color: "#ff8000" }, { color: "#1d4ed8" })] }), tokens);
    assert.ok(!out.includes("registerProperty"));
    assert.ok(!out.includes("element.style.transform ="));
    assert.ok(out.includes('{ offset: 1, borderRadius: "8px" },'));
    assert.ok(out.includes('{ offset: 0, backgroundColor: "#ff8000", easing: "cubic-bezier(0, 0, 1, 1)" },'));
  });

  it("puts each segment's own easing on the keyframe that starts it, never on the last", () => {
    const steps: Easing = { kind: "steps", count: 2, position: "end" };
    const three: Track = {
      ...track("x", -40, 0),
      keyframes: [
        { offset: 0, value: -40 },
        { offset: 0.5, value: 10, easing: steps },
        { offset: 1, value: 0, easing: STANDARD }, // ignored: nothing comes after the last keyframe
      ],
    };
    const out = toWaapi(spec({ tracks: [three] }), tokens);
    assert.ok(
      out.includes(
        [
          '        { offset: 0, "--mt-x": "-40px", easing: "cubic-bezier(0, 0, 1, 1)" },',
          '        { offset: 0.5, "--mt-x": "10px", easing: "steps(2, jump-end)" },',
          '        { offset: 1, "--mt-x": "0px" },',
        ].join("\n"),
      ),
    );
  });

  it("writes a forever loop as iterations: Infinity, and keeps direction, fill and delay", () => {
    const out = toWaapi(spec({ tracks: [track("rotate", 0, 360, { iterations: "infinite", direction: "alternate-reverse", fill: "none", delay: 150, duration: 1000 })] }), tokens);
    assert.ok(out.includes('options: { duration: 1000, delay: 150, iterations: Infinity, direction: "alternate-reverse", fill: "none" },'));
  });

  it("names the tokens used in the header and writes their values", () => {
    const out = toWaapi(spec({ tracks: [track("opacity", 0, 1, { duration: { token: "duration-md" }, easing: { token: "ease-standard" } })] }), tokens);
    assert.ok(out.includes("// Design tokens are written as their values here (duration-md, ease-standard); the JSON spec says where each is used.\n"));
    assert.ok(out.includes('options: { duration: 250, delay: 0, iterations: 1, direction: "normal", fill: "both" },'));
    assert.ok(out.includes('easing: "cubic-bezier(0.2, 0, 0, 1)"'));
    // No tokens: no such line.
    assert.ok(!toWaapi(spec({ tracks: [track("opacity", 0, 1)] }), tokens).includes("Design tokens"));
  });

  it("checks the variants in order: reduced, phone, tablet, then desktop", () => {
    const out = toWaapi(
      spec({ tracks: [track("x", -40, 0)], breakpoints: { tablet: { duration: 0.5, distance: 1 }, phone: { duration: 1, distance: 0.5 } }, reduced: "fade" }),
      tokens,
    );
    assert.ok(
      out.includes(
        [
          "function tracksNow() {",
          '  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return TRACKS.reduced;',
          '  if (matchMedia("(max-width: 639px)").matches) return TRACKS.phone;',
          '  if (matchMedia("(max-width: 1023px)").matches) return TRACKS.tablet;',
          "  return TRACKS.desktop;",
          "}",
        ].join("\n"),
      ),
    );
    // The TRACKS object lists them in the same order.
    const order = ["  reduced: [", "  phone: [", "  tablet: [", "  desktop: ["].map((line) => out.indexOf(line));
    assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), `order ${order}`);
  });

  it("wires each trigger", () => {
    const tail = (trigger: MotionSpec["trigger"]) => {
      const out = toWaapi(spec({ trigger, tracks: [track("opacity", 0, 1)] }), tokens);
      return out.slice(out.indexOf("running = tracksNow()") + "running = tracksNow().map(({ keyframes, options }) => element.animate(keyframes, options));\n}\n\n".length);
    };
    assert.equal(tail("load"), "play();\n");
    assert.equal(tail("hover"), 'element.addEventListener("pointerenter", play);\n');
    assert.equal(tail("press"), 'element.addEventListener("pointerdown", play);\n');
    // Keyboard focus only: a mouse click also focuses a button, and :focus-visible tells the two apart.
    assert.equal(tail("focus"), ["const onFocus = () => {", '  if (element.matches(":focus-visible")) play();', "};", 'element.addEventListener("focus", onFocus);', ""].join("\n"));
    assert.equal(tail("toggle"), '// Call play() when the element is switched on (where you set aria-pressed="true", for example).\n');
    assert.equal(
      tail("in-view"),
      [
        "const observer = new IntersectionObserver((entries) => {",
        "  if (entries.some((entry) => entry.isIntersecting)) {",
        "    play();",
        "    observer.disconnect();",
        "  }",
        "});",
        "observer.observe(element);",
        "",
      ].join("\n"),
    );
  });

  it("refuses a spec that fails the gate and a class name that is not kebab-case", () => {
    assert.throws(() => toWaapi({ ...spec(), name: "" }, tokens), RangeError);
    assert.throws(() => toWaapi(spec(), tokens, 'x"); alert(1); ("'), RangeError);
    assert.throws(() => toGsap(spec(), tokens, "Bad Class"), RangeError);
  });
});

// ---------- 4. Web Animations: run the snippet ----------

// The whole exported snippet is run against fake browser globals: `document.querySelector` returns a fake element
// that records `animate` calls and listeners, `matchMedia` answers from a chosen list of matching queries,
// `CSS.registerProperty` records what was registered and `IntersectionObserver` lets the test scroll the element in.
type AnimateCall = { keyframes: Record<string, unknown>[]; options: Record<string, unknown> };
function runWaapi(code: string, matching: readonly string[] = [], options: { registerThrows?: boolean } = {}) {
  const animateCalls: AnimateCall[] = [];
  const cancelled: number[] = [];
  const listeners = new Map<string, () => void>();
  const registered: unknown[] = [];
  const queried: string[] = [];
  const state = { focusVisible: false };
  const observers: { callback: (entries: { isIntersecting: boolean }[]) => void; observed: unknown[]; disconnected: boolean }[] = [];
  const element = {
    style: {} as Record<string, string>,
    animate(keyframes: Record<string, unknown>[], opts: Record<string, unknown>) {
      const id = animateCalls.length;
      animateCalls.push({ keyframes, options: opts });
      return { cancel: () => cancelled.push(id) };
    },
    addEventListener(event: string, handler: () => void) {
      listeners.set(event, handler);
    },
    matches(selector: string) {
      return selector === ":focus-visible" && state.focusVisible;
    },
  };
  const document = {
    querySelector(selector: string) {
      queried.push(selector);
      return element;
    },
  };
  const CSS = {
    registerProperty(property: unknown) {
      registered.push(property);
      if (options.registerThrows) throw new Error("already registered");
    },
  };
  const matchMedia = (query: string) => ({ matches: matching.includes(query) });
  class FakeObserver {
    entry: (typeof observers)[number];
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      this.entry = { callback, observed: [], disconnected: false };
      observers.push(this.entry);
    }
    observe(target: unknown) {
      this.entry.observed.push(target);
    }
    disconnect() {
      this.entry.disconnected = true;
    }
  }
  new Function("document", "CSS", "matchMedia", "IntersectionObserver", code)(document, CSS, matchMedia, FakeObserver);
  return { element, animateCalls, cancelled, listeners, registered, queried, observers, state };
}

describe("toWaapi: the snippet runs and plays the right variant", () => {
  // An x slide with a phone breakpoint (half time, half distance) and reduced motion "fade" (x jumps to its end).
  const slide = spec({
    tracks: [track("x", -40, 0, { duration: 400, easing: STANDARD })],
    breakpoints: { tablet: { duration: 1, distance: 1 }, phone: { duration: 0.5, distance: 0.5 } },
    reduced: "fade",
  });
  const code = toWaapi(slide, tokens);
  const REDUCE = "(prefers-reduced-motion: reduce)";
  const PHONE = "(max-width: 639px)";

  it("sets up the element: registers --mt-x and builds the transform from it", () => {
    const run = runWaapi(code);
    assert.deepEqual(run.queried, [".motion"]);
    assert.deepEqual(run.registered, [{ name: "--mt-x", syntax: "<length>", inherits: false, initialValue: "0px" }]);
    assert.deepEqual(run.element.style, { transform: "translate(var(--mt-x), 0px)", transformOrigin: "50% 50%" });
  });

  it("carries on when the property is already registered (registerProperty throws)", () => {
    const run = runWaapi(code, [], { registerThrows: true });
    assert.equal(run.registered.length, 1);
    assert.equal(run.animateCalls.length, 1); // it still played
  });

  it("plays the desktop variant on load on a wide screen", () => {
    const run = runWaapi(code);
    assert.deepEqual(run.animateCalls, [
      {
        keyframes: [
          { offset: 0, "--mt-x": "-40px", easing: "cubic-bezier(0.2, 0, 0, 1)" },
          { offset: 1, "--mt-x": "0px" },
        ],
        options: { duration: 400, delay: 0, iterations: 1, direction: "normal", fill: "both" },
      },
    ]);
  });

  it("plays the phone variant (half the distance and time) at phone width", () => {
    const run = runWaapi(code, [PHONE]);
    assert.deepEqual(run.animateCalls[0].keyframes, [
      { offset: 0, "--mt-x": "-20px", easing: "cubic-bezier(0.2, 0, 0, 1)" },
      { offset: 1, "--mt-x": "0px" },
    ]);
    assert.equal(run.animateCalls[0].options.duration, 200);
  });

  it("plays the reduced variant when the person asked for less motion, even on a phone", () => {
    const run = runWaapi(code, [REDUCE, PHONE]);
    // Movement jumps to its end: two equal keyframes and a zero duration.
    assert.deepEqual(run.animateCalls, [
      {
        keyframes: [
          { offset: 0, "--mt-x": "0px", easing: "cubic-bezier(0.2, 0, 0, 1)" },
          { offset: 1, "--mt-x": "0px" },
        ],
        options: { duration: 0, delay: 0, iterations: 1, direction: "normal", fill: "both" },
      },
    ]);
  });

  it("plays only when the trigger fires, and cancels the previous run before playing again", () => {
    const run = runWaapi(toWaapi({ ...slide, trigger: "hover" }, tokens));
    assert.equal(run.animateCalls.length, 0); // nothing on load
    const handler = run.listeners.get("pointerenter") as () => void;
    handler();
    assert.equal(run.animateCalls.length, 1);
    assert.deepEqual(run.cancelled, []);
    handler();
    assert.equal(run.animateCalls.length, 2);
    assert.deepEqual(run.cancelled, [0]); // the first run was cancelled, not left running underneath
  });

  it("plays on press", () => {
    const run = runWaapi(toWaapi({ ...slide, trigger: "press" }, tokens));
    (run.listeners.get("pointerdown") as () => void)();
    assert.equal(run.animateCalls.length, 1);
  });

  it("plays on keyboard focus only (not on a mouse click's focus)", () => {
    const run = runWaapi(toWaapi({ ...slide, trigger: "focus" }, tokens));
    const onFocus = run.listeners.get("focus") as () => void;
    onFocus(); // :focus-visible does not match: a pointer focused it
    assert.equal(run.animateCalls.length, 0);
    run.state.focusVisible = true;
    onFocus();
    assert.equal(run.animateCalls.length, 1);
  });

  it("plays once when scrolled into view, then stops watching", () => {
    const run = runWaapi(toWaapi({ ...slide, trigger: "in-view" }, tokens));
    const [observer] = run.observers;
    assert.deepEqual(observer.observed, [run.element]);
    observer.callback([{ isIntersecting: false }]);
    assert.equal(run.animateCalls.length, 0);
    assert.equal(observer.disconnected, false);
    observer.callback([{ isIntersecting: false }, { isIntersecting: true }]);
    assert.equal(run.animateCalls.length, 1);
    assert.equal(observer.disconnected, true);
  });

  it("leaves a toggle to the developer: nothing plays and nothing is listened to", () => {
    const run = runWaapi(toWaapi({ ...slide, trigger: "toggle" }, tokens));
    assert.equal(run.animateCalls.length, 0);
    assert.equal(run.listeners.size, 0);
  });
});

// ---------- 5. GSAP ----------

describe("toGsap: exact text", () => {
  it("writes a one-track fade in full", () => {
    const out = toGsap(spec({ tracks: [track("opacity", 0, 1, { easing: STANDARD })] }), tokens);
    assert.equal(
      out,
      [
        "// Fade in: GSAP 3 (https://gsap.com).",
        "// Plays when it appears (page load, ad start). Made with the NotLinkedIn motion tools.",
        "// Load gsap and its CustomEase plugin yourself, pinned to an exact version.",
        "gsap.registerPlugin(CustomEase);",
        "",
        'const element = document.querySelector(".motion");',
        'element.style.transformOrigin = "50% 50%";',
        "",
        "const VARIANTS = {",
        "  desktop(tl) {",
        "    // Opacity",
        // The CustomEase id is class, name, variant, track and segment, so two snippets on one page don't clash.
        '    tl.fromTo(element, { opacity: 0 }, { opacity: 1, ease: CustomEase.create("motion-fade-in-desktop-1-1", "M0,0 C0.2,0 0,1 1,1"), duration: 0.2, repeat: 0, yoyo: false, immediateRender: true }, 0);',
        "  },",
        "};",
        "",
        "const mm = gsap.matchMedia();",
        'mm.add({ all: "all" }, (context) => {',
        "  const tl = gsap.timeline({ paused: true });",
        "  (VARIANTS.desktop)(tl);",
        "  const play = () => tl.restart(true);",
        "  play();",
        "});",
        "",
      ].join("\n"),
    );
  });

  // GSAP animates transforms and opacity itself (x, scale, rotation...), so registering --mt-x and building a
  // transform from it would fight GSAP's own transform. Only filter and clip parts go through custom properties.
  it("never registers or composites the properties GSAP animates natively", () => {
    const natives = ["x", "y", "scale", "scaleX", "scaleY", "rotate", "skewX", "skewY", "opacity"];
    const out = toGsap(spec({ tracks: natives.map((id) => track(id, 0, 1)) }), tokens);
    assert.ok(!out.includes("registerProperty"));
    assert.ok(!out.includes("--mt-"));
    assert.ok(!out.includes("element.style.transform ="));
    assert.ok(out.includes('const element = document.querySelector(".motion");\nelement.style.transformOrigin = "50% 50%";\n'));
    // GSAP's own names: rotate is "rotation", the others keep theirs; numbers stay numbers.
    for (const name of ["x", "y", "scale", "scaleX", "scaleY", "rotation", "skewX", "skewY", "opacity"]) {
      assert.ok(out.includes(`tl.fromTo(element, { ${name}: 0 }, { ${name}: 1, ease: "none",`), name);
    }
  });

  it("still registers filter and clip parts next to native ones, and composites only those", () => {
    const out = toGsap(spec({ tracks: [track("x", -40, 0), track("blur", 8, 0), track("clipTop", 100, 0)] }), tokens);
    assert.ok(
      out.includes(
        [
          "for (const property of [",
          '  { name: "--mt-blur", syntax: "<length>", inherits: false, initialValue: "0px" },',
          '  { name: "--mt-clip-top", syntax: "<percentage>", inherits: false, initialValue: "0%" },',
          "]) {",
        ].join("\n"),
      ),
    );
    assert.ok(out.includes('element.style.filter = "blur(var(--mt-blur))";\nelement.style.clipPath = "inset(var(--mt-clip-top) 0% 0% 0%)";\n'));
    assert.ok(!out.includes("--mt-x"));
    assert.ok(!out.includes("element.style.transform ="));
    // Custom properties and other strings are quoted CSS text.
    assert.ok(out.includes('tl.fromTo(element, { "--mt-blur": "8px" }, { "--mt-blur": "0px", ease: "none",'));
  });

  it("writes colours and radius as CSS strings under their camelCase names", () => {
    const out = toGsap(spec({ tracks: [track("backgroundColor", { color: "#ff8000" }, { color: "#1d4ed8" }), track("radius", 0, { token: "distance-md", factor: 2 })] }), tokens);
    assert.ok(out.includes('tl.fromTo(element, { backgroundColor: "#ff8000" }, { backgroundColor: "#1d4ed8", ease: "none", duration: 0.2, repeat: 0, yoyo: false, immediateRender: true }, 0);'));
    assert.ok(out.includes('tl.fromTo(element, { borderRadius: "0px" }, { borderRadius: "32px", ease: "none",')); // 16px token x 2
  });

  // A three-keyframe spin with its own middle easing, looping forever back and forth after a delay.
  const spinTrack = (over: Partial<Track>): Track => ({
    ...track("rotate", 0, 360),
    keyframes: [
      { offset: 0, value: 0 },
      { offset: 0.5, value: 90, easing: { kind: "steps", count: 3, position: "start" } },
      { offset: 1, value: 360 },
    ],
    easing: STANDARD,
    duration: 600,
    delay: 250,
    ...over,
  });

  it("writes more than two keyframes as percentage keyframes, each segment's ease on the keyframe that ends it", () => {
    const out = toGsap(spec({ name: "Spin", tracks: [spinTrack({ iterations: "infinite", direction: "alternate", fill: "none" })] }), tokens);
    assert.ok(
      out.includes(
        [
          "    // Rotate",
          "    tl.to(element, {",
          "      keyframes: {",
          '        "0%": { rotation: 0 },',
          '        "50%": { rotation: 90, ease: CustomEase.create("motion-spin-desktop-1-1", "M0,0 C0.2,0 0,1 1,1") },',
          '        "100%": { rotation: 360, ease: (p) => (p <= 0 ? 1 / 3 : Math.min(1, (Math.floor(p * 3) + 1) / 3)) },',
          "      },",
          // Forever is repeat -1; alternate is yoyo; fill none is no immediate render; the delay (250 ms) is the
          // position on the timeline in seconds.
          "      duration: 0.6, repeat: -1, yoyo: true, immediateRender: false,",
          "    }, 0.25);",
        ].join("\n"),
      ),
    );
  });

  it("plays 'reverse' as the keyframes in reverse order, offsets flipped and each curve time-reversed", () => {
    const out = toGsap(spec({ name: "Spin", tracks: [spinTrack({ iterations: 2, direction: "reverse", fill: "backwards" })] }), tokens);
    assert.ok(
      out.includes(
        [
          '        "0%": { rotation: 360 },',
          // 360 -> 90 is the old 90 -> 360 segment (steps, start) played backwards...
          '        "50%": { rotation: 90, ease: ((ease) => (p) => 1 - ease(1 - p))((p) => (p <= 0 ? 1 / 3 : Math.min(1, (Math.floor(p * 3) + 1) / 3))) },',
          // ...and 90 -> 0 is the old first segment (standard), mirrored to 1, 0, 0.8, 1.
          '        "100%": { rotation: 0, ease: CustomEase.create("motion-spin-desktop-1-2", "M0,0 C1,0 0.8,1 1,1") },',
          "      },",
          // Two plays is one repeat; reverse is not a yoyo; fill backwards shows the first frame during the delay.
          "      duration: 0.6, repeat: 1, yoyo: false, immediateRender: true,",
          "    }, 0.25);",
        ].join("\n"),
      ),
    );
  });

  it("plays 'alternate-reverse' backwards first, as a yoyo", () => {
    const out = toGsap(spec({ tracks: [track("opacity", 0, 1, { iterations: 3, direction: "alternate-reverse", fill: "forwards", easing: STANDARD })] }), tokens);
    assert.ok(out.includes('tl.fromTo(element, { opacity: 1 }, { opacity: 0, ease: CustomEase.create("motion-fade-in-desktop-1-1", "M0,0 C1,0 0.8,1 1,1"), duration: 0.2, repeat: 2, yoyo: true, immediateRender: false }, 0);'));
  });

  it("adds the springEase helper only when some variant uses a spring", () => {
    const spring: Easing = { kind: "spring", stiffness: 100, damping: 20, mass: 1 };
    const withSpring = toGsap(spec({ tracks: [track("opacity", 0, 1, { easing: spring })] }), tokens);
    assert.ok(withSpring.includes(`\n${SPRING_EASE_JS.join("\n")}\n`));
    assert.ok(withSpring.includes("ease: springEase(100, 20, 1, 0.93),"));
    assert.ok(!toGsap(spec({ tracks: [track("opacity", 0, 1)] }), tokens).includes("function springEase"));
  });

  it("chooses the variant with gsap.matchMedia conditions in the same order as the Web Animations snippet", () => {
    const out = toGsap(
      spec({ tracks: [track("x", -40, 0)], breakpoints: { tablet: { duration: 0.5, distance: 1 }, phone: { duration: 1, distance: 0.5 } }, reduced: "fade" }),
      tokens,
    );
    assert.ok(out.includes('mm.add({ reduced: "(prefers-reduced-motion: reduce)", phone: "(max-width: 639px)", tablet: "(max-width: 1023px)", all: "all" }, (context) => {'));
    assert.ok(out.includes("  (context.conditions.reduced ? VARIANTS.reduced : context.conditions.phone ? VARIANTS.phone : context.conditions.tablet ? VARIANTS.tablet : VARIANTS.desktop)(tl);"));
    for (const id of ["reduced", "phone", "tablet", "desktop"]) assert.ok(out.includes(`\n  ${id}(tl) {\n`), id);
  });

  // gsap.matchMedia re-runs the callback whenever the screen or motion setting changes; the function it returns is
  // its cleanup. Without removing the listeners there, every change would add one more and play the animation twice.
  it("wires each trigger and returns a cleanup that removes the listeners it added", () => {
    const tail = (trigger: MotionSpec["trigger"]) => {
      const out = toGsap(spec({ trigger, tracks: [track("opacity", 0, 1)] }), tokens);
      return out.slice(out.indexOf("  const play = () => tl.restart(true);\n") + "  const play = () => tl.restart(true);\n".length);
    };
    assert.equal(tail("load"), "  play();\n});\n");
    assert.equal(tail("hover"), ['  element.addEventListener("pointerenter", play);', "  return () => {", '    element.removeEventListener("pointerenter", play);', "  };", "});", ""].join("\n"));
    assert.equal(tail("press"), ['  element.addEventListener("pointerdown", play);', "  return () => {", '    element.removeEventListener("pointerdown", play);', "  };", "});", ""].join("\n"));
    assert.equal(
      tail("focus"),
      [
        "  const onFocus = () => {",
        '    if (element.matches(":focus-visible")) play();',
        "  };",
        '  element.addEventListener("focus", onFocus);',
        "  return () => {",
        '    element.removeEventListener("focus", onFocus);',
        "  };",
        "});",
        "",
      ].join("\n"),
    );
    assert.equal(tail("toggle"), '  // Call play() when the element is switched on (where you set aria-pressed="true", for example).\n});\n');
    assert.equal(
      tail("in-view"),
      [
        "  const observer = new IntersectionObserver((entries) => {",
        "    if (entries.some((entry) => entry.isIntersecting)) {",
        "      play();",
        "      observer.disconnect();",
        "    }",
        "  });",
        "  observer.observe(element);",
        "  return () => {",
        "    observer.disconnect();",
        "  };",
        "});",
        "",
      ].join("\n"),
    );
  });
});

// The GSAP snippet is run against a fake gsap: it must pick the right variant from matchMedia's conditions, and its
// cleanup must remove exactly the listener it added.
describe("toGsap: the snippet runs", () => {
  function runGsap(code: string, conditions: Record<string, boolean>) {
    const listeners: { event: string; handler: unknown; added: boolean }[] = [];
    const tweens: unknown[][] = [];
    let restarts = 0;
    let cleanup: (() => void) | undefined;
    let added: Record<string, string> | undefined;
    const element = {
      style: {} as Record<string, string>,
      addEventListener: (event: string, handler: unknown) => listeners.push({ event, handler, added: true }),
      removeEventListener: (event: string, handler: unknown) => listeners.push({ event, handler, added: false }),
    };
    const timeline = {
      fromTo: (...args: unknown[]) => tweens.push(["fromTo", ...args.slice(1)]),
      to: (...args: unknown[]) => tweens.push(["to", ...args.slice(1)]),
      restart: () => (restarts += 1),
    };
    const gsap = {
      registerPlugin: () => undefined,
      timeline: () => timeline,
      matchMedia: () => ({
        add(conds: Record<string, string>, fn: (context: { conditions: Record<string, boolean> }) => (() => void) | undefined) {
          added = conds;
          cleanup = fn({ conditions }) ?? undefined;
        },
      }),
    };
    const CustomEase = { create: (id: string, path: string) => ({ id, path }) };
    const document = { querySelector: () => element };
    const CSS = { registerProperty: () => undefined };
    new Function("gsap", "CustomEase", "document", "CSS", code)(gsap, CustomEase, document, CSS);
    return { listeners, tweens, restarts: () => restarts, cleanup, added };
  }

  const slide = spec({
    trigger: "hover",
    tracks: [track("x", -40, 0, { duration: 400 })],
    breakpoints: { tablet: { duration: 1, distance: 1 }, phone: { duration: 0.5, distance: 0.5 } },
    reduced: "fade",
  });
  const code = toGsap(slide, tokens);

  it("picks desktop, phone or reduced from the conditions, reduced winning", () => {
    const fromOf = (conditions: Record<string, boolean>) => runGsap(code, conditions).tweens[0];
    assert.deepEqual(fromOf({ reduced: false, phone: false }), ["fromTo", { x: -40 }, { x: 0, ease: "none", duration: 0.4, repeat: 0, yoyo: false, immediateRender: true }, 0]);
    assert.deepEqual(fromOf({ reduced: false, phone: true }), ["fromTo", { x: -20 }, { x: 0, ease: "none", duration: 0.2, repeat: 0, yoyo: false, immediateRender: true }, 0]);
    assert.deepEqual(fromOf({ reduced: true, phone: true }), ["fromTo", { x: 0 }, { x: 0, ease: "none", duration: 0, repeat: 0, yoyo: false, immediateRender: true }, 0]);
  });

  it("asks matchMedia for every condition plus 'all', so it always runs", () => {
    assert.deepEqual(runGsap(code, {}).added, { reduced: "(prefers-reduced-motion: reduce)", phone: "(max-width: 639px)", all: "all" });
  });

  it("restarts the timeline on the trigger, and its cleanup removes the same listener", () => {
    const run = runGsap(code, {});
    assert.equal(run.listeners.length, 1);
    const [{ event, handler }] = run.listeners;
    assert.equal(event, "pointerenter");
    assert.equal(run.restarts(), 0);
    (handler as () => void)();
    assert.equal(run.restarts(), 1);
    (run.cleanup as () => void)();
    assert.deepEqual(run.listeners[1], { event: "pointerenter", handler, added: false });
  });

  it("plays at once on load, with no cleanup to return", () => {
    const run = runGsap(toGsap({ ...slide, trigger: "load" }, tokens), {});
    assert.equal(run.restarts(), 1);
    assert.equal(run.cleanup, undefined);
  });
});
