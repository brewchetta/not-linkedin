// Tests for src/lib/carousel.ts. Run with `npm test`.
//
// Every expected value is worked out by hand in a comment. The running example is the real layout:
// 10 cards, each 500px wide, 16px apart (so one step is 516px), in a row 1032px wide (the
// widest that shows exactly two whole cards: 500 + 16 + 500 = 1016, and a third would need 1532).
// The whole strip is 10 x 500 + 9 x 16 = 5144px wide, so the row can scroll 5144 - 1032 = 4112px.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EDGE_TOLERANCE_PX, carouselLabel, carouselState, carouselTarget, type CarouselMeasure } from "./carousel.ts";

const base: CarouselMeasure = { scrollLeft: 0, clientWidth: 1032, scrollWidth: 5144, cardWidth: 500, gap: 16, count: 10 };
const at = (over: Partial<CarouselMeasure>) => carouselState({ ...base, ...over });

describe("carouselState", () => {
  it("pins the edge tolerance at 2 pixels", () => {
    assert.equal(EDGE_TOLERANCE_PX, 2);
  });

  it("at the start: first card 0, not at the end", () => {
    assert.deepEqual(at({ scrollLeft: 0 }), { first: 0, visible: 2, atStart: true, atEnd: false });
  });

  it("counts how many whole cards fit: (1032 + 16) / 516 = 2.03, so 2", () => {
    assert.equal(at({}).visible, 2);
  });

  it("a row one pixel too narrow for two cards shows one: (1015 + 16) / 516 = 1.998, so 1", () => {
    // 500 + 16 + 500 = 1016 is the narrowest row that shows two whole cards.
    assert.equal(at({ clientWidth: 1015 }).visible, 1);
    assert.equal(at({ clientWidth: 1016 }).visible, 2);
  });

  it("never reports less than one or more than the number of cards", () => {
    assert.equal(at({ clientWidth: 100 }).visible, 1, "a row narrower than one card");
    assert.equal(at({ clientWidth: 99_999, count: 3, scrollWidth: 99_999 }).visible, 3, "more room than cards");
  });

  it("in the middle: the card at the left edge is the nearest multiple of the step", () => {
    // 3 x 516 = 1548 -> card index 3
    assert.equal(at({ scrollLeft: 1548 }).first, 3);
    // 3.4 steps = 1754.4 rounds down to 3; 3.5 steps = 1806 rounds up to 4 (halfway goes up).
    assert.equal(at({ scrollLeft: 1754 }).first, 3);
    assert.equal(at({ scrollLeft: 1806 }).first, 4);
    const middle = at({ scrollLeft: 1548 });
    assert.equal(middle.atStart, false);
    assert.equal(middle.atEnd, false);
  });

  it("at the end: next is off, and the left card is count - visible = 8 (cards 9 and 10 are showing)", () => {
    assert.deepEqual(at({ scrollLeft: 4112 }), { first: 8, visible: 2, atStart: false, atEnd: true });
  });

  it("at the end of a row that shows a bit more than whole cards, the left card is still count - visible", () => {
    // clientWidth 1300: (1300 + 16) / 516 = 2.55, so 2 whole cards. The row can scroll 5144 - 1300 = 3844px,
    // and 3844 / 516 = 7.45 would round to card 7, but the last two cards are 9 and 10, so the left one is index 8.
    assert.deepEqual(at({ clientWidth: 1300, scrollLeft: 3844 }), { first: 8, visible: 2, atStart: false, atEnd: true });
  });

  it("the end tolerance: 2 pixels short still counts as the end, 3 pixels short does not", () => {
    // scrollLeft + clientWidth must reach scrollWidth - 2 = 5142, i.e. scrollLeft >= 4110.
    assert.equal(at({ scrollLeft: 4110 }).atEnd, true, "2px short");
    assert.equal(at({ scrollLeft: 4109 }).atEnd, false, "3px short");
  });

  it("the start tolerance: 2 pixels from the left is still the start, 3 is not", () => {
    assert.equal(at({ scrollLeft: 2 }).atStart, true);
    assert.equal(at({ scrollLeft: 3 }).atStart, false);
    assert.equal(at({ scrollLeft: 0.4 }).atStart, true, "a fractional position from a zoomed page");
  });

  it("a fractional end position (4111.6) is the end", () => {
    assert.equal(at({ scrollLeft: 4111.6 }).atEnd, true);
  });

  it("when everything fits there is nothing to scroll: both arrows off, first card 0", () => {
    // 2 cards = 500 + 16 + 500 = 1016 wide in a 1032px row.
    assert.deepEqual(at({ count: 2, scrollWidth: 1016 }), { first: 0, visible: 2, atStart: true, atEnd: true });
  });

  it("a single card: first 0, both arrows off", () => {
    assert.deepEqual(at({ count: 1, scrollWidth: 500, clientWidth: 600 }), { first: 0, visible: 1, atStart: true, atEnd: true });
  });

  it("a row that has not been laid out yet (card width 0) or has no cards gives a calm 'everything off' state", () => {
    const calm = { first: 0, visible: 1, atStart: true, atEnd: true };
    assert.deepEqual(at({ cardWidth: 0, gap: 0 }), calm);
    assert.deepEqual(at({ count: 0 }), calm);
    assert.deepEqual(at({ cardWidth: Number.NaN }), calm);
  });

  it("never reports a card index outside 0 .. count - 1, even for a wild scroll position", () => {
    // Not at the end by the edge rule (scrollWidth is bigger), so the index comes from rounding: 99999 / 516 = 193.8, clamped to 9.
    assert.equal(at({ scrollLeft: 99_999, scrollWidth: 999_999 }).first, 9);
    assert.equal(at({ scrollLeft: -50 }).first, 0, "a rubber-band overscroll on a phone");
  });
});

describe("carouselTarget", () => {
  const go = (direction: "previous" | "next", over: Partial<CarouselMeasure> = {}) => carouselTarget(direction, { ...base, ...over });

  it("next goes one step (516px) to the right of the current card", () => {
    assert.equal(go("next", { scrollLeft: 0 }), 516);
    assert.equal(go("next", { scrollLeft: 516 }), 1032);
  });

  it("previous goes one step to the left", () => {
    assert.equal(go("previous", { scrollLeft: 1032 }), 516);
    assert.equal(go("previous", { scrollLeft: 516 }), 0);
  });

  it("starts from the NEAREST card, so a half-finished swipe still moves by one", () => {
    // 600 / 516 = 1.16 -> nearest card 1; next = card 2 = 1032, previous = card 0 = 0.
    assert.equal(go("next", { scrollLeft: 600 }), 1032);
    assert.equal(go("previous", { scrollLeft: 600 }), 0);
  });

  it("WRAPS: next at the end jumps back to the very start (0)", () => {
    assert.equal(go("next", { scrollLeft: 4112 }), 0, "exactly at the end");
    assert.equal(go("next", { scrollLeft: 4110 }), 0, "2px short still counts as the end");
  });

  it("WRAPS: previous at the start jumps to the far end (5144 - 1032 = 4112)", () => {
    assert.equal(go("previous", { scrollLeft: 0 }), 4112);
    assert.equal(go("previous", { scrollLeft: 2 }), 4112, "2px from the left still counts as the start");
  });

  it("does not wrap one pixel inside the tolerance: 3px from the end moves a step, 3px from the start goes back", () => {
    // scrollLeft 4109 is 3px short of the end: not the end, so next = round(4109 / 516 = 7.96) = 8, +1 = 9 -> 9 x 516 = 4644 (the browser stops at 4112).
    assert.equal(go("next", { scrollLeft: 4109 }), 4644);
    // scrollLeft 3 is 3px from the left: not the start, so previous = round(0.006) = 0, -1 -> clamped to 0.
    assert.equal(go("previous", { scrollLeft: 3 }), 0);
  });

  it("a row that cannot scroll never wraps to a position past 0", () => {
    const fits = { count: 2, scrollWidth: 1016 };
    assert.equal(go("previous", { ...fits, scrollLeft: 0 }), 0, "1016 - 1032 is negative: clamped to 0");
    assert.equal(go("next", { ...fits, scrollLeft: 0 }), 0);
  });

  it("returns 0 when the card size is not a real size", () => {
    assert.equal(go("next", { cardWidth: 0, gap: 0 }), 0);
    assert.equal(go("next", { cardWidth: Number.NaN }), 0);
  });
});

describe("carouselLabel", () => {
  it("says 'Story N of M' when one card is shown", () => {
    assert.equal(carouselLabel({ first: 0, visible: 1 }, 10), "Story 1 of 10");
    assert.equal(carouselLabel({ first: 4, visible: 1 }, 10), "Story 5 of 10");
  });

  it("says 'Stories N–M of T' (an en dash) when several are shown", () => {
    assert.equal(carouselLabel({ first: 0, visible: 2 }, 10), "Stories 1–2 of 10");
    assert.equal(carouselLabel({ first: 8, visible: 2 }, 10), "Stories 9–10 of 10");
  });

  it("never counts past the last card", () => {
    // 3 cards fit but only 1 is left: first card 10 of 10 -> "Story 10 of 10", not "10-12".
    assert.equal(carouselLabel({ first: 9, visible: 3 }, 10), "Story 10 of 10");
  });

  it("all cards visible reads as the full range", () => {
    assert.equal(carouselLabel({ first: 0, visible: 2 }, 2), "Stories 1–2 of 2");
  });

  it("is empty when there are no cards", () => {
    assert.equal(carouselLabel({ first: 0, visible: 1 }, 0), "");
  });
});
