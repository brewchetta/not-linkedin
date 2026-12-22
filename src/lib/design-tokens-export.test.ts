// Tests for src/lib/design-tokens-export.ts: the exact text of each export, the refusal to export anything that did
// not pass the gate, and the round trips (export, import again, get the same set back).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { type TokenSet } from "./design-tokens.ts";
import { NOTLINKEDIN_SAMPLE } from "./design-tokens-sample.ts";
import { EXTENSION_KEY, importCss, importTokensJson, type ImportResult } from "./design-tokens-import.ts";
import {
  EXPORT_FORMATS,
  TAILWIND_NAMESPACES,
  exportAs,
  exportFilename,
  outsideTailwindNamespaces,
  toCssVariables,
  toTailwindTheme,
  toTokensJson,
} from "./design-tokens-export.ts";

// A small set with an override, an alias and a token that exists in one mode only.
const DEMO: TokenSet = {
  version: 1,
  name: "Demo",
  modes: ["light", "dark"],
  tokens: [
    { name: "color-fg", type: "color", values: { light: "#111111", dark: "#eeeeee" } },
    { name: "color-muted", type: "color", values: { light: "{color-fg}" } },
    { name: "glass", type: "color", values: { dark: "rgba(0, 0, 0, 0.5)" } },
  ],
};

// A set built to break lossy formats: ambiguous values, a number written "1.50", descriptions, a mode with no values,
// tokens with no base value, and names that are also Object properties.
const TRICKY: TokenSet = {
  version: 1,
  name: "Tricky & odd (set)",
  modes: ["constructor", "dark", "spare"],
  tokens: [
    { name: "zero", type: "number", values: { constructor: "0" } }, // CSS alone would read this 0 as a length
    { name: "weight", type: "fontWeight", values: { constructor: "400", dark: "700" } },
    { name: "lead", type: "number", values: { constructor: "1.50" } },
    { name: "half", type: "number", values: { constructor: ".5" } },
    { name: "constructor", type: "color", description: "The odd one, with punctuation (ok)", values: { constructor: "#111111", dark: "#222222" } },
    { name: "pointer", type: "color", values: { dark: "{constructor}" } }, // no base value; an alias
    { name: "only-dark", type: "color", values: { dark: "#333333" } },
  ],
};

const LIGHT_DARK: TokenSet = {
  version: 1,
  name: "Light and dark",
  modes: ["light", "dark"],
  tokens: [
    { name: "color-bg", type: "color", values: { light: "#ffffff", dark: "#000000" } },
    { name: "color-text", type: "color", values: { light: "#111111", dark: "#eeeeee" } },
    { name: "color-soft", type: "color", values: { light: "{color-text}" } },
    { name: "radius-md", type: "dimension", values: { light: "8px", dark: "4px" } },
    { name: "font-body", type: "fontFamily", values: { light: '"Courier Prime", monospace' } },
    { name: "shadow-sm", type: "shadow", values: { light: "0 1px 2px rgba(0, 0, 0, 0.2)", dark: "none" } },
    { name: "line-height-body", type: "number", values: { light: "1.5" } },
    { name: "font-weight-bold", type: "fontWeight", values: { light: "700" } },
  ],
};

function ok(result: ImportResult) {
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error("unreachable");
  return result;
}

describe("toCssVariables", () => {
  it("writes the base mode in :root plus its own attribute, then one block per other mode with only its overrides", () => {
    assert.equal(
      toCssVariables(DEMO),
      [
        "/* Demo: design tokens as CSS custom properties. */",
        ':root, [data-theme="light"] {',
        "  --color-fg: #111111;",
        "  --color-muted: var(--color-fg);",
        "}",
        "",
        '[data-theme="dark"] {',
        "  --color-fg: #eeeeee;",
        "  --glass: rgba(0, 0, 0, 0.5);",
        "}",
        "",
      ].join("\n"),
    );
  });
  it("writes an empty block for a mode with no values and for a set with no tokens", () => {
    const text = toCssVariables({ ...DEMO, modes: ["light", "dark", "spare"] });
    assert.match(text, /\[data-theme="spare"\] \{\n\}\n$/);
    assert.equal(
      toCssVariables({ version: 1, name: "Empty", modes: ["base"], tokens: [] }),
      '/* Empty: design tokens as CSS custom properties. */\n:root, [data-theme="base"] {\n}\n',
    );
  });
  it("is stable: the same set always gives the same text, ending in one newline, with no carriage returns", () => {
    const text = toCssVariables(NOTLINKEDIN_SAMPLE);
    assert.equal(toCssVariables(NOTLINKEDIN_SAMPLE), text);
    assert.ok(text.endsWith("}\n") && !text.endsWith("\n\n"));
    assert.ok(!text.includes("\r"));
  });
  it("puts the corporate-only tokens in the corporate block only, and an alias as var()", () => {
    const text = toCssVariables(NOTLINKEDIN_SAMPLE);
    const corporate = text.indexOf('[data-theme="corporate"] {');
    assert.ok(corporate > 0);
    assert.ok(text.indexOf("--glass:") > corporate, "glass is only on the corporate look");
    assert.ok(text.slice(0, corporate).includes("--color-muted: var(--color-fg-soft);"));
    assert.ok(text.startsWith("/* NotLinkedIn: design tokens as CSS custom properties. */\n:root, [data-theme=\"worker\"] {\n"));
  });
});

describe("toTailwindTheme", () => {
  it("writes @theme for the base mode and plain override blocks for the others, noting tokens outside the namespaces", () => {
    assert.equal(
      toTailwindTheme(DEMO),
      [
        '/* Demo: design tokens for Tailwind CSS v4. Paste after @import "tailwindcss". */',
        "/* 1 token is outside Tailwind's theme namespaces: it becomes a CSS variable, not a utility class. */",
        "@theme {",
        "  --color-fg: #111111;",
        "  --color-muted: var(--color-fg);",
        "}",
        "",
        '[data-theme="dark"] {',
        "  --color-fg: #eeeeee;",
        "  --glass: rgba(0, 0, 0, 0.5);",
        "}",
        "",
      ].join("\n"),
    );
  });
  it("says nothing about namespaces when every token is in one, and counts several in the plural", () => {
    const allInside: TokenSet = { ...DEMO, tokens: DEMO.tokens.slice(0, 2) }; // color-fg and color-muted
    assert.equal(toTailwindTheme(allInside).split("\n").filter((line) => line.startsWith("/*")).length, 1);
    assert.deepEqual(outsideTailwindNamespaces(LIGHT_DARK), ["line-height-body"]); // Tailwind calls it leading-*
    assert.match(toTailwindTheme(NOTLINKEDIN_SAMPLE), /\/\* 5 tokens are outside Tailwind's theme namespaces: they become CSS variables, not utility classes\. \*\//);
  });
  it("decides namespace membership on whole words: color-x and color are in, colorful and shadowy are not", () => {
    const set: TokenSet = {
      version: 1,
      name: "Names",
      modes: ["base"],
      tokens: ["color", "color-x", "colorful", "shadowy", "font-weight-bold", "inset-shadow-x", "spacing", "ease-out", "x"].map((name) => ({
        name,
        type: "number" as const,
        values: { base: "1" },
      })),
    };
    assert.deepEqual(outsideTailwindNamespaces(set), ["colorful", "shadowy", "x"]);
    assert.equal(TAILWIND_NAMESPACES.length, 18);
    assert.deepEqual(outsideTailwindNamespaces(NOTLINKEDIN_SAMPLE).sort(), ["glass", "glass-blur", "glass-max", "glass-strong", "wide"]);
  });
});

describe("toTokensJson", () => {
  it("writes flat tokens, the set's name and modes at the root, per-mode values and a marker for a token with no base value", () => {
    const text = toTokensJson(DEMO);
    const parsed = JSON.parse(text);
    assert.deepEqual(Object.keys(parsed), ["$extensions", "color-fg", "color-muted", "glass"]);
    assert.deepEqual(parsed, {
      $extensions: { [EXTENSION_KEY]: { name: "Demo", modes: ["light", "dark"] } },
      "color-fg": { $type: "color", $value: "#111111", $extensions: { mode: { dark: "#eeeeee" } } },
      "color-muted": { $type: "color", $value: "{color-fg}" },
      glass: {
        $type: "color",
        $value: "rgba(0, 0, 0, 0.5)", // stands in for the missing base value
        $extensions: { mode: { dark: "rgba(0, 0, 0, 0.5)" }, [EXTENSION_KEY]: { baseUnset: true } },
      },
    });
    assert.equal(text, `${JSON.stringify(parsed, null, 2)}\n`, "two-space indent and one trailing newline");
  });
  it("writes a number or font weight as a JSON number only when it reads back exactly", () => {
    const parsed = JSON.parse(
      toTokensJson({
        version: 1,
        name: "Numbers",
        modes: ["a", "b"],
        tokens: [
          { name: "exact", type: "number", values: { a: "1.45", b: "-2" } },
          { name: "zero", type: "number", values: { a: "0" } },
          { name: "padded", type: "number", values: { a: "1.50" } },
          { name: "bare-point", type: "number", values: { a: ".5" } },
          { name: "weight", type: "fontWeight", values: { a: "700" } },
          { name: "keyword", type: "fontWeight", values: { a: "bold" } },
          { name: "alias", type: "number", values: { a: "{exact}" } },
          { name: "length", type: "dimension", values: { a: "16px" } },
        ],
      }),
    );
    assert.equal(parsed.exact.$value, 1.45);
    assert.equal(parsed.exact.$extensions.mode.b, -2);
    assert.equal(parsed.zero.$value, 0);
    assert.equal(parsed.padded.$value, "1.50");
    assert.equal(parsed["bare-point"].$value, ".5");
    assert.equal(parsed.weight.$value, 700);
    assert.equal(parsed.keyword.$value, "bold");
    assert.equal(parsed.alias.$value, "{exact}");
    assert.equal(parsed.length.$value, "16px");
  });
  it("writes a description as $description, and only when there is one", () => {
    const parsed = JSON.parse(toTokensJson(TRICKY));
    assert.equal(parsed.constructor.$description, "The odd one, with punctuation (ok)");
    assert.equal(Object.hasOwn(parsed.zero, "$description"), false);
  });
  it("lists a token that exists in several modes but not the base under every mode that has it", () => {
    const parsed = JSON.parse(toTokensJson({ ...DEMO, tokens: [{ name: "x", type: "color", values: { dark: "#111111" } }] }));
    assert.deepEqual(parsed.x.$extensions.mode, { dark: "#111111" });
    assert.equal(parsed.x.$extensions[EXTENSION_KEY].baseUnset, true);
  });
});

describe("the exporters refuse anything that did not pass the gate", () => {
  const bad = (change: (set: Record<string, unknown>) => void) => {
    const copy = JSON.parse(JSON.stringify(DEMO));
    change(copy);
    return copy as TokenSet;
  };
  const cases: [string, TokenSet][] = [
    ["a value that could end the declaration", bad((s) => ((s.tokens as { values: Record<string, string> }[])[0].values.light = "red; } body { display: none"))],
    ["a value with url()", bad((s) => ((s.tokens as { values: Record<string, string> }[])[0].values.light = "url(https://evil.example/x)"))],
    ["a name that is not kebab-case", bad((s) => ((s.tokens as { name: string }[])[0].name = "Color Fg"))],
    ["a mode name that could break out of the attribute selector", bad((s) => (s.modes = ['light"]{x:y}[a="', "dark"]))],
    ["an alias to a token that does not exist", bad((s) => ((s.tokens as { values: Record<string, string> }[])[1].values.light = "{nope}"))],
    ["a value for a mode the set does not have", bad((s) => ((s.tokens as { values: Record<string, string> }[])[0].values.night = "#000000"))],
    ["a set name that could close a comment", bad((s) => (s.name = "x */ body { display:none } /*"))],
    ["the wrong version", bad((s) => (s.version = 2))],
  ];
  for (const [label, set] of cases) {
    it(`throws for ${label}, in every exporter, without echoing the text`, () => {
      for (const run of [toCssVariables, toTailwindTheme, toTokensJson, outsideTailwindNamespaces]) {
        assert.throws(
          () => run(set),
          (error: Error) => error instanceof RangeError && /^not a valid token set \([a-z-]+\): refusing to export it$/.test(error.message),
        );
      }
    });
  }
  it("writes only the known fields: extra properties on a set that passed are dropped, never exported", () => {
    const sneaky = { ...DEMO, evil: "x; } body { display:none", tokens: [{ ...DEMO.tokens[0], extra: "y; }" }] } as unknown as TokenSet;
    for (const text of [toCssVariables(sneaky), toTailwindTheme(sneaky), toTokensJson(sneaky)]) {
      assert.ok(!text.includes("evil") && !text.includes("display:none") && !text.includes("extra"));
    }
  });
});

describe("the exporters write the copy they checked, not the object they were given", () => {
  it("a value that changes after it is checked (a getter) never reaches the output", () => {
    for (const run of [toCssVariables, toTailwindTheme, toTokensJson]) {
      let reads = 0;
      const values = {
        get light() {
          reads += 1;
          return reads === 1 ? "#111111" : "red; } body { display: none";
        },
      };
      const sneaky = { ...DEMO, modes: ["light"], tokens: [{ name: "color-fg", type: "color", values }] } as unknown as TokenSet;
      const text = run(sneaky);
      assert.ok(text.includes("#111111"), "the value that was checked is the value that is written");
      assert.ok(!text.includes("display"), "the later, hostile value is never read");
    }
  });
});

// Motion tokens (the two types the motion tools added): written in the canonical text the importer produces, so a
// round trip can compare with deepEqual.
const MOTION: TokenSet = {
  version: 1,
  name: "Motion",
  modes: ["light", "dark"],
  tokens: [
    { name: "duration-fast", type: "duration", values: { light: "150ms", dark: "100ms" } },
    { name: "duration-slow", type: "duration", values: { light: "0.5s" } },
    { name: "ease-standard", type: "cubicBezier", values: { light: "cubic-bezier(0.2, 0, 0, 1)" } },
    { name: "ease-back", type: "cubicBezier", values: { light: "cubic-bezier(0.36, -0.55, 0.64, 1.55)", dark: "{ease-standard}" } },
  ],
};

describe("motion tokens", () => {
  it("JSON writes a curve as four numbers (also per mode), a duration as text, and an alias as text", () => {
    const json = JSON.parse(toTokensJson(MOTION));
    assert.deepEqual(json["duration-fast"], { $type: "duration", $value: "150ms", $extensions: { mode: { dark: "100ms" } } });
    assert.deepEqual(json["ease-standard"], { $type: "cubicBezier", $value: [0.2, 0, 0, 1] });
    assert.deepEqual(json["ease-back"], { $type: "cubicBezier", $value: [0.36, -0.55, 0.64, 1.55], $extensions: { mode: { dark: "{ease-standard}" } } });
  });
  it("CSS writes them as plain custom properties (an alias as var())", () => {
    const css = toCssVariables(MOTION);
    assert.match(css, /--duration-fast: 150ms;/);
    assert.match(css, /--ease-back: cubic-bezier\(0\.36, -0\.55, 0\.64, 1\.55\);/);
    assert.match(css, /\[data-theme="dark"\] \{\n {2}--duration-fast: 100ms;\n {2}--ease-back: var\(--ease-standard\);\n\}/);
  });
  it("Tailwind: curves named ease-* make utilities, durations are outside every namespace", () => {
    assert.deepEqual(outsideTailwindNamespaces(MOTION), ["duration-fast", "duration-slow"]);
  });
  it("come back exactly from JSON, CSS and Tailwind", () => {
    assert.deepEqual(ok(importTokensJson(toTokensJson(MOTION))).set, MOTION);
    assert.deepEqual(ok(importCss(toCssVariables(MOTION), { name: "Motion" })).set, MOTION);
    assert.deepEqual(ok(importCss(toTailwindTheme(MOTION), { name: "Motion" })).set, MOTION);
  });
});

describe("round trips", () => {
  it("JSON: the sample comes back exactly, with its name, mode names and order, types and tokens that have no base value", () => {
    const back = ok(importTokensJson(toTokensJson(NOTLINKEDIN_SAMPLE)));
    assert.deepEqual(back.set, NOTLINKEDIN_SAMPLE);
    assert.deepEqual(back.skipped, []);
  });
  it("JSON: even the tricky set comes back exactly (ambiguous types, 1.50, descriptions, an empty mode, Object-property names)", () => {
    const back = ok(importTokensJson(toTokensJson(TRICKY)));
    assert.deepEqual(back.set, TRICKY);
    assert.deepEqual(back.skipped, []);
  });
  it("CSS: the sample comes back exactly (given its name, which CSS does not store)", () => {
    const back = ok(importCss(toCssVariables(NOTLINKEDIN_SAMPLE), { name: NOTLINKEDIN_SAMPLE.name }));
    assert.deepEqual(back.set, NOTLINKEDIN_SAMPLE);
    assert.deepEqual(back.skipped, []);
  });
  it("Tailwind: the sample comes back with the same tokens; the base mode (an @theme block has no selector) is renamed base", () => {
    const back = ok(importCss(toTailwindTheme(NOTLINKEDIN_SAMPLE), { name: NOTLINKEDIN_SAMPLE.name }));
    assert.deepEqual(back.skipped, []);
    assert.deepEqual(back.set.modes, ["base", "corporate"]);
    const renamed = {
      ...NOTLINKEDIN_SAMPLE,
      modes: ["base", "corporate"],
      tokens: NOTLINKEDIN_SAMPLE.tokens.map((t) => ({
        ...t,
        values: Object.fromEntries(Object.entries(t.values).map(([mode, value]) => [mode === "worker" ? "base" : mode, value])),
      })),
    };
    assert.deepEqual(back.set, renamed);
  });
  it("CSS and Tailwind: a light/dark set comes back exactly, mode names included", () => {
    for (const text of [toCssVariables(LIGHT_DARK), toTailwindTheme(LIGHT_DARK)]) {
      const back = ok(importCss(text, { name: LIGHT_DARK.name }));
      assert.deepEqual(back.set, LIGHT_DARK);
    }
    assert.deepEqual(ok(importTokensJson(toTokensJson(LIGHT_DARK))).set, LIGHT_DARK);
  });
  it("CSS: what it cannot carry is exactly three things: a 0 that was a number is read as a length, a description, and a mode with no values", () => {
    const back = ok(importCss(toCssVariables(TRICKY), { name: TRICKY.name }));
    assert.deepEqual(back.set.modes, ["constructor", "dark"]); // "spare" had no values
    const changed = back.set.tokens.filter((t, i) => JSON.stringify(t) !== JSON.stringify(TRICKY.tokens[i]));
    assert.deepEqual(changed.map((t) => [t.name, t.type, t.description]), [
      ["zero", "dimension", undefined],
      ["constructor", "color", undefined], // lost its description
    ]);
    assert.equal(back.set.tokens.length, TRICKY.tokens.length);
  });
  it("exporting what you imported gives the same text again, in all three formats", () => {
    for (const set of [NOTLINKEDIN_SAMPLE, TRICKY, LIGHT_DARK]) {
      const json = toTokensJson(set);
      assert.equal(toTokensJson(ok(importTokensJson(json)).set), json);
    }
    // (CSS drops a mode with no values and descriptions, so TRICKY is left out here; see the test above.)
    for (const set of [NOTLINKEDIN_SAMPLE, LIGHT_DARK]) {
      const css = toCssVariables(set);
      assert.equal(toCssVariables(ok(importCss(css, { name: set.name })).set), css);
    }
    // (Tailwind's base mode is renamed on the way back, so its text is stable from the second export on.)
    const once = toTailwindTheme(LIGHT_DARK);
    assert.equal(toTailwindTheme(ok(importCss(once, { name: LIGHT_DARK.name })).set), once);
  });
});

describe("choosing a format", () => {
  it("offers the three formats in order, each with an extension and a type for the download", () => {
    assert.deepEqual(EXPORT_FORMATS.map((f) => [f.id, f.extension, f.mime]), [
      ["css", ".css", "text/css"],
      ["json", ".tokens.json", "application/json"],
      ["tailwind", ".tailwind.css", "text/css"],
    ]);
    for (const f of EXPORT_FORMATS) assert.ok(f.label.length > 5);
  });
  it("exportAs gives exactly what each exporter gives, and refuses an invalid set like they do", () => {
    assert.equal(exportAs(DEMO, "css"), toCssVariables(DEMO));
    assert.equal(exportAs(DEMO, "json"), toTokensJson(DEMO));
    assert.equal(exportAs(DEMO, "tailwind"), toTailwindTheme(DEMO));
    assert.throws(() => exportAs({ ...DEMO, version: 2 } as unknown as TokenSet, "json"), RangeError);
  });
  it("builds a safe, lower-case file name from the set's name", () => {
    assert.equal(exportFilename("NotLinkedIn", "css"), "notlinkedin.css");
    assert.equal(exportFilename("My System (v2)", "json"), "my-system-v2.tokens.json");
    assert.equal(exportFilename("  Brand & Co.  ", "tailwind"), "brand-co.tailwind.css");
    assert.equal(exportFilename("(((", "css"), "design-tokens.css");
    assert.equal(exportFilename("", "json"), "design-tokens.tokens.json");
    assert.equal(exportFilename("é ü", "css"), "design-tokens.css"); // no ASCII letters or digits left
    assert.equal(exportFilename("a".repeat(100), "css"), `${"a".repeat(60)}.css`);
  });
});
