// Tests for swipe.ts. The policy numbers (90 px, 0.5 px/ms, 30 px) are pinned as literals so a
// change to them has to be deliberate.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MIN_FLICK_PX, SWIPE_DISTANCE_PX, SWIPE_VELOCITY, decideSwipe, keyAction, tiltFor } from "./swipe.ts";

describe("thresholds", () => {
  it("are pinned", () => {
    assert.equal(SWIPE_DISTANCE_PX, 90);
    assert.equal(SWIPE_VELOCITY, 0.5);
    assert.equal(MIN_FLICK_PX, 30);
  });
});

describe("decideSwipe", () => {
  it("a long slow drag right is yes, left is pass", () => {
    assert.equal(decideSwipe(90, 0, 1000), "yes");
    assert.equal(decideSwipe(-90, 0, 1000), "pass");
    assert.equal(decideSwipe(200, 10, 2000), "yes");
  });

  it("a drag one pixel short of the distance, and slow, springs back", () => {
    assert.equal(decideSwipe(89, 0, 1000), null);
    assert.equal(decideSwipe(-89, 0, 1000), null);
  });

  it("a short but fast flick counts", () => {
    // 40 px in 40 ms = 1 px/ms, over the 0.5 limit and over 30 px.
    assert.equal(decideSwipe(40, 0, 40), "yes");
    assert.equal(decideSwipe(-40, 0, 40), "pass");
    // exactly 0.5 px/ms (30 px in 60 ms) is enough
    assert.equal(decideSwipe(30, 0, 60), "yes");
  });

  it("a fast twitch under 30 px, or a flick just under the speed, does not count", () => {
    assert.equal(decideSwipe(29, 0, 5), null);
    assert.equal(decideSwipe(40, 0, 81), null); // 40/81 = 0.49 px/ms
  });

  it("a mostly vertical drag is ignored (the person is scrolling)", () => {
    assert.equal(decideSwipe(120, 130, 300), null);
    assert.equal(decideSwipe(-300, -301, 100), null);
  });

  it("an equal diagonal still counts as sideways", () => {
    assert.equal(decideSwipe(100, 100, 500), "yes");
  });

  it("zero duration gives no velocity but a far drag still works", () => {
    assert.equal(decideSwipe(50, 0, 0), null);
    assert.equal(decideSwipe(100, 0, 0), "yes");
  });
});

describe("keyAction", () => {
  it("maps arrows and letters", () => {
    for (const k of ["ArrowRight", "y", "Y"]) assert.equal(keyAction(k), "yes", k);
    for (const k of ["ArrowLeft", "n", "N"]) assert.equal(keyAction(k), "pass", k);
    for (const k of ["ArrowDown", "s", "S"]) assert.equal(keyAction(k), "skip", k);
  });

  it("ignores other keys", () => {
    for (const k of ["Enter", " ", "Tab", "a", "ArrowUp", ""]) assert.equal(keyAction(k), null, k);
  });
});

describe("tiltFor", () => {
  it("leans with the drag and is capped at 12 degrees", () => {
    assert.equal(tiltFor(0), 0);
    assert.equal(tiltFor(100), 5);
    assert.equal(tiltFor(-100), -5);
    assert.equal(tiltFor(1000), 12);
    assert.equal(tiltFor(-1000), -12);
  });
});
