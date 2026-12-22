// Tests for src/lib/motion-ad.ts: the animated ad's layers, frame layout, frame sizes and starting timeline.
//
// WHAT THIS FILE PROTECTS.
//   - The layer list and its ORDER: the stage paints layers in this order (background at the back, logo on top) and
//     the export writes them in this order, so a reshuffle would put the photo over the headline.
//   - The frame layout: every ad size must have a box for every layer, and every box must sit inside the frame
//     (0 to 100 percent), or a layer would be missing or drawn off the edge.
//   - The frame sizes: they must match the Social ad generator's sizes, pinned here as literals so a change to
//     ad-formats.ts is a deliberate decision, not a silent one.
//   - `layerSpec`: each layer is an ordinary MotionSpec that passes the same gate as everything else, with its start
//     time as its tracks' delay.
//
// Every expected value below is a literal, never computed by the code under test.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AD_FORMATS } from "./ad-formats.ts";
import { AD_FRAME_LAYOUT, AD_LAYERS, DEFAULT_AD_ENTRANCES, defaultAdTimeline, frameSize, layerClass, layerSpec } from "./motion-ad.ts";
import { checkedClass } from "./motion-export.ts";
import { parseMotionSpec, resolveSpec } from "./motion-spec.ts";
import { MOTION_SAMPLE, motionTokenValues } from "./motion-tokens.ts";

const TOKENS = motionTokenValues(MOTION_SAMPLE, "base");
const LAYER_IDS = ["background", "photo", "headline", "body", "button", "logo"];

describe("AD_LAYERS", () => {
  it("are the six layers, back to front (the order the stage paints and the export writes)", () => {
    assert.deepEqual(
      AD_LAYERS.map((l) => l.id),
      LAYER_IDS,
    );
    assert.deepEqual(
      AD_LAYERS.map((l) => l.label),
      ["Background", "Photo", "Headline", "Body text", "Button", "Logo"],
    );
  });
});

describe("AD_FRAME_LAYOUT", () => {
  it("has a layout for exactly the ad generator's sizes", () => {
    assert.deepEqual(Object.keys(AD_FRAME_LAYOUT).sort(), AD_FORMATS.map((f) => f.id).sort());
  });

  it("has a box for every layer (and nothing else) in every size", () => {
    for (const format of AD_FORMATS) {
      assert.deepEqual(Object.keys(AD_FRAME_LAYOUT[format.id]).sort(), [...LAYER_IDS].sort(), format.id);
    }
  });

  it("keeps every box inside the frame, with a real size (0 to 100 percent on both axes)", () => {
    for (const format of AD_FORMATS) {
      for (const [layer, box] of Object.entries(AD_FRAME_LAYOUT[format.id])) {
        const where = `${format.id} ${layer}`;
        assert.ok(box.x >= 0 && box.y >= 0, `${where} starts outside the frame`);
        assert.ok(box.width > 0 && box.height > 0, `${where} has no size`);
        assert.ok(box.x + box.width <= 100, `${where} runs off the right edge`);
        assert.ok(box.y + box.height <= 100, `${where} runs off the bottom edge`);
      }
    }
  });

  it("the background fills the whole frame in every size", () => {
    for (const format of AD_FORMATS) {
      assert.deepEqual(AD_FRAME_LAYOUT[format.id].background, { x: 0, y: 0, width: 100, height: 100 }, format.id);
    }
  });
});

describe("frameSize", () => {
  it("matches the ad generator's sizes in pixels", () => {
    assert.deepEqual(frameSize("square"), { width: 1080, height: 1080 });
    assert.deepEqual(frameSize("story"), { width: 1080, height: 1920 });
    assert.deepEqual(frameSize("wide"), { width: 1200, height: 628 });
  });
});

describe("layerSpec", () => {
  it("builds a spec named after the layer, played on load, that passes the gate unchanged", () => {
    const spec = layerSpec("headline", "fade-up", 300);
    assert.equal(spec.name, "Ad headline");
    assert.equal(spec.trigger, "load");
    assert.deepEqual(spec.origin, { x: 50, y: 50 });
    assert.equal(spec.reduced, "fade");
    const parsed = parseMotionSpec(spec);
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.spec, spec);
  });

  it("lower-cases a multi-word label for the name", () => {
    assert.equal(layerSpec("body", "fade-in", 0).name, "Ad body text");
  });

  it("phones keep the timing but move 0.6x as far (an ad is smaller on a phone)", () => {
    assert.deepEqual(layerSpec("photo", "fade-in", 0).breakpoints, {
      tablet: { duration: 1, distance: 1 },
      phone: { duration: 1, distance: 0.6 },
    });
  });

  it("uses the start time as every track's delay", () => {
    const spec = layerSpec("button", "pop", 800);
    assert.deepEqual(
      spec.tracks.map((t) => [t.property, t.delay]),
      [
        ["opacity", 800],
        ["scale", 800],
      ],
    );
  });

  it("gives no tracks for an unknown entrance (an old saved id never throws) and for 'none'", () => {
    const unknown = layerSpec("logo", "explode", 100);
    assert.deepEqual(unknown.tracks, []);
    assert.equal(unknown.name, "Ad logo");
    assert.ok(parseMotionSpec(unknown).ok, "a layer with no tracks is still a valid spec");
    assert.deepEqual(layerSpec("logo", "none", 100).tracks, []);
  });
});

describe("defaultAdTimeline", () => {
  it("is square unless asked otherwise", () => {
    assert.equal(defaultAdTimeline().format, "square");
    assert.equal(defaultAdTimeline("story").format, "story");
    assert.equal(defaultAdTimeline("wide").format, "wide");
  });

  it("has one spec per layer, in layer order", () => {
    assert.deepEqual(Object.keys(defaultAdTimeline().layers), LAYER_IDS);
  });

  it("is the documented staggered build: photo first, then the words, then the button, the logo last", () => {
    const { layers } = defaultAdTimeline();
    const summary = Object.fromEntries(
      Object.entries(layers).map(([id, spec]) => [id, spec.tracks.map((t) => `${t.property}@${t.delay}`)]),
    );
    assert.deepEqual(summary, {
      background: ["opacity@0"],
      photo: ["scale@0"],
      headline: ["opacity@300", "y@300"],
      body: ["opacity@500", "y@500"],
      button: ["opacity@800", "scale@800"],
      logo: ["opacity@1100"],
    });
    assert.deepEqual(DEFAULT_AD_ENTRANCES.button, { entrance: "pop", start: 800 });
  });

  it("every layer passes the gate and resolves against the starting tokens at every breakpoint", () => {
    for (const [id, spec] of Object.entries(defaultAdTimeline().layers)) {
      const parsed = parseMotionSpec(spec);
      assert.ok(parsed.ok, id);
      for (const bp of ["desktop", "tablet", "phone"] as const) assert.ok(resolveSpec(spec, TOKENS, bp).ok, `${id} at ${bp}`);
    }
  });
});

describe("layerClass", () => {
  it("prefixes the layer id with ad-", () => {
    assert.equal(layerClass("headline"), "ad-headline");
    assert.equal(layerClass("background"), "ad-background");
  });

  it("is a legal class name for every layer (the exporters refuse anything else)", () => {
    for (const l of AD_LAYERS) assert.equal(checkedClass(layerClass(l.id)), `ad-${l.id}`);
  });
});
