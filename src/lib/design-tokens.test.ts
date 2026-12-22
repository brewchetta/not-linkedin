// Tests for src/lib/design-tokens.ts: the token model, the per-type value validators, the single gate
// (`parseTokenSet`) and reading values with inheritance and aliases.
//
// Policy numbers (limits) are written as literals so changing one is a visible, deliberate edit. Every "both sides of
// a limit" test checks the largest allowed value AND the first refused one.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_BEZIER_Y,
  MAX_DESCRIPTION_LENGTH,
  MAX_DURATION_MS,
  MAX_INPUT_BYTES,
  MIN_BEZIER_Y,
  MAX_MODES,
  MAX_NAME_LENGTH,
  MAX_SET_NAME_LENGTH,
  MAX_TOKENS,
  MAX_VALUE_LENGTH,
  TOKEN_ERRORS,
  TOKEN_SET_VERSION,
  TOKEN_TYPES,
  aliasTarget,
  bezierPoints,
  durationMs,
  isValidName,
  isValidValue,
  parseTokenSet,
  resolveMode,
  resolveValue,
  tokenErrorMessage,
  type TokenSet,
  type TokenType,
} from "./design-tokens.ts";

// A small valid set to start from; each test changes one thing.
function validSet(): Record<string, unknown> {
  return {
    version: 1,
    name: "Test system",
    modes: ["light", "dark"],
    tokens: [
      { name: "color-fg", type: "color", values: { light: "#111111", dark: "#eeeeee" } },
      { name: "radius-md", type: "dimension", values: { light: "8px" } },
    ],
  };
}
const withTokens = (...tokens: unknown[]) => ({ ...validSet(), tokens });
const color = (name: string, values: Record<string, string>) => ({ name, type: "color", values });

function assertFails(input: unknown, error: string, token?: string, mode?: string) {
  const result = parseTokenSet(input);
  assert.equal(result.ok, false, `expected ${error}`);
  if (result.ok) return;
  assert.equal(result.error, error);
  assert.equal(result.token, token, "token");
  assert.equal(result.mode, mode, "mode");
}

describe("policy numbers", () => {
  it("are pinned as literals", () => {
    assert.equal(TOKEN_SET_VERSION, 1);
    assert.equal(MAX_TOKENS, 300);
    assert.equal(MAX_MODES, 4);
    assert.equal(MAX_NAME_LENGTH, 64);
    assert.equal(MAX_SET_NAME_LENGTH, 60);
    assert.equal(MAX_DESCRIPTION_LENGTH, 200);
    assert.equal(MAX_VALUE_LENGTH, 200);
    assert.equal(MAX_INPUT_BYTES, 100_000);
    assert.equal(MAX_DURATION_MS, 2000);
    assert.equal(MIN_BEZIER_Y, -2);
    assert.equal(MAX_BEZIER_Y, 3);
    assert.deepEqual([...TOKEN_TYPES], ["color", "dimension", "fontFamily", "fontWeight", "number", "shadow", "duration", "cubicBezier"]);
  });
});

describe("isValidName", () => {
  it("accepts kebab-case names, digits after the first letter, and Tailwind's double dash", () => {
    for (const ok of ["a", "color-fg", "radius-2xl", "text-xs--line-height", "font-sans", "x1-y2"]) {
      assert.equal(isValidName(ok), true, ok);
    }
  });
  it("refuses everything else", () => {
    for (const bad of [
      "",
      "Color-fg",
      "1abc",
      "-abc",
      "abc-",
      "a---b",
      "a_b",
      "a b",
      "--color-fg",
      "color.fg",
      "color-FG",
      "é",
    ]) {
      assert.equal(isValidName(bad), false, JSON.stringify(bad));
    }
    for (const notText of [null, undefined, 5, {}, ["a"]]) assert.equal(isValidName(notText), false);
  });
  it("allows 64 characters and refuses 65", () => {
    assert.equal(isValidName("a".repeat(64)), true);
    assert.equal(isValidName("a".repeat(65)), false);
  });
});

describe("aliasTarget", () => {
  it("returns the name inside {braces}", () => {
    assert.equal(aliasTarget("{color-fg}"), "color-fg");
    assert.equal(aliasTarget("{text-xs--line-height}"), "text-xs--line-height");
  });
  it("returns null for anything that is not exactly an alias with a legal name", () => {
    for (const not of ["color-fg", "{}", "{Color-fg}", "{a b}", "{a}b", "x{a}", " {a}", "{a} ", "{{a}}", "{a", "a}", "#fff", ""]) {
      assert.equal(aliasTarget(not), null, JSON.stringify(not));
    }
  });
});

// Table of [type, good values, bad values]. The bad ones are the refusals that matter most: wrong shape, the
// characters and words that must never get through, and each size limit's first refused value.
const CASES: [TokenType, string[], string[]][] = [
  [
    "color",
    [
      "#e2241f",
      "#fff",
      "#ffff",
      "#11223380",
      "rgba(226, 36, 31, 0.32)",
      "rgb(1 2 3 / 50%)",
      "hsl(210 50% 50%)",
      "red",
      "transparent",
      "currentcolor",
      "oklch(0.7 0.1 200)",
      "color-mix(in srgb, red 50%, blue)",
      "light-dark(#fff, #000)",
      "color((((x))))", // 4 levels of parentheses is the limit
    ],
    [
      "",
      " #fff",
      "#fff ",
      "#ggg",
      "#12",
      "12px",
      "red;",
      "red}",
      "{red",
      "red\\",
      "rgb(1, 2, 3",
      "rgb(1, 2, 3))",
      "color(((((x)))))", // 5 levels
      "color(a", // never closed
      "color((a)", // one level never closed
      "x".repeat(201),
      "{color-fg}", // an alias is not a literal
      "var(--x)",
      "oklch(from var(--x) l c h)",
      "red !important",
      "red\nblue",
    ],
  ],
  [
    "dimension",
    ["0", "0px", "-0", "16px", "0.875rem", "-4px", ".5em", "125%", "50vw", "10vh", "2ch", "10000px", "-10000px"],
    ["", "16", "-3", "10001px", "-10001px", "1.px", "1e3px", "px", "1 px", "12pt", "+4px", "calc(1px + 2px)", "{x}", "4px;"],
  ],
  [
    "number",
    ["0", "1.45", "-2", ".5", "1000000", "-1000000"],
    ["", "1000001", "1.", "1e3", "abc", "1px", "+1", "1 2", "{x}"],
  ],
  [
    "fontWeight",
    ["1", "400", "700", "1000", "normal", "bold", "bolder", "lighter"],
    ["", "0", "1001", "12345", "-1", "4.5", "semibold", "Bold", "bold ", "400;", "{x}"],
  ],
  [
    "fontFamily",
    [
      '"Courier Prime", "Courier New", monospace',
      "Archivo, Arial, system-ui, sans-serif",
      "Arial Black",
      "'Noto Sans'",
      "sans-serif",
      `"${"a".repeat(50)}"`,
      Array.from({ length: 12 }, (_, i) => `f${i}`).join(", "), // 12 families is the limit
    ],
    [
      "",
      "Arial,",
      ",Arial",
      "Arial,,Courier",
      '"Unclosed',
      "Arial; evil",
      "url(x)",
      "var(--font-x), sans-serif",
      '"a(b)"',
      `"${"a".repeat(51)}"`,
      "1Arial",
      "Arial!",
      Array.from({ length: 13 }, (_, i) => `f${i}`).join(", "),
      "{x}",
    ],
  ],
  [
    "shadow",
    [
      "none",
      "0 1px 2px #000",
      "0 16px 40px rgba(40, 52, 70, 0.14)",
      "inset 0 0 0 1px rgba(255, 255, 255, 0.85), 0 20px 50px rgba(40, 52, 70, 0.1)",
      "red 1px 1px",
      "0 0 black",
      "0 0",
      "1px 2px 3px 4px red",
      "-1px -2px 0.5rem 1em red",
      "0 1000px",
      Array.from({ length: 6 }, () => "0 0 red").join(", "), // 6 layers is the limit
    ],
    [
      "",
      "0", // one length is not a shadow
      "0 1px 2px 3px 4px red", // five lengths
      "0 0 red blue", // two colours
      "inset inset 0 0", // two insets
      "0 0 5", // a bare non-zero number
      "0 1001px",
      "0 0 1% red", // % is not a shadow length
      "0 0 foo(1)",
      "0 0 red;",
      "none, 0 0 red", // `none` cannot be one layer of several
      ",",
      "0 0 red,",
      Array.from({ length: 7 }, () => "0 0 red").join(", "),
      "0 0 url(x)",
      "{x}",
    ],
  ],
  [
    "duration",
    ["0ms", "0s", "200ms", "0.2s", ".5s", "150.5ms", "2000ms", "2s", "1.999s"],
    // A bare number is not a CSS time (not even 0); no negatives; 2001ms is one over the limit; no other units.
    ["", "0", "200", "-1ms", "2001ms", "2.001s", "3s", "1.ms", "1e3ms", "200 ms", "200MS", "200msx", "1min", "calc(1s)", "200ms;", "{x}"],
  ],
  [
    "cubicBezier",
    [
      "cubic-bezier(0, 0, 1, 1)",
      "cubic-bezier(0.2, 0, 0, 1)",
      "cubic-bezier(0.34,1.56,0.64,1)",
      "cubic-bezier(0.36, -0.55, 0.64, 1.55)",
      "cubic-bezier(1, -2, 0, 3)", // every edge of the limits at once
      "cubic-bezier( .5 , .5 , .5 , .5 )",
    ],
    [
      "",
      "ease",
      "linear",
      "cubic-bezier(1.01, 0, 0, 1)", // x over 1: CSS rejects it
      "cubic-bezier(-0.01, 0, 0, 1)", // x under 0
      "cubic-bezier(0, 0, 1.5, 1)",
      "cubic-bezier(0, -2.01, 1, 1)", // y one step past each limit
      "cubic-bezier(0, 0, 1, 3.01)",
      "cubic-bezier(0, 0, 1)", // three numbers
      "cubic-bezier(0, 0, 1, 1, 1)",
      "cubic-bezier(0 0 1 1)",
      "Cubic-Bezier(0, 0, 1, 1)",
      "cubic-bezier(0, 0, 1, 1) ",
      "steps(4)",
      "cubic-bezier(var(--x), 0, 1, 1)",
      "{x}",
    ],
  ],
];

describe("durationMs", () => {
  it("reads milliseconds and seconds, exactly", () => {
    assert.equal(durationMs("200ms"), 200);
    assert.equal(durationMs("0.1s"), 100); // not 100.00000000000001
    assert.equal(durationMs(".25s"), 250);
    assert.equal(durationMs("0ms"), 0);
    assert.equal(durationMs("150.5ms"), 150.5);
  });
  it("allows 2000ms and refuses 2001ms, in either unit", () => {
    assert.equal(durationMs("2000ms"), 2000);
    assert.equal(durationMs("2s"), 2000);
    assert.equal(durationMs("2001ms"), null);
    assert.equal(durationMs("2.001s"), null);
  });
  it("refuses anything that is not a CSS time", () => {
    for (const bad of ["", "200", "-5ms", "5 ms", "5sec"]) assert.equal(durationMs(bad), null, bad);
  });
});

describe("bezierPoints", () => {
  it("reads the four numbers", () => {
    assert.deepEqual(bezierPoints("cubic-bezier(0.2, 0, 0, 1)"), [0.2, 0, 0, 1]);
    assert.deepEqual(bezierPoints("cubic-bezier(.36,-.55,.64,1.55)"), [0.36, -0.55, 0.64, 1.55]);
  });
  it("keeps x within 0 to 1 and y within -2 to 3, on both sides of each limit", () => {
    assert.deepEqual(bezierPoints("cubic-bezier(0, -2, 1, 3)"), [0, -2, 1, 3]);
    assert.equal(bezierPoints("cubic-bezier(1.01, 0, 1, 1)"), null);
    assert.equal(bezierPoints("cubic-bezier(0, 0, -0.01, 1)"), null);
    assert.equal(bezierPoints("cubic-bezier(0, -2.01, 1, 1)"), null);
    assert.equal(bezierPoints("cubic-bezier(0, 0, 1, 3.01)"), null);
  });
  it("refuses other shapes", () => {
    for (const bad of ["ease", "cubic-bezier(0,0,1)", "cubic-bezier(a, 0, 1, 1)"]) assert.equal(bezierPoints(bad), null, bad);
  });
});

describe("isValidValue", () => {
  for (const [type, good, bad] of CASES) {
    it(`${type}: accepts valid values`, () => {
      for (const value of good) assert.equal(isValidValue(type, value), true, JSON.stringify(value));
    });
    it(`${type}: refuses invalid values`, () => {
      for (const value of bad) assert.equal(isValidValue(type, value), false, JSON.stringify(value));
    });
  }
  it("refuses a non-string for every type", () => {
    for (const type of TOKEN_TYPES) {
      for (const value of [null, undefined, 5, true, {}, []]) assert.equal(isValidValue(type, value), false, type);
    }
  });
  it("accepts a value of exactly 200 characters and refuses 201", () => {
    const colorOfLength = (n: number) => `color(${"a".repeat(n - "color()".length)})`;
    assert.equal(colorOfLength(200).length, 200);
    assert.equal(isValidValue("color", colorOfLength(200)), true);
    assert.equal(colorOfLength(201).length, 201);
    assert.equal(isValidValue("color", colorOfLength(201)), false);
  });
  it("refuses every character outside the allow-list, wherever the type would otherwise let a value through", () => {
    // `color(...)` is the most permissive shape (any text inside), so it is where a stray character would slip in.
    for (const ch of [";", "{", "}", "\\", "<", ">", "@", "!", ":", "*", "\n", "\t", "\r", "$", "&", "=", "?", "[", "]", "|", "^", "~", "`", "\u00e9", "\u202e", "\u0000"]) {
      assert.equal(isValidValue("color", `color(a${ch}b)`), false, JSON.stringify(ch));
    }
    assert.equal(isValidValue("color", "color(a b)"), true); // while a plain space is fine
  });
  it("refuses each forbidden word wherever the type would otherwise allow it", () => {
    for (const word of ["url(x)", "image(x)", "image-set(x)", "src(x)", "expression(x)", "var(--x)", "env(x)", "attr(x)", "javascript", "/*x*/", "a//b", "URL(x)", "Var(--x)"]) {
      assert.equal(isValidValue("color", `color(${word})`), false, word);
    }
  });
});

describe("parseTokenSet: a valid set", () => {
  it("is returned as a clean copy equal to the input", () => {
    const input = validSet();
    const result = parseTokenSet(input);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.set, input);
    assert.notEqual(result.set.tokens[0].values, (input.tokens as { values: unknown }[])[0].values); // a copy
  });
  it("drops extra properties everywhere, so they can never reach an export", () => {
    const input = {
      ...validSet(),
      evil: "x",
      tokens: [{ name: "color-fg", type: "color", extra: 1, values: { light: "#111111" } }],
    };
    const result = parseTokenSet(input);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(Object.keys(result.set).sort(), ["modes", "name", "tokens", "version"]);
    assert.deepEqual(Object.keys(result.set.tokens[0]).sort(), ["name", "type", "values"]);
  });
  it("puts a token's values in the set's mode order, whatever order the input used", () => {
    const input = withTokens(color("color-fg", { dark: "#eeeeee", light: "#111111" }));
    const result = parseTokenSet(input);
    assert.equal(result.ok, true);
    if (result.ok) assert.deepEqual(Object.keys(result.set.tokens[0].values), ["light", "dark"]);
  });
  it("keeps a valid description", () => {
    const result = parseTokenSet(withTokens({ ...color("color-fg", { light: "#111111" }), description: "Main text, all pages" }));
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.set.tokens[0].description, "Main text, all pages");
  });
  it("accepts an empty token list and a single mode", () => {
    assert.equal(parseTokenSet({ ...validSet(), tokens: [] }).ok, true);
    assert.equal(parseTokenSet({ ...validSet(), modes: ["only"], tokens: [color("a", { only: "#fff" })] }).ok, true);
  });
  it("does not change the input object", () => {
    const input = validSet();
    const before = JSON.stringify(input);
    parseTokenSet(input);
    assert.equal(JSON.stringify(input), before);
  });
});

describe("parseTokenSet: set-level errors", () => {
  it("refuses a value that is not an object, or a token list that is not a list", () => {
    for (const bad of [null, undefined, "x", 5, true, [], [validSet()]]) assertFails(bad, "not-a-token-set");
    assertFails({ ...validSet(), tokens: "nope" }, "not-a-token-set");
    assertFails({ ...validSet(), tokens: { a: 1 } }, "not-a-token-set");
  });
  it("checks the version exactly", () => {
    for (const version of [undefined, 0, 2, "1", null, 1.5]) assertFails({ ...validSet(), version }, "bad-version");
  });
  it("checks the set name: 1 to 60 characters from a small alphabet, no padding", () => {
    for (const name of [undefined, 5, "", " x", "x ", "a/b", "a*b", "a\nb", "a:b", 'a"b', "a;b", "<b>"]) {
      assertFails({ ...validSet(), name }, "bad-set-name");
    }
    assert.equal(parseTokenSet({ ...validSet(), name: "a".repeat(60) }).ok, true);
    assertFails({ ...validSet(), name: "a".repeat(61) }, "bad-set-name");
    assert.equal(parseTokenSet({ ...validSet(), name: "Brand v2.0 (draft), team's_ok & co-op" }).ok, true);
    assert.equal(parseTokenSet({ ...validSet(), name: "Système ünï" }).ok, true);
  });
  it("checks the modes: a non-empty list of unique legal names", () => {
    for (const modes of [undefined, "light", {}, [], ["Light"], ["a", "a"], [1], ["a b"], [null]]) {
      assertFails({ ...validSet(), tokens: [], modes }, "bad-modes");
    }
  });
  it("allows 4 modes and refuses 5 (a different error, so the message can name the limit)", () => {
    assert.equal(parseTokenSet({ ...validSet(), tokens: [], modes: ["a", "b", "c", "d"] }).ok, true);
    assertFails({ ...validSet(), tokens: [], modes: ["a", "b", "c", "d", "e"] }, "too-many-modes");
  });
  it("allows 300 tokens and refuses 301", () => {
    const make = (n: number) => Array.from({ length: n }, (_, i) => color(`c${i}`, { light: "#111111" }));
    assert.equal(parseTokenSet(withTokens(...make(300))).ok, true);
    assertFails(withTokens(...make(301)), "too-many-tokens");
  });
});

describe("parseTokenSet: token-level errors", () => {
  it("refuses a token that is not an object, or whose values are not an object", () => {
    for (const bad of [null, "x", 5, [], undefined]) assertFails(withTokens(bad), "bad-token");
    assertFails(withTokens({ name: "a", type: "color", values: "x" }), "bad-token", "a");
    assertFails(withTokens({ name: "a", type: "color", values: [] }), "bad-token", "a");
    assertFails(withTokens({ name: "a", type: "color" }), "bad-token", "a");
  });
  it("refuses a bad token name, without echoing it", () => {
    for (const name of [undefined, "", "Color", "a b", "-a", 5]) {
      assertFails(withTokens({ ...color("x", { light: "#fff" }), name }), "bad-token-name");
    }
  });
  it("refuses two tokens with the same name", () => {
    assertFails(withTokens(color("a", { light: "#fff" }), color("a", { light: "#000" })), "duplicate-token", "a");
  });
  it("refuses an unknown or non-text type", () => {
    for (const type of ["colour", "Color", "constructor", "toString", "", 5, null, undefined]) {
      assertFails(withTokens({ name: "a", type, values: { light: "#fff" } }), "bad-type", "a");
    }
  });
  it("checks the description: 1 to 200 characters from the label alphabet", () => {
    const withDescription = (description: unknown) => withTokens({ ...color("a", { light: "#fff" }), description });
    for (const description of ["", " x", "has/slash", "has*star", "a:b", 5, null]) {
      assertFails(withDescription(description), "bad-description", "a");
    }
    assert.equal(parseTokenSet(withDescription("a".repeat(200))).ok, true);
    assertFails(withDescription("a".repeat(201)), "bad-description", "a");
  });
  it("refuses a token with no values", () => {
    assertFails(withTokens({ name: "a", type: "color", values: {} }), "no-values", "a");
  });
  it("refuses a value for a mode the set does not have, naming the mode only when it is a legal name", () => {
    assertFails(withTokens(color("a", { night: "#fff" })), "unknown-mode", "a", "night");
    assertFails(withTokens(color("a", { "Not Legal!": "#fff" })), "unknown-mode", "a", undefined);
    // JSON.parse makes "__proto__" a real own key; it must be refused like any other unknown mode.
    const parsed = JSON.parse('{"version":1,"name":"x","modes":["light"],"tokens":[{"name":"a","type":"color","values":{"__proto__":"#fff"}}]}');
    assertFails(parsed, "unknown-mode", "a", undefined);
  });
  it("refuses a value that is not valid for the token's type, naming the mode", () => {
    assertFails(withTokens(color("a", { light: "#111111", dark: "12px" })), "bad-value", "a", "dark");
    assertFails(withTokens({ name: "a", type: "dimension", values: { light: "red" } }), "bad-value", "a", "light");
    assertFails(withTokens(color("a", { light: 5 as unknown as string })), "bad-value", "a", "light");
    assertFails(withTokens(color("a", { light: "{Bad Name}" })), "bad-value", "a", "light");
    assertFails(withTokens(color("a", { light: "url(https://evil.example/x.png)" })), "bad-value", "a", "light");
  });
  it("allows a token to exist in only some modes", () => {
    assert.equal(parseTokenSet(withTokens(color("a", { dark: "#000" }))).ok, true);
  });
});

describe("parseTokenSet: aliases", () => {
  it("accepts an alias to an existing token of the same type, and chains of aliases", () => {
    const set = withTokens(
      color("a", { light: "{b}" }),
      color("b", { light: "{c}" }),
      color("c", { light: "#123456" }),
    );
    assert.equal(parseTokenSet(set).ok, true);
  });
  it("refuses an alias to a token that does not exist", () => {
    assertFails(withTokens(color("a", { light: "{nope}" })), "alias-missing", "a", "light");
  });
  it("refuses an alias to a token of another type", () => {
    assertFails(withTokens(color("a", { light: "{r}" }), { name: "r", type: "dimension", values: { light: "4px" } }), "alias-type", "a", "light");
  });
  it("refuses an alias to itself and aliases in a circle", () => {
    assertFails(withTokens(color("a", { light: "{a}" })), "alias-cycle", "a", "light");
    assertFails(withTokens(color("a", { light: "{b}" }), color("b", { light: "{a}" })), "alias-cycle", "a", "light");
  });
  it("finds a cycle that only exists once a mode inherits from the base mode", () => {
    // a: light "{b}", no dark value, so in dark it inherits "{b}"; b in dark points back at a.
    const set = withTokens(color("a", { light: "{b}" }), color("b", { light: "#111111", dark: "{a}" }));
    assertFails(set, "alias-cycle", "a", "dark");
  });
  it("allows an alias whose target has no value in some mode (that mode is simply unset)", () => {
    const set = withTokens(color("a", { light: "{glass}" }), color("glass", { dark: "#ffffff" }));
    assert.equal(parseTokenSet(set).ok, true);
  });
});

describe("tokenErrorMessage", () => {
  const CODES = [
    "not-a-token-set",
    "bad-version",
    "bad-set-name",
    "bad-modes",
    "too-many-modes",
    "too-many-tokens",
    "bad-token",
    "bad-token-name",
    "duplicate-token",
    "bad-type",
    "bad-description",
    "no-values",
    "unknown-mode",
    "bad-value",
    "alias-missing",
    "alias-type",
    "alias-cycle",
  ];
  it("has a message for every error code, and no others", () => {
    assert.deepEqual(Object.keys(TOKEN_ERRORS).sort(), [...CODES].sort());
    for (const code of CODES) {
      const message = tokenErrorMessage(code);
      assert.ok(message && message.length > 10, code);
      assert.ok(!message.includes("undefined"), code);
    }
  });
  it("states the limits from the same constants the validator uses", () => {
    assert.match(tokenErrorMessage("too-many-tokens")!, /300/);
    assert.match(tokenErrorMessage("too-many-modes")!, /\b4\b/);
    assert.match(tokenErrorMessage("bad-set-name")!, /60/);
    assert.match(tokenErrorMessage("bad-token-name")!, /64/);
    assert.match(tokenErrorMessage("bad-description")!, /200/);
    assert.match(tokenErrorMessage("bad-type")!, /color, dimension, fontFamily, fontWeight, number, shadow/);
    assert.match(tokenErrorMessage("bad-version")!, /version 1/);
  });
  it("finds nothing for a code that is not ours, including names an object inherits", () => {
    for (const code of ["", "nope", "constructor", "toString", "__proto__", "hasOwnProperty"]) {
      assert.equal(tokenErrorMessage(code), undefined, code);
    }
  });
});

// Sets built by hand (not through the gate) to test reading, including shapes the gate would refuse.
const SET: TokenSet = {
  version: 1,
  name: "Reading",
  modes: ["light", "dark"],
  tokens: [
    { name: "fg", type: "color", values: { light: "#111111", dark: "#eeeeee" } },
    { name: "soft", type: "color", values: { light: "#555555" } }, // dark inherits light
    { name: "muted", type: "color", values: { light: "{soft}" } }, // alias; dark inherits the alias
    { name: "dark-only", type: "color", values: { dark: "#010203" } },
    { name: "uses-dark-only", type: "color", values: { light: "{dark-only}" } },
    { name: "radius", type: "dimension", values: { light: "4px" } },
  ],
};

describe("resolveValue", () => {
  it("returns the token's own value in the mode", () => {
    assert.equal(resolveValue(SET, "fg", "light"), "#111111");
    assert.equal(resolveValue(SET, "fg", "dark"), "#eeeeee");
  });
  it("inherits the base (first) mode's value when the mode has none", () => {
    assert.equal(resolveValue(SET, "soft", "dark"), "#555555");
    assert.equal(resolveValue(SET, "radius", "dark"), "4px");
  });
  it("follows an alias within the same mode, and an inherited alias follows the target's own value in that mode", () => {
    assert.equal(resolveValue(SET, "muted", "light"), "#555555");
    assert.equal(resolveValue(SET, "muted", "dark"), "#555555");
    const set: TokenSet = {
      ...SET,
      tokens: [
        { name: "a", type: "color", values: { light: "{b}" } },
        { name: "b", type: "color", values: { light: "#111111", dark: "#999999" } },
      ],
    };
    assert.equal(resolveValue(set, "a", "light"), "#111111");
    assert.equal(resolveValue(set, "a", "dark"), "#999999"); // a inherits "{b}", b is read in dark
  });
  it("is undefined where the token has no value in the mode or the base (unset)", () => {
    assert.equal(resolveValue(SET, "dark-only", "light"), undefined);
    assert.equal(resolveValue(SET, "dark-only", "dark"), "#010203");
    assert.equal(resolveValue(SET, "uses-dark-only", "light"), undefined); // alias to an unset token
    assert.equal(resolveValue(SET, "uses-dark-only", "dark"), "#010203"); // inherits the alias, target set in dark
  });
  it("is undefined for a token that does not exist", () => {
    assert.equal(resolveValue(SET, "nope", "light"), undefined);
    assert.equal(resolveValue(SET, "constructor", "light"), undefined);
  });
  it("throws for a mode the set does not have (a bug in the caller)", () => {
    assert.throws(() => resolveValue(SET, "fg", "night"), RangeError);
    assert.throws(() => resolveValue(SET, "fg", "constructor"), RangeError);
  });
  it("gives up (undefined) instead of looping on a set that has a cycle, a missing target or a type clash", () => {
    const bad: TokenSet = {
      ...SET,
      tokens: [
        { name: "a", type: "color", values: { light: "{b}" } },
        { name: "b", type: "color", values: { light: "{a}" } },
        { name: "c", type: "color", values: { light: "{nope}" } },
        { name: "d", type: "color", values: { light: "{radius}" } },
        { name: "radius", type: "dimension", values: { light: "4px" } },
      ],
    };
    for (const name of ["a", "b", "c", "d"]) assert.equal(resolveValue(bad, name, "light"), undefined, name);
    assert.equal(resolveValue(bad, "radius", "light"), "4px");
  });
  it("works for a mode named like an Object property", () => {
    const odd: TokenSet = {
      version: 1,
      name: "Odd",
      modes: ["base", "constructor"],
      tokens: [
        { name: "a", type: "color", values: { base: "#111111" } },
        { name: "b", type: "color", values: { base: "#111111", constructor: "#222222" } },
      ],
    };
    assert.equal(resolveValue(odd, "a", "constructor"), "#111111"); // inherits base, not Object.prototype.constructor
    assert.equal(resolveValue(odd, "b", "constructor"), "#222222");
  });
});

describe("resolveMode", () => {
  it("lists every set token's final value in one mode, leaving out unset ones", () => {
    assert.deepEqual([...resolveMode(SET, "light")], [
      ["fg", "#111111"],
      ["soft", "#555555"],
      ["muted", "#555555"],
      ["radius", "4px"],
    ]);
    assert.deepEqual([...resolveMode(SET, "dark")], [
      ["fg", "#eeeeee"],
      ["soft", "#555555"],
      ["muted", "#555555"],
      ["dark-only", "#010203"],
      ["uses-dark-only", "#010203"],
      ["radius", "4px"],
    ]);
  });
  it("throws for a mode the set does not have", () => {
    assert.throws(() => resolveMode(SET, "night"), RangeError);
  });
});
