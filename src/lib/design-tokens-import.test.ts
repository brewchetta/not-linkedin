// Tests for src/lib/design-tokens-import.ts: reading CSS custom properties and design-tokens JSON into a TokenSet,
// and reporting (never silently losing) what could not be read. The last group imports the REAL src/app/globals.css
// and compares it with the hand-written sample.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MAX_INPUT_BYTES, MAX_MODES, MAX_TOKENS, type TokenSet } from "./design-tokens.ts";
import { NOTLINKEDIN_SAMPLE } from "./design-tokens-sample.ts";
import {
  DEFAULT_SET_NAME,
  EXTENSION_KEY,
  IMPORT_ERRORS,
  MAX_DEPTH,
  MAX_SKIPPED,
  SKIP_REASONS,
  importCss,
  importErrorMessage,
  importTokens,
  importTokensJson,
  skipReasonMessage,
  type ImportResult,
  type SkipReason,
} from "./design-tokens-import.ts";

function imported(result: ImportResult) {
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error("unreachable");
  return result;
}
const failed = (result: ImportResult) => {
  assert.equal(result.ok, false);
  return result.ok ? "ok" : result.error;
};
const names = (set: TokenSet) => set.tokens.map((t) => t.name);
const token = (set: TokenSet, name: string) => {
  const found = set.tokens.find((t) => t.name === name);
  assert.ok(found, `no token ${name}`);
  return found;
};
const cssSet = (css: string) => imported(importCss(css)).set;
const jsonSet = (value: unknown) => imported(importTokensJson(JSON.stringify(value))).set;
const skippedOf = (result: ImportResult) => imported(result).skipped;

describe("policy numbers", () => {
  it("are pinned as literals", () => {
    assert.equal(MAX_SKIPPED, 100);
    assert.equal(MAX_DEPTH, 8);
    assert.equal(EXTENSION_KEY, "com.notlinkedin.design-tools");
    assert.equal(DEFAULT_SET_NAME, "Imported system");
  });
});

describe("importCss: the base mode and types", () => {
  const css = `
    :root {
      --color-fg: #111111;
      --color-bg: rgb(255 255 255);
      --radius-md: 0.5rem;
      --font-body: Inter, system-ui, sans-serif;
      --shadow-sm:
         0 1px 2px   rgba(0,0,0,0.2);
      --line-height-body: 1.5;
      --font-weight-bold: 700;
    }`;
  it("reads a :root block as one mode called base, in file order, working out each type", () => {
    const { set, skipped, moreSkipped } = imported(importCss(css));
    assert.deepEqual(set.modes, ["base"]);
    assert.deepEqual(names(set), ["color-fg", "color-bg", "radius-md", "font-body", "shadow-sm", "line-height-body", "font-weight-bold"]);
    assert.deepEqual(set.tokens.map((t) => t.type), ["color", "color", "dimension", "fontFamily", "shadow", "number", "fontWeight"]);
    assert.equal(token(set, "color-bg").values.base, "rgb(255 255 255)");
    assert.equal(token(set, "shadow-sm").values.base, "0 1px 2px rgba(0,0,0,0.2)"); // whitespace collapsed
    assert.deepEqual(skipped, []);
    assert.equal(moreSkipped, 0);
    assert.equal(set.version, 1);
  });
  it("accepts html and :host as the base too, and a loose declaration outside any rule means nothing", () => {
    const set = cssSet("--loose: #000; html { --a: #111 } :host { --b: #222 }");
    assert.deepEqual(names(set), ["a", "b"]);
  });
  it("breaks ties with the token's name: 0 is a dimension or a number, 400 a number or a weight, bold a weight or a colour", () => {
    const set = cssSet(`:root {
      --radius-xs: 0; --opacity-none: 0; --z-layer: 400; --font-weight-heavy: 400; --font-weight-b: bold;
      --other: bold; --shadow-none: none; --elevation-1: 0 1px 2px #000; --font-stack: Georgia, serif;
      --font-display: Impact; --body-font: serif;
    }`);
    const types = Object.fromEntries(set.tokens.map((t) => [t.name, t.type]));
    assert.deepEqual(types, {
      "radius-xs": "dimension",
      "opacity-none": "number",
      "z-layer": "number",
      "font-weight-heavy": "fontWeight",
      "font-weight-b": "fontWeight",
      other: "color", // no hint: a colour keyword wins over a font weight
      "shadow-none": "shadow",
      "elevation-1": "shadow",
      "font-stack": "fontFamily",
      "font-display": "fontFamily", // "Impact" alone is also a colour keyword: the name decides
      "body-font": "fontFamily",
    });
  });
  it("the last declaration of a name wins, like CSS, across blocks too", () => {
    const set = cssSet(":root { --a: #111; --a: #222 } :root { --a: #333 }");
    assert.equal(token(set, "a").values.base, "#333");
  });
  it("ignores comments, including one that never closes", () => {
    const set = cssSet("/* --x: red; */ :root { --a: #111 /* note; { */ ; } /* open");
    assert.deepEqual(names(set), ["a"]);
  });
  it("a comment that never closes hides everything after it", () => {
    const result = imported(importCss(":root { --a: #111111 } /* open { --b: #222222 }"));
    assert.deepEqual(names(result.set), ["a"]);
    assert.deepEqual(result.skipped, []); // not even a "rule I didn't recognise": the comment text is gone
  });
  it("keeps reading after a stray closing brace", () => {
    const set = cssSet("} :root { --a: #111 } } :root { --b: #222 }");
    assert.deepEqual(names(set), ["a", "b"]);
  });
  it("is not fooled by semicolons, braces and quotes inside url() or strings", () => {
    const result = importCss(
      ':root { --img: url("a;b}c"); --label: "x{y;"; --esc: "q\\"r;s"; --ok: #123456 } :root { --after: #fff }',
    );
    const { set, skipped } = imported(result);
    assert.deepEqual(names(set), ["ok", "after"]);
    assert.deepEqual(skipped.map((s) => [s.reason, s.name]), [
      ["unsupported-value", "img"],
      ["unsupported-value", "label"],
      ["unsupported-value", "esc"],
    ]);
  });
  it("copes with an unterminated string or parenthesis at the end", () => {
    assert.deepEqual(names(cssSet(':root { --a: #111; --b: "never closed')), ["a"]);
    assert.deepEqual(names(cssSet(":root { --a: #111; --b: rgb(1, 2")), ["a"]);
    assert.deepEqual(names(cssSet(":root { --a: #111; --x: 1) ; --b: #222 }")), ["a", "b"]); // a stray ) does not break anything
  });
});

describe("importCss: modes", () => {
  const dark = ":root { --bg: #ffffff; --fg: #111111; --only-light: #abcdef } ";
  it("reads .dark (and its other spellings) as the dark mode and names the base light", () => {
    for (const selector of [
      ".dark",
      ":root.dark",
      "html.dark",
      '[data-theme="dark"]',
      "[data-theme=dark]",
      "[data-theme='dark']",
      ':root[data-mode="dark"]',
      'html[data-bs-theme="dark"]',
      ".Dark",
    ]) {
      const set = cssSet(`${dark}${selector} { --bg: #000000; --fg: #eeeeee }`);
      assert.deepEqual(set.modes, ["light", "dark"], selector);
      assert.deepEqual(token(set, "bg").values, { light: "#ffffff", dark: "#000000" }, selector);
      assert.deepEqual(token(set, "only-light").values, { light: "#abcdef" }, selector);
    }
  });
  it("names the base dark when the other mode is light, and base when both are given", () => {
    assert.deepEqual(cssSet(":root { --a: #000000 } .light { --a: #ffffff }").modes, ["dark", "light"]);
    assert.deepEqual(cssSet(":root { --a: #000000 } .dark { --a: #111111 } .light { --a: #ffffff }").modes, ["base", "dark", "light"]);
  });
  it("reads any data-attribute as a mode and Tailwind @theme as the base (the NotLinkedIn shape)", () => {
    const set = cssSet(`
      @theme { --color-page: #f0ece4; --color-muted: var(--color-fg-soft); --color-fg-soft: #5e594f; }
      [data-side="corporate"] { --color-page: #eef0f3; }`);
    assert.deepEqual(set.modes, ["base", "corporate"]);
    assert.deepEqual(token(set, "color-page").values, { base: "#f0ece4", corporate: "#eef0f3" });
    assert.deepEqual(token(set, "color-muted"), { name: "color-muted", type: "color", values: { base: "{color-fg-soft}" } });
  });
  it("accepts @theme inline / static, any letter case, and @layer around any of it", () => {
    for (const wrapper of ["@theme inline", "@theme static", "@THEME", "@theme default inline"]) {
      assert.deepEqual(names(cssSet(`${wrapper} { --color-a: #111111 }`)), ["color-a"], wrapper);
    }
    assert.deepEqual(names(cssSet("@layer theme, base; @layer base { :root { --a: #111 } } @layer { @theme { --b: #222 } }")), ["a", "b"]);
  });
  it("a selector list that also names the mode gives the base mode that name, in either order", () => {
    for (const first of [':root, [data-theme="worker"]', '[data-theme="worker"], :root']) {
      const set = cssSet(`${first} { --a: #111111 } [data-theme="corporate"] { --a: #eeeeee }`);
      assert.deepEqual(set.modes, ["worker", "corporate"], first);
      assert.deepEqual(token(set, "a").values, { worker: "#111111", corporate: "#eeeeee" }, first);
    }
  });
  it("reads prefers-color-scheme blocks as modes, even with odd spacing", () => {
    const set = cssSet(":root { --a: #ffffff } @media  (  prefers-color-scheme : dark ) { :root { --a: #000000 } }");
    assert.deepEqual(set.modes, ["light", "dark"]);
    assert.deepEqual(token(set, "a").values, { light: "#ffffff", dark: "#000000" });
    const other = cssSet(":root { --a: #000000 } @media (prefers-color-scheme: light) { html { --a: #ffffff } }");
    assert.deepEqual(other.modes, ["dark", "light"]);
    const layered = cssSet(":root { --a: #ffffff } @media (prefers-color-scheme: dark) { @layer base { :root { --a: #000000 } } }");
    assert.deepEqual(token(layered, "a").values, { light: "#ffffff", dark: "#000000" });
    const theme = cssSet(":root { --a: #ffffff } @media (prefers-color-scheme: dark) { @theme { --a: #000000 } }");
    assert.deepEqual(token(theme, "a").values, { light: "#ffffff", dark: "#000000" });
  });
});

describe("importCss: aliases", () => {
  it("turns a whole-value var() into an alias and gives an alias-only token its target's type", () => {
    const set = cssSet(":root { --soft: #555555; --muted2: var( --muted ); --muted: var(--soft) }");
    assert.deepEqual(token(set, "muted"), { name: "muted", type: "color", values: { base: "{soft}" } });
    assert.equal(token(set, "muted2").type, "color"); // a chain of aliases settles over several passes
    assert.equal(token(set, "muted2").values.base, "{muted}");
  });
  it("an alias that comes before its target still gets the target's type", () => {
    assert.equal(token(cssSet(":root { --a: var(--b); --b: 4px }"), "a").type, "dimension");
  });
  it("skips var() with a fallback or inside another value", () => {
    const result = importCss(":root { --a: var(--b, red); --b: #111; --c: calc(var(--b) + 1px); --keep: #222 }");
    assert.deepEqual(names(imported(result).set), ["b", "keep"]);
    assert.deepEqual(skippedOf(result).map((s) => [s.reason, s.name]), [
      ["unsupported-value", "a"],
      ["unsupported-value", "c"],
    ]);
  });
  it("skips an alias-only token whose target does not exist or has no type of its own", () => {
    const result = importCss(":root { --a: var(--nope); --b: var(--c); --c: var(--b); --keep: #111 }");
    assert.deepEqual(names(imported(result).set), ["keep"]);
    assert.deepEqual(skippedOf(result).map((s) => [s.reason, s.name]), [
      ["unknown-type", "a"],
      ["unknown-type", "b"],
      ["unknown-type", "c"],
    ]);
  });
  it("drops a token whose alias breaks in one mode, and the tokens that point at it", () => {
    const result = importCss(`
      :root { --a: #111111; --b: var(--a); --r: 4px; --keep: #222222 }
      .dark { --a: var(--nope); }`);
    assert.deepEqual(names(imported(result).set), ["r", "keep"]);
    assert.deepEqual(skippedOf(result).map((s) => [s.reason, s.name]), [
      ["alias-problem", "a"],
      ["alias-problem", "b"],
    ]);
  });
  it("drops a token that is a colour in one mode and an alias to a dimension in another", () => {
    const result = importCss(":root { --a: #111111; --r: 4px; --keep: #222222 } .dark { --a: var(--r) }");
    assert.deepEqual(skippedOf(result).map((s) => [s.reason, s.name]), [["alias-problem", "a"]]);
  });
});

describe("importCss: what is skipped, and why", () => {
  it("skips values it cannot store, naming the token and the mode (never the value)", () => {
    const result = importCss(`:root {
      --calc: calc(1px + 2px); --channels: 0 0% 100%; --imp: red !important; --url: url(x); --keep: #111111;
      --fine: #222222;
    } .dark { --dark-bad: 1 2 3; --keep: 12;}`);
    const { set, skipped } = imported(result);
    assert.deepEqual(names(set), ["fine"]);
    assert.deepEqual(skipped.map((s) => [s.reason, s.name, s.mode]), [
      ["unsupported-value", "calc", "light"],
      ["unsupported-value", "channels", "light"],
      ["unsupported-value", "imp", "light"],
      ["unsupported-value", "url", "light"],
      ["mixed-types", "keep", undefined],
      ["unsupported-value", "dark-bad", "dark"],
    ]);
    assert.ok(!JSON.stringify(skipped).includes("calc(1px"), "a skip entry never carries file text");
  });
  it("skips a token whose values in different modes are different kinds of value", () => {
    const result = importCss(":root { --a: #111111; --keep: #222222 } .dark { --a: 12px }");
    assert.deepEqual(names(imported(result).set), ["keep"]);
    assert.deepEqual(skippedOf(result), [{ reason: "mixed-types", name: "a" }]);
  });
  it("skips a name that is not a legal token name, without showing it", () => {
    const long = "a".repeat(65);
    const result = importCss(`:root { --Color-Fg: #111; --a_b: #222; --${long}: #333; --ok: #444444 }`);
    assert.deepEqual(names(imported(result).set), ["ok"]);
    assert.deepEqual(skippedOf(result), [{ reason: "bad-name" }, { reason: "bad-name" }, { reason: "bad-name" }]);
  });
  it("skips a rule with variables that is not a recognised mode, but says nothing about rules without variables", () => {
    const result = importCss(`
      :root { --a: #111111 }
      .btn { --x: 4px; color: red }
      body { --y: 1 }
      .on-inverse, .card-inverse { --z: #fff }
      .dark, .light { --w: #fff }
      [data-side="worker"] body { --v: #fff }
      .plain { color: red }
      @font-face { src: url("x.woff") }
      @keyframes spin { from { --angle: 0deg } }
      @media (min-width: 600px) { :root { --m: 1px } }
      @media (prefers-color-scheme: dark) { .dark { --n: #000 } }
      :root { --nest: #222222; .child { --deep: #333 } &:hover { color: red } }`);
    const { set, skipped } = imported(result);
    assert.deepEqual(names(set), ["a", "nest"]);
    assert.deepEqual(skipped.map((s) => s.reason), Array(9).fill("unsupported-block"));
  });
  it("skips tokens beyond 300 and modes beyond 4, noting each", () => {
    const manyTokens = ":root {" + Array.from({ length: MAX_TOKENS + 5 }, (_, i) => `--t${i}: #111111;`).join("") + "}";
    const tokens = imported(importCss(manyTokens));
    assert.equal(tokens.set.tokens.length, 300);
    assert.deepEqual(tokens.skipped.map((s) => [s.reason, s.name]), [301, 302, 303, 304, 305].map((n) => ["too-many-tokens", `t${n - 1}`]));

    const modes = ":root { --a: #111111 } " + [1, 2, 3, 4].map((n) => `[data-theme="m${n}"] { --a: #22222${n} }`).join(" ");
    const result = imported(importCss(modes));
    assert.equal(MAX_MODES, 4);
    assert.deepEqual(result.set.modes, ["base", "m1", "m2", "m3"]);
    assert.deepEqual(result.skipped, [{ reason: "too-many-modes", mode: "m4" }]);
    assert.deepEqual(Object.keys(result.set.tokens[0].values), ["base", "m1", "m2", "m3"]);
  });
  it("lists at most 100 skipped entries and counts the rest", () => {
    const bad = Array.from({ length: MAX_SKIPPED + 10 }, (_, i) => `--A${i}: #111;`).join("");
    const result = imported(importCss(`:root { ${bad} --ok: #222222 }`));
    assert.equal(result.skipped.length, 100);
    assert.equal(result.moreSkipped, 10);
  });
});

describe("importCss: limits and errors", () => {
  it("refuses empty input", () => {
    assert.equal(failed(importCss("")), "empty");
    assert.equal(failed(importCss("  \n\t ")), "empty");
  });
  it("accepts exactly 100,000 bytes and refuses one more; the limit counts bytes, not characters", () => {
    const base = ":root { --a: #111111 }";
    assert.equal(imported(importCss(base + " ".repeat(MAX_INPUT_BYTES - base.length))).set.tokens.length, 1);
    assert.equal(failed(importCss(base + " ".repeat(MAX_INPUT_BYTES - base.length + 1))), "too-large");
    assert.equal(failed(importCss("é".repeat(MAX_INPUT_BYTES / 2 + 1))), "too-large"); // 2 bytes each
    assert.equal(MAX_INPUT_BYTES, 100_000);
  });
  it("allows 8 levels of nesting and refuses 9", () => {
    const nest = (n: number) => "a{".repeat(n) + "--x: #111;" + "}".repeat(n);
    assert.equal(failed(importCss(nest(8))), "nothing-found"); // read fine, just no recognised rule
    assert.equal(failed(importCss(nest(9))), "too-deep");
  });
  it("says so when there is nothing to import", () => {
    assert.equal(failed(importCss("body { color: red }")), "nothing-found");
    assert.equal(failed(importCss(":root { --a: calc(1px + 1px) }")), "nothing-found"); // everything skipped
  });
  it("uses the caller's set name when it is legal, else the default", () => {
    assert.equal(imported(importCss(":root { --a: #111 }", { name: "My system" })).set.name, "My system");
    assert.equal(imported(importCss(":root { --a: #111 }", { name: "bad/name" })).set.name, DEFAULT_SET_NAME);
    assert.equal(imported(importCss(":root { --a: #111 }")).set.name, DEFAULT_SET_NAME);
  });
});

describe("importTokensJson: tokens, groups and types", () => {
  it("reads nested groups into flat kebab-case names, with $type inherited from the group", () => {
    const set = jsonSet({
      color: { $type: "color", fg: { $value: "#111111" }, bg: { $value: "#ffffff", $description: "Page background" }, soft: { fg: { $value: "#555555" } } },
      size: { md: { $type: "dimension", $value: "8px" } },
      lead: { $type: "number", $value: 1.5 },
    });
    assert.deepEqual(names(set), ["color-fg", "color-bg", "color-soft-fg", "size-md", "lead"]);
    assert.deepEqual(set.tokens.map((t) => t.type), ["color", "color", "color", "dimension", "number"]);
    assert.equal(token(set, "color-bg").description, "Page background");
    assert.deepEqual(set.modes, ["base"]);
    assert.equal(token(set, "lead").values.base, "1.5");
  });
  it("a token's own $type overrides its group's, and a group's overrides its parent's", () => {
    const set = jsonSet({ $type: "color", g: { $type: "dimension", a: { $value: "4px" }, b: { $type: "color", $value: "#111111" } } });
    assert.deepEqual(set.tokens.map((t) => [t.name, t.type]), [["g-a", "dimension"], ["g-b", "color"]]);
  });
  it("works out the type itself when the file doesn't state one", () => {
    const set = jsonSet({ a: { $value: "#111111" }, b: { $value: "8px" }, c: { $value: 400 }, "font-weight-d": { $value: 700 } });
    assert.deepEqual(set.tokens.map((t) => t.type), ["color", "dimension", "number", "fontWeight"]);
  });
  it("turns camelCase, spaces and symbols into kebab-case but leaves a legal name (even with a double dash) alone", () => {
    const set = jsonSet({
      fgSoft: { $type: "color", $value: "#111111" },
      "Brand Blue": { $type: "color", $value: "#0000ff" },
      "text-xs--line-height": { $type: "number", $value: 1.45 },
      Grp: { "Sub Item": { $type: "color", $value: "#222222" } },
    });
    assert.deepEqual(names(set), ["fg-soft", "brand-blue", "text-xs--line-height", "grp-sub-item"]);
  });
  it("skips a token whose name has no usable letters", () => {
    const result = importTokensJson('{"!!!": {"$type":"color","$value":"#111"}, "ok": {"$type":"color","$value":"#222"}}');
    assert.deepEqual(skippedOf(result), [{ reason: "bad-name" }]);
  });
  it("ignores $-keys and anything in a group that is not an object", () => {
    const set = jsonSet({ $description: "hi", $extensions: {}, list: [{ $value: "#111" }], text: "x", n: 5, ok: { $type: "color", $value: "#111111" } });
    assert.deepEqual(names(set), ["ok"]);
  });
  it("is safe against a __proto__ key (it is just a name here)", () => {
    const set = imported(importTokensJson('{"__proto__": {"$type":"color","$value":"#111111"}}')).set;
    assert.deepEqual(names(set), ["proto"]);
    assert.equal(({} as Record<string, unknown>).$value, undefined);
  });
});

describe("importTokensJson: value shapes", () => {
  it("reads {group.token} aliases and gives an alias-only token its target's type, or its own stated type", () => {
    const set = jsonSet({
      color: { fg: { $type: "color", $value: "#111111" }, muted: { $value: "{color.fg}" }, stated: { $type: "color", $value: "{color.fg}" } },
      camel: { $type: "color", $value: "{ColorFg}" }, // a name is normalised the same way in an alias as in a key
    });
    assert.equal(token(set, "color-muted").values.base, "{color-fg}");
    assert.equal(token(set, "color-muted").type, "color");
    assert.equal(token(set, "color-stated").type, "color");
    assert.equal(token(set, "camel").values.base, "{color-fg}");
  });
  it("normalises each part of a dotted alias on its own, so a legal part keeps its double dash", () => {
    const set = jsonSet({ a: { "text-xs--line-height": { $type: "number", $value: 1.45 } }, b: { $type: "number", $value: "{a.text-xs--line-height}" } });
    assert.deepEqual(names(set), ["a-text-xs--line-height", "b"]);
    assert.equal(token(set, "b").values.base, "{a-text-xs--line-height}");
  });
  it("a type the file states for an alias-only token is kept, so a clash with the target is caught", () => {
    const result = importTokensJson('{"a": {"$type":"color","$value":"#111111"}, "b": {"$type":"dimension","$value":"{a}"}}');
    assert.deepEqual(names(imported(result).set), ["a"]);
    assert.deepEqual(skippedOf(result), [{ reason: "alias-problem", name: "b" }]);
  });
  it("skips an alias whose name has no usable letters", () => {
    const result = importTokensJson('{"k": {"$type":"color","$value":"#111111"}, "odd": {"$type":"color","$value":"{!!!}"}}');
    assert.deepEqual(skippedOf(result), [{ reason: "unsupported-value", name: "odd", mode: "base" }]);
  });
  it("skips a number that is not finite", () => {
    const result = importTokensJson('{"a": {"$type":"number","$value": 1e999}, "b": {"$type":"number","$value": 2}}');
    assert.deepEqual(skippedOf(result), [{ reason: "unsupported-value", name: "a" }]);
  });
  it("reads dimension objects and plain strings", () => {
    const set = jsonSet({ a: { $type: "dimension", $value: { value: 16, unit: "px" } }, b: { $type: "dimension", $value: "1rem" } });
    assert.equal(token(set, "a").values.base, "16px");
    assert.equal(token(set, "b").values.base, "1rem");
  });
  it("reads srgb colour objects, with and without alpha, and refuses other colour spaces and shapes", () => {
    const set = jsonSet({
      solid: { $type: "color", $value: { colorSpace: "srgb", components: [1, 0, 0.5] } },
      clear: { $type: "color", $value: { colorSpace: "srgb", components: [0, 0, 0], alpha: 0.25 } },
      opaque: { $type: "color", $value: { colorSpace: "srgb", components: [0, 0, 0], alpha: 1 } },
      clamped: { $type: "color", $value: { colorSpace: "srgb", components: [2, -1, 0], alpha: 5 } },
      negative: { $type: "color", $value: { colorSpace: "srgb", components: [1, 0, 0], alpha: -3 } },
    });
    assert.equal(token(set, "solid").values.base, "rgb(255, 0, 128)");
    assert.equal(token(set, "clear").values.base, "rgba(0, 0, 0, 0.25)");
    assert.equal(token(set, "opaque").values.base, "rgb(0, 0, 0)");
    assert.equal(token(set, "clamped").values.base, "rgb(255, 0, 0)");
    assert.equal(token(set, "negative").values.base, "rgba(255, 0, 0, 0)");
    const bad = importTokensJson(
      JSON.stringify({
        keep: { $type: "color", $value: "#111111" },
        p3: { $type: "color", $value: { colorSpace: "display-p3", components: [1, 0, 0] } },
        short: { $type: "color", $value: { colorSpace: "srgb", components: [1, 0] } },
        notList: { $type: "color", $value: { colorSpace: "srgb", components: "x" } },
        words: { $type: "color", $value: { colorSpace: "srgb", components: ["a", 0, 0] } },
        array: { $type: "color", $value: ["#111"] },
        none: { $type: "color", $value: null },
      }),
    );
    assert.deepEqual(skippedOf(bad).map((s) => s.name), ["p3", "short", "not-list", "words", "array", "none"]);
  });
  it("reads font family arrays, quoting names that need it", () => {
    const set = jsonSet({
      a: { $type: "fontFamily", $value: ["Courier Prime", "Arial", "sans-serif"] },
      b: { $type: "fontFamily", $value: "Inter, sans-serif" },
    });
    assert.equal(token(set, "a").values.base, '"Courier Prime", Arial, sans-serif');
    assert.equal(token(set, "b").values.base, "Inter, sans-serif");
    const bad = importTokensJson('{"k": {"$type":"color","$value":"#111111"}, "x": {"$type":"fontFamily","$value":[]}, "y": {"$type":"fontFamily","$value":[1]}, "z": {"$type":"fontFamily","$value":{}}}');
    assert.deepEqual(skippedOf(bad).map((s) => s.name), ["x", "y", "z"]);
  });
  it("reads shadow objects and arrays of them, with inset and a default spread", () => {
    const set = jsonSet({
      one: { $type: "shadow", $value: { color: "#00000033", offsetX: "0px", offsetY: { value: 2, unit: "px" }, blur: "4px", spread: "1px" } },
      two: {
        $type: "shadow",
        $value: [
          { color: { colorSpace: "srgb", components: [0, 0, 0], alpha: 0.5 }, offsetX: "0px", offsetY: "1px", blur: "2px", inset: true },
          { color: "#fff", offsetX: "0px", offsetY: "0px", blur: "0px" },
        ],
      },
    });
    assert.equal(token(set, "one").values.base, "0px 2px 4px 1px #00000033");
    assert.equal(token(set, "two").values.base, "inset 0px 1px 2px 0 rgba(0, 0, 0, 0.5), 0px 0px 0px 0 #fff");
    const bad = importTokensJson(
      '{"k": {"$type":"color","$value":"#111111"}, "a": {"$type":"shadow","$value":[]}, "b": {"$type":"shadow","$value":{"offsetX":"0px"}}, "c": {"$type":"shadow","$value":5}, "d": {"$type":"shadow","$value":[1]}}',
    );
    // a, b and d have no readable shape (found while reading); c reads as the text "5", which is not a shadow (found later).
    assert.deepEqual(skippedOf(bad).map((s) => [s.reason, s.name]), [
      ["unsupported-value", "a"],
      ["unsupported-value", "b"],
      ["unsupported-value", "d"],
      ["unsupported-value", "c"],
    ]);
  });
  it("skips a $value that is an object for a type with no object form", () => {
    const result = importTokensJson('{"a": {"$type":"number","$value":{"x":1}}, "b": {"$value": {"x": 1}}, "c": {"$type":"fontWeight","$value":[400]}, "ok": {"$type":"number","$value":1}}');
    assert.deepEqual(skippedOf(result).map((s) => s.name), ["a", "b", "c"]);
  });
  it("reads motion tokens: durations as text or { value, unit }, curves as four numbers", () => {
    const result = importTokensJson(
      JSON.stringify({
        fast: { $type: "duration", $value: "150ms" },
        slow: { $type: "duration", $value: { value: 0.5, unit: "s" } },
        ease: { $type: "cubicBezier", $value: [0.2, 0, 0, 1] },
        "ease-alias": { $type: "cubicBezier", $value: "{ease}" },
      }),
    );
    const { set, skipped } = imported(result);
    assert.deepEqual(skipped, []);
    assert.deepEqual(
      set.tokens.map((t) => [t.name, t.type, t.values.base]),
      [
        ["fast", "duration", "150ms"],
        ["slow", "duration", "0.5s"],
        ["ease", "cubicBezier", "cubic-bezier(0.2, 0, 0, 1)"],
        ["ease-alias", "cubicBezier", "{ease}"],
      ],
    );
  });
  it("skips motion values in a shape it can't read, or out of range", () => {
    const result = importTokensJson(
      JSON.stringify({
        a: { $type: "duration", $value: { value: 200, unit: "min" } },
        b: { $type: "duration", $value: { value: "200", unit: "ms" } },
        c: { $type: "duration", $value: [200] },
        d: { $type: "cubicBezier", $value: [0, 0, 1] },
        e: { $type: "cubicBezier", $value: [0, 0, "1", 1] },
        f: { $type: "cubicBezier", $value: { x1: 0 } },
        g: { $type: "cubicBezier", $value: [2, 0, 1, 1] }, // x over 1: read, then refused by the validator
        h: { $type: "duration", $value: "5s" }, // over the 2000ms limit
        ok: { $type: "color", $value: "#111111" },
      }),
    );
    assert.deepEqual(skippedOf(result).map((s) => s.name), ["a", "b", "c", "d", "e", "f", "g", "h"]);
  });
  it("works out the type of motion values in CSS from the value alone", () => {
    const { set } = imported(importCss(":root { --speed: 200ms; --ease-out: cubic-bezier(0, 0, 0.2, 1); --gap: 0; }"));
    assert.deepEqual(set.tokens.map((t) => [t.name, t.type]), [
      ["speed", "duration"],
      ["ease-out", "cubicBezier"],
      ["gap", "dimension"], // a bare 0 is never a duration
    ]);
  });
  it("reports types it does not support instead of guessing, including inherited ones and junk", () => {
    const result = importTokensJson(
      JSON.stringify({
        t: { $type: "typography", $value: { fontFamily: "x" } },
        custom: { $type: "somethingElse", $value: "x" },
        junk: { $type: 5, $value: "x" },
        grp: { $type: "gradient", inner: { $value: [] } },
        ok: { $type: "color", $value: "#111111" },
      }),
    );
    assert.deepEqual(skippedOf(result).map((s) => [s.reason, s.name]), [
      ["unsupported-type", "t"],
      ["unsupported-type", "custom"],
      ["unsupported-type", "junk"],
      ["unsupported-type", "grp-inner"],
    ]);
  });
  it("never shows an unusable name in a skip entry", () => {
    const result = importTokensJson('{"!!!": {"$type":"typography","$value":"1s"}, "ok": {"$type":"color","$value":"#111111"}}');
    assert.deepEqual(skippedOf(result), [{ reason: "unsupported-type" }]);
  });
  it("drops an invalid description without a skip entry, and keeps a valid one", () => {
    const result = importTokensJson('{"a": {"$type":"color","$value":"#111111","$description":"has/slash"}, "b": {"$type":"color","$value":"#222222","$description":"fine one"}}');
    const { set, skipped } = imported(result);
    assert.equal(token(set, "a").description, undefined);
    assert.equal(token(set, "b").description, "fine one");
    assert.deepEqual(skipped, []);
  });
});

describe("importTokensJson: modes", () => {
  it("reads $extensions.mode as per-mode values, naming the base light when the other is dark", () => {
    const set = jsonSet({
      bg: { $type: "color", $value: "#ffffff", $extensions: { mode: { dark: "#000000" } } },
      fg: { $type: "color", $value: "#111111" },
    });
    assert.deepEqual(set.modes, ["light", "dark"]);
    assert.deepEqual(token(set, "bg").values, { light: "#ffffff", dark: "#000000" });
    assert.deepEqual(token(set, "fg").values, { light: "#111111" });
  });
  it("converts per-mode values like any other (aliases, objects) and reports the bad ones with name and mode", () => {
    const result = importTokensJson(
      JSON.stringify({
        a: { $type: "color", $value: "#111111", $extensions: { mode: { dark: { colorSpace: "srgb", components: [1, 1, 1] }, "Bad Mode": "#222222", night: { nope: 1 } } } },
        b: { $type: "color", $value: "{a}", $extensions: { mode: { dark: "{a}" } } },
      }),
    );
    const { set, skipped } = imported(result);
    assert.deepEqual(set.modes, ["light", "dark"]); // "night" has no readable value, so it never becomes a mode
    assert.equal(token(set, "a").values.dark, "rgb(255, 255, 255)");
    assert.deepEqual(skipped, [{ reason: "bad-name" }, { reason: "unsupported-value", name: "a", mode: "night" }]);
  });
  it("ignores a mode extension that is not an object", () => {
    const set = jsonSet({ a: { $type: "color", $value: "#111111", $extensions: { mode: "dark" } }, b: { $type: "color", $value: "#222222", $extensions: 5 } });
    assert.deepEqual(set.modes, ["base"]);
  });
  it("restores the set name and the exact mode names and order from our own extension", () => {
    const set = jsonSet({
      $extensions: { [EXTENSION_KEY]: { name: "NotLinkedIn", modes: ["worker", "corporate", "spare"] } },
      bg: { $type: "color", $value: "#f0ece4", $extensions: { mode: { corporate: "#eef0f3", worker: "#f0ece5" } } },
    });
    assert.equal(set.name, "NotLinkedIn");
    assert.deepEqual(set.modes, ["worker", "corporate", "spare"]); // "spare" has no values but is kept
    assert.deepEqual(token(set, "bg").values, { worker: "#f0ece5", corporate: "#eef0f3" }); // an explicit base-mode value wins
  });
  it("prefers the caller's name over the file's, and ignores a malformed extension", () => {
    const text = (extension: unknown) => JSON.stringify({ $extensions: { [EXTENSION_KEY]: extension }, a: { $type: "color", $value: "#111111", $extensions: { mode: { dark: "#000000" } } } });
    assert.equal(imported(importTokensJson(text({ name: "File name", modes: ["x", "y"] }), { name: "Mine" })).set.name, "Mine");
    for (const bad of [5, null, { modes: [] }, { modes: "x" }, { modes: ["A"] }, { modes: ["a", "a"] }, { name: "bad/name" }]) {
      const result = imported(importTokensJson(text(bad)));
      assert.deepEqual(result.set.modes, ["light", "dark"], JSON.stringify(bad)); // fell back to the heuristic
      assert.equal(result.set.name, DEFAULT_SET_NAME, JSON.stringify(bad));
    }
    assert.equal(imported(importTokensJson(JSON.stringify({ $extensions: "x", a: { $type: "color", $value: "#111" } }))).set.name, DEFAULT_SET_NAME);
  });
  it("a token marked baseUnset by our exporter has no base value, though the format made it write a $value", () => {
    const text = (marker: unknown) =>
      JSON.stringify({
        $extensions: { [EXTENSION_KEY]: { modes: ["a", "b"] } },
        x: { $type: "color", $value: "#222222", $extensions: { mode: { b: "#222222" }, [EXTENSION_KEY]: marker } },
      });
    assert.deepEqual(token(imported(importTokensJson(text({ baseUnset: true }))).set, "x").values, { b: "#222222" });
    // Anything but the boolean true is ignored: the $value is then the base value, as in any other file.
    for (const marker of [{ baseUnset: false }, { baseUnset: "true" }, { baseUnset: 1 }, {}, "yes", null]) {
      assert.deepEqual(token(imported(importTokensJson(text(marker))).set, "x").values, { a: "#222222", b: "#222222" }, JSON.stringify(marker));
    }
  });
  it("cuts declared modes beyond 4", () => {
    const set = jsonSet({
      $extensions: { [EXTENSION_KEY]: { modes: ["a", "b", "c", "d", "e"] } },
      x: { $type: "color", $value: "#111111", $extensions: { mode: { e: "#222222" } } },
    });
    assert.deepEqual(set.modes, ["a", "b", "c", "d"]);
    assert.deepEqual(token(set, "x").values, { a: "#111111" });
  });
});

describe("importTokensJson: errors", () => {
  it("refuses empty, oversized and unreadable input", () => {
    assert.equal(failed(importTokensJson("  ")), "empty");
    assert.equal(failed(importTokensJson("{" + " ".repeat(MAX_INPUT_BYTES))), "too-large");
    assert.equal(failed(importTokensJson("{ not json")), "not-json");
  });
  it("says nothing-found for JSON that is not an object or has no tokens", () => {
    for (const text of ["[]", "5", "null", '"x"', "{}", '{"a": {"b": 1}}', '{"a": {"$type":"typography","$value":"1s"}}']) {
      assert.equal(failed(importTokensJson(text)), "nothing-found", text);
    }
  });
  it("allows 8 levels of groups and refuses 9", () => {
    const nest = (n: number) => {
      let node: Record<string, unknown> = { $type: "color", $value: "#111111" };
      for (let i = 0; i < n; i++) node = { g: node };
      return JSON.stringify(node);
    };
    assert.equal(imported(importTokensJson(nest(8))).set.tokens.length, 1);
    assert.equal(failed(importTokensJson(nest(9))), "too-deep");
  });
});

describe("importTokens (either format)", () => {
  it("sends text that starts with { to the JSON reader, even after whitespace, and anything else to the CSS reader", () => {
    assert.deepEqual(names(imported(importTokens('  \n {"a": {"$type":"color","$value":"#111111"}}')).set), ["a"]);
    assert.deepEqual(names(imported(importTokens(":root { --b: #111111 }")).set), ["b"]);
    assert.equal(failed(importTokens("{ nope")), "not-json");
    assert.equal(failed(importTokens("")), "empty");
  });
});

describe("messages", () => {
  it("has a sentence for every skip reason and error code, and no others", () => {
    assert.deepEqual(Object.keys(SKIP_REASONS).sort(), [
      "alias-problem", "bad-name", "mixed-types", "too-many-modes", "too-many-tokens", "unknown-type", "unsupported-block", "unsupported-type", "unsupported-value",
    ]);
    assert.deepEqual(Object.keys(IMPORT_ERRORS).sort(), ["empty", "not-json", "nothing-found", "too-deep", "too-large"]);
    for (const code of Object.keys(SKIP_REASONS)) assert.ok((skipReasonMessage(code) ?? "").length > 20, code);
    for (const code of Object.keys(IMPORT_ERRORS)) assert.ok((importErrorMessage(code) ?? "").length > 20, code);
  });
  it("states limits from the same constants", () => {
    assert.match(skipReasonMessage("too-many-tokens")!, /300/);
    assert.match(skipReasonMessage("too-many-modes")!, /\b4\b/);
    assert.match(importErrorMessage("too-large")!, /100 KB/);
    assert.match(importErrorMessage("too-deep")!, /8 levels/);
  });
  it("finds nothing for a code that is not ours", () => {
    for (const code of ["", "nope", "constructor", "__proto__", "toString"]) {
      assert.equal(skipReasonMessage(code), undefined, code);
      assert.equal(importErrorMessage(code), undefined, code);
    }
  });
});

describe("importing the real src/app/globals.css", () => {
  const css = readFileSync(fileURLToPath(new URL("../app/globals.css", import.meta.url)), "utf8");
  const result = imported(importCss(css, { name: "NotLinkedIn" }));
  const FONTS = ["font-display", "font-heading", "font-sans", "font-mono", "font-marker"];

  it("finds the two looks: the @theme block as the base and the corporate overrides", () => {
    assert.deepEqual(result.set.modes, ["base", "corporate"]);
    assert.equal(result.set.name, "NotLinkedIn");
  });
  it("imports every sample token except the five font stacks (they point at next/font's var()), with the sample's types and values", () => {
    const sample = new Map(NOTLINKEDIN_SAMPLE.tokens.map((t) => [t.name, t]));
    assert.deepEqual(
      names(result.set).sort(),
      NOTLINKEDIN_SAMPLE.tokens.map((t) => t.name).filter((n) => !FONTS.includes(n)).sort(),
    );
    for (const t of result.set.tokens) {
      const expected = sample.get(t.name)!;
      assert.equal(t.type, expected.type, `${t.name} type`);
      assert.deepEqual(t.values.base, expected.values.worker, `${t.name} base value`);
      assert.deepEqual(t.values.corporate, expected.values.corporate, `${t.name} corporate value`);
    }
  });
  it("reports the five font stacks as unsupported values and the component rules as unsupported blocks, nothing else", () => {
    const values = result.skipped.filter((s) => s.reason === "unsupported-value");
    assert.deepEqual(values.map((s) => s.name).sort(), [...FONTS].sort());
    const other = new Set<SkipReason>(result.skipped.map((s) => s.reason));
    assert.deepEqual([...other].sort(), ["unsupported-block", "unsupported-value"]);
    // The component rules that define their own variables (.on-inverse, .on-light, .alert ...) are reported, not mistaken for modes.
    assert.ok(result.skipped.filter((s) => s.reason === "unsupported-block").length >= 1);
    assert.equal(result.moreSkipped, 0);
  });
});
