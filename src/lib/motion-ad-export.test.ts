// Tests for src/lib/motion-ad-export.ts: a whole animated ad in each handoff format. The single-animation exporters
// have their own tests; these check only what joining the layers adds: the right layers, the right class names, the
// JS blocks that keep each layer's names apart, and the native helpers kept once so the file compiles.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { exportAd } from "./motion-ad-export.ts";
import { defaultAdTimeline, layerSpec, type AdTimeline } from "./motion-ad.ts";
import { MOTION_SAMPLE, motionTokenValues } from "./motion-tokens.ts";

const tokens = motionTokenValues(MOTION_SAMPLE, "base");
const count = (text: string, needle: string) => text.split(needle).length - 1;

// Only two animated layers: the headline fades up and the photo comes into focus (the blur track makes SwiftUI use
// no InsetRect, so the clip case is tested separately). Everything else does nothing.
function twoLayers(): AdTimeline {
  const t = defaultAdTimeline("wide");
  for (const id of ["background", "photo", "body", "button", "logo"] as const) t.layers[id] = layerSpec(id, "none", 0);
  t.layers.photo = layerSpec("photo", "blur-in", 0);
  t.layers.headline = layerSpec("headline", "fade-up", 300);
  return t;
}

describe("exportAd", () => {
  it("CSS: an intro line, then only the animated layers, each under its heading with its own class", () => {
    const css = exportAd(twoLayers(), tokens, "css");
    assert.ok(css.startsWith("/* Animated ad, wide (1200 x 628): 2 of 6 layers animate. */\n\n"));
    assert.equal(count(css, "/* ---------- "), 2);
    assert.ok(css.indexOf("/* ---------- Photo (.ad-photo) ---------- */") < css.indexOf("/* ---------- Headline (.ad-headline) ---------- */"));
    assert.match(css, /\n\.ad-headline \{\n/);
    assert.ok(!css.includes(".ad-body"), "a layer with no animation is left out");
  });
  it("JSON: the size and EVERY layer by id, the quiet ones with no tracks", () => {
    const data = JSON.parse(exportAd(twoLayers(), tokens, "json"));
    assert.equal(data.format, "wide");
    assert.equal(data.width, 1200);
    assert.equal(data.height, 628);
    assert.deepEqual(Object.keys(data.layers), ["background", "photo", "headline", "body", "button", "logo"]);
    assert.equal(data.layers.body.tracks.length, 0);
    assert.equal(data.layers.headline.selector, ".ad-headline");
    assert.equal(data.layers.headline.tracks[0].delay.ms, 300);
  });
  it("JavaScript: each layer sits in its own { } block, so two `const element`s never clash", () => {
    for (const format of ["waapi", "gsap"] as const) {
      const js = exportAd(twoLayers(), tokens, format);
      assert.ok(js.startsWith("// Animated ad, wide (1200 x 628): 2 of 6 layers animate.\n\n"), format);
      assert.equal(count(js, "\n{\n"), 2, format);
      assert.equal(count(js, '  const element = document.querySelector(".ad-'), 2, format);
      // The block really parses as JavaScript (a clash would be a SyntaxError here).
      assert.doesNotThrow(() => new Function(js), format);
      assert.ok(js.endsWith("}\n"), format);
    }
  });
  it("SwiftUI: `import SwiftUI` and InsetRect appear once, however many layers need them", () => {
    const t = twoLayers();
    t.layers.body = layerSpec("body", "wipe", 500); // a clip track: needs InsetRect
    t.layers.button = layerSpec("button", "typewriter", 900); // another clip
    const swift = exportAd(t, tokens, "swiftui");
    assert.equal(count(swift, "import SwiftUI\n"), 1);
    assert.equal(count(swift, "struct InsetRect: Shape {"), 1);
    assert.equal(count(swift, "struct AdBodyTextValues {"), 1);
    assert.equal(count(swift, "struct AdButtonValues {"), 1);
  });
  it("Compose: the springEasing helper appears once, however many layers use a spring", () => {
    const t = twoLayers();
    t.layers.headline = layerSpec("headline", "drop-in", 0); // a spring
    t.layers.logo = layerSpec("logo", "drop-in", 400); // another spring
    const kotlin = exportAd(t, tokens, "compose");
    assert.equal(count(kotlin, "fun springEasing("), 1);
    assert.equal(count(kotlin, "// ---------- "), 3);
  });
  it("with nothing animated, says so and lists no layers", () => {
    const t = defaultAdTimeline("square");
    for (const id of ["background", "photo", "headline", "body", "button", "logo"] as const) t.layers[id] = layerSpec(id, "none", 0);
    assert.equal(exportAd(t, tokens, "css"), "/* Animated ad, square (1080 x 1080): 0 of 6 layers animate. */\n\n");
    assert.equal(exportAd(t, tokens, "compose"), "// Animated ad, square (1080 x 1080): 0 of 6 layers animate.\n\n");
  });
});
