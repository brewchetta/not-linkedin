// The Figma export of the design tools: a `TokenSet` as files that Figma's OWN variable import reads (no plugin, no API,
// no account connection). In Figma: open the Variables view, make a collection, drag the files in ("a new mode is
// created for each file you import"), or right-click an existing mode and choose "Import mode".
//
// WHY A SEPARATE EXPORTER, when `toTokensJson` already writes the W3C design tokens format? Figma reads a stricter,
// narrower flavour of that format, and our general JSON would import badly or not at all:
//   1. ONE FILE PER MODE. Figma maps each file to one mode; our JSON keeps all modes in one file under `$extensions.mode`,
//      which Figma ignores.
//   2. EVERY TOKEN IN EVERY FILE. When the files make a new collection, Figma creates a variable only if the token is in
//      ALL the files with the same `$type`. We inherit instead (a mode with no value uses the base's), so here every file
//      spells out the inherited value.
//   3. TYPED VALUES, NOT CSS TEXT. A colour is an object (`colorSpace`, 0-1 `components`, `alpha`, `hex`), a dimension is
//      `{ value, unit: "px" }` (Figma accepts only px), a font family is ONE name (no fallback stack).
//   4. ONLY FIGMA'S TYPES. Figma variables are colours, numbers, strings and booleans. A shadow has no variable type, so
//      it is skipped and listed, never guessed.
// Facts 1-4 come from Figma's help article "Modes for variables" (checked Dec 28 2026); Figma revises it, so if an import
// starts failing, compare that article with the shapes pinned in design-tokens-figma.test.ts.
//
// THE RULE (the same as the importers): never throw on a token we can't convert and never silently lose one. Anything
// left out is listed in `skipped` with a fixed reason code, and the UI shows those codes as fixed sentences.
//
// WHY THIS IS SAFE. Token text is untrusted (it may come from an imported file). Like every other exporter, the set first
// passes `parseTokenSet` (the one gate) and this file THROWS if it doesn't; then every value is rebuilt from parsed
// numbers or from names the gate already restricted, and the file is written with `JSON.stringify`, so nothing from the
// input is pasted into the output as raw text.
//
// Pure: no framework imports, no network, no clock (design-tokens-figma.test.ts).
import { parseColor } from "./color-contrast.ts";
import { aliasTarget, parseTokenSet, type Token, type TokenSet } from "./design-tokens.ts";

// ---------- 1. Policy numbers (pinned as literals in the test) ----------

/** How many px one rem is when a rem length is converted (the browser default; Figma only takes px). */
export const PX_PER_REM = 16;
/** Decimal places kept for a colour channel (0-1). Six is finer than an 8-bit channel (1/255 = 0.0039...) needs. */
const CHANNEL_DECIMALS = 6;

// ---------- 2. Results ----------

export type FigmaSkipReason =
  | "unsupported-type" // shadow: Figma variables have no shadow type
  | "unsupported-color" // a colour keyword or a modern colour function (oklch, color-mix...) we can't turn into sRGB numbers
  | "unsupported-unit" // em, %, vw, vh, ch: relative to something Figma doesn't have
  | "relative-weight" // "bolder" / "lighter": relative to the parent's weight, so it has no number of its own
  | "not-in-every-mode" // no value in some mode, even after inheriting from the base (Figma would drop it anyway)
  | "alias-to-skipped"; // points (perhaps through other aliases) at a token that is skipped for one of the reasons above

/** One fixed sentence per reason, for the UI. Never contains text from the input. */
export const FIGMA_SKIP_REASONS: Record<FigmaSkipReason, string> = Object.assign(Object.create(null), {
  "unsupported-type": "Figma variables have no shadow type.",
  "unsupported-color": "Only hex, rgb() and hsl() colours can be converted for Figma.",
  "unsupported-unit": "Figma lengths must be in px (rem is converted; em, %, vw, vh and ch are not).",
  "relative-weight": "\"bolder\" and \"lighter\" have no fixed weight number.",
  "not-in-every-mode": "It has no value in every mode, and Figma needs one in each.",
  "alias-to-skipped": "It points to a token that couldn't be converted.",
});

/** The sentence for a reason code, looked up with `Object.hasOwn` (a code like "constructor" finds nothing). */
export function figmaSkipMessage(code: string): string | undefined {
  return Object.hasOwn(FIGMA_SKIP_REASONS, code) ? FIGMA_SKIP_REASONS[code as FigmaSkipReason] : undefined;
}

export type FigmaFile = {
  mode: string;
  /** `<mode>.json`: Figma names the new mode after the file, so the file name IS the mode name. */
  filename: string;
  /** The file's JSON text, ending in a newline. */
  text: string;
};

export type FigmaExport = {
  /** One file per mode, in the set's mode order (the base first). */
  files: FigmaFile[];
  /** How many tokens each file holds (every file holds the same tokens). */
  exported: number;
  /** Tokens left out, in the set's token order. */
  skipped: { token: string; reason: FigmaSkipReason }[];
};

// ---------- 3. Converting one literal value ----------

// What a converted token looks like in a file. `$type` is Figma's, which is not always ours (a font weight is a number).
type FigmaToken = { $type: string; $value: unknown; $description?: string };
type Converted = { ok: true; type: string; value: unknown } | { ok: false; reason: FigmaSkipReason };

const round = (n: number, places: number): number => Number(n.toFixed(places));
const hex2 = (channel: number): string => channel.toString(16).padStart(2, "0").toUpperCase();

function convertColor(value: string): Converted {
  const rgba = parseColor(value); // null for keywords (`red`, `transparent`) and oklch()/color-mix()/...
  if (rgba === null) return { ok: false, reason: "unsupported-color" };
  return {
    ok: true,
    type: "color",
    value: {
      colorSpace: "srgb",
      components: [rgba.r, rgba.g, rgba.b].map((c) => round(c / 255, CHANNEL_DECIMALS)),
      alpha: round(rgba.a, CHANNEL_DECIMALS), // `#rrggbbaa` gives alpha as n/255, a long fraction
      // Figma's own example writes upper-case #RRGGBB with the transparency in `alpha`, not in the hex.
      hex: `#${hex2(rgba.r)}${hex2(rgba.g)}${hex2(rgba.b)}`,
    },
  };
}

// The gate allows a number plus px|rem|em|%|vw|vh|ch, or a bare 0.
const LENGTH = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem|em|%|vw|vh|ch)?$/;
function convertDimension(value: string): Converted {
  const match = LENGTH.exec(value) as RegExpExecArray; // the gate guarantees the shape
  const n = Number(match[1]);
  const unit = match[2];
  // A bare value is always 0 (the gate refuses "16" without a unit); 0 is 0 in any unit.
  if (unit === undefined || unit === "px") return { ok: true, type: "dimension", value: { value: n, unit: "px" } };
  // rem is a fixed multiple of the root font size, so it converts at the browser default. em/%/vw... depend on a parent
  // or a screen that a Figma variable doesn't have.
  if (unit === "rem") return { ok: true, type: "dimension", value: { value: round(n * PX_PER_REM, 4), unit: "px" } };
  return { ok: false, reason: "unsupported-unit" };
}

// CSS's own numbers for the two absolute keywords.
const WEIGHT_NUMBERS: Record<string, number> = Object.assign(Object.create(null), { normal: 400, bold: 700 });
function convertFontWeight(value: string): Converted {
  // Figma has no font-weight variable type; a weight is bound to text as a NUMBER variable.
  if (Object.hasOwn(WEIGHT_NUMBERS, value)) return { ok: true, type: "number", value: WEIGHT_NUMBERS[value] };
  if (/^\d+$/.test(value)) return { ok: true, type: "number", value: Number(value) };
  return { ok: false, reason: "relative-weight" };
}

function convertFontFamily(value: string): Converted {
  // Figma takes ONE family name, so the first of the stack (the one the design means; the rest are fallbacks) is kept,
  // without its quotes. The gate allows only letters, digits, space, `_` and `-` inside a family name, and commas
  // between families never appear inside one, so a plain split is exact here.
  const first = value.split(",")[0].trim().replace(/^["']|["']$/g, "");
  return { ok: true, type: "fontFamily", value: first };
}

function convertLiteral(token: Token, value: string): Converted {
  switch (token.type) {
    case "color":
      return convertColor(value);
    case "dimension":
      return convertDimension(value);
    case "number":
      return { ok: true, type: "number", value: Number(value) };
    case "fontWeight":
      return convertFontWeight(value);
    case "fontFamily":
      return convertFontFamily(value);
    case "shadow":
      return { ok: false, reason: "unsupported-type" };
  }
}

// ---------- 4. The whole set ----------

const own = (token: Token, mode: string): string | undefined =>
  Object.hasOwn(token.values, mode) ? token.values[mode] : undefined;

/** Figma's `$type` for each of our types (fixed, so an alias and its target always agree). */
const FIGMA_TYPE: Record<Token["type"], string> = {
  color: "color",
  dimension: "dimension",
  number: "number",
  fontWeight: "number",
  fontFamily: "fontFamily",
  shadow: "", // never written: every shadow is skipped
};

/**
  The set as one Figma variables file per mode. Every file lists the same tokens (Figma's rule for a new collection):
  a token's value in a mode is its own value there, else the base mode's (our inheritance, spelled out). An alias
  `{color-fg}` stays an alias, which Figma keeps as a linked variable. Throws `RangeError` for a set that did not pass
  the gate (a bug in the caller: the UI only ever holds sets that passed it).
*/
export function toFigmaVariables(input: TokenSet): FigmaExport {
  const checked = parseTokenSet(input);
  if (!checked.ok) throw new RangeError(`not a valid token set (${checked.error}): refusing to export it`);
  const set = checked.set;
  const base = set.modes[0];

  // Pass 1: every token's value in every mode, or the reason it can't go. Aliases are put aside for pass 2, because
  // whether they can go depends on their targets.
  const reasons = new Map<string, FigmaSkipReason>();
  const literal = new Map<string, Map<string, unknown>>(); // token -> mode -> Figma value (aliases: "{target}")
  const pointsAt = new Map<string, Set<string>>(); // token -> the tokens its aliases point at directly
  for (const token of set.tokens) {
    const perMode = new Map<string, unknown>();
    const targets = new Set<string>();
    for (const mode of set.modes) {
      const value = own(token, mode) ?? own(token, base);
      if (value === undefined) {
        reasons.set(token.name, "not-in-every-mode");
        break;
      }
      const target = aliasTarget(value);
      if (target !== null) {
        targets.add(target);
        perMode.set(mode, `{${target}}`);
        continue;
      }
      const converted = convertLiteral(token, value);
      if (!converted.ok) {
        reasons.set(token.name, converted.reason);
        break;
      }
      perMode.set(mode, converted.value);
    }
    literal.set(token.name, perMode);
    pointsAt.set(token.name, targets);
  }

  // Pass 2: an alias to a skipped token is skipped too, and so is an alias to THAT alias. Repeat until nothing changes
  // (the gate refused cycles, so this ends; at most one round per token).
  for (let changed = true; changed; ) {
    changed = false;
    for (const token of set.tokens) {
      if (reasons.has(token.name)) continue;
      for (const target of pointsAt.get(token.name) as Set<string>) {
        if (reasons.has(target)) {
          reasons.set(token.name, "alias-to-skipped");
          changed = true;
          break;
        }
      }
    }
  }

  const kept = set.tokens.filter((token) => !reasons.has(token.name));
  const files = set.modes.map((mode): FigmaFile => {
    const body: Record<string, FigmaToken> = {};
    for (const token of kept) {
      body[token.name] = {
        $type: FIGMA_TYPE[token.type],
        $value: (literal.get(token.name) as Map<string, unknown>).get(mode),
        ...(token.description !== undefined && { $description: token.description }),
      };
    }
    return { mode, filename: `${mode}.json`, text: `${JSON.stringify(body, null, 2)}\n` };
  });

  return {
    files,
    exported: kept.length,
    skipped: set.tokens.filter((t) => reasons.has(t.name)).map((t) => ({ token: t.name, reason: reasons.get(t.name) as FigmaSkipReason })),
  };
}
