// Tests for src/lib/design-tokens-sample.ts: the sample must be a valid token set, say what we expect, and (the drift
// test) match `src/app/globals.css`, which is the source of truth for NotLinkedIn's two looks.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseTokenSet, resolveValue, type Token } from "./design-tokens.ts";
import { NOTLINKEDIN_SAMPLE } from "./design-tokens-sample.ts";

describe("NOTLINKEDIN_SAMPLE", () => {
  it("passes the same gate as any imported set, and the gate changes nothing", () => {
    const result = parseTokenSet(NOTLINKEDIN_SAMPLE);
    assert.equal(result.ok, true);
    if (result.ok) assert.deepEqual(result.set, NOTLINKEDIN_SAMPLE);
  });

  it("has the two looks as modes, worker first (the base, like the @theme block), and the expected token groups", () => {
    assert.deepEqual(NOTLINKEDIN_SAMPLE.modes, ["worker", "corporate"]);
    const count = (prefix: string) => NOTLINKEDIN_SAMPLE.tokens.filter((t) => t.name.startsWith(prefix)).length;
    assert.equal(NOTLINKEDIN_SAMPLE.tokens.length, 61);
    // 20 semantic + 3 field/editor colours (field, field-bar, tool-edge) + muted + 6 worker palette + 6 corporate palette
    assert.equal(count("color-"), 36);
    assert.equal(count("radius-"), 8);
    assert.equal(count("font-"), 5);
    assert.equal(count("text-"), 4);
    // 4 glass (3 colours + blur), 3 shadows (glass, lift, card), wide
    assert.equal(count("glass") + count("shadow-") + count("wide"), 8);
  });

  it("reads the way the stylesheet cascades: the corporate look overrides, otherwise inherits the worker value", () => {
    const at = (name: string, mode: string) => resolveValue(NOTLINKEDIN_SAMPLE, name, mode);
    assert.equal(at("color-page", "worker"), "#f0ece4");
    assert.equal(at("color-page", "corporate"), "#eef0f3");
    assert.equal(at("color-paper", "corporate"), "#f0ece4"); // not overridden, so inherited
    assert.equal(at("color-ink", "corporate"), "#15171a"); // overridden
    assert.equal(at("radius-md", "worker"), "0");
    assert.equal(at("radius-md", "corporate"), "12px");
    // The card shadow: its own value on the worker look, an alias of the glass card's shadow on the corporate one.
    assert.equal(at("shadow-card", "worker"), "0 6px 14px rgba(17, 17, 17, 0.14)");
    assert.equal(at("shadow-card", "corporate"), "inset 0 0 0 1px rgba(255, 255, 255, 0.85), 0 20px 50px rgba(40, 52, 70, 0.1)");
    assert.equal(at("text-xs", "corporate"), "0.875rem"); // the type scale is the same on both looks
  });

  it("muted is an alias of fg-soft and follows it on each look", () => {
    assert.equal(resolveValue(NOTLINKEDIN_SAMPLE, "color-muted", "worker"), "#5e594f");
    assert.equal(resolveValue(NOTLINKEDIN_SAMPLE, "color-muted", "corporate"), "#4a5360");
  });

  it("the corporate-only tokens are unset on the worker look", () => {
    for (const name of ["glass", "glass-strong", "glass-max", "shadow-glass", "shadow-lift", "glass-blur", "wide"]) {
      assert.equal(resolveValue(NOTLINKEDIN_SAMPLE, name, "worker"), undefined, name);
      assert.notEqual(resolveValue(NOTLINKEDIN_SAMPLE, name, "corporate"), undefined, name);
    }
  });
});

// ---------- Drift: the sample against globals.css ----------

const stylesheet = readFileSync(fileURLToPath(new URL("../app/globals.css", import.meta.url)), "utf8")
  // Comments first: they hold `;` and `:` and example values that would confuse the declaration reader.
  .replace(/\/\*[\s\S]*?\*\//g, "");

// The text between the first `{` after `marker` and the next `}` (neither block has nested braces).
function blockAfter(marker: string): string {
  const start = stylesheet.indexOf(marker);
  assert.ok(start >= 0, `${marker} not found in globals.css`);
  const open = stylesheet.indexOf("{", start);
  return stylesheet.slice(open + 1, stylesheet.indexOf("}", open));
}

// `--name: value;` declarations as name -> value (leading `--` dropped, whitespace collapsed).
function declarations(body: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of body.matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    assert.ok(!found.has(match[1]), `--${match[1]} is declared twice in one block`);
    found.set(match[1], match[2].trim().replace(/\s+/g, " "));
  }
  return found;
}

const kebab = (family: string) => family.replace(/^["']|["']$/g, "").toLowerCase().replace(/\s+/g, "-");

// Compares one CSS value to the sample's value for the same token. Two spellings differ on purpose (see the header
// of design-tokens-sample.ts): a whole-value var() is an alias, and a font stack that starts with next/font's
// `var(--font-<family>)` names that family instead.
function sameValue(token: Token, css: string, sample: string): boolean {
  const alias = /^var\(--([a-z0-9-]+)\)$/.exec(css);
  if (alias) return sample === `{${alias[1]}}`;
  if (token.type === "fontFamily") {
    const font = /^var\(--font-([a-z0-9-]+)\), (.*)$/.exec(css);
    if (!font) return false;
    const comma = sample.indexOf(", ");
    return kebab(sample.slice(0, comma)) === font[1] && sample.slice(comma + 2) === font[2];
  }
  return css === sample;
}

describe("sample matches globals.css (drift test)", () => {
  const byName = new Map(NOTLINKEDIN_SAMPLE.tokens.map((t) => [t.name, t]));

  for (const [mode, marker] of [
    ["worker", "@theme {"],
    ["corporate", '[data-side="corporate"] {'],
  ] as const) {
    const css = declarations(blockAfter(marker));

    it(`${mode}: every declaration is a sample token with the same value`, () => {
      assert.ok(css.size > 5, "the reader found almost nothing: has the stylesheet's layout changed?");
      for (const [name, value] of css) {
        const token = byName.get(name);
        assert.ok(token, `--${name} is in globals.css but not in the sample`);
        assert.ok(Object.hasOwn(token.values, mode), `--${name} has no ${mode} value in the sample`);
        assert.ok(sameValue(token, value, token.values[mode]), `--${name}: css "${value}" vs sample "${token.values[mode]}"`);
      }
    });

    it(`${mode}: every sample value is declared in globals.css`, () => {
      for (const token of NOTLINKEDIN_SAMPLE.tokens) {
        if (Object.hasOwn(token.values, mode)) assert.ok(css.has(token.name), `${token.name} (${mode}) is not in globals.css`);
      }
    });
  }

  it("the sample's token types follow the names (colours are colours, radii are dimensions, ...)", () => {
    for (const token of NOTLINKEDIN_SAMPLE.tokens) {
      if (token.name.startsWith("color-") || (token.name.startsWith("glass") && token.name !== "glass-blur")) {
        assert.equal(token.type, "color", token.name);
      }
      if (token.name.startsWith("radius-")) assert.equal(token.type, "dimension", token.name);
      if (token.name.startsWith("font-")) assert.equal(token.type, "fontFamily", token.name);
    }
  });
});
