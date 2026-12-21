// Tests for src/lib/tab-nav.ts: which tab an arrow, Home or End key moves to. Expected indexes are worked out by hand.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { nextTabIndex } from "./tab-nav.ts";

describe("nextTabIndex (four tabs, 0 to 3)", () => {
  it("ArrowRight moves to the next tab and wraps from the last to the first", () => {
    assert.equal(nextTabIndex("ArrowRight", 0, 4), 1);
    assert.equal(nextTabIndex("ArrowRight", 2, 4), 3);
    assert.equal(nextTabIndex("ArrowRight", 3, 4), 0);
  });
  it("ArrowLeft moves to the previous tab and wraps from the first to the last", () => {
    assert.equal(nextTabIndex("ArrowLeft", 3, 4), 2);
    assert.equal(nextTabIndex("ArrowLeft", 1, 4), 0);
    assert.equal(nextTabIndex("ArrowLeft", 0, 4), 3);
  });
  it("Home goes to the first tab and End to the last, from anywhere", () => {
    for (const at of [0, 1, 2, 3]) {
      assert.equal(nextTabIndex("Home", at, 4), 0);
      assert.equal(nextTabIndex("End", at, 4), 3);
    }
  });
  it("any other key is not ours (null), including look-alikes: Tab, Enter, Space, ArrowUp, ArrowDown, a letter, a lower-case name", () => {
    for (const key of ["Tab", "Enter", " ", "ArrowUp", "ArrowDown", "a", "arrowright", "home", "", "Escape"]) assert.equal(nextTabIndex(key, 1, 4), null, JSON.stringify(key));
  });
  it("a single tab stays where it is, and a row with no tabs (or a count that isn't a whole number of at least 1) answers null", () => {
    assert.equal(nextTabIndex("ArrowRight", 0, 1), 0);
    assert.equal(nextTabIndex("ArrowLeft", 0, 1), 0);
    for (const count of [0, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(nextTabIndex("ArrowRight", 0, count), null, String(count));
  });
});
