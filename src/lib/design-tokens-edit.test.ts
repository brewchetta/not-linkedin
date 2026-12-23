// Tests for src/lib/design-tokens-edit.ts: editing one value through the gate, reading values for pickers and
// sliders, and grouping tokens for the panel.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ParseResult, TokenSet } from "./design-tokens.ts";
import { NOTLINKEDIN_SAMPLE } from "./design-tokens-sample.ts";
import {
  composeDimension,
  dimensionParts,
  editToken,
  groupTokens,
  sliderRange,
  toHex6,
  valueSource,
} from "./design-tokens-edit.ts";

const SET: TokenSet = {
  version: 1,
  name: "Edit",
  modes: ["light", "dark"],
  tokens: [
    { name: "fg", type: "color", values: { light: "#111111", dark: "#eeeeee" } },
    { name: "soft", type: "color", values: { light: "#555555" } },
    { name: "muted", type: "color", values: { light: "{soft}" } },
    { name: "dark-only", type: "color", values: { dark: "#010203" } },
    { name: "radius", type: "dimension", values: { light: "4px" } },
  ],
};

const okSet = (result: ParseResult): TokenSet => {
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error("unreachable");
  return result.set;
};
const valuesOf = (set: TokenSet, name: string) => set.tokens.find((t) => t.name === name)?.values;

describe("editToken", () => {
  it("changes one value in one mode and nothing else", () => {
    const next = okSet(editToken(SET, "fg", "dark", "#ffffff"));
    assert.deepEqual(valuesOf(next, "fg"), { light: "#111111", dark: "#ffffff" });
    assert.deepEqual(valuesOf(next, "soft"), { light: "#555555" });
    assert.equal(next.tokens.length, SET.tokens.length);
  });
  it("does not change the set it was given", () => {
    const before = JSON.stringify(SET);
    editToken(SET, "fg", "light", "#000000");
    editToken(SET, "fg", "dark", null);
    assert.equal(JSON.stringify(SET), before);
  });
  it("removes spaces around the new value", () => {
    assert.deepEqual(valuesOf(okSet(editToken(SET, "fg", "light", "  #abcdef \n")), "fg"), { light: "#abcdef", dark: "#eeeeee" });
  });
  it("adds a value in a mode where the token had none, and accepts an alias", () => {
    const next = okSet(editToken(SET, "soft", "dark", "{fg}"));
    assert.deepEqual(valuesOf(next, "soft"), { light: "#555555", dark: "{fg}" });
  });
  it("removes a mode's own value when given null, so it inherits again", () => {
    const next = okSet(editToken(SET, "fg", "dark", null));
    assert.deepEqual(valuesOf(next, "fg"), { light: "#111111" });
  });
  it("lets the base value go when another mode still has one (the token is then unset in the base)", () => {
    const next = okSet(editToken(SET, "fg", "light", null));
    assert.deepEqual(valuesOf(next, "fg"), { dark: "#eeeeee" });
  });
  it("refuses to leave a token with no value at all", () => {
    assert.deepEqual(editToken(SET, "soft", "light", null), { ok: false, error: "no-values", token: "soft" });
  });
  it("refuses a value that is not valid for the token's type, naming the token and the mode", () => {
    assert.deepEqual(editToken(SET, "fg", "dark", "12px"), { ok: false, error: "bad-value", token: "fg", mode: "dark" });
    assert.deepEqual(editToken(SET, "radius", "light", "red"), { ok: false, error: "bad-value", token: "radius", mode: "light" });
    assert.deepEqual(editToken(SET, "fg", "dark", ""), { ok: false, error: "bad-value", token: "fg", mode: "dark" });
    assert.equal(editToken(SET, "fg", "dark", "red; } body { display: none").ok, false);
    assert.equal(editToken(SET, "fg", "dark", "url(https://evil.example/x)").ok, false);
  });
  it("refuses an alias to a missing token, to another type, or in a circle", () => {
    assert.deepEqual(editToken(SET, "fg", "dark", "{nope}"), { ok: false, error: "alias-missing", token: "fg", mode: "dark" });
    assert.deepEqual(editToken(SET, "fg", "dark", "{radius}"), { ok: false, error: "alias-type", token: "fg", mode: "dark" });
    assert.deepEqual(editToken(SET, "soft", "light", "{muted}"), { ok: false, error: "alias-cycle", token: "soft", mode: "light" });
  });
  it("refuses a mode or token the set does not have", () => {
    assert.deepEqual(editToken(SET, "fg", "night", "#fff"), { ok: false, error: "unknown-mode" });
    assert.deepEqual(editToken(SET, "nope", "light", "#fff"), { ok: false, error: "bad-token" });
  });
});

describe("valueSource", () => {
  const token = (name: string) => SET.tokens.find((t) => t.name === name)!;
  it("says whether a value is the token's own, inherited from the base mode, or missing", () => {
    assert.equal(valueSource(token("fg"), SET, "light"), "own");
    assert.equal(valueSource(token("fg"), SET, "dark"), "own");
    assert.equal(valueSource(token("soft"), SET, "dark"), "inherited");
    assert.equal(valueSource(token("dark-only"), SET, "light"), "unset"); // the base mode has no own value
    assert.equal(valueSource(token("dark-only"), SET, "dark"), "own");
  });
});

describe("toHex6", () => {
  it("writes a solid colour as lower-case #rrggbb, from any spelling the tool reads", () => {
    assert.equal(toHex6("#e2241f"), "#e2241f");
    assert.equal(toHex6("#FFF"), "#ffffff");
    assert.equal(toHex6("rgb(255 0 128)"), "#ff0080");
    assert.equal(toHex6("hsl(0, 100%, 50%)"), "#ff0000");
    assert.equal(toHex6("#010203"), "#010203"); // every channel is two digits
    assert.equal(toHex6("#000000ff"), "#000000"); // fully opaque
  });
  it("returns null for a see-through colour and for colours it cannot read", () => {
    for (const value of ["rgba(0, 0, 0, 0.5)", "#11223380", "red", "oklch(0.5 0.1 100)", "12px", ""]) {
      assert.equal(toHex6(value), null, value);
    }
  });
});

describe("dimensions", () => {
  it("reads an amount and a unit, taking a bare 0 as pixels", () => {
    assert.deepEqual(dimensionParts("0.5rem"), { amount: 0.5, unit: "rem" });
    assert.deepEqual(dimensionParts("16px"), { amount: 16, unit: "px" });
    assert.deepEqual(dimensionParts("-4px"), { amount: -4, unit: "px" });
    assert.deepEqual(dimensionParts(".5em"), { amount: 0.5, unit: "em" });
    assert.deepEqual(dimensionParts("125%"), { amount: 125, unit: "%" });
    assert.deepEqual(dimensionParts("0"), { amount: 0, unit: "px" });
  });
  it("returns null for anything else", () => {
    for (const bad of ["", "px", "1.5.5rem", "calc(1px)", "12pt", "1 px", "abc"]) assert.equal(dimensionParts(bad), null, bad);
  });
  it("gives each unit its slider range", () => {
    assert.deepEqual(sliderRange("px"), { min: 0, max: 64, step: 1 });
    assert.deepEqual(sliderRange("rem"), { min: 0, max: 8, step: 0.125 });
    assert.deepEqual(sliderRange("em"), { min: 0, max: 8, step: 0.125 });
    assert.deepEqual(sliderRange("%"), { min: 0, max: 200, step: 1 });
    assert.deepEqual(sliderRange("vw"), { min: 0, max: 100, step: 1 });
    assert.deepEqual(sliderRange("vh"), { min: 0, max: 100, step: 1 });
    assert.deepEqual(sliderRange("ch"), { min: 0, max: 100, step: 1 });
  });
  it("writes an amount and unit back as text, rounding away floating-point noise", () => {
    assert.equal(composeDimension(16, "px"), "16px");
    assert.equal(composeDimension(0.1 + 0.2, "rem"), "0.3rem");
    assert.equal(composeDimension(0.125, "rem"), "0.125rem");
    assert.equal(composeDimension(-0, "px"), "0px");
    assert.equal(composeDimension(1 / 3, "em"), "0.3333em");
  });
  it("a slider value always writes something the token gate accepts", () => {
    for (const unit of ["px", "rem", "em", "%", "vw", "vh", "ch"]) {
      const { min, max, step } = sliderRange(unit);
      for (const amount of [min, min + step, max / 2, max]) {
        const text = composeDimension(amount, unit);
        assert.equal(editToken(SET, "radius", "light", text).ok, true, text);
      }
    }
  });
});

describe("groupTokens", () => {
  it("groups the sample by type, in a fixed order, keeping the set's order inside a group", () => {
    const groups = groupTokens(NOTLINKEDIN_SAMPLE);
    assert.deepEqual(groups.map((g) => [g.type, g.label, g.tokens.length]), [
      ["color", "Colours", 39],
      ["dimension", "Sizes and corners", 12],
      ["fontFamily", "Fonts", 5],
      ["number", "Numbers", 2],
      ["shadow", "Shadows", 3],
    ]);
    assert.deepEqual(groups[0].tokens.slice(0, 3).map((t) => t.name), ["color-page", "color-raised", "color-fg"]);
    assert.equal(groups.reduce((n, g) => n + g.tokens.length, 0), NOTLINKEDIN_SAMPLE.tokens.length);
  });
  it("labels the font weight group and leaves out empty groups", () => {
    const weights: TokenSet = { ...SET, tokens: [{ name: "w", type: "fontWeight", values: { light: "700" } }] };
    assert.deepEqual(groupTokens(weights).map((g) => [g.type, g.label]), [["fontWeight", "Font weights"]]);
    assert.deepEqual(groupTokens({ ...SET, tokens: [] }), []);
  });
});
