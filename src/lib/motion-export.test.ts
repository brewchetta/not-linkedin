// Tests for src/lib/motion-export.ts: the shared export rules, the CSS snippet and the JSON handoff spec.
//
// WHAT THIS FILE PROTECTS.
//   - THE GATE. Every exporter must refuse a spec that fails `parseMotionSpec`, a spec whose tokens don't exist, and a
//     class name that is not kebab-case. Exported text is pasted into other people's projects, so a name such as
//     "x;y" or "Bad Class" must never reach a selector.
//   - THE CSS TEXT. Developers paste it as is, so the expectations here are whole, exact strings written by hand for
//     small hand-written specs: the @property rules (in a fixed order), the base rule, the animation list, the
//     breakpoint media blocks (only where they change something), the reduced-motion block and the keyframes.
//   - THE BREAKPOINT LOGIC (`variantsNeeded`). A tablet rule's max-width also covers phones, so a phone variant must be
//     compared with what a phone would otherwise get (the tablet's factors), not with desktop's.
//   - THE JSON SPEC. Parsed and checked field by field (tokens, from/to, durations with token names, a null total for a
//     forever loop, the reduced-motion tracks and the safety warning codes).
//
// Tokens are a small hand-made `MotionTokenValues` (not the starting token set), so every fallback value in an
// expected string can be checked by eye against the table just below. Nothing expected is computed by the code under
// test.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CSS_DIRECT,
  CSS_VARS,
  MOTION_EXPORT_FORMATS,
  checkedClass,
  checkedSpec,
  compositeDeclarations,
  cssTarget,
  easingRefCss,
  keyframeProperty,
  motionFilename,
  num,
  resolvedOrThrow,
  slugOf,
  timeCss,
  toCss,
  toJsonSpec,
  tokensUsed,
  triggerLabel,
  triggerSelector,
  valueCss,
  variantsNeeded,
} from "./motion-export.ts";
import { PROPERTIES, propertyById, type MotionSpec, type PropertyInfo, type Track } from "./motion-spec.ts";
import type { MotionTokenValues } from "./motion-tokens.ts";

// ---------- Hand-made fixtures ----------

// The token table every expectation below reads from.
const TOKENS: MotionTokenValues = {
  durations: new Map([
    ["duration-md", 250],
    ["delay-xs", 50],
  ]),
  curves: new Map([["ease-standard", [0.2, 0, 0, 1] as const]]),
  distances: new Map([["distance-md", 16]]),
  numbers: new Map([["scale-press", 0.96]]),
};

const prop = (id: string) => propertyById(id) as PropertyInfo;

// A track with plain defaults; each test overrides what it is about.
function track(property: string, from: Track["keyframes"][number]["value"], to: Track["keyframes"][number]["value"], extra: Partial<Track> = {}): Track {
  return {
    property,
    keyframes: [
      { offset: 0, value: from },
      { offset: 1, value: to },
    ],
    duration: 200,
    delay: 0,
    easing: { kind: "bezier", points: [0.2, 0, 0, 1] },
    iterations: 1,
    direction: "normal",
    fill: "both",
    ...extra,
  };
}

function spec(extra: Partial<MotionSpec> = {}): MotionSpec {
  return {
    version: 1,
    name: "Fade",
    trigger: "load",
    origin: { x: 50, y: 50 },
    tracks: [track("opacity", 0, 1)],
    breakpoints: { tablet: { duration: 1, distance: 1 }, phone: { duration: 1, distance: 1 } },
    reduced: "keep",
    ...extra,
  };
}

const bps = (tablet: [number, number], phone: [number, number]): MotionSpec["breakpoints"] => ({
  tablet: { duration: tablet[0], distance: tablet[1] },
  phone: { duration: phone[0], distance: phone[1] },
});

// "Slide": two tracks, tokens everywhere, a keyframe easing, a forever loop, both breakpoints, reduced "fade".
const SLIDE: MotionSpec = {
  version: 1,
  name: "Slide",
  trigger: "hover",
  origin: { x: 0, y: 100 },
  tracks: [
    {
      property: "x",
      keyframes: [
        { offset: 0, value: 0, easing: { kind: "steps", count: 4, position: "end" } },
        { offset: 1, value: { token: "distance-md", factor: -1 } },
      ],
      duration: { token: "duration-md" },
      delay: 50,
      easing: { token: "ease-standard" },
      iterations: 1,
      direction: "normal",
      fill: "both",
    },
    track("scale", 1, 1.1, {
      duration: 100,
      delay: { token: "delay-xs" },
      easing: { kind: "bezier", points: [0, 0, 1, 1] },
      iterations: "infinite",
      direction: "alternate",
      fill: "none",
    }),
  ],
  breakpoints: bps([0.5, 1], [0.5, 0.5]),
  reduced: "fade",
};

// ---------- 1. The gate ----------

describe("checkedSpec", () => {
  it("returns the gate's clean copy (unknown fields dropped)", () => {
    const withExtra = { ...spec(), sneaky: "<script>" } as unknown as MotionSpec;
    assert.deepEqual(checkedSpec(withExtra), spec());
  });

  it("throws, naming the gate's reason, for a spec that fails the gate", () => {
    assert.throws(() => checkedSpec(spec({ name: "a*/b" })), { name: "RangeError", message: /\(bad-name\)/ });
    assert.throws(() => checkedSpec(spec({ tracks: [track("width", 0, 1)] })), { name: "RangeError", message: /\(bad-property\)/ });
    assert.throws(() => checkedSpec(null as unknown as MotionSpec), { name: "RangeError", message: /\(not-a-spec\)/ });
  });
});

describe("resolvedOrThrow", () => {
  it("resolves at desktop by default, and at a breakpoint when asked (durations times its factor)", () => {
    const s = spec({ breakpoints: bps([0.5, 1], [0.25, 1]) });
    assert.equal(resolvedOrThrow(s, TOKENS).tracks[0].durationMs, 200);
    assert.equal(resolvedOrThrow(s, TOKENS, "tablet").tracks[0].durationMs, 100);
    assert.equal(resolvedOrThrow(s, TOKENS, "phone").tracks[0].durationMs, 50);
  });

  it("throws for a missing token", () => {
    const s = spec({ tracks: [track("opacity", 0, 1, { duration: { token: "duration-huge" } })] });
    assert.throws(() => resolvedOrThrow(s, TOKENS), { name: "RangeError", message: /\(missing-token\)/ });
  });

  it("throws for a token that lands outside the property's range after its factor (0.96 x 10 > scale's max of 5)", () => {
    const s = spec({ tracks: [track("scale", 1, { token: "scale-press", factor: 10 })] });
    assert.throws(() => resolvedOrThrow(s, TOKENS), { name: "RangeError", message: /\(out-of-range\)/ });
    // One step inside: 0.96 x 5 = 4.8 is fine.
    const ok = spec({ tracks: [track("scale", 1, { token: "scale-press", factor: 5 })] });
    assert.equal(resolvedOrThrow(ok, TOKENS).tracks[0].keyframes[1].value, 4.8);
  });
});

describe("checkedClass", () => {
  it("accepts kebab-case class names", () => {
    assert.equal(checkedClass("card"), "card");
    assert.equal(checkedClass("ad-headline"), "ad-headline");
    assert.equal(checkedClass("btn2"), "btn2");
  });

  it("refuses anything that could break out of a selector or isn't kebab-case", () => {
    for (const bad of ["Bad Class", "x;y", "", "9lives", "-lead", "trail-", "a{b}", "a.b", "UPPER", "a b"]) {
      assert.throws(() => checkedClass(bad), { name: "RangeError", message: "not a valid class name" }, JSON.stringify(bad));
    }
  });
});

describe("exporters refuse bad input", () => {
  // Both exporters go through the same three checks before writing a single character.
  for (const [label, exporter] of [
    ["toCss", toCss],
    ["toJsonSpec", toJsonSpec],
  ] as const) {
    it(`${label} throws for a spec that fails the gate`, () => {
      assert.throws(() => exporter(spec({ name: "a*/b" }), TOKENS), /\(bad-name\)/);
      assert.throws(() => exporter(spec({ reduced: "maybe" as MotionSpec["reduced"] }), TOKENS), /\(bad-reduced\)/);
    });

    it(`${label} throws for a token that doesn't exist`, () => {
      const s = spec({ tracks: [track("opacity", 0, 1, { easing: { token: "ease-wobbly" } })] });
      assert.throws(() => exporter(s, TOKENS), /\(missing-token\)/);
    });

    it(`${label} throws for a bad class name`, () => {
      assert.throws(() => exporter(spec(), TOKENS, "Bad Class"), /not a valid class name/);
      assert.throws(() => exporter(spec(), TOKENS, "x;y"), /not a valid class name/);
    });
  }
});

// ---------- 2. Small helpers ----------

describe("slugOf", () => {
  it("turns a name into kebab-case", () => {
    assert.equal(slugOf("Card Hover (v2)"), "card-hover-v2");
    assert.equal(slugOf("  Lead in  "), "lead-in");
    assert.equal(slugOf("Hello (world) & co."), "hello-world-co");
  });

  it('falls back to "motion" when nothing usable is left', () => {
    assert.equal(slugOf("!!!"), "motion");
    assert.equal(slugOf(""), "motion");
  });

  it("keeps at most 40 characters, never ending on a dash", () => {
    assert.equal(slugOf("a".repeat(40)), "a".repeat(40));
    assert.equal(slugOf("a".repeat(41)), "a".repeat(40));
    // The 40th character would be the dash between the words: it is trimmed.
    assert.equal(slugOf(`${"a".repeat(39)} b`), "a".repeat(39));
  });
});

describe("num and triggerLabel", () => {
  it("writes at most 4 decimals and never -0", () => {
    assert.equal(num(1 / 3), "0.3333");
    assert.equal(num(-0), "0");
    assert.equal(num(2), "2");
  });

  it("reads a trigger's words from the list", () => {
    assert.equal(triggerLabel("press"), "While pressed");
    assert.equal(triggerLabel("in-view"), "When scrolled into view");
  });
});

describe("tokensUsed", () => {
  it("lists every token (durations, delays, curves, values, keyframe curves) once, sorted", () => {
    assert.deepEqual(tokensUsed(SLIDE), ["delay-xs", "distance-md", "duration-md", "ease-standard"]);
  });

  it("finds a token used only as a keyframe's easing, and ignores numbers and colours", () => {
    const s = spec({
      tracks: [
        {
          ...track("color", { color: "#000000" }, { color: "#ffffff" }),
          keyframes: [
            { offset: 0, value: { color: "#000000" }, easing: { token: "ease-standard" } },
            { offset: 1, value: { color: "#ffffff" } },
          ],
        },
      ],
    });
    assert.deepEqual(tokensUsed(s), ["ease-standard"]);
    assert.deepEqual(tokensUsed(spec()), []);
  });
});

describe("CSS_VARS and CSS_DIRECT (drift with PROPERTIES)", () => {
  it("every property the gate knows is written in exactly one way", () => {
    for (const p of PROPERTIES) {
      const ways = Number(Object.hasOwn(CSS_VARS, p.id)) + Number(Object.hasOwn(CSS_DIRECT, p.id));
      assert.equal(ways, 1, p.id);
    }
  });

  it("neither table names a property the gate doesn't know", () => {
    const known = new Set(PROPERTIES.map((p) => p.id));
    for (const id of [...Object.keys(CSS_VARS), ...Object.keys(CSS_DIRECT)]) assert.ok(known.has(id), id);
  });

  it("every custom property name is unique and starts with --mt-", () => {
    const names = Object.values(CSS_VARS).map((v) => v.name);
    assert.equal(new Set(names).size, names.length);
    for (const name of names) assert.match(name, /^--mt-[a-z-]+$/);
  });
});

describe("keyframeProperty and cssTarget", () => {
  it("names the custom property for transform, filter and clip parts, the real property otherwise", () => {
    assert.equal(keyframeProperty("x"), "--mt-x");
    assert.equal(keyframeProperty("backgroundColor"), "background-color");
    assert.equal(keyframeProperty("radius"), "border-radius");
  });

  it("says in words what each track changes on the element", () => {
    assert.equal(cssTarget("opacity"), "opacity");
    assert.equal(cssTarget("rotate"), "transform (through --mt-rotate)");
    assert.equal(cssTarget("blur"), "filter (through --mt-blur)");
    assert.equal(cssTarget("clipTop"), "clip-path (through --mt-clip-top)");
  });
});

describe("compositeDeclarations", () => {
  const decl = (...ids: string[]) => compositeDeclarations(new Set(ids));

  it("writes nothing when no transform, filter or clip part is used (the element's own styles stay)", () => {
    assert.deepEqual(decl(), []);
    assert.deepEqual(decl("opacity", "color", "radius"), []);
  });

  it("fills a missing translate axis with 0px", () => {
    assert.deepEqual(decl("x"), ["transform: translate(var(--mt-x), 0px);"]);
    assert.deepEqual(decl("y"), ["transform: translate(0px, var(--mt-y));"]);
  });

  it("builds the transform in the fixed order translate, rotate, scale, skew (the stage's order)", () => {
    assert.deepEqual(decl("skewY", "scale", "rotate", "y", "x"), [
      "transform: translate(var(--mt-x), var(--mt-y)) rotate(var(--mt-rotate)) scale(var(--mt-scale), var(--mt-scale)) skew(0deg, var(--mt-skew-y));",
    ]);
    assert.deepEqual(decl("skewX"), ["transform: skew(var(--mt-skew-x), 0deg);"]);
  });

  it("multiplies scale with a per-axis scale, and uses 1 for an axis nothing scales", () => {
    assert.deepEqual(decl("scaleX"), ["transform: scale(var(--mt-scale-x), 1);"]);
    assert.deepEqual(decl("scale", "scaleY"), ["transform: scale(var(--mt-scale), calc(var(--mt-scale) * var(--mt-scale-y)));"]);
    assert.deepEqual(decl("scaleX", "scaleY"), ["transform: scale(var(--mt-scale-x), var(--mt-scale-y));"]);
  });

  it("writes the filter in a fixed order and the clip with 0% for the edges nothing clips", () => {
    assert.deepEqual(decl("saturate", "blur"), ["filter: blur(var(--mt-blur)) saturate(var(--mt-saturate));"]);
    assert.deepEqual(decl("brightness"), ["filter: brightness(var(--mt-brightness));"]);
    assert.deepEqual(decl("clipRight"), ["clip-path: inset(0% var(--mt-clip-right) 0% 0%);"]);
    assert.deepEqual(decl("clipLeft", "clipTop", "clipBottom"), ["clip-path: inset(var(--mt-clip-top) 0% var(--mt-clip-bottom) var(--mt-clip-left));"]);
  });

  it("writes transform, then filter, then clip-path", () => {
    assert.deepEqual(decl("clipTop", "blur", "rotate"), [
      "transform: rotate(var(--mt-rotate));",
      "filter: blur(var(--mt-blur));",
      "clip-path: inset(var(--mt-clip-top) 0% 0% 0%);",
    ]);
  });
});

// ---------- 3. Values ----------

describe("valueCss", () => {
  it("writes a number with the property's unit", () => {
    assert.equal(valueCss(prop("opacity"), 0.5, TOKENS, false), "0.5");
    assert.equal(valueCss(prop("x"), 10, TOKENS, false), "10px");
    assert.equal(valueCss(prop("rotate"), -45, TOKENS, false), "-45deg");
    assert.equal(valueCss(prop("clipLeft"), 0.123456, TOKENS, false), "0.1235%");
  });

  it("writes a colour as its hex", () => {
    assert.equal(valueCss(prop("color"), { color: "#15803d" }, TOKENS, true), "#15803d");
  });

  it("writes a token as var() with its value as the fallback, times its factor only when the factor isn't 1", () => {
    assert.equal(valueCss(prop("x"), { token: "distance-md", factor: 1 }, TOKENS, false), "var(--distance-md, 16px)");
    assert.equal(valueCss(prop("x"), { token: "distance-md", factor: -1 }, TOKENS, false), "calc(var(--distance-md, 16px) * -1)");
    assert.equal(valueCss(prop("x"), { token: "distance-md", factor: 1.5 }, TOKENS, false), "calc(var(--distance-md, 16px) * 1.5)");
    assert.equal(valueCss(prop("scale"), { token: "scale-press", factor: 1 }, TOKENS, false), "var(--scale-press, 0.96)");
  });

  it("multiplies an on-screen distance by --mt-distance in ONE calc() when the spec scales distances", () => {
    assert.equal(valueCss(prop("x"), 10, TOKENS, true), "calc(10px * var(--mt-distance, 1))");
    assert.equal(valueCss(prop("y"), { token: "distance-md", factor: 1 }, TOKENS, true), "calc(var(--distance-md, 16px) * var(--mt-distance, 1))");
    const both = valueCss(prop("x"), { token: "distance-md", factor: -1 }, TOKENS, true);
    assert.equal(both, "calc(var(--distance-md, 16px) * -1 * var(--mt-distance, 1))");
    assert.ok(!both.includes("calc(calc"), "a nested calc() is never written");
  });

  it("never wraps a plain zero, even when scaling distances", () => {
    assert.equal(valueCss(prop("x"), 0, TOKENS, true), "0px");
    assert.equal(valueCss(prop("x"), -0, TOKENS, true), "0px");
  });

  it("scales only true on-screen distances: blur and radius use distance tokens but are not moved by --mt-distance", () => {
    assert.equal(valueCss(prop("blur"), { token: "distance-md", factor: 1 }, TOKENS, true), "var(--distance-md, 16px)");
    assert.equal(valueCss(prop("radius"), 8, TOKENS, true), "8px");
  });
});

describe("timeCss", () => {
  it("writes milliseconds, times the factor", () => {
    assert.equal(timeCss(200, TOKENS), "200ms");
    assert.equal(timeCss(200, TOKENS, 0.5), "100ms");
    assert.equal(timeCss(100, TOKENS, 0.85), "85ms");
  });

  it("writes a token as var() with its value, in calc() only when the factor isn't 1", () => {
    assert.equal(timeCss({ token: "duration-md" }, TOKENS), "var(--duration-md, 250ms)");
    assert.equal(timeCss({ token: "duration-md" }, TOKENS, 1), "var(--duration-md, 250ms)");
    assert.equal(timeCss({ token: "duration-md" }, TOKENS, 0.85), "calc(var(--duration-md, 250ms) * 0.85)");
  });
});

describe("easingRefCss", () => {
  it("writes a curve, steps, and a curve token with its points as the fallback", () => {
    assert.equal(easingRefCss({ kind: "bezier", points: [0.2, 0, 0, 1] }, TOKENS), "cubic-bezier(0.2, 0, 0, 1)");
    assert.equal(easingRefCss({ kind: "steps", count: 4, position: "end" }, TOKENS), "steps(4, jump-end)");
    assert.equal(easingRefCss({ token: "ease-standard" }, TOKENS), "var(--ease-standard, cubic-bezier(0.2, 0, 0, 1))");
  });

  it("writes a spring as a linear() curve (the only way CSS can draw one)", () => {
    const css = easingRefCss({ kind: "spring", stiffness: 300, damping: 14, mass: 1 }, TOKENS);
    assert.match(css, /^linear\(0, .*, 1\)$/);
  });
});

// ---------- 4. CSS ----------

describe("triggerSelector", () => {
  it("writes the selector that starts the animation for each trigger", () => {
    assert.equal(triggerSelector("load", "m"), ".m");
    assert.equal(triggerSelector("hover", "m"), ".m:hover");
    assert.equal(triggerSelector("press", "m"), ".m:active");
    assert.equal(triggerSelector("focus", "m"), ".m:focus-visible");
    assert.equal(triggerSelector("in-view", "m"), ".m.is-in-view");
    assert.equal(
      triggerSelector("toggle", "m"),
      '.m.is-on,\n.m[aria-pressed="true"],\n.m[aria-checked="true"],\n.m[aria-expanded="true"]',
    );
  });
});

describe("variantsNeeded", () => {
  const opacityOnly = (b: MotionSpec["breakpoints"]) => spec({ breakpoints: b });
  const withX = (b: MotionSpec["breakpoints"]) => spec({ breakpoints: b, tracks: [track("x", 0, 10)] });

  it("needs nothing when both breakpoints match desktop", () => {
    assert.deepEqual(variantsNeeded(opacityOnly(bps([1, 1], [1, 1]))), { tablet: false, phone: false });
  });

  it("needs the tablet variant only, when the phone matches the tablet (the tablet rule already covers phones)", () => {
    assert.deepEqual(variantsNeeded(opacityOnly(bps([0.8, 1], [0.8, 1]))), { tablet: true, phone: false });
  });

  it("spells out the phone when it matches DESKTOP but not the tablet (tablet 0.8, phone 1)", () => {
    assert.deepEqual(variantsNeeded(opacityOnly(bps([0.8, 1], [1, 1]))), { tablet: true, phone: true });
  });

  it("needs the phone only, when only the phone differs", () => {
    assert.deepEqual(variantsNeeded(opacityOnly(bps([1, 1], [0.8, 1]))), { tablet: false, phone: true });
  });

  it("ignores distance factors unless a track moves on screen (x or y)", () => {
    assert.deepEqual(variantsNeeded(opacityOnly(bps([1, 0.5], [1, 0.25]))), { tablet: false, phone: false });
    // blur uses distance tokens but is not an on-screen movement.
    assert.deepEqual(variantsNeeded(spec({ breakpoints: bps([1, 0.5], [1, 0.25]), tracks: [track("blur", 4, 0)] })), { tablet: false, phone: false });
    assert.deepEqual(variantsNeeded(withX(bps([1, 0.5], [1, 0.25]))), { tablet: true, phone: true });
    // Phone the same as the tablet: the tablet rule already covers it.
    assert.deepEqual(variantsNeeded(withX(bps([1, 0.5], [1, 0.5]))), { tablet: true, phone: false });
    // Tablet back to 1 for distance, phone the same: the phone must undo the tablet's 0.5.
    assert.deepEqual(variantsNeeded(withX(bps([1, 0.5], [1, 1]))), { tablet: true, phone: true });
  });
});

describe("toCss", () => {
  it("writes the smallest animation exactly: header, base rule, animation, keyframes", () => {
    assert.equal(
      toCss(spec(), TOKENS),
      [
        "/* Fade: plays when it appears (page load, ad start). Made with the NotLinkedIn motion tools. */",
        "",
        ".motion {",
        "  transform-origin: 50% 50%;",
        "}",
        "",
        ".motion {",
        "  animation: motion-fade-1-opacity 200ms cubic-bezier(0.2, 0, 0, 1) 0ms 1 normal both;",
        "}",
        "",
        "@keyframes motion-fade-1-opacity {",
        "  0% { opacity: 0; }",
        "  100% { opacity: 1; }",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("writes a two-track, token-heavy animation exactly (properties, list, breakpoints, reduced motion, keyframes)", () => {
    assert.equal(
      toCss(SLIDE, TOKENS, "card"),
      [
        "/* Slide: plays on hover. Made with the NotLinkedIn motion tools. */",
        "/* Design tokens used: delay-xs, distance-md, duration-md, ease-standard. Each var() carries the token's value as a fallback. */",
        "",
        "@property --mt-x {",
        '  syntax: "<length>";',
        "  inherits: false;",
        "  initial-value: 0px;",
        "}",
        "",
        "@property --mt-scale {",
        '  syntax: "<number>";',
        "  inherits: false;",
        "  initial-value: 1;",
        "}",
        "",
        ".card {",
        "  transform-origin: 0% 100%;",
        "  transform: translate(var(--mt-x), 0px) scale(var(--mt-scale), var(--mt-scale));",
        "}",
        "",
        ".card:hover {",
        "  animation:",
        "    card-slide-1-x var(--duration-md, 250ms) var(--ease-standard, cubic-bezier(0.2, 0, 0, 1)) 50ms 1 normal both,",
        "    card-slide-2-scale 100ms cubic-bezier(0, 0, 1, 1) var(--delay-xs, 50ms) infinite alternate none;",
        "}",
        "",
        "/* Tablet: 0.5x the time, 1x the distance. */",
        "@media (max-width: 1023px) {",
        "  .card:hover {",
        "    animation-duration: calc(var(--duration-md, 250ms) * 0.5), 50ms;",
        "    animation-delay: 25ms, calc(var(--delay-xs, 50ms) * 0.5);",
        "  }",
        "}",
        "",
        "/* Phone: 0.5x the time, 0.5x the distance. */",
        "@media (max-width: 639px) {",
        "  .card { --mt-distance: 0.5; }",
        "}",
        "",
        "/* For people who asked their system for less motion (movement jumps to its end; fades and colours stay). */",
        "@media (prefers-reduced-motion: reduce) {",
        "  .card:hover {",
        "    animation:",
        "      card-slide-reduced-1-x 0ms var(--ease-standard, cubic-bezier(0.2, 0, 0, 1)) 50ms 1 normal both,",
        "      card-slide-reduced-2-scale 0ms cubic-bezier(0, 0, 1, 1) var(--delay-xs, 50ms) 1 normal none;",
        "  }",
        "}",
        "",
        "@keyframes card-slide-1-x {",
        "  0% { --mt-x: 0px; animation-timing-function: steps(4, jump-end); }",
        "  100% { --mt-x: calc(var(--distance-md, 16px) * -1 * var(--mt-distance, 1)); }",
        "}",
        "",
        "@keyframes card-slide-2-scale {",
        "  0% { --mt-scale: 1; }",
        "  100% { --mt-scale: 1.1; }",
        "}",
        "",
        "@keyframes card-slide-reduced-1-x {",
        "  0% { --mt-x: calc(var(--distance-md, 16px) * -1 * var(--mt-distance, 1)); }",
        "  100% { --mt-x: calc(var(--distance-md, 16px) * -1 * var(--mt-distance, 1)); }",
        "}",
        "",
        "@keyframes card-slide-reduced-2-scale {",
        "  0% { --mt-scale: 1.1; }",
        "  100% { --mt-scale: 1.1; }",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("writes a toggle exactly: the how-to note, the four-way selector (indented inside media), a colour, reduced 'static'", () => {
    const s = spec({
      name: "Switch",
      trigger: "toggle",
      tracks: [track("backgroundColor", { color: "#000000" }, { color: "#ffffff" }, { duration: 300, easing: { kind: "bezier", points: [0.4, 0, 0.2, 1] }, fill: "forwards" })],
      // A phone distance change with no x or y track changes nothing, so no media block is written for it.
      breakpoints: bps([1, 1], [1, 0]),
      reduced: "static",
    });
    assert.equal(
      toCss(s, TOKENS, "switch"),
      [
        "/* Switch: plays when switched on. Made with the NotLinkedIn motion tools. */",
        "/* Add the class is-on (or set aria-pressed, aria-checked or aria-expanded to true) to play it. */",
        "",
        ".switch {",
        "  transform-origin: 50% 50%;",
        "}",
        "",
        ".switch.is-on,",
        '.switch[aria-pressed="true"],',
        '.switch[aria-checked="true"],',
        '.switch[aria-expanded="true"] {',
        "  animation: switch-switch-1-backgroundcolor 300ms cubic-bezier(0.4, 0, 0.2, 1) 0ms 1 normal forwards;",
        "}",
        "",
        "/* For people who asked their system for less motion (everything jumps to its end). */",
        "@media (prefers-reduced-motion: reduce) {",
        "  .switch.is-on,",
        '  .switch[aria-pressed="true"],',
        '  .switch[aria-checked="true"],',
        '  .switch[aria-expanded="true"] {',
        "    animation: switch-switch-reduced-1-backgroundcolor 0ms cubic-bezier(0.4, 0, 0.2, 1) 0ms 1 normal forwards;",
        "  }",
        "}",
        "",
        "@keyframes switch-switch-1-backgroundcolor {",
        "  0% { background-color: #000000; }",
        "  100% { background-color: #ffffff; }",
        "}",
        "",
        "@keyframes switch-switch-reduced-1-backgroundcolor {",
        "  0% { background-color: #ffffff; }",
        "  100% { background-color: #ffffff; }",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("writes a comment instead of an animation for a spec with no tracks, and no media blocks", () => {
    const s = spec({ name: "Still", tracks: [], breakpoints: bps([0.5, 0.5], [0.25, 0]), reduced: "fade" });
    assert.equal(
      toCss(s, TOKENS),
      [
        "/* Still: plays when it appears (page load, ad start). Made with the NotLinkedIn motion tools. */",
        "",
        ".motion {",
        "  transform-origin: 50% 50%;",
        "}",
        "",
        "/* No tracks: this element doesn't animate. */",
        "",
      ].join("\n"),
    );
  });

  it("spells out the phone's durations when the phone matches desktop but the tablet doesn't", () => {
    const css = toCss(spec({ breakpoints: bps([0.8, 1], [1, 1]) }), TOKENS);
    assert.ok(
      css.includes(
        [
          "/* Tablet: 0.8x the time, 1x the distance. */",
          "@media (max-width: 1023px) {",
          "  .motion {",
          "    animation-duration: 160ms;",
          "    animation-delay: 0ms;",
          "  }",
          "}",
          "",
          "/* Phone: 1x the time, 1x the distance. */",
          "@media (max-width: 639px) {",
          "  .motion {",
          "    animation-duration: 200ms;",
          "    animation-delay: 0ms;",
          "  }",
          "}",
        ].join("\n"),
      ),
      css,
    );
  });

  it("writes only the block that changes something", () => {
    const tabletOnly = toCss(spec({ breakpoints: bps([0.8, 1], [0.8, 1]) }), TOKENS);
    assert.ok(tabletOnly.includes("@media (max-width: 1023px)"));
    assert.ok(!tabletOnly.includes("@media (max-width: 639px)"));
    const phoneOnly = toCss(spec({ breakpoints: bps([1, 1], [0.8, 1]) }), TOKENS);
    assert.ok(!phoneOnly.includes("@media (max-width: 1023px)"));
    assert.ok(phoneOnly.includes("@media (max-width: 639px) {\n  .motion {\n    animation-duration: 160ms;\n    animation-delay: 0ms;\n  }\n}"));
    // A distance change with no x or y track: no media at all, and no --mt-distance anywhere.
    const noMove = toCss(spec({ breakpoints: bps([1, 0.5], [1, 0.5]) }), TOKENS);
    assert.ok(!noMove.includes("@media (max-width"));
    assert.ok(!noMove.includes("--mt-distance"));
  });

  it("undoes the tablet's distance on phones when the phone asks for full distance", () => {
    const css = toCss(spec({ tracks: [track("y", 10, 0)], breakpoints: bps([1, 0.5], [1, 1]) }), TOKENS);
    assert.ok(css.includes("@media (max-width: 1023px) {\n  .motion { --mt-distance: 0.5; }\n}"), css);
    assert.ok(css.includes("@media (max-width: 639px) {\n  .motion { --mt-distance: 1; }\n}"), css);
    assert.ok(css.includes("  0% { --mt-y: calc(10px * var(--mt-distance, 1)); }"), css);
  });

  it("writes no reduced-motion block for 'keep'", () => {
    assert.ok(!toCss(spec({ reduced: "keep" }), TOKENS).includes("prefers-reduced-motion"));
    assert.ok(toCss(spec({ reduced: "fade" }), TOKENS).includes("@media (prefers-reduced-motion: reduce)"));
  });

  it("writes the @property rules in the fixed CSS_VARS order, whatever order the tracks come in", () => {
    const s = spec({ tracks: [track("clipTop", 100, 0), track("blur", 4, 0), track("rotate", 0, 90), track("x", 0, 10)] });
    const order = [...toCss(s, TOKENS).matchAll(/@property (--mt-[a-z-]+)/g)].map((m) => m[1]);
    assert.deepEqual(order, ["--mt-x", "--mt-rotate", "--mt-blur", "--mt-clip-top"]);
  });

  it("names a keyframe's own easing, but never on the last keyframe (it shapes nothing there)", () => {
    const s = spec({
      tracks: [
        {
          ...track("opacity", 0, 1),
          keyframes: [
            { offset: 0, value: 0, easing: { token: "ease-standard" } },
            { offset: 0.5, value: 0.5 },
            { offset: 1, value: 1, easing: { kind: "steps", count: 2, position: "start" } },
          ],
        },
      ],
    });
    const css = toCss(s, TOKENS);
    assert.ok(css.includes("  0% { opacity: 0; animation-timing-function: var(--ease-standard, cubic-bezier(0.2, 0, 0, 1)); }\n  50% { opacity: 0.5; }\n  100% { opacity: 1; }"), css);
    assert.ok(!css.includes("steps(2"));
  });

  it("adds the scroll how-to note for in-view", () => {
    const css = toCss(spec({ trigger: "in-view" }), TOKENS);
    assert.ok(css.includes("/* Add the class is-in-view when it scrolls into view (an IntersectionObserver is the usual way). */"));
    assert.ok(css.includes(".motion.is-in-view {\n  animation:"));
  });

  it("keeps a hostile-looking but valid name inside its comment: outside comments only the fixed alphabet appears", () => {
    const name = "Hello (world) & co.";
    const css = toCss(spec({ name }), TOKENS);
    // The name sits in exactly one place, the first comment.
    assert.equal(css.split(name).length - 1, 1);
    assert.ok(css.startsWith(`/* ${name}: plays`));
    // Every comment that opens also closes.
    assert.equal(css.split("/*").length, css.split("*/").length);
    const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(!code.includes("&") && !code.includes("Hello") && !code.includes("'"), code);
    assert.match(code, /^[a-z0-9\s.,:;%#(){}"=[\]<>*@-]*$/);
    // Its slug is what the keyframes are named after.
    assert.ok(code.includes("@keyframes motion-hello-world-co-1-opacity {"));
  });
});

// ---------- 5. JSON ----------

describe("toJsonSpec", () => {
  it("describes the two-track animation field by field", () => {
    const data = JSON.parse(toJsonSpec(SLIDE, TOKENS, "card"));
    assert.equal(data.name, "Slide");
    assert.equal(data.selector, ".card");
    assert.deepEqual(data.trigger, { id: "hover", label: "On hover", selector: ".card:hover" });
    assert.equal(data.transformOrigin, "0% 100%");
    assert.equal(data.totalMs, null, "a forever loop has no total length");
    assert.deepEqual(data.tokensUsed, ["delay-xs", "distance-md", "duration-md", "ease-standard"]);

    const [x, scale] = data.tracks;
    assert.equal(x.property, "x");
    assert.equal(x.label, "Move sideways (x)");
    assert.equal(x.css, "transform (through --mt-x)");
    assert.deepEqual(x.from, { value: 0, unit: "px" });
    assert.deepEqual(x.to, { value: -16, unit: "px", token: "distance-md", factor: -1 });
    assert.deepEqual(x.keyframes, [
      { offset: 0, value: 0, unit: "px", easing: { kind: "steps", count: 4, position: "end", css: "steps(4, jump-end)" } },
      { offset: 1, value: -16, unit: "px", token: "distance-md", factor: -1 },
    ]);
    assert.deepEqual(x.duration, { ms: 250, token: "duration-md" });
    assert.deepEqual(x.delay, { ms: 50 });
    assert.deepEqual(x.easing, { kind: "bezier", token: "ease-standard", points: [0.2, 0, 0, 1], css: "var(--ease-standard, cubic-bezier(0.2, 0, 0, 1))" });
    assert.equal(x.iterations, 1);
    assert.equal(x.direction, "normal");
    assert.equal(x.fill, "both");

    assert.deepEqual(scale.delay, { ms: 50, token: "delay-xs" });
    assert.deepEqual(scale.easing, { kind: "bezier", points: [0, 0, 1, 1], css: "cubic-bezier(0, 0, 1, 1)" });
    assert.equal(scale.iterations, "infinite");
    assert.equal(scale.direction, "alternate");

    assert.deepEqual(data.breakpoints, {
      tablet: { maxWidth: 1023, durationFactor: 0.5, distanceFactor: 1 },
      phone: { maxWidth: 639, durationFactor: 0.5, distanceFactor: 0.5 },
    });
    assert.equal(data.reducedMotion.strategy, "fade");
    // Both tracks are movement, so in reduced motion they jump to their end value.
    const [rx, rscale] = data.reducedMotion.tracks;
    assert.deepEqual(rx.duration, { ms: 0 });
    assert.deepEqual(rx.from, rx.to);
    assert.deepEqual(rx.to, { value: -16, unit: "px", token: "distance-md", factor: -1 });
    assert.equal(rscale.iterations, 1);
    assert.deepEqual(rscale.from, { value: 1.1, unit: "" });
    assert.deepEqual(data.warnings, []);
  });

  it("gives a finite total in ms, colours as hex, and a spring easing with its parameters", () => {
    const s = spec({
      tracks: [
        track("color", { color: "#000000" }, { color: "#ffffff" }, { duration: 300, delay: 100 }),
        track("scale", 0.5, 1, { duration: 600, easing: { kind: "spring", stiffness: 300, damping: 14, mass: 1 } }),
      ],
    });
    const data = JSON.parse(toJsonSpec(s, TOKENS));
    assert.equal(data.totalMs, 600, "the later end of 100 + 300 and 0 + 600");
    assert.deepEqual(data.tracks[0].from, { value: "#000000" });
    assert.deepEqual(data.tracks[0].to, { value: "#ffffff" });
    assert.equal(data.tracks[0].css, "color");
    const easing = data.tracks[1].easing;
    assert.equal(easing.kind, "spring");
    assert.deepEqual([easing.stiffness, easing.damping, easing.mass], [300, 14, 1]);
    assert.match(easing.css, /^linear\(/);
    assert.deepEqual(data.tokensUsed, []);
    assert.deepEqual(data.reducedMotion, { strategy: "keep", tracks: data.tracks });
  });

  it("joins a toggle's selector list onto one line", () => {
    const data = JSON.parse(toJsonSpec(spec({ trigger: "toggle" }), TOKENS, "sw"));
    assert.equal(data.trigger.selector, '.sw.is-on, .sw[aria-pressed="true"], .sw[aria-checked="true"], .sw[aria-expanded="true"]');
    assert.equal(data.trigger.label, "When switched on");
  });

  it("lists the safety warnings as fixed codes, with the track when there is one", () => {
    // A forever spin on load: large movement (track 0) and autoplay without end.
    const spinner = spec({ reduced: "fade", tracks: [track("rotate", 0, 360, { iterations: "infinite", easing: { kind: "bezier", points: [0, 0, 1, 1] } })] });
    assert.deepEqual(JSON.parse(toJsonSpec(spinner, TOKENS)).warnings, [
      { code: "large-movement", level: "warning", track: 0 },
      { code: "autoplay-long", level: "warning" },
    ]);
    // A slow press that keeps its movement in reduced motion.
    const slowPress = spec({ trigger: "press", reduced: "keep", tracks: [track("x", 0, 10, { duration: 800 })] });
    assert.deepEqual(JSON.parse(toJsonSpec(slowPress, TOKENS)).warnings, [
      { code: "reduced-keeps-movement", level: "warning" },
      { code: "slow-feedback", level: "info" },
    ]);
  });

  it("is valid JSON ending in a newline, and keeps a hostile-looking valid name as plain data", () => {
    const text = toJsonSpec(spec({ name: "Hello (world) & co." }), TOKENS);
    assert.ok(text.endsWith("}\n"));
    assert.equal(JSON.parse(text).name, "Hello (world) & co.");
  });
});

// ---------- 6. Formats ----------

describe("MOTION_EXPORT_FORMATS and motionFilename", () => {
  it("lists the six formats in display order with their extensions and types", () => {
    assert.deepEqual(
      MOTION_EXPORT_FORMATS.map((f) => [f.id, f.extension, f.mime]),
      [
        ["css", ".css", "text/css"],
        ["json", ".motion.json", "application/json"],
        ["waapi", ".waapi.js", "text/javascript"],
        ["gsap", ".gsap.js", "text/javascript"],
        ["swiftui", ".swift", "text/plain"],
        ["compose", ".kt", "text/plain"],
      ],
    );
  });

  it("names the download after the animation's slug", () => {
    assert.equal(motionFilename("Card Hover (v2)", "json"), "card-hover-v2.motion.json");
    assert.equal(motionFilename("Card Hover (v2)", "compose"), "card-hover-v2.kt");
    assert.equal(motionFilename("!!!", "css"), "motion.css");
    assert.equal(motionFilename("../../etc/passwd", "css"), "etc-passwd.css");
  });
});
