// Tests for src/lib/ship-intro.ts: the timing and maths of the login page's pirate-ship intro.
// Run with `npm test`.
//
// Every expected number below was worked out by hand (the arithmetic is in a comment), never by
// calling the code under test. Sines are written as their decimal value, e.g. sin(1.2) = 0.932039.
// Time-dependent rules use a fixed `t`, never the real clock.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  END_CARD_AT,
  FADE_SECONDS,
  FADE_START,
  STAGE_HEIGHT,
  STAGE_WIDTH,
  TOTAL_SECONDS,
  clamp01,
  cloudPosition,
  easeInOut,
  easeOut,
  easeOutBack,
  endCard,
  fadeProgress,
  flagFlutter,
  foamStreak,
  introLayout,
  lerp,
  pennantSkew,
  pushProgress,
  sailScaleX,
  seededRandom,
  seg,
  shipPose,
  waveOffset,
} from "./ship-intro.ts";
import { assertClose } from "./test-helpers.ts";

describe("timing policy numbers", () => {
  // Pinned with literals so a test that uses the constants can't just follow a wrong change.
  it("pins the intro's schedule", () => {
    assert.equal(END_CARD_AT, 5);
    assert.equal(FADE_START, 7.4);
    assert.equal(FADE_SECONDS, 1.2);
    assertClose(TOTAL_SECONDS, 8.6); // 7.4 + 1.2
    assert.equal(STAGE_WIDTH, 1920);
    assert.equal(STAGE_HEIGHT, 1080);
  });
});

describe("clamp01 / seg / lerp", () => {
  it("clamp01 pins to 0..1 at and beyond both edges", () => {
    assert.equal(clamp01(-1), 0);
    assert.equal(clamp01(0), 0);
    assert.equal(clamp01(0.5), 0.5);
    assert.equal(clamp01(1), 1);
    assert.equal(clamp01(2), 1);
  });

  it("seg is 0 before the window, 1 after it and linear inside", () => {
    assert.equal(seg(4, 5, 10), 0, "before the window");
    assert.equal(seg(5, 5, 10), 0, "exactly at the start");
    assert.equal(seg(7.5, 5, 10), 0.5, "halfway: (7.5 - 5) / (10 - 5)");
    assert.equal(seg(10, 5, 10), 1, "exactly at the end");
    assert.equal(seg(11, 5, 10), 1, "after the window");
  });

  it("lerp blends from a to b", () => {
    assert.equal(lerp(10, 20, 0), 10);
    assert.equal(lerp(10, 20, 0.25), 12.5); // 10 + (20 - 10) * 0.25
    assert.equal(lerp(10, 20, 1), 20);
    assert.equal(lerp(20, 10, 0.5), 15, "works downwards too");
  });
});

describe("easing curves", () => {
  it("easeOut: 1 - (1 - p)^3", () => {
    assert.equal(easeOut(0), 0);
    assert.equal(easeOut(0.5), 0.875); // 1 - 0.5^3
    assert.equal(easeOut(1), 1);
  });

  it("easeInOut: slow, fast, slow, with both halves checked", () => {
    assert.equal(easeInOut(0), 0);
    assert.equal(easeInOut(0.25), 0.0625); // 4 * 0.25^3
    assertClose(easeInOut(0.45), 0.3645, "just before the seam: 4 * 0.45^3");
    assert.equal(easeInOut(0.5), 0.5); // the seam between the two halves: 1 - (-1 + 2)^3 / 2
    assertClose(easeInOut(0.55), 0.6355, "just after the seam: 1 - (-1.1 + 2)^3 / 2 = 1 - 0.729 / 2");
    assert.equal(easeInOut(0.75), 0.9375); // 1 - (-1.5 + 2)^3 / 2 = 1 - 0.125 / 2
    assert.equal(easeInOut(1), 1);
  });

  it("easeOutBack starts at 0, ends at 1 and overshoots in between", () => {
    assertClose(easeOutBack(0, 1.6), 0); // 1 + 2.6 * (-1)^3 + 1.6 * (-1)^2 = 1 - 2.6 + 1.6
    assertClose(easeOutBack(1, 1.6), 1);
    // p = 0.5: 1 + 2.6 * (-0.5)^3 + 1.6 * (-0.5)^2 = 1 - 0.325 + 0.4
    assertClose(easeOutBack(0.5, 1.6), 1.075);
    assert.ok(easeOutBack(0.5, 1.6) > 1, "it goes past the target");
    // A smaller overshoot goes past by less: 1 + 1.5 * (-0.125) + 0.5 * 0.25 = 0.9375, not past yet
    assertClose(easeOutBack(0.5, 0.5), 0.9375);
  });
});

describe("seededRandom", () => {
  it("gives the same sequence for the same seed", () => {
    const a = seededRandom(7);
    const b = seededRandom(7);
    for (let i = 0; i < 20; i++) assert.equal(a(), b(), `draw ${i}`);
  });

  it("gives a different sequence for a different seed", () => {
    assert.notEqual(seededRandom(7)(), seededRandom(8)());
  });

  it("stays inside [0, 1) and is spread out (mean near 0.5)", () => {
    const next = seededRandom(3);
    let sum = 0;
    for (let i = 0; i < 2000; i++) {
      const v = next();
      assert.ok(v >= 0 && v < 1, `draw ${i} was ${v}`);
      sum += v;
    }
    assert.ok(Math.abs(sum / 2000 - 0.5) < 0.05, `mean was ${sum / 2000}`);
  });
});

describe("the sailing scene", () => {
  it("pushProgress runs 0 -> 1 over the whole intro", () => {
    assert.equal(pushProgress(0), 0);
    assertClose(pushProgress(TOTAL_SECONDS / 2), 0.5); // easeInOut(0.5)
    assert.equal(pushProgress(TOTAL_SECONDS), 1);
    assert.equal(pushProgress(TOTAL_SECONDS + 5), 1, "stays at 1 afterwards");
  });

  it("shipPose: starts at x 760, ends at 1060, bobs and rocks", () => {
    const start = shipPose(0);
    assert.equal(start.x, 760);
    assertClose(start.y, 755.456313, "748 + 8 * sin(1.2)", 1e-5); // sin(1.2) = 0.932039
    assert.equal(start.rotate, 0); // 2.4 * sin(0)
    assertClose(shipPose(TOTAL_SECONDS / 2).x, 910); // 760 + 300 * 0.5
    assert.equal(shipPose(TOTAL_SECONDS).x, 1060);
    // rock at t = 1: 2.4 * sin(1.45) = 2.4 * 0.992713 = 2.382511
    assertClose(shipPose(1).rotate, 2.382511, "rock", 1e-5);
  });

  it("sailScaleX swells each sail out of step", () => {
    assert.equal(sailScaleX(0, 0), 1); // 1 + 0.022 * sin(0)
    assertClose(sailScaleX(0, 1), 1.021198, "1 + 0.022 * sin(1.3)", 1e-5); // sin(1.3) = 0.963558
  });

  it("flagFlutter wobbles and changes width", () => {
    const f = flagFlutter(0);
    assert.equal(f.skew, 0); // 6 * sin(0)
    assertClose(f.scaleX, 0.990488, "0.94 + 0.06 * sin(1)", 1e-5); // sin(1) = 0.841471
  });

  it("pennantSkew uses the phase it is given", () => {
    assert.equal(pennantSkew(0, 0), 0);
    assertClose(pennantSkew(0, 1.6), 8.996166, "9 * sin(1.6)", 1e-5); // sin(1.6) = 0.999574
  });

  it("cloudPosition drifts right 10 px per second and floats", () => {
    assert.deepEqual(cloudPosition(0, 360, 200, 0), { x: 360, y: 200 });
    const later = cloudPosition(10, 360, 200, 0);
    assert.equal(later.x, 460); // 360 + 10 * 10
    assertClose(later.y, 198.602923, "200 + 5 * sin(6) = 200 - 1.397077", 1e-5); // sin(6) = -0.279415
  });

  it("waveOffset slides left, wraps at one period and bobs", () => {
    const w = waveOffset(2, 16, 320, 3, 0);
    assert.equal(w.x, -32); // -(2 * 16 % 320)
    assertClose(w.y, 1.546503, "3 * sin(2.6)", 1e-5); // sin(2.6) = 0.515501
    // 25 * 16 = 400, which is one period (320) and 80 over, so the slide wraps back to -80.
    assert.equal(waveOffset(25, 16, 320, 3, 0).x, -80);
    // Exactly one period: 20 * 16 = 320 -> back to the start (0, not a full period away).
    assert.equal(Math.abs(waveOffset(20, 16, 320, 3, 0).x), 0);
  });

  it("foamStreak: position and fade depend on how far through its life it is", () => {
    const born = foamStreak(0, 0, 1000);
    assert.equal(born.x, 1270); // 1000 + 270 - 0 * 520
    assert.equal(born.y, 756); // 756 + (0 % 3) * 13
    assert.equal(born.opacity, 0, "invisible at the start of its life");
    // i = 3: life = 3 / 9 = 1/3 -> x = 1270 - 520 / 3 = 1096.667, y = 756 + (3 % 3) * 13 = 756
    const third = foamStreak(0, 3, 1000);
    assertClose(third.x, 1096.666667, "x", 1e-5);
    assert.equal(third.y, 756);
    // i = 4: life = 4/9 -> y = 756 + 13 = 769; opacity = sin(pi * 4/9) = sin(80 deg) = 0.984808
    const fourth = foamStreak(0, 4, 1000);
    assert.equal(fourth.y, 769);
    assertClose(fourth.opacity, 0.984808, "opacity", 1e-5);
    assert.equal(foamStreak(0, 2, 1000).y, 782, "756 + 2 * 13");
    // Life wraps around: t = 2, i = 0 -> (1.1) % 1 = 0.1 -> x = 1270 - 52 = 1218
    assertClose(foamStreak(2, 0, 1000).x, 1218, "wrapped life", 1e-9);
  });
});

describe("endCard", () => {
  it("shows nothing before 5 s (but the stamp waits at 1.4x size)", () => {
    const c = endCard(0);
    assert.equal(c.scrimOpacity, 0);
    assert.equal(c.stampOpacity, 0);
    assert.equal(c.stampScale, 1.4);
    assert.equal(c.stampRotate, -7);
    assert.equal(c.wordsOpacity, 0);
    assert.equal(c.wordsShift, 80);
    assert.equal(c.barScale, 0);
  });

  it("every part starts exactly on its own cue", () => {
    assert.equal(endCard(5).scrimOpacity, 0, "wash starts at 5.0");
    assert.ok(endCard(5.1).scrimOpacity > 0, "...and is rising just after");
    assert.equal(endCard(5.3).wordsOpacity, 0, "words start at 5.3");
    assert.ok(endCard(5.4).wordsOpacity > 0);
    assert.equal(endCard(6.5).barScale, 0, "underline starts at 6.5");
    assert.ok(endCard(6.6).barScale > 0);
  });

  it("is halfway through each part's own window at the right times", () => {
    assertClose(endCard(5.4).scrimOpacity, 0.875, "wash: 0.4 / 0.8 = 0.5 -> easeOut");
    assertClose(endCard(5.075).stampOpacity, 0.875, "stamp: 0.075 / 0.15 = 0.5");
    const words = endCard(5.65); // (5.65 - 5.3) / 0.7 = 0.5
    assertClose(words.wordsOpacity, 0.875);
    assertClose(words.wordsShift, 10, "80 * (1 - 0.875)");
    assertClose(endCard(6.9).barScale, 0.875, "bar: (6.9 - 6.5) / 0.8 = 0.5");
    // Stamp scale at 5.35: progress 0.5 -> easeOutBack = 1.075 -> 1.4 + (1 - 1.4) * 1.075 = 0.97
    assertClose(endCard(5.35).stampScale, 0.97, "overshoots below 1 on the way down", 1e-9);
  });

  it("is settled by the end", () => {
    const c = endCard(10);
    assert.equal(c.scrimOpacity, 1);
    assert.equal(c.stampOpacity, 1);
    assertClose(c.stampScale, 1);
    assert.equal(c.wordsOpacity, 1);
    assert.equal(c.wordsShift, 0);
    assert.equal(c.barScale, 1);
    assertClose(c.stampRotate, -6.505459, "-7 + 1.2 * sin(9)", 1e-5); // sin(9) = 0.412118
  });
});

describe("fadeProgress", () => {
  it("fades from the normal start over FADE_SECONDS", () => {
    assert.equal(fadeProgress(7.4, 7.4), 0, "not started");
    assert.equal(fadeProgress(7, 7.4), 0, "before it");
    assertClose(fadeProgress(8, 7.4), 0.5, "halfway: 0.6 / 1.2"); // 7.4 + 0.6
    assert.equal(fadeProgress(8.6, 7.4), 1, "finished");
    assert.equal(fadeProgress(9, 7.4), 1, "stays finished");
  });

  it("a skip starts the fade at the moment it was pressed", () => {
    assert.equal(fadeProgress(3, 3), 0);
    assertClose(fadeProgress(3.6, 3), 0.5);
    assert.equal(fadeProgress(4.2, 3), 1);
  });
});

describe("introLayout", () => {
  it("a 16:9 screen shows the whole canvas, 1:1", () => {
    const l = introLayout(1920, 1080);
    assert.equal(l.scale, 1);
    assert.equal(l.visibleWidth, 1920);
    assert.equal(l.visibleHeight, 1080);
    assertClose(l.wordsLeft, 115.2, "1920 * 0.06");
    assertClose(l.wordsTop, 151.2, "1080 * 0.14");
    assertClose(l.wordsWidth, 998.4, "1920 * 0.52");
    assertClose(l.wordsFontSize, 199.68, "1920 * 0.104");
    assertClose(l.stampX, 1401.6, "1920 * 0.73");
    assertClose(l.stampY, 432, "1080 * 0.4");
    assert.equal(l.stampSize, 1, "min(1, 1920 / 1200)");
  });

  it("a very wide window crops top and bottom and moves the words inside what's visible", () => {
    const l = introLayout(2560, 1080);
    assertClose(l.scale, 1.333333, "2560 / 1920", 1e-5);
    assertClose(l.visibleWidth, 1920);
    assertClose(l.visibleHeight, 810, "1080 / 1.3333");
    // top = (1080 - 810) / 2 = 135
    assertClose(l.wordsTop, 248.4, "135 + 810 * 0.14", 1e-6);
    assertClose(l.stampY, 459, "135 + 810 * 0.4", 1e-6);
  });

  it("a tall phone crops the sides and stacks the end card", () => {
    const l = introLayout(390, 844);
    assertClose(l.scale, 0.781481, "844 / 1080", 1e-5);
    assertClose(l.visibleWidth, 499.052, "390 / 0.781481", 1e-2);
    assert.equal(l.visibleHeight, 1080);
    // left = (1920 - 499.052) / 2 = 710.474
    assertClose(l.wordsLeft, 760.379, "710.474 + 499.052 * 0.1", 1e-2);
    assertClose(l.wordsTop, 151.2, "1080 * 0.14");
    assertClose(l.wordsWidth, 399.242, "499.052 * 0.8", 1e-2);
    assertClose(l.wordsFontSize, 94.820, "499.052 * 0.19", 1e-2);
    assertClose(l.stampX, 960, "centred");
    assertClose(l.stampY, 712.8, "1080 * 0.66");
    assertClose(l.stampSize, 0.415877, "499.052 / 1200", 1e-4);
  });

  it("portrait starts the moment the screen is narrower than it is tall", () => {
    // 1000 x 1000 (square) is NOT portrait; 999 x 1000 is. Compare the end-card layout each uses.
    const square = introLayout(1000, 1000); // scale = 1000 / 1080, visible width = 1080
    assertClose(square.wordsWidth, 561.6, "1080 * 0.52 (landscape rule)", 1e-6);
    assertClose(square.wordsFontSize, 112.32, "1080 * 0.104 (landscape rule)", 1e-6);
    assertClose(square.stampY, 432, "1080 * 0.4 (landscape rule)", 1e-6);
    const almost = introLayout(999, 1000);
    // visible width = 999 / (1000 / 1080) = 1078.92
    assertClose(almost.wordsWidth, 863.136, "1078.92 * 0.8 (portrait rule)", 1e-3);
    assertClose(almost.wordsFontSize, 204.9948, "1078.92 * 0.19 (portrait rule)", 1e-3);
    assertClose(almost.stampY, 712.8, "1080 * 0.66 (portrait rule)", 1e-6);
  });

  it("falls back to the canvas size when the window reports 0 (no NaN)", () => {
    for (const [w, h] of [[0, 0], [0, 800], [1200, 0], [-5, 300]]) {
      const l = introLayout(w, h);
      for (const [name, value] of Object.entries(l)) {
        assert.ok(Number.isFinite(value), `${w}x${h}: ${name} was ${value}`);
      }
    }
    // A zero width alone uses the canvas width 1920 against the real height: 800 / 1080 > 1920 / 1920 is false,
    // so the scale is max(1920 / 1920, 800 / 1080) = 1 and the whole canvas width shows.
    assert.equal(introLayout(0, 800).scale, 1);
  });
});
