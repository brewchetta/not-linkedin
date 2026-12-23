// Tests for src/lib/design-roles.ts: the role list, guessing and cleaning a role map, the values the preview reads,
// and the contrast pairs. Contrast ratios for the NotLinkedIn sample were worked out outside this code base (a
// throw-away script from the WCAG formula) and are written here as literals.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { contrastBetween } from "./color-contrast.ts";
import { TOKEN_TYPES, isValidName, isValidValue, type TokenSet } from "./design-tokens.ts";
import { NOTLINKEDIN_SAMPLE } from "./design-tokens-sample.ts";
import {
  PAIRS,
  PAIR_STATUS_TEXT,
  ROLES,
  SITE_FONT_VARIABLES,
  contrastRows,
  guessRoleMap,
  previewRoles,
  previewVars,
  sanitizeRoleMap,
  summarize,
  withSiteFonts,
  type PairRow,
  type RoleId,
  type RoleMap,
} from "./design-roles.ts";
import { assertClose } from "./test-helpers.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROLE_IDS: RoleId[] = [
  "surface", "surface-raised", "text", "text-soft", "placeholder", "border", "accent", "on-accent", "link", "emphasis",
  "danger", "danger-bg", "on-danger-bg", "highlight", "inverse", "on-inverse", "radius", "radius-large", "font-body",
  "font-heading", "shadow",
];

const set = (modes: string[], tokens: TokenSet["tokens"]): TokenSet => ({ version: 1, name: "Test", modes, tokens });
const colour = (name: string, values: Record<string, string>) => ({ name, type: "color" as const, values });

const SAMPLE_MAP: RoleMap = {
  surface: "color-page",
  "surface-raised": "color-raised",
  text: "color-fg",
  "text-soft": "color-fg-soft",
  placeholder: "color-fg-faint",
  border: "color-line",
  accent: "color-accent",
  "on-accent": "color-on-accent",
  link: "color-link",
  emphasis: "color-emphasis",
  danger: "color-danger",
  "danger-bg": "color-danger-tint",
  "on-danger-bg": "color-on-danger-tint",
  highlight: "color-highlight",
  inverse: "color-inverse",
  "on-inverse": "color-on-inverse",
  radius: "radius-md",
  "radius-large": "radius-lg",
  "font-body": "font-sans",
  "font-heading": "font-heading",
  // `shadow-card` (Dec 2026) comes before `shadow-lift` in the role's name list, so it is the guess.
  shadow: "shadow-card",
};

describe("ROLES", () => {
  it("are the 21 expected, in order, each with a legal type", () => {
    assert.deepEqual(ROLES.map((r) => r.id), ROLE_IDS);
    for (const role of ROLES) assert.ok((TOKEN_TYPES as readonly string[]).includes(role.kind), role.id);
  });
  it("have fallbacks that are valid values for their type (they are written into CSS as they are)", () => {
    for (const role of ROLES) assert.equal(isValidValue(role.kind, role.fallback), true, `${role.id}: ${role.fallback}`);
  });
  it("list usual names that are legal token names, with no repeats inside a role", () => {
    for (const role of ROLES) {
      assert.equal(new Set(role.names).size, role.names.length, role.id);
      for (const name of role.names) assert.equal(isValidName(name), true, `${role.id}: ${name}`);
    }
  });
});

describe("PAIRS", () => {
  it("are 15 pairs with unique ids, between colour roles that exist", () => {
    assert.equal(PAIRS.length, 15);
    assert.equal(new Set(PAIRS.map((p) => p.id)).size, 15);
    const colourRoles = new Set(ROLES.filter((r) => r.kind === "color").map((r) => r.id));
    for (const pair of PAIRS) {
      assert.ok(colourRoles.has(pair.text) && colourRoles.has(pair.background), pair.id);
      if (pair.ground !== undefined) assert.ok(colourRoles.has(pair.ground), pair.id);
    }
  });
  it("treat only the border as 'large' (a mark, not text)", () => {
    assert.deepEqual(PAIRS.filter((p) => p.size === "large").map((p) => p.id), ["border-on-surface"]);
  });
  it("read well on the roles' own fallbacks, so an empty preview is still legible", () => {
    const fallback = (id: RoleId) => (ROLES.find((r) => r.id === id) as (typeof ROLES)[number]).fallback;
    for (const pair of PAIRS) {
      const ground = pair.ground === undefined ? undefined : fallback(pair.ground);
      const ratio = contrastBetween(fallback(pair.text), fallback(pair.background), ground);
      assert.ok(ratio !== null && ratio >= (pair.size === "large" ? 4.05 : 4.5), `${pair.id}: ${ratio}`);
    }
  });
});

describe("guessRoleMap", () => {
  it("maps NotLinkedIn's own tokens to the right roles", () => {
    assert.deepEqual(guessRoleMap(NOTLINKEDIN_SAMPLE), SAMPLE_MAP);
  });
  it("maps a shadcn-style system, leaving the roles it has no token for empty", () => {
    const shadcn = set(["light", "dark"], [
      colour("background", { light: "#ffffff", dark: "#000000" }),
      colour("foreground", { light: "#111111", dark: "#eeeeee" }),
      colour("card", { light: "#fafafa" }),
      colour("muted", { light: "#f0f0f0" }), // a background in shadcn, so not "secondary text"
      colour("muted-foreground", { light: "#666666" }),
      colour("primary", { light: "#2563eb" }),
      colour("primary-foreground", { light: "#ffffff" }),
      colour("accent", { light: "#eeeeee" }),
      colour("destructive", { light: "#dc2626" }),
      colour("border", { light: "#dddddd" }),
      { name: "radius", type: "dimension" as const, values: { light: "0.5rem" } },
    ]);
    const map = guessRoleMap(shadcn);
    assert.equal(map.surface, "background");
    assert.equal(map["surface-raised"], "card");
    assert.equal(map.text, "foreground");
    assert.equal(map["text-soft"], "muted-foreground");
    assert.equal(map.border, "border");
    assert.equal(map.accent, "primary"); // `primary` outranks shadcn's `accent`, which is a subtle hover fill there
    assert.equal(map["on-accent"], "primary-foreground");
    assert.equal(map.danger, "destructive");
    assert.equal(map.radius, "radius");
    assert.deepEqual(
      ROLES.filter((r) => map[r.id] === null).map((r) => r.id),
      ["placeholder", "link", "emphasis", "danger-bg", "on-danger-bg", "highlight", "inverse", "on-inverse", "radius-large", "font-body", "font-heading", "shadow"],
    );
  });
  it("lets the role's own name order decide, not the order of the tokens", () => {
    const tokens = [colour("ink", { a: "#111111" }), colour("foreground", { a: "#222222" }), colour("fg", { a: "#333333" })];
    assert.equal(guessRoleMap(set(["a"], tokens)).text, "fg"); // "fg" is the first of the role's names
    assert.equal(guessRoleMap(set(["a"], tokens.slice(0, 2))).text, "foreground"); // beats "ink" though it comes later
  });
  it("treats color-fg and fg as the same name, and takes the first in the set", () => {
    const first = guessRoleMap(set(["a"], [colour("fg", { a: "#111111" }), colour("color-fg", { a: "#222222" })]));
    assert.equal(first.text, "fg");
    const second = guessRoleMap(set(["a"], [colour("color-fg", { a: "#111111" }), colour("fg", { a: "#222222" })]));
    assert.equal(second.text, "color-fg");
    assert.equal(guessRoleMap(set(["a"], [colour("colour-fg", { a: "#111111" })])).text, "colour-fg");
  });
  it("drops only a LEADING color- when comparing names (text-color-muted is not text-muted)", () => {
    assert.equal(guessRoleMap(set(["a"], [colour("text-color-muted", { a: "#666666" })]))["text-soft"], null);
  });
  it("only picks a token of the role's type", () => {
    const wrongType = set(["a"], [{ name: "background", type: "dimension", values: { a: "4px" } }, { name: "radius", type: "color", values: { a: "#fff" } }]);
    const map = guessRoleMap(wrongType);
    assert.equal(map.surface, null);
    assert.equal(map.radius, null);
  });
  it("prefers radius-md over a plain radius", () => {
    const dims = ["radius", "radius-md"].map((name) => ({ name, type: "dimension" as const, values: { a: "4px" } }));
    assert.equal(guessRoleMap(set(["a"], dims)).radius, "radius-md");
  });
  it("finds nothing in a system whose names mean nothing to it", () => {
    const map = guessRoleMap(set(["a"], [colour("c1", { a: "#111111" }), colour("c2", { a: "#222222" })]));
    assert.deepEqual(Object.values(map).filter((v) => v !== null), []);
    assert.deepEqual(Object.keys(map), ROLE_IDS);
  });
});

describe("sanitizeRoleMap", () => {
  it("keeps a role's token only if it exists and has the role's type", () => {
    const map = sanitizeRoleMap(NOTLINKEDIN_SAMPLE, { ...SAMPLE_MAP, text: "nope", radius: "color-fg", surface: 5, link: null });
    assert.equal(map.text, null); // no such token
    assert.equal(map.radius, null); // a colour cannot play a corner
    assert.equal(map.surface, null); // not text
    assert.equal(map.link, null);
    assert.equal(map.border, "color-line"); // the rest is untouched
  });
  it("drops unknown roles and always returns every role", () => {
    const map = sanitizeRoleMap(NOTLINKEDIN_SAMPLE, { text: "color-fg", bogus: "color-fg", constructor: "color-fg" });
    assert.deepEqual(Object.keys(map), ROLE_IDS);
    assert.equal(map.text, "color-fg");
    assert.equal(Object.hasOwn(map, "bogus"), false);
  });
  it("turns anything that is not an object into an empty map", () => {
    for (const bad of [null, undefined, "x", 5, true]) {
      assert.deepEqual(Object.values(sanitizeRoleMap(NOTLINKEDIN_SAMPLE, bad)).filter((v) => v !== null), [], String(bad));
    }
  });
  it("ignores a role name that only exists on Object.prototype", () => {
    const inherited = Object.create({ text: "color-fg" });
    assert.equal(sanitizeRoleMap(NOTLINKEDIN_SAMPLE, inherited).text, null);
  });
});

describe("previewRoles and previewVars", () => {
  it("give the worker look's values, falling back where a token has no value in the mode", () => {
    const rows = previewRoles(NOTLINKEDIN_SAMPLE, "worker", SAMPLE_MAP);
    assert.equal(rows.length, 21);
    const byRole = Object.fromEntries(rows.map((r) => [r.role, r]));
    assert.deepEqual(byRole.surface, { role: "surface", token: "color-page", value: "#f0ece4", status: "mapped" });
    assert.equal(byRole["text-soft"].value, "#5e594f");
    assert.equal(byRole.radius.value, "0");
    assert.equal(byRole["font-body"].value, '"Courier Prime", "Courier New", monospace');
    assert.equal(byRole.highlight.value, "rgba(226, 36, 31, 0.32)");
    assert.deepEqual(byRole.shadow, { role: "shadow", token: "shadow-card", value: "0 6px 14px rgba(17, 17, 17, 0.14)", status: "mapped" });
    // A token with no value in this mode (shadow-lift exists only on the corporate look): the fallback is drawn and
    // the row says so.
    const lift = previewRoles(NOTLINKEDIN_SAMPLE, "worker", { ...SAMPLE_MAP, shadow: "shadow-lift" });
    assert.deepEqual(lift.find((r) => r.role === "shadow"), { role: "shadow", token: "shadow-lift", value: "none", status: "unset" });
  });
  it("give the corporate look's values, including inherited ones", () => {
    const vars = previewVars(NOTLINKEDIN_SAMPLE, "corporate", SAMPLE_MAP);
    assert.equal(vars["--dt-surface"], "#eef0f3");
    assert.equal(vars["--dt-radius"], "12px");
    assert.equal(vars["--dt-radius-large"], "18px");
    assert.equal(vars["--dt-font-body"], "Archivo, system-ui, sans-serif");
    // shadow-card is an alias of shadow-glass on this look: the alias is followed to the real value.
    assert.equal(vars["--dt-shadow"], "inset 0 0 0 1px rgba(255, 255, 255, 0.85), 0 20px 50px rgba(40, 52, 70, 0.1)");
    assert.equal(vars["--dt-text-soft"], "#4a5360");
  });
  it("write one --dt-<role> variable per role, and every value is valid for its role's type (it goes into CSS)", () => {
    for (const mode of NOTLINKEDIN_SAMPLE.modes) {
      const vars = previewVars(NOTLINKEDIN_SAMPLE, mode, SAMPLE_MAP);
      assert.deepEqual(Object.keys(vars), ROLE_IDS.map((id) => `--dt-${id}`));
      for (const role of ROLES) assert.equal(isValidValue(role.kind, vars[`--dt-${role.id}`]), true, `${mode} ${role.id}`);
    }
  });
  it("use the fallback and say 'unmapped' for a role with no token, and clean a stale map first", () => {
    const stale = { ...SAMPLE_MAP, text: "deleted-token", accent: null };
    const rows = previewRoles(NOTLINKEDIN_SAMPLE, "worker", stale);
    const byRole = Object.fromEntries(rows.map((r) => [r.role, r]));
    assert.deepEqual(byRole.text, { role: "text", token: null, value: "#111111", status: "unmapped" });
    assert.deepEqual(byRole.accent, { role: "accent", token: null, value: "#1d4ed8", status: "unmapped" });
    assert.equal(byRole.link.status, "mapped");
  });
  it("throw for a mode the set does not have", () => {
    assert.throws(() => previewRoles(NOTLINKEDIN_SAMPLE, "night", SAMPLE_MAP), RangeError);
    assert.throws(() => previewVars(NOTLINKEDIN_SAMPLE, "night", SAMPLE_MAP), RangeError);
    assert.throws(() => contrastRows(NOTLINKEDIN_SAMPLE, "night", SAMPLE_MAP), RangeError);
  });
});

describe("contrastRows: NotLinkedIn's own looks (hand-checked ratios)", () => {
  // [pair id, worker ratio, worker level, corporate ratio, corporate level]
  const EXPECTED: [string, number, string, number, string][] = [
    ["text-on-surface", 16.02679, "aaa", 15.72969, "aaa"],
    ["text-on-raised", 17.35322, "aaa", 17.95853, "aaa"],
    ["soft-on-surface", 5.90615, "aa", 6.8191, "aa"],
    ["soft-on-raised", 6.39496, "aa", 7.78534, "aaa"],
    ["placeholder-on-raised", 4.9284, "aa", 7.78534, "aaa"],
    ["link-on-surface", 16.02679, "aaa", 6.0236, "aa"],
    ["link-on-raised", 17.35322, "aaa", 6.87712, "aa"],
    ["emphasis-on-surface", 5.11878, "aa", 4.99125, "aa"],
    ["emphasis-on-raised", 5.54243, "aa", 5.6985, "aa"],
    ["danger-on-surface", 5.11878, "aa", 5.75835, "aa"],
    ["accent-label", 4.50589, "aa", 17.95853, "aaa"],
    ["danger-bg-label", 4.50589, "aa", 14.73925, "aaa"],
    ["inverse-label", 16.02679, "aaa", 17.95853, "aaa"],
    ["highlight-text", 9.90093, "aaa", 13.32824, "aaa"],
    ["border-on-surface", 16.02679, "aaa", 4.7105, "aa"],
  ];
  for (const [mode, ratioAt, levelAt] of [
    ["worker", 1, 2],
    ["corporate", 3, 4],
  ] as const) {
    it(`${mode}: every pair is measured with the expected ratio and level, and all pass`, () => {
      const rows = contrastRows(NOTLINKEDIN_SAMPLE, mode, SAMPLE_MAP);
      assert.deepEqual(rows.map((r) => r.id), EXPECTED.map((e) => e[0]));
      for (const [index, row] of rows.entries()) {
        const expected = EXPECTED[index];
        assert.equal(row.status, "checked", row.id);
        assertClose(row.ratio as number, expected[ratioAt] as number, `${mode} ${row.id}`, 1e-4);
        assert.equal(row.verdict?.level, expected[levelAt], `${mode} ${row.id}`);
        assert.equal(row.verdict?.passes, true, `${mode} ${row.id}`);
      }
      assert.deepEqual(summarize(rows), { passing: 15, failing: 0, notChecked: 0 });
    });
  }
  it("lays the translucent worker highlight over the page colour before measuring the text on it", () => {
    const row = contrastRows(NOTLINKEDIN_SAMPLE, "worker", SAMPLE_MAP).find((r) => r.id === "highlight-text") as PairRow;
    assert.equal(row.backgroundValue, "rgba(226, 36, 31, 0.32)");
    assert.equal(row.textValue, "#111111");
  });
});

describe("contrastRows: failures, and pairs that cannot be measured", () => {
  const shadcnLike = set(["light"], [
    colour("background", { light: "#ffffff" }),
    colour("foreground", { light: "#7f7f7f" }), // 4.00411: under the floor
    colour("muted-foreground", { light: "#7e7e7e" }), // 4.05975: over the floor, under 4.5
    colour("border", { light: "#7e7e7e" }),
  ]);
  it("reports the project's three outcomes at the boundaries: fails, large-text-only, and a mark that passes at 4.05", () => {
    const rows = contrastRows(shadcnLike, "light", guessRoleMap(shadcnLike));
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    assert.equal(byId["text-on-surface"].verdict?.level, "fail");
    assert.equal(byId["text-on-surface"].verdict?.passes, false);
    assert.equal(byId["soft-on-surface"].verdict?.level, "floor");
    assert.equal(byId["soft-on-surface"].verdict?.passes, false); // small text needs 4.5
    assert.equal(byId["border-on-surface"].verdict?.level, "floor");
    assert.equal(byId["border-on-surface"].verdict?.passes, true); // a border is "large": 4.05 is enough
    assert.deepEqual(summarize(Object.values(byId)), { passing: 1, failing: 2, notChecked: 12 });
  });
  it("does not measure a pair when a role has no token, and never shows a fallback as if it were a value", () => {
    const rows = contrastRows(shadcnLike, "light", guessRoleMap(shadcnLike));
    const link = rows.find((r) => r.id === "link-on-surface") as PairRow;
    assert.deepEqual(
      { status: link.status, text: link.textValue, bg: link.backgroundValue, ratio: link.ratio, verdict: link.verdict },
      { status: "unmapped", text: null, bg: "#ffffff", ratio: null, verdict: null },
    );
  });
  it("says 'unset' when a mapped token has no value in the mode", () => {
    const sparse = set(["light", "dark"], [colour("foreground", { light: "#111111" }), colour("background", { dark: "#ffffff" })]);
    const map = guessRoleMap(sparse);
    const light = contrastRows(sparse, "light", map).find((r) => r.id === "text-on-surface") as PairRow;
    assert.deepEqual({ status: light.status, text: light.textValue, bg: light.backgroundValue }, { status: "unset", text: "#111111", bg: null });
    const dark = contrastRows(sparse, "dark", map).find((r) => r.id === "text-on-surface") as PairRow; // text inherits, background has a value
    assert.equal(dark.status, "checked");
    assertClose(dark.ratio as number, 18.88306, "dark", 1e-4);
  });
  it("says 'unreadable' for a colour it cannot compute with, but keeps the value to show", () => {
    const modern = set(["a"], [colour("foreground", { a: "oklch(0.2 0 0)" }), colour("background", { a: "#ffffff" })]);
    const row = contrastRows(modern, "a", guessRoleMap(modern)).find((r) => r.id === "text-on-surface") as PairRow;
    assert.deepEqual({ status: row.status, text: row.textValue, ratio: row.ratio }, { status: "unreadable", text: "oklch(0.2 0 0)", ratio: null });
  });
  it("needs a page colour to measure text on a translucent highlight, and says 'unreadable' without one", () => {
    const tokens = [colour("foreground", { a: "#111111" }), colour("highlight", { a: "rgba(226, 36, 31, 0.32)" })];
    const without = contrastRows(set(["a"], tokens), "a", guessRoleMap(set(["a"], tokens))).find((r) => r.id === "highlight-text") as PairRow;
    assert.equal(without.status, "unreadable");
    const withPage = set(["a"], [...tokens, colour("background", { a: "#f0ece4" })]);
    const row = contrastRows(withPage, "a", guessRoleMap(withPage)).find((r) => r.id === "highlight-text") as PairRow;
    assert.equal(row.status, "checked");
    assertClose(row.ratio as number, 9.90093, "with page", 1e-4);
  });
  it("measures a solid background without needing a page colour, even when that role is unmapped", () => {
    const solid = set(["a"], [colour("foreground", { a: "#111111" }), colour("highlight", { a: "#cfe0f1" })]);
    const row = contrastRows(solid, "a", guessRoleMap(solid)).find((r) => r.id === "highlight-text") as PairRow;
    assert.equal(row.status, "checked");
  });
  it("uses the mapped role map the caller passes, not a fresh guess", () => {
    const rows = contrastRows(shadcnLike, "light", { ...guessRoleMap(shadcnLike), text: "border" });
    const row = rows.find((r) => r.id === "text-on-surface") as PairRow;
    assert.equal(row.textValue, "#7e7e7e");
  });
});

describe("summarize", () => {
  it("counts passes, failures and pairs that could not be measured", () => {
    const row = (verdict: PairRow["verdict"]): PairRow =>
      ({ id: "x", label: "x", size: "small", textRole: "text", backgroundRole: "surface", textValue: null, backgroundValue: null, status: "checked", ratio: null, verdict });
    const pass = { level: "aa", passes: true, label: "Passes" } as const;
    const fail = { level: "fail", passes: false, label: "Fails" } as const;
    assert.deepEqual(summarize([row(pass), row(pass), row(fail), row(null)]), { passing: 2, failing: 1, notChecked: 1 });
    assert.deepEqual(summarize([]), { passing: 0, failing: 0, notChecked: 0 });
  });
});

describe("withSiteFonts", () => {
  it("swaps a family the site has loaded for the variable that holds it, keeping the other families as fallbacks", () => {
    const worker = withSiteFonts(previewVars(NOTLINKEDIN_SAMPLE, "worker", SAMPLE_MAP));
    assert.equal(worker["--dt-font-body"], 'var(--font-courier-prime), "Courier New", monospace');
    assert.equal(worker["--dt-font-heading"], 'var(--font-archivo-black), "Arial Black", sans-serif');
    const corporate = withSiteFonts(previewVars(NOTLINKEDIN_SAMPLE, "corporate", SAMPLE_MAP));
    assert.equal(corporate["--dt-font-body"], "var(--font-archivo), system-ui, sans-serif");
    assert.equal(corporate["--dt-font-heading"], "var(--font-archivo), Arial, system-ui, sans-serif");
  });
  it("matches whole family names in any case and with either quote, and leaves other families alone", () => {
    const out = withSiteFonts({
      "--dt-font-body": "'COURIER PRIME', Archivo Black, \"Archivo Blacker\", Inter, constructor",
      "--dt-font-heading": "Inter, serif",
      "--dt-surface": "#ffffff",
    });
    assert.equal(out["--dt-font-body"], 'var(--font-courier-prime), var(--font-archivo-black), "Archivo Blacker", Inter, constructor');
    assert.equal(out["--dt-font-heading"], "Inter, serif");
    assert.equal(out["--dt-surface"], "#ffffff"); // only the two font variables are touched
  });
  it("does not change its input and copes with a missing font variable", () => {
    const input = { "--dt-font-body": '"Archivo", sans-serif' };
    const out = withSiteFonts(input);
    assert.deepEqual(input, { "--dt-font-body": '"Archivo", sans-serif' });
    assert.deepEqual(out, { "--dt-font-body": "var(--font-archivo), sans-serif" });
  });
  it("uses only variables that layout.tsx really defines (drift test)", () => {
    const layout = readFileSync(fileURLToPath(new URL("../app/layout.tsx", import.meta.url)), "utf8");
    const defined = [...layout.matchAll(/variable: "(--font-[a-z-]+)"/g)].map((m) => m[1]).sort();
    assert.deepEqual(Object.values(SITE_FONT_VARIABLES).sort(), defined);
  });
  it("has no entry for names an object inherits", () => {
    assert.equal(Object.hasOwn(SITE_FONT_VARIABLES, "constructor"), false);
    assert.equal(SITE_FONT_VARIABLES["constructor"], undefined);
  });
});

describe("PAIR_STATUS_TEXT", () => {
  it("has a sentence for every status, and says why a pair was not measured", () => {
    assert.deepEqual(Object.keys(PAIR_STATUS_TEXT).sort(), ["checked", "unmapped", "unreadable", "unset"]);
    assert.match(PAIR_STATUS_TEXT.unmapped, /no token chosen/);
    assert.match(PAIR_STATUS_TEXT.unset, /no value in this mode/);
    assert.match(PAIR_STATUS_TEXT.unreadable, /can't measure/);
  });
});
