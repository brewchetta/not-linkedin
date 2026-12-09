// Tests for src/lib/ship-art.ts: the SVG drawings of the login page's pirate-ship intro.
// Run with `npm test`.
//
// The drawings are strings, so the tests check the parts that matter: the class names the
// animation looks for (if one goes missing, the ship silently stops moving), that every group is
// closed, that no colour is hard-coded (the palette lives in CSS variables in ONE place), and that
// the output is the same every time (the waves use a seeded random generator).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CLOUDS,
  FAR_WAVES,
  FOAM_COUNT,
  MID_WAVES,
  NEAR_WAVES,
  SAIL_COUNT,
  cloud,
  sceneMarkup,
  ship,
  skull,
  waveBand,
} from "./ship-art.ts";

// How many times `needle` appears in `text`.
const count = (text: string, needle: string) => text.split(needle).length - 1;

describe("art policy numbers", () => {
  it("pins how many of each thing the scene draws", () => {
    assert.equal(FOAM_COUNT, 9);
    assert.equal(CLOUDS.length, 3);
    assert.equal(SAIL_COUNT, 5);
    assert.equal(FAR_WAVES.length, 2);
    assert.equal(MID_WAVES.length, 1);
    assert.equal(NEAR_WAVES.length, 1);
  });
});

describe("waveBand", () => {
  // 320 px waves, 10 px high, drawn at y = 585 and 520 px tall.
  const band = waveBand("w", 585, 520, 320, 10, "var(--sea1)", 3);

  it("is a group with the given class and fill", () => {
    assert.ok(band.startsWith('<g class="w">'), "wrapped in a group with its class");
    assert.ok(band.endsWith("</g>"));
    assert.ok(band.includes("fill:var(--sea1)"), "uses the fill it was given");
  });

  it("starts one period left of the screen and closes down to the bottom of the band", () => {
    assert.ok(band.includes('d="M-320 585q80 -10 160 0t160 0'), "first wave: a quarter-period curve up, then down");
    // The bottom is y + h = 585 + 520 = 1105; it returns to x = -320.
    assert.ok(band.includes("V1105H-320Z"), "closes the shape");
  });

  it("draws enough waves to cover the screen plus a spare period either side", () => {
    // ceil((1920 + 2 * 320) / 320) = ceil(8) = 8 waves
    assert.equal(count(band, "t160 0"), 8);
    // Each wave gets 4 gouge marks, so 8 * 4 = 32 pale cut lines.
    const gouges = band.split('stroke:var(--accent)')[0].split('"/><path d="')[1];
    assert.equal(count(gouges, "q"), 32);
  });

  it("rounds the wave count up when the period doesn't divide the width", () => {
    // ceil((1920 + 2 * 620) / 620) = ceil(5.097) = 6 waves
    assert.equal(count(waveBand("n", 900, 280, 620, 40, "x", 9), "t310 0"), 6);
  });

  it("is the same every time, and a different seed gives different cut lines", () => {
    assert.equal(waveBand("w", 585, 520, 320, 10, "var(--sea1)", 3), band);
    assert.notEqual(waveBand("w", 585, 520, 320, 10, "var(--sea1)", 4), band);
  });
});

describe("cloud and skull", () => {
  it("cloud is one group with its class, an outline and hatch lines", () => {
    const c = cloud("c1");
    assert.ok(c.startsWith('<g class="c1">'));
    assert.equal(count(c, "<path"), 2);
    assert.equal(count(c, "<g"), count(c, "</g>"));
  });

  it("skull has four crossbone knobs and two eyes, in a group with its class", () => {
    const s = skull("sk");
    assert.ok(s.startsWith('<g class="sk">'));
    assert.equal(count(s, 'r="8"'), 4, "knobs on the crossbones");
    assert.equal(count(s, 'r="10"'), 2, "eye sockets");
    assert.equal(count(s, "<g"), count(s, "</g>"));
  });
});

describe("ship", () => {
  const s = ship("sh");

  it("has the groups the animation moves: one per sail, the flag and two pennants", () => {
    assert.equal(count(s, 'class="sh-s"'), SAIL_COUNT);
    assert.equal(count(s, 'class="sh-f"'), 1);
    assert.equal(count(s, 'class="sh-p1"'), 1);
    assert.equal(count(s, 'class="sh-p2"'), 1);
  });

  it("draws 18 railing posts along the deck and 6 gun ports in the hull", () => {
    // Posts at x = -246, -218, ... while x <= 238: (238 - (-246)) / 28 = 17.28, so 18 posts (the last at 230).
    assert.equal(count(s, "-134V-112"), 18);
    assert.equal(count(s, 'width="34" height="26"'), 6);
  });

  it("puts the skull on the flag, named after the ship's class", () => {
    assert.equal(count(s, 'class="sh-sk"'), 1);
  });

  it("closes every group it opens", () => {
    assert.equal(count(s, "<g"), count(s, "</g>"));
  });

  it("is the same every time", () => {
    assert.equal(ship("sh"), s);
  });
});

describe("sceneMarkup", () => {
  const scene = sceneMarkup();

  it("has the six SVG layers, each closed, and the red wash", () => {
    assert.equal(count(scene, "<svg"), 6);
    assert.equal(count(scene, "</svg>"), 6);
    assert.equal(count(scene, 'class="sail-scrim"'), 1);
  });

  it("contains every class the component animates", () => {
    const needed = [
      "sail-farl", "sail-shipl", "sail-midl", "sail-foaml", "sail-nearl", "sail-stampl",
      "sail-ship", "sail-sh-f", "sail-sh-p1", "sail-sh-p2", "sail-sh-s", "sail-stamp", "sail-scrim",
      "sail-b1", "sail-b2", "sail-b3", "sail-b4", "sail-cl0", "sail-cl1", "sail-cl2",
    ];
    for (const name of needed) assert.ok(scene.includes(name), `missing the class ${name}`);
  });

  it("draws one foam streak per FOAM_COUNT", () => {
    assert.equal(count(scene, 'class="sail-foam"'), 9);
  });

  it("hard-codes no colours: everything uses the palette variables", () => {
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(scene), false, "found a hex colour");
    assert.equal(/\brgb\(|\bhsl\(/.test(scene), false, "found an rgb/hsl colour");
  });

  it("describes the ship and the stamp for screen readers, and hides the rest", () => {
    assert.ok(scene.includes('aria-label="A pirate ship with a skull-and-crossbones flag sailing across the waves"'));
    assert.ok(scene.includes('aria-label="A skull-and-crossbones stamp"'));
    // 6 layers: 2 are described (ship, stamp), 4 are decoration.
    assert.equal(count(scene, 'aria-hidden="true"'), 4);
  });
});
