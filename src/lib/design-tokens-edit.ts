// Small, pure helpers for the token EDITOR of the design tools (/resources/design-tools): changing one value, reading
// a colour or a length apart so a picker or a slider can show it, and grouping tokens for the panel.
//
// THE RULE for editing: an edit builds the new set and runs it through `parseTokenSet`, the same gate an import
// passes. The person's typing is not more trusted than an imported file: a value that is not valid for the token's
// type, an alias to nowhere, a circle, are all refused the same way, with the same fixed error codes. The UI keeps
// whatever the person typed while it is invalid and only replaces the set when the gate says yes.
//
// No framework imports, no network, no clock (design-tokens-edit.test.ts).
import { parseColor } from "./color-contrast.ts";
import {
  TOKEN_TYPES,
  parseTokenSet,
  type ParseResult,
  type Token,
  type TokenSet,
  type TokenType,
} from "./design-tokens.ts";

// ---------- 1. Editing one value ----------

/**
  Returns the set with one value changed. `value` is the new text for `tokenName` in `mode` (a literal like
  `"#ff0000"` or an alias like `"{color-fg}"`; surrounding spaces are removed), or `null` to remove that mode's own
  value so the token inherits the base mode's again.

  The answer is a `ParseResult`: `{ ok: true, set }` with a clean copy, or the gate's own refusal (for a token or
  mode that does not exist, `bad-token` / `unknown-mode`). The input set is never changed.
*/
export function editToken(set: TokenSet, tokenName: string, mode: string, value: string | null): ParseResult {
  if (!set.modes.includes(mode)) return { ok: false, error: "unknown-mode" };
  if (!set.tokens.some((token) => token.name === tokenName)) return { ok: false, error: "bad-token" };
  const tokens = set.tokens.map((token): Token => {
    if (token.name !== tokenName) return token;
    const values = { ...token.values };
    if (value === null) delete values[mode];
    else values[mode] = value.trim();
    return { ...token, values };
  });
  return parseTokenSet({ ...set, tokens });
}

/** Where a token's value in `mode` comes from: its own value, the base mode's (inherited), or nowhere (unset). */
export function valueSource(token: Token, set: TokenSet, mode: string): "own" | "inherited" | "unset" {
  if (Object.hasOwn(token.values, mode)) return "own";
  // (In the base mode itself, a missing own value means there is nothing to inherit from, so this is "unset" there too.)
  return Object.hasOwn(token.values, set.modes[0]) ? "inherited" : "unset";
}

// ---------- 2. Reading a value so a control can show it ----------

/** A solid colour as `#rrggbb` (what `<input type="color">` needs), or `null` if it can't be written that way. */
export function toHex6(value: string): string | null {
  const color = parseColor(value);
  if (color === null || color.a < 1) return null; // a see-through colour has no six-digit form: the picker stays off
  const byte = (n: number) => n.toString(16).padStart(2, "0");
  return `#${byte(color.r)}${byte(color.g)}${byte(color.b)}`;
}

const DIMENSION = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem|em|%|vw|vh|ch)?$/;

/** `"0.5rem"` -> `{ amount: 0.5, unit: "rem" }`. A bare `0` is read as pixels. Anything else -> `null`. */
export function dimensionParts(value: string): { amount: number; unit: string } | null {
  const match = DIMENSION.exec(value);
  if (!match) return null;
  return { amount: Number(match[1]), unit: match[2] ?? "px" };
}

/** The slider's range for a unit: enough for everyday sizes, while the number box still takes any allowed value. */
export function sliderRange(unit: string): { min: number; max: number; step: number } {
  if (unit === "rem" || unit === "em") return { min: 0, max: 8, step: 0.125 };
  if (unit === "%") return { min: 0, max: 200, step: 1 };
  if (unit === "px") return { min: 0, max: 64, step: 1 };
  return { min: 0, max: 100, step: 1 }; // vw, vh, ch
}

/** `(0.5, "rem")` -> `"0.5rem"`. The amount is rounded to 4 decimals, so a slider never writes 0.30000000000000004. */
export function composeDimension(amount: number, unit: string): string {
  return `${Number(amount.toFixed(4))}${unit}`;
}

// ---------- 3. Grouping for the panel ----------

const GROUP_LABELS: Record<TokenType, string> = {
  color: "Colours",
  dimension: "Sizes and corners",
  fontFamily: "Fonts",
  fontWeight: "Font weights",
  number: "Numbers",
  shadow: "Shadows",
  duration: "Durations",
  cubicBezier: "Easing curves",
};

export type TokenGroup = { type: TokenType; label: string; tokens: Token[] };

/** The set's tokens grouped by type, in a fixed order, keeping the set's order inside a group; empty groups left out. */
export function groupTokens(set: TokenSet): TokenGroup[] {
  return TOKEN_TYPES.map((type) => ({ type, label: GROUP_LABELS[type], tokens: set.tokens.filter((t) => t.type === type) })).filter(
    (group) => group.tokens.length > 0,
  );
}
