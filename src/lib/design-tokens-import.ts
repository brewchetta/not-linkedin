// Importers for the design tools: turn a pasted CSS file or a design-tokens JSON file into a `TokenSet`, and say what
// could NOT be imported.
//
// TWO FORMATS (the owner's "any design system" decision):
//   1. CSS custom properties. `:root { --x: ... }` is the base mode; other modes come from `.dark` / `.light`,
//      `[data-theme="dark"]` (any `data-*="value"` attribute), `@media (prefers-color-scheme: dark)`; Tailwind v4's
//      `@theme { ... }` counts as the base. A whole-value `var(--x)` becomes an alias to token `x`.
//   2. Design tokens JSON (the W3C format: `$value`, `$type`, nested groups, `{group.token}` aliases), plus the
//      de-facto `$extensions.mode` for per-mode values.
//
// THE RULE: this file never throws on bad INPUT and never silently loses a token. Anything it can't store (a `calc()`
// value, a font stack that points at `var()`, a type it doesn't support, a rule with an unrecognised selector) is
// listed in `skipped` with a fixed reason code, up to MAX_SKIPPED entries (then `moreSkipped` counts the rest). What
// it does import goes through the SAME gate as every other token set (`parseTokenSet`), so an imported set is exactly
// as trusted as one typed by hand: names, values, aliases and limits are all checked there.
// (Descriptions are metadata, not tokens: an invalid `$description` is dropped without a skip entry.)
//
// MODE NAMES. A token file does not say what its base mode is called. We name it `light` when the file's other mode is
// `dark` (and `dark` when the other is `light`), else `base`. A selector list that also names the mode
// (`:root, [data-theme="worker"] { ... }`) gives the base mode that name, and the JSON file written by our own
// exporter carries its modes in `$extensions["com.notlinkedin.design-tools"]`: that is how a round trip keeps names.
//
// Known limits (all reported as skipped, never guessed): shadcn-style bare channel values (`--background: 0 0% 100%`),
// `var()` with a fallback, `calc()`, `!important`, CSS nesting inside a rule, and `/*` inside a string (comments are
// removed before reading).
//
// Pure: no framework imports, no network, no clock (design-tokens-import.test.ts).
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_INPUT_BYTES,
  MAX_MODES,
  MAX_SET_NAME_LENGTH,
  MAX_TOKENS,
  TOKEN_SET_VERSION,
  TOKEN_TYPES,
  aliasTarget,
  isValidLabel,
  isValidName,
  isValidValue,
  parseTokenSet,
  type Token,
  type TokenSet,
  type TokenType,
} from "./design-tokens.ts";

// ---------- 1. Results ----------

/** Where our own JSON export keeps the set's name and mode order (a vendor key, as the format asks). */
export const EXTENSION_KEY = "com.notlinkedin.design-tools";
/** The name given to an imported set when the caller (or the file) doesn't supply a usable one. */
export const DEFAULT_SET_NAME = "Imported system";
/** At most this many skipped entries are listed; `moreSkipped` counts the rest. */
export const MAX_SKIPPED = 100;
/** Deepest nesting of `{ }` blocks (CSS) or groups (JSON) that will be read. */
export const MAX_DEPTH = 8;

export type SkipReason =
  | "bad-name"
  | "unsupported-value"
  | "unsupported-type"
  | "unknown-type"
  | "mixed-types"
  | "too-many-tokens"
  | "too-many-modes"
  | "alias-problem"
  | "unsupported-block";

export type Skipped = {
  reason: SkipReason;
  /** The token, only when its name is a legal token name (so it is safe to show). */
  name?: string;
  /** The mode, only when it is a legal mode name. */
  mode?: string;
};

export type ImportErrorCode = "empty" | "too-large" | "too-deep" | "not-json" | "nothing-found";

export type ImportResult =
  | { ok: true; set: TokenSet; skipped: Skipped[]; moreSkipped: number }
  | { ok: false; error: ImportErrorCode };

// One plain sentence each; never contains text from the file.
export const SKIP_REASONS: Record<SkipReason, string> = Object.assign(Object.create(null), {
  "bad-name": "The name is not a legal token name (lower-case letters, digits and dashes).",
  "unsupported-value": "The value is not one the tool can store (for example calc(), var() with a fallback, or an unreadable value).",
  "unsupported-type": "The token type is not supported yet (durations, easing curves, borders, gradients and typography are not).",
  "unknown-type": "The tool could not work out what kind of value this is.",
  "mixed-types": "The token's values in different modes are different kinds of value.",
  "too-many-tokens": `Only the first ${MAX_TOKENS} tokens are imported.`,
  "too-many-modes": `Only the first ${MAX_MODES} modes are imported.`,
  "alias-problem": "The token points at another token that is missing, a different type, or part of a circle.",
  "unsupported-block": "A rule with variables in it was not recognised as a mode (only :root, html, .dark, .light, [data-*=value] and prefers-color-scheme are).",
});

export const IMPORT_ERRORS: Record<ImportErrorCode, string> = Object.assign(Object.create(null), {
  empty: "Paste some CSS or design tokens JSON first.",
  "too-large": `That is more than ${MAX_INPUT_BYTES / 1000} KB, which is more than the tool will read.`,
  "too-deep": `The file nests more than ${MAX_DEPTH} levels deep.`,
  "not-json": "That looks like JSON but could not be read as JSON.",
  "nothing-found": "No design tokens were found (CSS custom properties like --color-fg: #111; or JSON with $value).",
});

export function skipReasonMessage(code: string): string | undefined {
  return Object.hasOwn(SKIP_REASONS, code) ? SKIP_REASONS[code as SkipReason] : undefined;
}
export function importErrorMessage(code: string): string | undefined {
  return Object.hasOwn(IMPORT_ERRORS, code) ? IMPORT_ERRORS[code as ImportErrorCode] : undefined;
}

export type ImportOptions = {
  /** The set's display name. Ignored if it is not a legal set name. */
  name?: string;
};

// ---------- 2. Collected entries (what both parsers produce, before any checking) ----------

// One `name: value` seen in the file. `mode` null means the base mode; `type` is set when the file states it (JSON).
type Entry = { name: string; mode: string | null; value: string; type?: TokenType; description?: string };

class Collector {
  entries: Entry[] = [];
  skipped: Skipped[] = [];
  moreSkipped = 0;
  /** The base mode's name when the file states it (selector list, or our JSON extension). */
  baseName: string | undefined;
  /** Modes in the order the file lists them, when the file states it (our JSON extension). */
  declaredModes: string[] | undefined;
  setName: string | undefined;
  /** Set when the file nests deeper than MAX_DEPTH (reading stops and the import fails with "too-deep"). */
  tooDeep = false;

  skip(reason: SkipReason, name?: string, mode?: string): void {
    if (this.skipped.length >= MAX_SKIPPED) {
      this.moreSkipped += 1;
      return;
    }
    this.skipped.push({
      reason,
      ...(name !== undefined && isValidName(name) && { name }),
      ...(mode !== undefined && isValidName(mode) && { mode }),
    });
  }
}

const WHITESPACE = /\s+/g;
const tidy = (text: string): string => text.trim().replace(WHITESPACE, " ");

// ---------- 3. Working out a token's type ----------

// When a value is valid for more than one type ("0" is a dimension and a number; "400" is a number and a font weight;
// "bold" is a font weight and a colour keyword), the NAME breaks the tie. Only ties: a value that fits one type
// only is never forced into another.
const HINTS: [RegExp, TokenType][] = [
  [/(^|-)weight(-|$)/, "fontWeight"],
  [/(^|-)(shadow|elevation)(-|$)/, "shadow"],
  [/(^|-)(font|family)(-|$)/, "fontFamily"],
  [/line-height|(^|-)(leading|opacity|ratio|scale|z-index)(-|$)/, "number"],
];
// The motion types come last: their values (`200ms`, `cubic-bezier(...)`) fit no other type, so they never take part in a tie.
const DEFAULT_ORDER: TokenType[] = ["dimension", "number", "color", "fontWeight", "fontFamily", "shadow", "duration", "cubicBezier"];

function typeCandidates(name: string): TokenType[] {
  const hinted = HINTS.filter(([pattern]) => pattern.test(name)).map(([, type]) => type);
  return [...new Set([...hinted, ...DEFAULT_ORDER])];
}

// ---------- 4. Building the set from entries ----------

function chooseBaseName(explicit: string | undefined, others: readonly string[]): string {
  if (explicit !== undefined) return explicit;
  if (others.includes("dark") && !others.includes("light")) return "light";
  if (others.includes("light") && !others.includes("dark")) return "dark";
  return "base";
}

type Group = {
  name: string;
  values: Map<string, string>; // mode -> value text (an alias is "{other}")
  explicit?: TokenType;
  description?: string;
};

function build(c: Collector, options: ImportOptions): ImportResult {
  // 1. Modes. The base first, then the others as the file lists them; more than MAX_MODES is cut with a note.
  const declared = c.declaredModes ?? [];
  const seenModes = new Set<string>();
  for (const entry of c.entries) if (entry.mode !== null) seenModes.add(entry.mode);
  const others = [...new Set([...declared.slice(1), ...seenModes])];
  const baseName = c.declaredModes ? declared[0] : chooseBaseName(c.baseName, others.filter((m) => m !== c.baseName));
  const modes = [baseName, ...others.filter((m) => m !== baseName)];
  for (const dropped of modes.splice(MAX_MODES)) c.skip("too-many-modes", undefined, dropped);

  // 2. Group the entries by token name. Later entries win, like CSS.
  const groups = new Map<string, Group>();
  for (const entry of c.entries) {
    const mode = entry.mode ?? baseName;
    if (!modes.includes(mode)) continue;
    let group = groups.get(entry.name);
    if (group === undefined) {
      group = { name: entry.name, values: new Map() };
      groups.set(entry.name, group);
    }
    group.values.set(mode, entry.value);
    if (entry.type !== undefined) group.explicit = entry.type;
    if (entry.description !== undefined) group.description = entry.description;
  }

  // 3. Names, then types. Literal values decide the type; a token whose values are all aliases takes its target's.
  const typed = new Map<string, TokenType>();
  const pending: Group[] = [];
  const kept: Group[] = [];
  for (const group of groups.values()) {
    if (!isValidName(group.name)) {
      c.skip("bad-name");
      continue;
    }
    const literals = [...group.values].filter(([, value]) => aliasTarget(value) === null);
    if (literals.length === 0) {
      kept.push(group);
      // All aliases: a type stated by the file wins, otherwise it takes its target's type (settled below).
      if (group.explicit) typed.set(group.name, group.explicit);
      else pending.push(group);
      continue;
    }
    const texts = literals.map(([, value]) => value);
    const candidates = group.explicit ? [group.explicit] : typeCandidates(group.name);
    const type = candidates.find((t) => texts.every((text) => isValidValue(t, text)));
    if (type === undefined) {
      // Each value fits SOME type but no single type fits all of them (mixed), or one value fits none (unsupported).
      const badMode = literals.find(([, value]) => !candidates.some((t) => isValidValue(t, value)))?.[0];
      if (badMode === undefined) c.skip("mixed-types", group.name);
      else c.skip("unsupported-value", group.name, badMode);
      continue;
    }
    typed.set(group.name, type);
    kept.push(group);
  }

  // Alias-only tokens: follow the first alias until a typed token is found (a few passes settle chains).
  const firstTarget = (g: Group): string => aliasTarget(g.values.values().next().value as string) as string;
  for (let pass = 0; pass <= pending.length; pass++) {
    for (const group of pending) {
      const target = typed.get(firstTarget(group));
      if (target !== undefined && !typed.has(group.name)) typed.set(group.name, target);
    }
  }

  // 4. Assemble tokens (in file order), cap the count, and let the gate check everything, dropping any token
  // whose aliases don't resolve until the rest is clean.
  const tokens: Token[] = [];
  for (const group of kept) {
    const type = typed.get(group.name);
    if (type === undefined) {
      c.skip("unknown-type", group.name);
      continue;
    }
    if (tokens.length >= MAX_TOKENS) {
      c.skip("too-many-tokens", group.name);
      continue;
    }
    const values: Record<string, string> = {};
    for (const mode of modes) if (group.values.has(mode)) values[mode] = group.values.get(mode) as string;
    tokens.push({ name: group.name, type, ...(group.description !== undefined && { description: group.description }), values });
  }

  const name = isValidLabel(options.name, MAX_SET_NAME_LENGTH)
    ? options.name
    : isValidLabel(c.setName, MAX_SET_NAME_LENGTH)
      ? c.setName
      : DEFAULT_SET_NAME;
  for (;;) {
    const parsed = parseTokenSet({ version: TOKEN_SET_VERSION, name, modes, tokens });
    if (parsed.ok) {
      if (parsed.set.tokens.length === 0) return { ok: false, error: "nothing-found" };
      return { ok: true, set: parsed.set, skipped: c.skipped, moreSkipped: c.moreSkipped };
    }
    // Everything checked before this point makes alias problems the only way the gate can still refuse the set, and
    // each of those names its token. (A token-less failure would be a bug here, so give up rather than loop.)
    /* node:coverage ignore next 1 */
    if (parsed.token === undefined) return { ok: false, error: "nothing-found" };
    const index = tokens.findIndex((t) => t.name === parsed.token);
    c.skip("alias-problem", parsed.token);
    tokens.splice(index, 1);
  }
}

// ---------- 5. CSS ----------

type CssItem = { kind: "decl"; name: string; value: string } | { kind: "rule"; prelude: string; items: CssItem[] };

const DECLARATION = /^--([A-Za-z0-9_-]+)\s*:\s*([\s\S]+)$/;

// Reads `{ }` blocks into a tree. Quotes and parentheses are tracked so a `;` or `}` inside `url("...")` or a string
// does not end anything. Only custom-property declarations (`--x: ...`) are kept; everything else is ignored.
function parseCss(src: string, start: number, depth: number, c: Collector): { items: CssItem[]; end: number } {
  if (depth > MAX_DEPTH) {
    c.tooDeep = true;
    return { items: [], end: src.length }; // stop reading: the caller reports "too-deep"
  }
  const items: CssItem[] = [];
  let chunkStart = start;
  let parens = 0;
  let quote: string | null = null;
  const statement = (text: string) => {
    const match = DECLARATION.exec(text.trim());
    if (match) items.push({ kind: "decl", name: match[1], value: tidy(match[2]) });
  };
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (quote !== null) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") parens += 1;
    else if (ch === ")") parens = Math.max(0, parens - 1);
    else if (parens === 0) {
      if (ch === ";") {
        statement(src.slice(chunkStart, i));
        chunkStart = i + 1;
      } else if (ch === "{") {
        const inner = parseCss(src, i + 1, depth + 1, c);
        items.push({ kind: "rule", prelude: tidy(src.slice(chunkStart, i)), items: inner.items });
        i = inner.end;
        chunkStart = i + 1;
      } else if (ch === "}") {
        statement(src.slice(chunkStart, i));
        return { items, end: i };
      }
    }
  }
  statement(src.slice(chunkStart));
  return { items, end: src.length };
}

const hasDeclarations = (items: CssItem[]): boolean =>
  items.some((item) => item.kind === "decl" || hasDeclarations(item.items));

type SelectorKind =
  | { kind: "base" }
  | { kind: "mode"; mode: string }
  | { kind: "base-named"; mode: string }
  | null;

const ROOT = /^(?::root|html|:host)$/i;
// `[data-x="v"]` / `[data-x=v]`, optionally prefixed by :root or html. Only an exact `=` match; v must be a legal mode name.
const ATTRIBUTE = /^(?::root|html)?\[data-[a-z][a-z0-9-]*=(?:"([^"]*)"|'([^']*)'|([a-z][a-z0-9-]*))\]$/i;
// Only `.dark` and `.light` are read as modes: any other class is a component's own variables, not a theme.
const CLASS = /^(?::root|html)?\.(dark|light)$/i;

function classifyPart(part: string): SelectorKind {
  if (ROOT.test(part)) return { kind: "base" };
  const attribute = ATTRIBUTE.exec(part);
  const mode = attribute ? (attribute[1] ?? attribute[2] ?? attribute[3]) : CLASS.exec(part)?.[1].toLowerCase();
  return mode !== undefined && isValidName(mode) ? { kind: "mode", mode } : null;
}

// A selector (list) -> what it means: the base block, one mode's block, or a base block that also names its mode.
function classifySelector(selector: string): SelectorKind {
  const parts = selector.split(",").map((p) => p.trim());
  const kinds = parts.map(classifyPart);
  if (kinds.some((k) => k === null)) return null;
  const modes = [...new Set(kinds.flatMap((k) => (k && k.kind === "mode" ? [k.mode] : [])))];
  const hasBase = kinds.some((k) => k && k.kind === "base");
  if (modes.length === 0) return { kind: "base" };
  if (modes.length > 1) return null;
  return hasBase ? { kind: "base-named", mode: modes[0] } : { kind: "mode", mode: modes[0] };
}

const THEME_AT_RULE = /^@theme(?: (?:inline|static|default|reference))*$/i;
const COLOR_SCHEME = /^@media \(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)$/i;

function collectCss(items: CssItem[], media: string | null, c: Collector): void {
  for (const item of items) {
    if (item.kind === "decl") continue; // loose declarations outside any rule mean nothing
    const prelude = item.prelude;
    if (THEME_AT_RULE.test(prelude)) {
      take(item.items, media, c);
    } else if (/^@layer\b/i.test(prelude)) {
      collectCss(item.items, media, c);
    } else if (COLOR_SCHEME.test(prelude)) {
      const mode = (COLOR_SCHEME.exec(prelude) as RegExpExecArray)[1].toLowerCase();
      collectCss(item.items, mode, c);
    } else if (prelude.startsWith("@")) {
      if (hasDeclarations(item.items)) c.skip("unsupported-block");
    } else {
      const selector = classifySelector(prelude);
      if (selector === null || (media !== null && selector.kind !== "base")) {
        if (hasDeclarations(item.items)) c.skip("unsupported-block");
      } else if (selector.kind === "base") {
        take(item.items, media, c);
      } else {
        if (selector.kind === "base-named") c.baseName = selector.mode;
        take(item.items, selector.mode, c);
      }
    }
  }
}

// Reads the declarations directly inside one rule into entries for `mode` (null = base). A rule nested inside a
// rule (CSS nesting) is not read; if it holds variables that is reported.
function take(items: CssItem[], mode: string | null, c: Collector): void {
  for (const item of items) {
    if (item.kind === "rule") {
      if (hasDeclarations(item.items)) c.skip("unsupported-block");
      continue;
    }
    const alias = /^var\(\s*--([A-Za-z0-9_-]+)\s*\)$/.exec(item.value);
    c.entries.push({ name: item.name, mode, value: alias ? `{${alias[1]}}` : item.value });
  }
}

/** Reads CSS custom properties (see the header of this file for which rules count). */
export function importCss(text: string, options: ImportOptions = {}): ImportResult {
  const problem = checkText(text);
  if (problem) return problem;
  const c = new Collector();
  const source = text.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, " ");
  let position = 0;
  // A stray `}` at the top level ends a pass early; keep reading after it.
  for (;;) {
    const { items, end } = parseCss(source, position, 0, c);
    if (c.tooDeep) return { ok: false, error: "too-deep" };
    collectCss(items, null, c);
    if (end >= source.length) break;
    position = end + 1;
  }
  return build(c, options);
}

// ---------- 6. JSON ----------

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const get = (o: Record<string, unknown>, key: string): unknown => (Object.hasOwn(o, key) ? o[key] : undefined);

// "fgSoft" -> "fg-soft", "Fg Soft" -> "fg-soft". A name that is already legal is left exactly as it is (so
// `text-xs--line-height` survives).
// (`legal` is a plain boolean test: `isValidName` is a type guard, and its "false" branch would make TypeScript
// think a string that failed the test is not a string at all.)
const legal = (name: string): boolean => isValidName(name);
function normalizeSegment(segment: string): string {
  if (legal(segment)) return segment;
  return segment
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
const joinPath = (path: string[]): string => path.map(normalizeSegment).filter((s) => s.length > 0).join("-");

// `{color.fg.soft}` -> `{color-fg-soft}`; anything else is returned unchanged.
function jsonAlias(value: string): string {
  const match = /^\{([^{}]+)\}$/.exec(value);
  return match ? `{${joinPath(match[1].split("."))}}` : value;
}

const lengthText = (v: unknown): string | null => {
  if (typeof v === "string") return v;
  if (isRecord(v) && typeof v.value === "number" && typeof v.unit === "string") return `${v.value}${v.unit}`;
  return null;
};

function colorText(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (!isRecord(v) || v.colorSpace !== "srgb" || !Array.isArray(v.components) || v.components.length !== 3) return null;
  if (!v.components.every((n) => typeof n === "number")) return null;
  const [r, g, b] = v.components.map((n: number) => Math.round(Math.min(1, Math.max(0, n)) * 255));
  const alpha = typeof v.alpha === "number" ? Math.min(1, Math.max(0, v.alpha)) : 1;
  return alpha < 1 ? `rgba(${r}, ${g}, ${b}, ${alpha})` : `rgb(${r}, ${g}, ${b})`;
}

function shadowLayer(v: unknown): string | null {
  if (!isRecord(v)) return null;
  const parts = [lengthText(v.offsetX), lengthText(v.offsetY), lengthText(v.blur), lengthText(v.spread ?? "0"), colorText(v.color)];
  if (parts.some((p) => p === null)) return null;
  return `${v.inset === true ? "inset " : ""}${parts.join(" ")}`;
}

// (A plain string family list is handled before this is called, like every string value.)
function familyText(v: unknown): string | null {
  if (!Array.isArray(v) || v.length === 0 || !v.every((f) => typeof f === "string")) return null;
  return v.map((f: string) => (/^[A-Za-z][A-Za-z0-9_-]*$/.test(f) ? f : `"${f}"`)).join(", ");
}

// A duration in the format's object form, `{ "value": 200, "unit": "ms" }` (the string form "200ms" is handled before
// this is called, like every string value). Only `ms` and `s`; the validator later checks the range.
function durationText(v: unknown): string | null {
  if (!isRecord(v) || typeof v.value !== "number" || !Number.isFinite(v.value) || (v.unit !== "ms" && v.unit !== "s")) return null;
  return `${v.value}${v.unit}`;
}

// An easing curve is four numbers in the format: `[x1, y1, x2, y2]` -> `cubic-bezier(x1, y1, x2, y2)`. The validator
// later checks the x values are between 0 and 1.
function bezierText(v: unknown): string | null {
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  return `cubic-bezier(${v.join(", ")})`;
}

// The JSON `$type` names we understand are exactly our own type names.
const isOurType = (t: unknown): t is TokenType => typeof t === "string" && (TOKEN_TYPES as readonly string[]).includes(t);

// One JSON `$value` -> CSS text for the token's type, or null when it is not a shape we can read.
function jsonValueText(type: TokenType | undefined, value: unknown): string | null {
  if (typeof value === "string") return jsonAlias(value);
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null;
  switch (type) {
    case "color":
      return colorText(value);
    case "dimension":
      return lengthText(value);
    case "fontFamily":
      return familyText(value);
    case "shadow": {
      const layers = (Array.isArray(value) ? value : [value]).map(shadowLayer);
      return layers.length > 0 && layers.every((l) => l !== null) ? layers.join(", ") : null;
    }
    case "duration":
      return durationText(value);
    case "cubicBezier":
      return bezierText(value);
    default:
      return null;
  }
}

function walkJson(node: Record<string, unknown>, path: string[], inherited: unknown, depth: number, c: Collector): void {
  if (depth > MAX_DEPTH) {
    c.tooDeep = true;
    return;
  }
  const ownType = get(node, "$type");
  const type = ownType !== undefined ? ownType : inherited;

  if (Object.hasOwn(node, "$value")) {
    jsonToken(node, path, type, c);
    return;
  }
  for (const key of Object.keys(node)) {
    const child = node[key];
    if (key.startsWith("$") || !isRecord(child)) continue;
    walkJson(child, [...path, key], type, depth + 1, c);
  }
}

function jsonToken(node: Record<string, unknown>, path: string[], rawType: unknown, c: Collector): void {
  const name = joinPath(path);
  // A `$type` we don't support (typography, transition, border, ...) is reported, never guessed at.
  if (rawType !== undefined && !isOurType(rawType)) {
    c.skip("unsupported-type", name);
    return;
  }
  const type = rawType === undefined ? undefined : (rawType as TokenType); // checked just above
  const description = get(node, "$description");
  const extra = {
    ...(type !== undefined && { type }),
    ...(isValidLabel(description, MAX_DESCRIPTION_LENGTH) && { description }),
  };
  const extensions = get(node, "$extensions");
  // Our exporter marks a token that has NO value in the base mode (the format requires a `$value`, so it writes the
  // first mode's value there as well). Such a `$value` is not the base mode's value and must not become one.
  const ours = isRecord(extensions) ? get(extensions, EXTENSION_KEY) : undefined;
  const baseUnset = isRecord(ours) && ours.baseUnset === true;
  if (!baseUnset) {
    const base = jsonValueText(type, node.$value);
    if (base === null) c.skip("unsupported-value", name);
    else c.entries.push({ name, mode: null, value: base, ...extra });
  }

  const modeValues = isRecord(extensions) ? get(extensions, "mode") : undefined;
  if (!isRecord(modeValues)) return;
  for (const mode of Object.keys(modeValues)) {
    if (!isValidName(mode)) {
      c.skip("bad-name", undefined, mode);
      continue;
    }
    const text = jsonValueText(type, modeValues[mode]);
    if (text === null) c.skip("unsupported-value", name, mode);
    else c.entries.push({ name, mode, value: text, ...extra });
  }
}

// Our exporter's marker: the set's name and its modes in order (the first is the base).
function readExtension(root: Record<string, unknown>, c: Collector): void {
  const extensions = get(root, "$extensions");
  const ours = isRecord(extensions) ? get(extensions, EXTENSION_KEY) : undefined;
  if (!isRecord(ours)) return;
  if (isValidLabel(ours.name, MAX_SET_NAME_LENGTH)) c.setName = ours.name;
  const modes = ours.modes;
  if (Array.isArray(modes) && modes.length > 0 && modes.every(isValidName) && new Set(modes).size === modes.length) {
    c.declaredModes = modes;
  }
}

/** Reads design tokens JSON (the W3C format, with `$extensions.mode` for per-mode values). */
export function importTokensJson(text: string, options: ImportOptions = {}): ImportResult {
  const problem = checkText(text);
  if (problem) return problem;
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return { ok: false, error: "not-json" };
  }
  if (!isRecord(root)) return { ok: false, error: "nothing-found" };
  const c = new Collector();
  readExtension(root, c);
  walkJson(root, [], undefined, 0, c);
  if (c.tooDeep) return { ok: false, error: "too-deep" };
  return build(c, options);
}

// ---------- 7. Entry points ----------

function checkText(text: string): { ok: false; error: ImportErrorCode } | null {
  if (text.trim().length === 0) return { ok: false, error: "empty" };
  if (new TextEncoder().encode(text).length > MAX_INPUT_BYTES) return { ok: false, error: "too-large" };
  return null;
}

/** Reads either format: text that starts with `{` is JSON, anything else is CSS. */
export function importTokens(text: string, options: ImportOptions = {}): ImportResult {
  return text.trimStart().startsWith("{") ? importTokensJson(text, options) : importCss(text, options);
}
