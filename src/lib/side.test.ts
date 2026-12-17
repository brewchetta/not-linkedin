// Tests for src/lib/side.ts: which look (worker or corporate) an account gets.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SIDES, SIGNED_OUT_SIDE, sideFor } from "./side.ts";

describe("sideFor", () => {
  it("gives company accounts the corporate look", () => {
    assert.equal(sideFor("company"), "corporate");
  });

  it("gives person accounts the worker look", () => {
    assert.equal(sideFor("person"), "worker");
  });

  it("gives signed-out visitors (null / undefined) the worker look", () => {
    assert.equal(sideFor(null), "worker");
    assert.equal(sideFor(undefined), "worker");
  });

  it("only an exact 'company' counts: other spellings and unknown values fall back to worker", () => {
    for (const value of ["Company", "COMPANY", " company", "company ", "", "admin", "corporate"]) {
      assert.equal(sideFor(value), "worker", `value ${JSON.stringify(value)}`);
    }
  });
});

describe("side constants", () => {
  it("pins the two attribute values and the signed-out default", () => {
    // Pinned with literals: globals.css selects on these exact strings.
    assert.deepEqual([...SIDES], ["worker", "corporate"]);
    assert.equal(SIGNED_OUT_SIDE, "worker");
  });

  it("drift: globals.css styles both sides by their data-side value", () => {
    const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
    for (const side of SIDES) {
      assert.ok(css.includes(`[data-side="${side}"]`), `globals.css has a [data-side="${side}"] rule`);
    }
  });
});
