// Tests for src/lib/motion-timeline.ts: the stage's playback clock (scrubber length, advancing, looping, resting at the
// end) and the time readout.
//
// Expected numbers are worked out by hand from the rules in the file's header (the arithmetic is small enough to do in
// a comment next to each one), never computed with the code under test.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { END_REST_MS, LOOP_PLAYS_SHOWN, MIN_TIMELINE_MS, SPEED, advance, formatMs, shownTime, timelineMs } from "./motion-timeline.ts";
import { propertyById, type PropertyInfo, type ResolvedSpec, type ResolvedTrack } from "./motion-spec.ts";

const OPACITY = propertyById("opacity") as PropertyInfo;
const linear = { kind: "bezier" as const, points: [0, 0, 1, 1] as const };

// A one-track resolved spec with just the timing that matters here.
function spec(...tracks: { delayMs: number; durationMs: number; iterations: number }[]): ResolvedSpec {
  return {
    name: "T",
    trigger: "load",
    origin: { x: 50, y: 50 },
    tracks: tracks.map(
      (t): ResolvedTrack => ({
        property: OPACITY,
        keyframes: [
          { offset: 0, value: 0, easing: linear },
          { offset: 1, value: 1, easing: linear },
        ],
        direction: "normal",
        fill: "both",
        ...t,
      }),
    ),
  };
}

describe("policy numbers", () => {
  it("are pinned as literals", () => {
    assert.equal(MIN_TIMELINE_MS, 1000);
    assert.equal(LOOP_PLAYS_SHOWN, 3);
    assert.equal(END_REST_MS, 600);
    assert.deepEqual(SPEED, { min: 0.1, max: 2, step: 0.05 });
  });
});

describe("timelineMs", () => {
  it("is the latest end of any track: delay + duration x plays", () => {
    // 200 + 600 x 2 = 1400, later than 0 + 900.
    assert.equal(timelineMs([spec({ delayMs: 0, durationMs: 900, iterations: 1 }, { delayMs: 200, durationMs: 600, iterations: 2 })]), 1400);
  });
  it("looks across several specs (an ad's layers)", () => {
    assert.equal(timelineMs([spec({ delayMs: 0, durationMs: 1200, iterations: 1 }), spec({ delayMs: 1500, durationMs: 500, iterations: 1 })]), 2000);
  });
  it("counts three plays of a forever loop", () => {
    // 100 + 800 x 3 = 2500.
    assert.equal(timelineMs([spec({ delayMs: 100, durationMs: 800, iterations: Infinity })]), 2500);
  });
  it("is never shorter than a second, on both sides of the limit", () => {
    assert.equal(timelineMs([spec({ delayMs: 0, durationMs: 150, iterations: 1 })]), 1000);
    assert.equal(timelineMs([spec({ delayMs: 0, durationMs: 1000, iterations: 1 })]), 1000);
    assert.equal(timelineMs([spec({ delayMs: 0, durationMs: 1001, iterations: 1 })]), 1001);
    assert.equal(timelineMs([]), 1000);
  });
  it("a zero-length hold counts only its delay (0 x a forever loop is not NaN)", () => {
    assert.equal(timelineMs([spec({ delayMs: 1500, durationMs: 0, iterations: 1 })]), 1500);
  });
});

describe("advance", () => {
  it("does nothing while paused", () => {
    const paused = { time: 300, playing: false };
    assert.equal(advance(paused, 1000, 1, 1000, true), paused);
  });
  it("moves by the elapsed time times the speed", () => {
    assert.deepEqual(advance({ time: 100, playing: true }, 16, 1, 1000, true), { time: 116, playing: true });
    assert.deepEqual(advance({ time: 100, playing: true }, 16, 0.5, 1000, true), { time: 108, playing: true });
  });
  it("rests on the end for END_REST_MS (scaled by speed) before looping back to 0", () => {
    // end 1000, rest 600 at speed 1: still resting just before 1600, looped at 1600.
    assert.deepEqual(advance({ time: 1590, playing: true }, 9, 1, 1000, true), { time: 1599, playing: true });
    assert.deepEqual(advance({ time: 1590, playing: true }, 10, 1, 1000, true), { time: 0, playing: true });
    // At speed 2 the rest is 1200 ms of clock time (the same 600 ms of real time): 1000 + 1200 = 2200.
    assert.deepEqual(advance({ time: 2100, playing: true }, 40, 2, 1000, true), { time: 2180, playing: true });
    assert.deepEqual(advance({ time: 2100, playing: true }, 50, 2, 1000, true), { time: 0, playing: true });
  });
  it("without looping, stops exactly at the end once the rest is over", () => {
    assert.deepEqual(advance({ time: 1590, playing: true }, 10, 1, 1000, false), { time: 1000, playing: false });
  });
});

describe("shownTime", () => {
  it("never shows past the end while resting there", () => {
    assert.equal(shownTime({ time: 1300, playing: true }, 1000), 1000);
    assert.equal(shownTime({ time: 999, playing: true }, 1000), 999);
  });
});

describe("formatMs", () => {
  it("says milliseconds under a second and seconds from one second up", () => {
    assert.equal(formatMs(0), "0 ms");
    assert.equal(formatMs(249.6), "250 ms");
    assert.equal(formatMs(999), "999 ms");
    assert.equal(formatMs(1000), "1 s");
    assert.equal(formatMs(1250), "1.25 s");
    assert.equal(formatMs(1234), "1.23 s");
  });
});
