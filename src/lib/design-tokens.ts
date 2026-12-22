// The token model of the interactive design tools (/resources/design-tools): what a "design system" IS as data,
// and the ONE validator every token set passes through.
//
// THE MODEL, in one paragraph. A TOKEN SET has a name, a list of MODES and a list of TOKENS. A token has a flat
// kebab-case name (`color-fg`, `radius-md`: exactly the CSS custom property name without the leading `--`), a TYPE,
// and one value per mode. A mode is a named variation of the whole system: "light" and "dark" for most systems,
// "worker" and "corporate" for NotLinkedIn's own two looks. The FIRST mode is the BASE: a token with no value in
// another mode inherits its base value, exactly like a CSS override block (`[data-side="corporate"] { ... }`) only
// overrides some of the variables. A token may exist in only some modes (NotLinkedIn's `glass` colours exist only on
// the corporate side); in a mode where it has no value, it is "unset".
//
// TYPES follow the W3C Design Tokens format (`$type`) names so the JSON export and import line up: color, dimension,
// fontFamily, fontWeight, number, `shadow`, and the two MOTION types the motion tools (/resources/motion-tools) need:
// `duration` (a CSS time such as `200ms` or `0.2s`, 0 to MAX_DURATION_MS) and `cubicBezier` (an easing curve written as
// CSS `cubic-bezier(x1, y1, x2, y2)`, the x values kept between 0 and 1 as CSS requires). Motion values are stored as
// CSS text like every other type, so the CSS export needs no special case; the JSON exporter writes a curve as the
// format's four-number array and the importer turns that array back into CSS text.
//
// VALUES are plain CSS text, always strings (`"#e2241f"`, `"0.5rem"`, `'"Courier Prime", monospace'`). A value that is
// exactly `{other-token}` is an ALIAS to another token of the same type (the format's own alias syntax); it is
// followed within the same mode. `var(--x)` is never stored: an importer turns a whole-value `var()` into an alias.
//
// WHY ONE STRICT GATE. Token text from an imported design system ends up in `style` attributes and in exported
// files, so it is untrusted. Nothing is ever turned into CSS unless the whole set passed `parseTokenSet`: names are
// kebab-case, every value passes a validator written for its type (not a blocklist: an allow-list of characters
// and shapes), and the limits below cap size. The same idea as `parseBrandKit` for the brand kit.
//
// The set is plain JSON (numbers, strings, arrays, objects) with a `version`, so saving it later is `JSON.stringify`.
//
// Pure: no framework imports, no network, no clock (design-tokens.test.ts).
import { parseColor } from "./color-contrast.ts";

// ---------- 1. Limits and shapes (policy numbers; pinned as literals in the test) ----------

export const TOKEN_TYPES = ["color", "dimension", "fontFamily", "fontWeight", "number", "shadow", "duration", "cubicBezier"] as const;
export type TokenType = (typeof TOKEN_TYPES)[number];

export const TOKEN_SET_VERSION = 1;
export const MAX_TOKENS = 300;
export const MAX_MODES = 4;
export const MAX_NAME_LENGTH = 64; // token and mode names
export const MAX_SET_NAME_LENGTH = 60;
export const MAX_DESCRIPTION_LENGTH = 200;
export const MAX_VALUE_LENGTH = 200;
/** The most text an importer will even look at (100 KB), so a huge paste never reaches a parser. */
export const MAX_INPUT_BYTES = 100_000;
/** The longest duration TOKEN (2 seconds): a token is a step on a UI timing scale, and UI motion longer than this
 *  feels slow. (A whole ad timeline can be longer: that limit lives in motion-spec.ts, not here.) */
export const MAX_DURATION_MS = 2000;
/** How far an easing curve's y values may go: below 0 and above 1 make the "anticipate" and "overshoot" curves
 *  (easings.net's back curves reach about -0.55 and 1.55); further than this is never a sensible UI curve. */
export const MIN_BEZIER_Y = -2;
export const MAX_BEZIER_Y = 3;

export type Token = {
  name: string;
  type: TokenType;
  description?: string;
  /** One value per mode (own property names are mode names). A missing mode inherits the base mode's value. */
  values: Record<string, string>;
};

export type TokenSet = {
  version: typeof TOKEN_SET_VERSION;
  name: string;
  /** The first mode is the base. 1 to MAX_MODES unique names. */
  modes: string[];
  tokens: Token[];
};

// ---------- 2. Names and aliases ----------

// kebab-case, lower case, digits allowed after the first letter. A double dash is allowed INSIDE a name because
// Tailwind itself uses one (`text-xs--line-height`). No leading, trailing or triple dashes.
const NAME = /^[a-z][a-z0-9]*(?:-{1,2}[a-z0-9]+)*$/;

/** Is this a legal token or mode name? (Also the shape of the CSS custom property name without `--`.) */
export function isValidName(name: unknown): name is string {
  return typeof name === "string" && name.length <= MAX_NAME_LENGTH && NAME.test(name);
}

// The set's display name and a token's description: letters, digits, spaces and a little punctuation. No quotes,
// slashes, asterisks or newlines, so the text can sit inside a CSS comment or a JSON string without escaping.
const LABEL = /^[\p{L}\p{N} ._,&()'-]+$/u;
/** Is this acceptable as a set name or a description? (`max` is the length limit; see MAX_SET_NAME_LENGTH.) */
export const isValidLabel = (text: unknown, max: number): text is string =>
  typeof text === "string" && text.length >= 1 && text.length <= max && text === text.trim() && LABEL.test(text);

const ALIAS = /^\{([^{}]*)\}$/;

/** `"{color-fg}"` -> `"color-fg"`. Anything that is not an alias with a legal name -> `null`. */
export function aliasTarget(value: string): string | null {
  const match = ALIAS.exec(value);
  return match && isValidName(match[1]) ? match[1] : null;
}

// ---------- 3. Value validators, one per type ----------

// Every value, whatever its type, must first be "plain safe CSS text". This is an ALLOW-list of characters: letters,
// digits, space and `. , % / + - # ( ) ' " _`. That alone excludes `;` `{` `}` `\` `<` `>` `@` `!` `:` and newlines,
// the characters that could end a declaration, open a block, escape, start a tag or an at-rule, or write `javascript:`.
const SAFE_CHARS = /^[A-Za-z0-9 .,%/+\-#()'"_]+$/;
// Words that are made only of allowed characters but must still never appear: external loads, legacy script hooks,
// a comment marker, and references to other variables (`var()`, `env()`, `attr()`: the only way to point at another token is
// the explicit `{alias}` form, otherwise a value could quietly read the host page's own variables). Checked in lower case.
const FORBIDDEN_WORDS = [
  "url(",
  "image(",
  "image-set(",
  "src(",
  "expression(",
  "var(",
  "env(",
  "attr(",
  "javascript",
  "//", // (`/*` and `*/` need a `*`, which is not an allowed character, so they cannot appear at all)
];
const MAX_PAREN_DEPTH = 4;

// Do the parentheses open and close in order, no deeper than MAX_PAREN_DEPTH?
function balanced(text: string): boolean {
  let depth = 0;
  for (const ch of text) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if (depth < 0 || depth > MAX_PAREN_DEPTH) return false;
  }
  return depth === 0;
}

function isSafeText(text: string): boolean {
  if (text.length === 0 || text.length > MAX_VALUE_LENGTH || text !== text.trim()) return false;
  if (!SAFE_CHARS.test(text) || !balanced(text)) return false;
  const lower = text.toLowerCase();
  return !FORBIDDEN_WORDS.some((word) => lower.includes(word));
}

// Splits at top-level commas or whitespace (ones inside parentheses do not count), trimming each piece.
function splitTop(text: string, by: "comma" | "space"): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of text) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    const isSeparator = depth === 0 && (by === "comma" ? ch === "," : ch === " ");
    if (isSeparator) {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  // Whitespace splitting ignores repeated spaces; comma splitting keeps empty pieces so "a,,b" can be refused.
  return by === "space" ? parts.filter((p) => p.length > 0) : parts;
}

// A number the way CSS writes it: never "1." and never an exponent.
const NUMBER_TEXT = "-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)";
const DIMENSION = new RegExp(`^(${NUMBER_TEXT})(px|rem|em|%|vw|vh|ch)?$`);
const SHADOW_LENGTH = new RegExp(`^(${NUMBER_TEXT})(px|rem|em)?$`);
const PLAIN_NUMBER = new RegExp(`^${NUMBER_TEXT}$`);

const MAX_DIMENSION = 10_000;
const MAX_SHADOW_LENGTH = 1_000;
const MAX_NUMBER = 1_000_000;

// Colour keywords (`red`, `transparent`, `currentcolor`) and the modern colour functions we do not compute with.
const COLOR_KEYWORD = /^[a-z][a-z-]*$/i;
const COLOR_FUNCTION = /^(?:oklch|oklab|lab|lch|hwb|color|color-mix|light-dark)\(/i;

function isColor(value: string): boolean {
  if (!isSafeText(value)) return false;
  // Colours we can read are checked properly (and can have their contrast measured); the rest are allowed as text.
  return parseColor(value) !== null || COLOR_KEYWORD.test(value) || COLOR_FUNCTION.test(value);
}

function isDimension(value: string): boolean {
  if (!isSafeText(value)) return false;
  const match = DIMENSION.exec(value);
  if (!match) return false;
  const n = Number(match[1]);
  // A bare number is valid CSS only for zero ("0"), never for "16".
  if (match[2] === undefined && n !== 0) return false;
  return Math.abs(n) <= MAX_DIMENSION;
}

function isNumber(value: string): boolean {
  return isSafeText(value) && PLAIN_NUMBER.test(value) && Math.abs(Number(value)) <= MAX_NUMBER;
}

const WEIGHT_KEYWORDS = ["normal", "bold", "bolder", "lighter"];
function isFontWeight(value: string): boolean {
  if (!isSafeText(value)) return false;
  if (WEIGHT_KEYWORDS.includes(value)) return true;
  return /^\d{1,4}$/.test(value) && Number(value) >= 1 && Number(value) <= 1000;
}

const MAX_FAMILIES = 12;
// A family is a quoted name or a run of plain words. Only letters, digits, space, `_` and `-` inside a name.
const FAMILY = /^(?:"[A-Za-z0-9 _-]{1,50}"|'[A-Za-z0-9 _-]{1,50}'|[A-Za-z][A-Za-z0-9_-]*(?: [A-Za-z0-9_-]+)*)$/;
function isFontFamily(value: string): boolean {
  // No parentheses can pass FAMILY below (they are not in its alphabet), so `var(--font-x)` and friends are refused here.
  if (!isSafeText(value)) return false;
  const families = splitTop(value, "comma");
  return families.length <= MAX_FAMILIES && families.every((f) => FAMILY.test(f));
}

const MAX_SHADOW_LAYERS = 6;
// One layer: an optional `inset`, two to four lengths (x, y, blur, spread) and at most one colour, in any order.
function isShadowLayer(layer: string): boolean {
  let lengths = 0;
  let colors = 0;
  let insets = 0;
  for (const part of splitTop(layer, "space")) {
    if (part === "inset") insets += 1;
    else if (isShadowLength(part)) lengths += 1;
    else if (isColor(part)) colors += 1;
    else return false;
  }
  return insets <= 1 && colors <= 1 && lengths >= 2 && lengths <= 4;
}
function isShadowLength(part: string): boolean {
  const match = SHADOW_LENGTH.exec(part);
  if (!match) return false;
  const n = Number(match[1]);
  if (match[2] === undefined && n !== 0) return false;
  return Math.abs(n) <= MAX_SHADOW_LENGTH;
}
function isShadow(value: string): boolean {
  if (!isSafeText(value)) return false;
  if (value === "none") return true;
  const layers = splitTop(value, "comma");
  return layers.length <= MAX_SHADOW_LAYERS && layers.every(isShadowLayer);
}

// ---------- Motion values (duration and cubicBezier) ----------

// A CSS time: a non-negative number and `ms` or `s`. A bare number is NOT a time in CSS (unlike a length, not even 0).
const DURATION = /^((?:\d+(?:\.\d+)?|\.\d+))(ms|s)$/;

/**
  A duration token's value in milliseconds (`"200ms"` -> 200, `"0.25s"` -> 250), or `null` for anything that is not a
  CSS time between 0 and MAX_DURATION_MS. Shared by the validator and the motion tools so they can never disagree.
*/
export function durationMs(value: string): number | null {
  const match = DURATION.exec(value);
  if (!match) return null;
  // Rounded to a thousandth of a millisecond so "0.1s" is exactly 100, not 100.00000000000001.
  const ms = Math.round(Number(match[1]) * (match[2] === "s" ? 1000 : 1) * 1000) / 1000;
  return ms <= MAX_DURATION_MS ? ms : null;
}

function isDuration(value: string): boolean {
  return isSafeText(value) && durationMs(value) !== null;
}

const BEZIER_NUMBER = "\\s*(-?(?:\\d+(?:\\.\\d+)?|\\.\\d+))\\s*";
const BEZIER = new RegExp(`^cubic-bezier\\(${BEZIER_NUMBER},${BEZIER_NUMBER},${BEZIER_NUMBER},${BEZIER_NUMBER}\\)$`);

/** The four control numbers of a CSS curve. */
export type BezierPoints = readonly [x1: number, y1: number, x2: number, y2: number];

/**
  `"cubic-bezier(0.2, 0, 0, 1)"` -> `[0.2, 0, 0, 1]`, or `null` when the text is not that shape, an x value is outside
  0 to 1 (CSS itself rejects that curve) or a y value is outside MIN_BEZIER_Y to MAX_BEZIER_Y.
*/
export function bezierPoints(value: string): BezierPoints | null {
  const match = BEZIER.exec(value);
  if (!match) return null;
  const [x1, y1, x2, y2] = match.slice(1, 5).map(Number);
  const xOk = (x: number) => x >= 0 && x <= 1;
  const yOk = (y: number) => y >= MIN_BEZIER_Y && y <= MAX_BEZIER_Y;
  return xOk(x1) && xOk(x2) && yOk(y1) && yOk(y2) ? [x1, y1, x2, y2] : null;
}

function isCubicBezier(value: string): boolean {
  return isSafeText(value) && bezierPoints(value) !== null;
}

const VALIDATORS: Record<TokenType, (value: string) => boolean> = {
  color: isColor,
  dimension: isDimension,
  fontFamily: isFontFamily,
  fontWeight: isFontWeight,
  number: isNumber,
  shadow: isShadow,
  duration: isDuration,
  cubicBezier: isCubicBezier,
};

/** Is `value` an acceptable LITERAL (not an alias) for a token of this type? */
export function isValidValue(type: TokenType, value: unknown): value is string {
  return typeof value === "string" && VALIDATORS[type](value);
}

// ---------- 4. The gate: parseTokenSet ----------

export type TokenErrorCode =
  | "not-a-token-set"
  | "bad-version"
  | "bad-set-name"
  | "bad-modes"
  | "too-many-modes"
  | "too-many-tokens"
  | "bad-token"
  | "bad-token-name"
  | "duplicate-token"
  | "bad-type"
  | "bad-description"
  | "no-values"
  | "unknown-mode"
  | "bad-value"
  | "alias-missing"
  | "alias-type"
  | "alias-cycle";

// One plain sentence per failure, naming the limit. Numbers come from the same constants the validator uses, so a
// message can never disagree with the rule. Never contains text from the input.
export const TOKEN_ERRORS: Record<TokenErrorCode, string> = Object.assign(Object.create(null), {
  "not-a-token-set": "That is not a design token set.",
  "bad-version": `This token set is from a different version of the tool (this one reads version ${TOKEN_SET_VERSION}).`,
  "bad-set-name": `The set name must be 1 to ${MAX_SET_NAME_LENGTH} letters, numbers, spaces or . _ , & ( ) ' -`,
  "bad-modes": `A set needs 1 to ${MAX_MODES} different modes, each a lower-case name like "light" or "dark".`,
  "too-many-modes": `A set can have at most ${MAX_MODES} modes.`,
  "too-many-tokens": `A set can have at most ${MAX_TOKENS} tokens.`,
  "bad-token": "A token is missing its name, type or values.",
  "bad-token-name": `A token name must be lower-case letters, digits and dashes (like color-fg), up to ${MAX_NAME_LENGTH} characters.`,
  "duplicate-token": "Two tokens have the same name.",
  "bad-type": `A token type must be one of: ${TOKEN_TYPES.join(", ")}.`,
  "bad-description": `A description must be 1 to ${MAX_DESCRIPTION_LENGTH} letters, numbers, spaces or . _ , & ( ) ' -`,
  "no-values": "A token needs a value in at least one mode.",
  "unknown-mode": "A token has a value for a mode the set does not have.",
  "bad-value": "A token has a value that is not valid for its type.",
  "alias-missing": "A token points to another token that does not exist.",
  "alias-type": "A token points to a token of a different type.",
  "alias-cycle": "Some tokens point to each other in a circle.",
});

// `Object.hasOwn` so a code like "constructor" finds nothing (the same habit as every message table in this app).
export function tokenErrorMessage(code: string): string | undefined {
  return Object.hasOwn(TOKEN_ERRORS, code) ? TOKEN_ERRORS[code as TokenErrorCode] : undefined;
}

export type ParseResult =
  | { ok: true; set: TokenSet }
  | {
      ok: false;
      error: TokenErrorCode;
      /** The token the error is about, only when its name is itself legal (so it is safe to show). */
      token?: string;
      /** The mode the error is about, only when it is a legal name. */
      mode?: string;
    };

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const fail = (error: TokenErrorCode, token?: string, mode?: string): ParseResult => ({
  ok: false,
  error,
  ...(token !== undefined && { token }),
  ...(mode !== undefined && { mode }),
});

/**
  The only way to get a `TokenSet` from data you don't control (an import, a pasted file, saved JSON).

  Returns a CLEAN COPY holding only the known fields, so extra properties in the input can never travel into an
  export. Checks, in this order: shape and version, set name, modes, token count, then per token: name, duplicate,
  type, description, values (each mode known, each value an alias or a valid literal), and finally that every alias
  resolves in every mode (target exists, same type, no cycles).
*/
export function parseTokenSet(input: unknown): ParseResult {
  if (!isRecord(input)) return fail("not-a-token-set");
  if (input.version !== TOKEN_SET_VERSION) return fail("bad-version");
  if (!isValidLabel(input.name, MAX_SET_NAME_LENGTH)) return fail("bad-set-name");

  const rawModes = input.modes;
  if (!Array.isArray(rawModes) || rawModes.length < 1) return fail("bad-modes");
  if (rawModes.length > MAX_MODES) return fail("too-many-modes");
  if (!rawModes.every(isValidName) || new Set(rawModes).size !== rawModes.length) return fail("bad-modes");
  const modes: string[] = [...rawModes];

  const rawTokens = input.tokens;
  if (!Array.isArray(rawTokens)) return fail("not-a-token-set");
  if (rawTokens.length > MAX_TOKENS) return fail("too-many-tokens");

  const tokens: Token[] = [];
  const seen = new Set<string>();
  for (const raw of rawTokens) {
    if (!isRecord(raw)) return fail("bad-token");
    if (!isValidName(raw.name)) return fail("bad-token-name");
    const name = raw.name;
    if (seen.has(name)) return fail("duplicate-token", name);
    seen.add(name);

    if (typeof raw.type !== "string" || !(TOKEN_TYPES as readonly string[]).includes(raw.type)) {
      return fail("bad-type", name);
    }
    const type = raw.type as TokenType;

    let description: string | undefined;
    if (raw.description !== undefined) {
      if (!isValidLabel(raw.description, MAX_DESCRIPTION_LENGTH)) return fail("bad-description", name);
      description = raw.description;
    }

    if (!isRecord(raw.values)) return fail("bad-token", name);
    const given = Object.keys(raw.values);
    if (given.length === 0) return fail("no-values", name);
    const values: Record<string, string> = {};
    // Walk the SET's modes (not the input's keys) so the copy is in mode order and a stray key can't sneak in.
    for (const key of given) {
      if (!modes.includes(key)) return fail("unknown-mode", name, isValidName(key) ? key : undefined);
    }
    for (const mode of modes) {
      if (!Object.hasOwn(raw.values, mode)) continue;
      const value = raw.values[mode];
      const target = typeof value === "string" ? aliasTarget(value) : null;
      if (target === null && !isValidValue(type, value)) return fail("bad-value", name, mode);
      values[mode] = value as string;
    }

    tokens.push({ name, type, ...(description !== undefined && { description }), values });
  }

  const set: TokenSet = { version: TOKEN_SET_VERSION, name: input.name, modes, tokens };

  // Aliases are checked last because they point at other tokens, which must all exist first.
  const byName = indexTokens(tokens);
  for (const token of tokens) {
    for (const mode of modes) {
      const walked = walk(byName, token, mode, modes[0]);
      if (walked.status === "missing") return fail("alias-missing", token.name, mode);
      if (walked.status === "type") return fail("alias-type", token.name, mode);
      if (walked.status === "cycle") return fail("alias-cycle", token.name, mode);
    }
  }
  return { ok: true, set };
}

// ---------- 5. Reading values (with inheritance and aliases) ----------

function indexTokens(tokens: readonly Token[]): Map<string, Token> {
  return new Map(tokens.map((t) => [t.name, t]));
}

// A token's own value in a mode, or `undefined` (own property only, so a mode called "constructor" is safe).
function own(token: Token, mode: string): string | undefined {
  return Object.hasOwn(token.values, mode) ? token.values[mode] : undefined;
}

type Walk =
  | { status: "ok"; value: string }
  | { status: "unset" }
  | { status: "missing" }
  | { status: "type" }
  | { status: "cycle" };

// Follows a token's value in one mode to a literal: its own value, else the base mode's, and through aliases (each
// hop reads the target in the SAME mode, with the same base fallback). Stops on a missing target, a type change or
// a cycle; "unset" means the chain reached a token with no value in this mode or the base.
function walk(byName: Map<string, Token>, start: Token, mode: string, base: string): Walk {
  const visited = new Set<string>();
  let token = start;
  for (;;) {
    if (visited.has(token.name)) return { status: "cycle" };
    visited.add(token.name);
    const value = own(token, mode) ?? own(token, base);
    if (value === undefined) return { status: "unset" };
    const target = aliasTarget(value);
    if (target === null) return { status: "ok", value };
    const next = byName.get(target);
    if (next === undefined) return { status: "missing" };
    if (next.type !== start.type) return { status: "type" };
    token = next;
  }
}

function checkMode(set: TokenSet, mode: string): void {
  if (!set.modes.includes(mode)) throw new RangeError("this token set has no such mode");
}

/**
  The final literal value of one token in one mode, with inheritance and aliases followed, or `undefined` when the
  token doesn't exist or has no value there ("unset"). Throws `RangeError` for a mode the set doesn't have (a bug in
  the caller, not bad data). The set must have passed `parseTokenSet`.
*/
export function resolveValue(set: TokenSet, tokenName: string, mode: string): string | undefined {
  checkMode(set, mode);
  const byName = indexTokens(set.tokens);
  const token = byName.get(tokenName);
  if (token === undefined) return undefined;
  const walked = walk(byName, token, mode, set.modes[0]);
  return walked.status === "ok" ? walked.value : undefined;
}

/** Every token's final value in one mode, as a map (tokens that are unset in the mode are left out). */
export function resolveMode(set: TokenSet, mode: string): Map<string, string> {
  checkMode(set, mode);
  const byName = indexTokens(set.tokens);
  const resolved = new Map<string, string>();
  for (const token of set.tokens) {
    const walked = walk(byName, token, mode, set.modes[0]);
    if (walked.status === "ok") resolved.set(token.name, walked.value);
  }
  return resolved;
}
