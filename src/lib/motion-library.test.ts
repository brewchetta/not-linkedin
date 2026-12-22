// Tests for src/lib/motion-library.ts: the ready-made microinteractions and the ad entrance presets.
//
// WHAT THIS FILE PROTECTS. The presets are hand-written data that skip the import gate on their way into the tool (the
// page uses them directly). If one were malformed, the stage would draw nonsense and the exporters would throw. So
// every preset is run through the SAME gate an imported file goes through (`parseMotionSpec`) and resolved against the
// starting token set, exactly the way the page does it. The ids are pinned because the page and saved choices refer to
// presets by id: renaming one silently would break a saved ad timeline.
//
// The safety expectations are pinned too: the loading spinner loops forever and SHOULD be flagged (the tool teaches
// that), while no preset may flash (a flashing preset could cause seizures, WCAG 2.3.1).
//
// Every expected value below is a literal written from reading the presets, never computed by the code under test.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AD_ENTRANCES, MICROINTERACTIONS, adEntranceById } from "./motion-library.ts";
import { parseMotionSpec, resolveSpec, type MotionSpec, type Track } from "./motion-spec.ts";
import { MOTION_SAMPLE, motionTokenValues } from "./motion-tokens.ts";
import { safetyFlags } from "./motion-safety.ts";

// The token values the page itself uses (the starting token set, its only mode).
const TOKENS = motionTokenValues(MOTION_SAMPLE, "base");

// Wraps entrance tracks in a minimal hand-written spec, so they can go through the gate like a real ad layer.
function wrap(tracks: Track[]): MotionSpec {
  return {
    version: 1,
    name: "Entrance check",
    trigger: "load",
    origin: { x: 50, y: 50 },
    tracks,
    breakpoints: { tablet: { duration: 1, distance: 1 }, phone: { duration: 1, distance: 1 } },
    reduced: "fade",
  };
}

// The gate must accept the spec AND give back an identical clean copy: a difference would mean the preset carries a
// field the gate drops (or a value it rewrites), so what the person sees would not be what is exported.
function assertPassesGate(spec: MotionSpec, label: string) {
  const parsed = parseMotionSpec(spec);
  assert.ok(parsed.ok, `${label} fails the gate: ${parsed.ok ? "" : `${parsed.error} (track ${parsed.track})`}`);
  assert.deepEqual(parsed.spec, spec, `${label}: the gate changed the spec`);
}

function assertResolves(spec: MotionSpec, label: string) {
  for (const breakpoint of ["desktop", "tablet", "phone"] as const) {
    const resolved = resolveSpec(spec, TOKENS, breakpoint);
    assert.ok(resolved.ok, `${label} does not resolve at ${breakpoint}: ${resolved.ok ? "" : JSON.stringify(resolved.problem)}`);
  }
}

describe("MICROINTERACTIONS", () => {
  it("are exactly the eight documented presets, in display order", () => {
    assert.deepEqual(
      MICROINTERACTIONS.map((m) => m.id),
      ["button-press", "toggle", "menu-open", "toast", "card-hover", "loading", "error-shake", "success-check"],
    );
  });

  it("have unique ids and labels (the picker lists them by label, the page finds them by id)", () => {
    assert.equal(new Set(MICROINTERACTIONS.map((m) => m.id)).size, 8);
    assert.equal(new Set(MICROINTERACTIONS.map((m) => m.label)).size, 8);
  });

  it("each draw the element they are about", () => {
    assert.deepEqual(
      MICROINTERACTIONS.map((m) => m.element),
      ["button", "toggle", "menu", "toast", "card", "spinner", "field", "check"],
    );
  });

  it("every preset spec passes the import gate unchanged", () => {
    for (const m of MICROINTERACTIONS) assertPassesGate(m.spec, m.id);
  });

  it("every preset resolves against the starting tokens at every breakpoint (no token is missing or out of range)", () => {
    for (const m of MICROINTERACTIONS) assertResolves(m.spec, m.id);
  });

  it("share the documented defaults: phones 0.85x quicker, distances unchanged, reduced motion keeps fades", () => {
    for (const m of MICROINTERACTIONS) {
      assert.deepEqual(m.spec.breakpoints, { tablet: { duration: 1, distance: 1 }, phone: { duration: 0.85, distance: 1 } }, m.id);
      assert.equal(m.spec.reduced, "fade", m.id);
      assert.equal(m.spec.version, 1, m.id);
    }
  });

  it("spread a plain list of values evenly from 0% to 100%, and keep explicit [offset, value] pairs as written", () => {
    // The button press is a two-value list: offsets 0 and 1.
    const press = MICROINTERACTIONS[0].spec.tracks[0];
    assert.deepEqual(press.keyframes, [
      { offset: 0, value: 1 },
      { offset: 1, value: { token: "scale-press", factor: 1 } },
    ]);
    // The error shake gives its offsets by hand.
    const shake = (MICROINTERACTIONS.find((m) => m.id === "error-shake") as (typeof MICROINTERACTIONS)[number]).spec.tracks[0];
    assert.deepEqual(
      shake.keyframes.map((k) => k.offset),
      [0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9, 1],
    );
    assert.deepEqual(
      shake.keyframes.map((k) => k.value),
      [0, -8, 8, -6, 6, -3, 3, 0],
    );
  });

  it("the menu unfolds from its top edge (origin 50% 0%), the others from the centre", () => {
    for (const m of MICROINTERACTIONS) {
      assert.deepEqual(m.spec.origin, m.id === "menu-open" ? { x: 50, y: 0 } : { x: 50, y: 50 }, m.id);
    }
  });
});

describe("MICROINTERACTIONS safety", () => {
  // Flags at desktop, the way the page shows them first.
  const flagsOf = (spec: MotionSpec) => {
    const resolved = resolveSpec(spec, TOKENS, "desktop");
    assert.ok(resolved.ok);
    return safetyFlags(spec, resolved.spec);
  };

  it("the loading spinner IS flagged: it spins forever on its own (large movement and autoplay)", () => {
    const spinner = (MICROINTERACTIONS.find((m) => m.id === "loading") as (typeof MICROINTERACTIONS)[number]).spec;
    // "Forever" is the point of the lesson (a long but finite loop would still be flagged, so pin the loop itself).
    assert.equal(spinner.tracks[0].iterations, "infinite");
    assert.equal(spinner.trigger, "load");
    assert.deepEqual(
      flagsOf(spinner).map((f) => f.code),
      ["large-movement", "autoplay-long"],
    );
  });

  it("no preset is flagged as flashing (that one can cause seizures)", () => {
    for (const m of MICROINTERACTIONS) {
      assert.ok(!flagsOf(m.spec).some((f) => f.code === "flashing"), `${m.id} flashes`);
    }
  });

  it("only the spinner carries a warning or danger flag: the other presets are the polished examples the tool holds up", () => {
    for (const m of MICROINTERACTIONS.filter((x) => x.id !== "loading")) {
      assert.deepEqual(
        flagsOf(m.spec).filter((f) => f.level !== "info"),
        [],
        m.id,
      );
    }
  });

  it("pins the one info-level note: the success check's 600 ms spring is slower than the 500 ms feedback guideline", () => {
    // NOTE (reported to the owner): the file header says presets stay inside the safety rules unless the preset is
    // about exactly that. This info note is the one exception today; if the spring is shortened, update this test.
    const check = (MICROINTERACTIONS.find((m) => m.id === "success-check") as (typeof MICROINTERACTIONS)[number]).spec;
    assert.deepEqual(flagsOf(check), [{ code: "slow-feedback", level: "info" }]);
    for (const m of MICROINTERACTIONS.filter((x) => x.id !== "loading" && x.id !== "success-check")) {
      assert.deepEqual(flagsOf(m.spec), [], m.id);
    }
  });
});

describe("AD_ENTRANCES", () => {
  it("are the documented presets, in display order, with unique ids", () => {
    const ids = AD_ENTRANCES.map((e) => e.id);
    assert.deepEqual(ids, [
      "none",
      "fade-in",
      "fade-up",
      "slide-from-right",
      "slide-from-left",
      "drop-in",
      "pop",
      "slow-zoom",
      "blur-in",
      "wipe",
      "typewriter",
      "tilt-in",
      "pulse",
    ]);
    assert.equal(new Set(ids).size, ids.length);
  });

  it('"none" adds no tracks, whatever the start time', () => {
    const none = adEntranceById("none");
    assert.ok(none);
    assert.deepEqual(none.tracks(0), []);
    assert.deepEqual(none.tracks(500), []);
  });

  it("every entrance's tracks pass the gate inside a spec and resolve, at the earliest and the latest legal start", () => {
    // 0 and 10000 ms are both ends of the gate's delay range (MAX_DELAY_MS), so a start anywhere on the timeline works.
    for (const start of [0, 10_000]) {
      for (const e of AD_ENTRANCES) {
        const spec = wrap(e.tracks(start));
        assertPassesGate(spec, `${e.id} at ${start}`);
        assertResolves(spec, `${e.id} at ${start}`);
      }
    }
  });

  it("every track an entrance adds starts at `start`: the layer's start time IS its tracks' delay", () => {
    for (const e of AD_ENTRANCES) {
      for (const track of e.tracks(1234)) assert.equal(track.delay, 1234, `${e.id} ${track.property}`);
    }
  });

  it("each entrance animates the documented properties", () => {
    const props = Object.fromEntries(AD_ENTRANCES.map((e) => [e.id, e.tracks(0).map((t) => t.property)]));
    assert.deepEqual(props, {
      none: [],
      "fade-in": ["opacity"],
      "fade-up": ["opacity", "y"],
      "slide-from-right": ["opacity", "x"],
      "slide-from-left": ["opacity", "x"],
      "drop-in": ["opacity", "y"],
      pop: ["opacity", "scale"],
      "slow-zoom": ["scale"],
      "blur-in": ["opacity", "blur"],
      wipe: ["clipRight"],
      typewriter: ["clipRight"],
      "tilt-in": ["opacity", "rotate", "scale"],
      pulse: ["scale"],
    });
  });

  it("the slides come from opposite sides (a sign mix-up would make both enter from the same edge)", () => {
    const firstX = (id: string) => (adEntranceById(id) as (typeof AD_ENTRANCES)[number]).tracks(0)[1].keyframes[0].value;
    assert.deepEqual(firstX("slide-from-right"), { token: "distance-2xl", factor: 1 });
    assert.deepEqual(firstX("slide-from-left"), { token: "distance-2xl", factor: -1 });
  });

  it("each call builds fresh tracks (editing one layer's tracks must not change another layer using the same preset)", () => {
    const fadeIn = adEntranceById("fade-in") as (typeof AD_ENTRANCES)[number];
    const a = fadeIn.tracks(0);
    const b = fadeIn.tracks(0);
    assert.notEqual(a[0], b[0]);
    assert.notEqual(a[0].keyframes, b[0].keyframes);
  });

  it("no entrance flashes", () => {
    for (const e of AD_ENTRANCES) {
      const spec = wrap(e.tracks(0));
      const resolved = resolveSpec(spec, TOKENS, "desktop");
      assert.ok(resolved.ok);
      assert.ok(!safetyFlags(spec, resolved.spec).some((f) => f.code === "flashing"), e.id);
    }
  });
});

describe("adEntranceById", () => {
  it("finds an entrance by id", () => {
    assert.equal(adEntranceById("pop")?.label, "Pop");
    assert.equal(adEntranceById("none")?.label, "No animation");
  });

  it("returns undefined for an unknown id (including near misses and a prototype key)", () => {
    assert.equal(adEntranceById("explode"), undefined);
    assert.equal(adEntranceById("Pop"), undefined);
    assert.equal(adEntranceById(""), undefined);
    assert.equal(adEntranceById("toString"), undefined);
  });
});
