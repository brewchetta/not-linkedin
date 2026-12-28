// Tests for src/lib/design-tokens-figma.ts: the exact shapes Figma's native variable import reads (one file per mode,
// every token in every file, typed values), what is skipped and why, and the refusal to export an unchecked set.
// Every expected number is worked out by hand in the comments (never with the code under test).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { type TokenSet } from "./design-tokens.ts";
import { NOTLINKEDIN_SAMPLE } from "./design-tokens-sample.ts";
import {
  FIGMA_SKIP_REASONS,
  PX_PER_REM,
  figmaSkipMessage,
  toFigmaVariables,
  type FigmaExport,
} from "./design-tokens-figma.ts";

// A two-mode set, with a value per mode, an inherited value, an alias, and one token for each type.
function set(tokens: TokenSet["tokens"], modes = ["light", "dark"]): TokenSet {
  return { version: 1, name: "Demo", modes, tokens };
}

// The parsed JSON of the file for one mode.
function file(result: FigmaExport, mode: string): Record<string, { $type: string; $value: unknown; $description?: string }> {
  const found = result.files.find((f) => f.mode === mode);
  assert.ok(found, `no file for mode ${mode}`);
  return JSON.parse(found.text);
}

// One token in a one-mode set, converted: its Figma entry, or the skip reason.
function one(type: TokenSet["tokens"][number]["type"], value: string) {
  const result = toFigmaVariables(set([{ name: "t", type, values: { base: value } }], ["base"]));
  return { entry: file(result, "base").t, skipped: result.skipped };
}

describe("policy numbers", () => {
  it("converts rem at 16 px", () => {
    assert.equal(PX_PER_REM, 16);
  });
});

describe("files", () => {
  const result = toFigmaVariables(
    set([
      { name: "color-fg", type: "color", values: { light: "#111111", dark: "#eeeeee" } },
      { name: "space-md", type: "dimension", values: { light: "16px" } },
    ]),
  );

  it("writes one file per mode, base first, named after the mode", () => {
    assert.deepEqual(
      result.files.map((f) => [f.mode, f.filename]),
      [
        ["light", "light.json"],
        ["dark", "dark.json"],
      ],
    );
  });

  it("ends every file with a newline and indents with two spaces", () => {
    for (const f of result.files) {
      assert.ok(f.text.endsWith("}\n"));
      assert.ok(f.text.startsWith('{\n  "color-fg": {\n    "$type": "color"'));
    }
  });

  it("spells out an inherited value in every file (Figma needs the token in all of them)", () => {
    // space-md has only a light value; dark inherits it.
    assert.deepEqual(file(result, "dark")["space-md"].$value, { value: 16, unit: "px" });
    assert.deepEqual(file(result, "light")["space-md"].$value, { value: 16, unit: "px" });
    assert.equal(result.exported, 2);
    assert.deepEqual(result.skipped, []);
  });

  it("uses each mode's own value where it has one", () => {
    // #111111: 17/255 = 0.066667. #eeeeee: 238/255 = 0.933333.
    assert.deepEqual(file(result, "light")["color-fg"].$value, {
      colorSpace: "srgb",
      components: [0.066667, 0.066667, 0.066667],
      alpha: 1,
      hex: "#111111",
    });
    assert.deepEqual(file(result, "dark")["color-fg"].$value, {
      colorSpace: "srgb",
      components: [0.933333, 0.933333, 0.933333],
      alpha: 1,
      hex: "#EEEEEE",
    });
  });

  it("keeps a description, and writes no $description key when there is none", () => {
    const withText = toFigmaVariables(set([{ name: "n", type: "number", description: "Line height", values: { light: "1.5" } }]));
    assert.equal(file(withText, "light").n.$description, "Line height");
    assert.equal(Object.hasOwn(file(result, "light")["color-fg"], "$description"), false);
  });
});

describe("colours", () => {
  it("writes Figma's own example colour exactly", () => {
    // #E32828: 227/255 = 0.890196, 40/255 = 0.156863.
    assert.deepEqual(one("color", "#E32828").entry, {
      $type: "color",
      $value: { colorSpace: "srgb", components: [0.890196, 0.156863, 0.156863], alpha: 1, hex: "#E32828" },
    });
  });

  it("expands short hex and writes the hex in upper case", () => {
    // #abc = #aabbcc: 170/255 = 0.666667, 187/255 = 0.733333, 204/255 = 0.8.
    assert.deepEqual(one("color", "#abc").entry.$value, {
      colorSpace: "srgb",
      components: [0.666667, 0.733333, 0.8],
      alpha: 1,
      hex: "#AABBCC",
    });
  });

  it("puts transparency in alpha, not in the hex", () => {
    assert.deepEqual(one("color", "rgba(0, 0, 0, 0.5)").entry.$value, {
      colorSpace: "srgb",
      components: [0, 0, 0],
      alpha: 0.5,
      hex: "#000000",
    });
    // #ff000080: alpha 128/255 = 0.501961 (rounded to 6 places).
    assert.equal((one("color", "#ff000080").entry.$value as { alpha: number }).alpha, 0.501961);
  });

  it("converts hsl() to sRGB numbers", () => {
    // hsl(0, 100%, 50%) is pure red.
    assert.deepEqual(one("color", "hsl(0, 100%, 50%)").entry.$value, {
      colorSpace: "srgb",
      components: [1, 0, 0],
      alpha: 1,
      hex: "#FF0000",
    });
  });

  it("skips colour keywords and modern colour functions", () => {
    assert.deepEqual(one("color", "red").skipped, [{ token: "t", reason: "unsupported-color" }]);
    assert.deepEqual(one("color", "oklch(0.6 0.2 30)").skipped, [{ token: "t", reason: "unsupported-color" }]);
  });
});

describe("dimensions", () => {
  it("writes px as { value, unit: px }", () => {
    assert.deepEqual(one("dimension", "12px").entry, { $type: "dimension", $value: { value: 12, unit: "px" } });
    assert.deepEqual(one("dimension", "-0.5px").entry.$value, { value: -0.5, unit: "px" });
  });

  it("converts rem at 16 px per rem", () => {
    // 1.5rem * 16 = 24px; 0.125rem * 16 = 2px.
    assert.deepEqual(one("dimension", "1.5rem").entry.$value, { value: 24, unit: "px" });
    assert.deepEqual(one("dimension", "0.125rem").entry.$value, { value: 2, unit: "px" });
  });

  it("writes a bare 0 as 0px", () => {
    assert.deepEqual(one("dimension", "0").entry.$value, { value: 0, unit: "px" });
  });

  it("skips units that are relative to something Figma doesn't have", () => {
    for (const value of ["2em", "50%", "10vw", "10vh", "60ch"]) {
      assert.deepEqual(one("dimension", value).skipped, [{ token: "t", reason: "unsupported-unit" }], value);
    }
  });
});

describe("numbers, weights and fonts", () => {
  it("writes a number as a JSON number", () => {
    assert.deepEqual(one("number", "1.45").entry, { $type: "number", $value: 1.45 });
  });

  it("writes a font weight as a NUMBER variable (Figma has no weight type)", () => {
    assert.deepEqual(one("fontWeight", "600").entry, { $type: "number", $value: 600 });
    assert.deepEqual(one("fontWeight", "bold").entry.$value, 700);
    assert.deepEqual(one("fontWeight", "normal").entry.$value, 400);
  });

  it("skips relative weights", () => {
    assert.deepEqual(one("fontWeight", "bolder").skipped, [{ token: "t", reason: "relative-weight" }]);
    assert.deepEqual(one("fontWeight", "lighter").skipped, [{ token: "t", reason: "relative-weight" }]);
  });

  it("keeps only the first family of a stack, without quotes", () => {
    assert.deepEqual(one("fontFamily", '"Courier Prime", monospace').entry, { $type: "fontFamily", $value: "Courier Prime" });
    assert.deepEqual(one("fontFamily", "'Rubik Dirt', system-ui").entry.$value, "Rubik Dirt");
    assert.deepEqual(one("fontFamily", "Inter").entry.$value, "Inter");
  });

  it("skips shadows", () => {
    assert.deepEqual(one("shadow", "0 1px 2px #000000").skipped, [{ token: "t", reason: "unsupported-type" }]);
  });
});

describe("aliases and missing values", () => {
  const result = toFigmaVariables(
    set([
      { name: "color-fg", type: "color", values: { light: "#111111", dark: "#eeeeee" } },
      { name: "color-text", type: "color", values: { light: "{color-fg}" } },
      { name: "shadow-card", type: "shadow", values: { light: "0 1px 2px #000000" } },
      { name: "shadow-raised", type: "shadow", values: { light: "{shadow-card}" } },
      { name: "shadow-top", type: "shadow", values: { light: "{shadow-raised}" } },
      { name: "color-kw", type: "color", values: { light: "red" } },
      { name: "color-link", type: "color", values: { light: "#000000", dark: "{color-kw}" } },
      { name: "glass", type: "color", values: { dark: "rgba(0, 0, 0, 0.5)" } },
    ]),
  );

  it("keeps an alias as {name} in every file", () => {
    assert.deepEqual(file(result, "light")["color-text"], { $type: "color", $value: "{color-fg}" });
    assert.deepEqual(file(result, "dark")["color-text"], { $type: "color", $value: "{color-fg}" });
  });

  it("skips an alias to a skipped token, through a chain, and in only one mode", () => {
    assert.deepEqual(result.skipped, [
      { token: "shadow-card", reason: "unsupported-type" },
      { token: "shadow-raised", reason: "alias-to-skipped" },
      { token: "shadow-top", reason: "alias-to-skipped" },
      { token: "color-kw", reason: "unsupported-color" },
      { token: "color-link", reason: "alias-to-skipped" },
      { token: "glass", reason: "not-in-every-mode" },
    ]);
  });

  it("follows a chain listed before the token it ends at (needs more than one pass)", () => {
    // top -> middle -> card, in that order: one pass in list order would see `middle` still kept when it checks `top`.
    const backwards = toFigmaVariables(
      set([
        { name: "shadow-top", type: "shadow", values: { light: "{shadow-middle}" } },
        { name: "shadow-middle", type: "shadow", values: { light: "{shadow-card}" } },
        { name: "shadow-card", type: "shadow", values: { light: "0 1px 2px #000000" } },
      ]),
    );
    assert.deepEqual(backwards.skipped, [
      { token: "shadow-top", reason: "alias-to-skipped" },
      { token: "shadow-middle", reason: "alias-to-skipped" },
      { token: "shadow-card", reason: "unsupported-type" },
    ]);
  });

  it("leaves every skipped token out of every file, and the files agree", () => {
    assert.equal(result.exported, 2);
    assert.deepEqual(Object.keys(file(result, "light")), ["color-fg", "color-text"]);
    assert.deepEqual(Object.keys(file(result, "dark")), ["color-fg", "color-text"]);
  });
});

describe("the NotLinkedIn sample", () => {
  const result = toFigmaVariables(NOTLINKEDIN_SAMPLE);

  it("accounts for every token, and every file has the same tokens with the same types", () => {
    assert.equal(result.exported + result.skipped.length, NOTLINKEDIN_SAMPLE.tokens.length);
    const [first, ...rest] = NOTLINKEDIN_SAMPLE.modes.map((mode) => file(result, mode));
    assert.equal(Object.keys(first).length, result.exported);
    for (const other of rest) {
      assert.deepEqual(Object.keys(other), Object.keys(first));
      for (const name of Object.keys(first)) assert.equal(other[name].$type, first[name].$type);
    }
  });

  it("only ever writes Figma's types", () => {
    for (const f of result.files) {
      for (const entry of Object.values(JSON.parse(f.text)) as { $type: string }[]) {
        assert.ok(["color", "dimension", "number", "fontFamily"].includes(entry.$type), entry.$type);
      }
    }
  });
});

describe("the gate", () => {
  it("refuses a set that did not pass parseTokenSet", () => {
    const bad = set([{ name: "x", type: "color", values: { light: "url(evil)" } }]);
    assert.throws(() => toFigmaVariables(bad), RangeError);
  });
});

describe("skip messages", () => {
  it("has a sentence for every reason and nothing for an unknown code", () => {
    assert.deepEqual(Object.keys(FIGMA_SKIP_REASONS).sort(), [
      "alias-to-skipped",
      "not-in-every-mode",
      "relative-weight",
      "unsupported-color",
      "unsupported-type",
      "unsupported-unit",
    ]);
    assert.equal(figmaSkipMessage("unsupported-type"), "Figma variables have no shadow type.");
    assert.equal(figmaSkipMessage("constructor"), undefined);
    assert.equal(figmaSkipMessage("nope"), undefined);
  });
});
