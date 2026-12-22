// Exporters for the design tools: a `TokenSet` as text another tool can read.
//
//   toCssVariables  CSS custom properties: `:root, [data-theme="<base>"] { ... }` for the base mode and one
//                   `[data-theme="<mode>"] { ... }` block per other mode.
//   toTokensJson    design tokens JSON (the W3C format), with `$extensions.mode` for per-mode values.
//   toTailwindTheme Tailwind CSS v4: an `@theme { ... }` block for the base mode, plus the same per-mode blocks.
//
// WHY THIS IS SAFE. Token text came from an untrusted import or a text field, and here it becomes CSS and JSON that
// people paste into their own projects. So every exporter first runs the set through `parseTokenSet` (the one gate:
// kebab-case names, allow-listed value characters, no `url()` / `var()` / `;` / braces, size limits) and THROWS if it
// fails, whatever the caller thinks it holds. Only the clean copy that comes back is written out. Mode names are
// kebab-case too, so they are safe inside a quoted attribute selector.
//
// ROUND TRIPS (each is a test). JSON carries everything: the set name, the mode names and order (even a mode with no
// values), every type (CSS can't say "this 0 is a number, not a length") and tokens that have no base value. CSS
// and Tailwind carry the names, values and aliases; types are worked out again on import from the value and the
// name (so a number whose value is `0` comes back as a length), and descriptions, a mode with no values and the
// set's name are not stored (the caller passes the name). A selector list `:root, [data-theme="<base>"]`
// is how CSS keeps the BASE MODE's name; the Tailwind `@theme` block has no selector, so its base is called `light`
// or `dark` or `base` on re-import (see design-tokens-import.ts).
//
// Pure: no framework imports, no network, no clock (design-tokens-export.test.ts).
import { EXTENSION_KEY } from "./design-tokens-import.ts";
import { aliasTarget, bezierPoints, parseTokenSet, type Token, type TokenSet } from "./design-tokens.ts";

// ---------- 1. Shared ----------

// The one gate. Throws (a bug in the caller, not bad user data: the UI only ever holds sets that passed it).
function checked(input: TokenSet): TokenSet {
  const result = parseTokenSet(input);
  if (!result.ok) throw new RangeError(`not a valid token set (${result.error}): refusing to export it`);
  return result.set;
}

const own = (token: Token, mode: string): string | undefined =>
  Object.hasOwn(token.values, mode) ? token.values[mode] : undefined;

// An alias `{color-fg}` is written as the CSS variable it means.
function cssValue(value: string): string {
  const target = aliasTarget(value);
  return target === null ? value : `var(--${target})`;
}

// `selector { --a: v; ... }` with the tokens that have their OWN value in `mode`. An empty block is still written.
function block(selector: string, set: TokenSet, mode: string): string {
  const lines: string[] = [];
  for (const token of set.tokens) {
    const value = own(token, mode);
    if (value !== undefined) lines.push(`  --${token.name}: ${cssValue(value)};\n`);
  }
  return `${selector} {\n${lines.join("")}}`;
}

// The base block, then one block per other mode, separated by a blank line, with a final newline.
function render(header: string[], baseSelector: string, set: TokenSet): string {
  const [base, ...others] = set.modes;
  const blocks = [block(baseSelector, set, base), ...others.map((mode) => block(`[data-theme="${mode}"]`, set, mode))];
  return `${header.map((line) => `/* ${line} */\n`).join("")}${blocks.join("\n\n")}\n`;
}

// ---------- 2. CSS custom properties ----------

/**
  CSS custom properties. The base mode goes in `:root, [data-theme="<base>"]` (so the page works by default AND can
  be forced to the base look with the attribute); every other mode is `[data-theme="<mode>"]`, holding only the
  tokens that differ. Aliases become `var(--other)`.
*/
export function toCssVariables(input: TokenSet): string {
  const set = checked(input);
  return render([`${set.name}: design tokens as CSS custom properties.`], `:root, [data-theme="${set.modes[0]}"]`, set);
}

// ---------- 3. Tailwind v4 ----------

/** The theme namespaces Tailwind v4 turns into utility classes (`--color-*` -> `bg-*`, `text-*`, ...). */
export const TAILWIND_NAMESPACES = [
  "color",
  "font",
  "text",
  "font-weight",
  "tracking",
  "leading",
  "breakpoint",
  "container",
  "spacing",
  "radius",
  "shadow",
  "inset-shadow",
  "drop-shadow",
  "blur",
  "perspective",
  "aspect",
  "ease",
  "animate",
] as const;

/** Tokens whose names are in none of Tailwind's namespaces: they become CSS variables but no utility classes. */
export function outsideTailwindNamespaces(input: TokenSet): string[] {
  const set = checked(input);
  return set.tokens
    .map((token) => token.name)
    .filter((name) => !TAILWIND_NAMESPACES.some((ns) => name === ns || name.startsWith(`${ns}-`)));
}

/**
  A Tailwind CSS v4 theme: `@theme { ... }` holds the base mode (these make the utility classes), and the other modes
  are plain `[data-theme="<mode>"]` override blocks (Tailwind's utilities read the variables, so an override
  re-themes everything). A token that has no base value appears only in its mode's block, so it makes no utility.
*/
export function toTailwindTheme(input: TokenSet): string {
  const set = checked(input);
  const outside = outsideTailwindNamespaces(set).length;
  const header = [
    `${set.name}: design tokens for Tailwind CSS v4. Paste after @import "tailwindcss".`,
    ...(outside > 0
      ? [
          outside === 1
            ? "1 token is outside Tailwind's theme namespaces: it becomes a CSS variable, not a utility class."
            : `${outside} tokens are outside Tailwind's theme namespaces: they become CSS variables, not utility classes.`,
        ]
      : []),
  ];
  return render(header, "@theme", set);
}

// ---------- 4. Design tokens JSON ----------

// A token's number as a JSON number when that reads back exactly ("1.45" -> 1.45, but "1.50" stays text).
// An easing curve is written as the format's four-number array (an alias stays `{name}` text).
function jsonValue(token: Token, value: string): string | number | number[] {
  if ((token.type === "number" || token.type === "fontWeight") && String(Number(value)) === value) return Number(value);
  if (token.type === "cubicBezier") {
    const points = bezierPoints(value);
    if (points !== null) return [...points];
  }
  return value;
}

function jsonToken(token: Token, modes: readonly string[]): Record<string, unknown> {
  const baseValue = own(token, modes[0]);
  const owned = modes.filter((mode) => own(token, mode) !== undefined);
  // The format needs a `$value`. With no base value, the first mode that has one stands in, and the marker below
  // tells our importer that it is not the base mode's.
  const shown = baseValue ?? (own(token, owned[0]) as string);
  const perMode = owned.filter((mode) => baseValue === undefined || mode !== modes[0]);
  const extensions: Record<string, unknown> = {};
  if (perMode.length > 0) {
    extensions.mode = Object.fromEntries(perMode.map((mode) => [mode, jsonValue(token, own(token, mode) as string)]));
  }
  if (baseValue === undefined) extensions[EXTENSION_KEY] = { baseUnset: true };
  return {
    $type: token.type,
    $value: jsonValue(token, shown),
    ...(token.description !== undefined && { $description: token.description }),
    ...(perMode.length > 0 || baseValue === undefined ? { $extensions: extensions } : {}),
  };
}

/**
  Design tokens JSON: one flat key per token (`"color-fg": { "$type": ..., "$value": ... }`). The set's name and mode
  order live in a root `$extensions` under a vendor key, per-mode values in each token's `$extensions.mode`. A
  number or font weight that reads back exactly is written as a JSON number, an easing curve as `[x1, y1, x2, y2]`;
  shadows and durations are written as CSS text (`"200ms"`).
*/
export function toTokensJson(input: TokenSet): string {
  const set = checked(input);
  const root = {
    $extensions: { [EXTENSION_KEY]: { name: set.name, modes: set.modes } },
    ...Object.fromEntries(set.tokens.map((token) => [token.name, jsonToken(token, set.modes)])),
  };
  return `${JSON.stringify(root, null, 2)}\n`;
}

// ---------- 5. Choosing a format ----------

export type ExportFormat = "css" | "json" | "tailwind";

/** The formats offered by the tool, in display order, with what a downloaded file needs. */
export const EXPORT_FORMATS: readonly { id: ExportFormat; label: string; extension: string; mime: string }[] = [
  { id: "css", label: "CSS custom properties", extension: ".css", mime: "text/css" },
  { id: "json", label: "Design tokens JSON", extension: ".tokens.json", mime: "application/json" },
  { id: "tailwind", label: "Tailwind CSS v4 theme", extension: ".tailwind.css", mime: "text/css" },
];

/** The set in one of the formats. Throws like the exporters do for a set that did not pass the gate. */
export function exportAs(set: TokenSet, format: ExportFormat): string {
  if (format === "json") return toTokensJson(set);
  return format === "tailwind" ? toTailwindTheme(set) : toCssVariables(set);
}

/**
  A safe file name for a download: the set's name in lower-case kebab-case plus the format's extension
  ("My System (v2)" -> "my-system-v2.css"). A name with no letters or digits becomes "design-tokens".
*/
export function exportFilename(setName: string, format: ExportFormat): string {
  const { extension } = EXPORT_FORMATS.find((f) => f.id === format) as (typeof EXPORT_FORMATS)[number];
  return `${fileSlug(setName)}${extension}`;
}

/** The set's name as a file-name stem: lower-case a-z, 0-9 and single dashes, at most 60 characters, never empty. */
export function fileSlug(setName: string): string {
  const slug = setName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "design-tokens" : slug.slice(0, 60);
}
