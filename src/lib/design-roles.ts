// ROLES: the bridge between ANY design system's token names and the fixed set of things the preview components draw.
//
// THE PROBLEM. The tool must work with whatever tokens a person imports (`--color-fg`, `--foreground`, `--text`, ...),
// but a preview button needs to know "which colour is the label on the main button". So the preview is written
// against a short, fixed list of ROLES (`surface`, `text`, `accent`, `on-accent`, `radius`, ...), and a ROLE MAP says
// which token plays each role. This file:
//   1. lists the roles, each with a neutral fallback value and the usual token names it goes by;
//   2. GUESSES a role map from token names (`guessRoleMap`), which the person can then correct;
//   3. turns a set + mode + role map into the `--dt-<role>` CSS variables the preview stage reads (`previewVars`);
//   4. lists the CONTRAST PAIRS a design system must get right (text on its background, label on the button...) and
//      measures each one (`contrastRows`), with the project's words for the verdict.
//
// A role with no token ("unmapped") or whose token has no value in the current mode ("unset") is drawn with its
// FALLBACK so the preview still works, and is reported as such; contrast pairs that involve it are NOT measured
// (a contrast against a made-up fallback would mean nothing).
//
// The hover state of the main button is deliberately not a role: a hover colour only makes sense with its own label
// colour (NotLinkedIn's worker look swaps to paper text on an ink hover), and a pair we can't know would give false
// failures. The preview darkens the button a little on hover instead.
//
// Every value here comes from a set that passed `parseTokenSet`, or from the constants below, so a value is always
// safe to hand to CSS. Pure: no framework imports (design-roles.test.ts).
import { contrastBetween, verdict, type TextSize, type Verdict } from "./color-contrast.ts";
import { resolveMode, type TokenSet, type TokenType } from "./design-tokens.ts";

// ---------- 1. The roles ----------

export type RoleId =
  | "surface"
  | "surface-raised"
  | "text"
  | "text-soft"
  | "placeholder"
  | "border"
  | "accent"
  | "on-accent"
  | "link"
  | "emphasis"
  | "danger"
  | "danger-bg"
  | "on-danger-bg"
  | "highlight"
  | "inverse"
  | "on-inverse"
  | "radius"
  | "radius-large"
  | "font-body"
  | "font-heading"
  | "shadow";

export type Role = {
  id: RoleId;
  /** What it is, in words a designer would use (shown beside the dropdown). */
  label: string;
  /** The token type that can play this role. */
  kind: TokenType;
  /** Used when the role has no value (neutral, readable on white). */
  fallback: string;
  /**
    Token names this role usually goes by, best first. A token matches when its name (without a leading `color-`)
    is exactly one of these. Order is priority: the first pattern that matches any token wins.
  */
  names: readonly string[];
};

export const ROLES: readonly Role[] = [
  { id: "surface", label: "Page background", kind: "color", fallback: "#ffffff", names: ["page", "background", "bg", "surface", "canvas", "base", "body"] },
  { id: "surface-raised", label: "Cards and fields", kind: "color", fallback: "#ffffff", names: ["raised", "card", "surface-raised", "surface-2", "elevated", "popover", "panel"] },
  { id: "text", label: "Main text", kind: "color", fallback: "#111111", names: ["fg", "foreground", "text", "text-primary", "ink", "on-surface", "content"] },
  { id: "text-soft", label: "Secondary text", kind: "color", fallback: "#555555", names: ["fg-soft", "text-soft", "muted-foreground", "text-muted", "fg-muted", "text-secondary", "foreground-muted", "secondary-text", "subtle", "text-subtle"] },
  { id: "placeholder", label: "Placeholder text", kind: "color", fallback: "#6b6b6b", names: ["fg-faint", "placeholder", "text-faint", "fg-subtle", "text-placeholder", "input-placeholder"] },
  { id: "border", label: "Borders and rules", kind: "color", fallback: "#767676", names: ["line", "border", "outline", "divider", "stroke", "control-border", "border-default", "input"] },
  { id: "accent", label: "Main button fill", kind: "color", fallback: "#1d4ed8", names: ["primary", "accent", "brand", "action", "interactive"] },
  { id: "on-accent", label: "Text on the main button", kind: "color", fallback: "#ffffff", names: ["on-accent", "on-primary", "primary-foreground", "accent-foreground", "on-brand"] },
  { id: "link", label: "Links", kind: "color", fallback: "#0645ad", names: ["link", "link-default", "text-link", "anchor"] },
  { id: "emphasis", label: "Small coloured text", kind: "color", fallback: "#1d4ed8", names: ["emphasis", "text-accent", "accent-text", "highlight-text"] },
  { id: "danger", label: "Error text", kind: "color", fallback: "#b42318", names: ["danger", "destructive", "error", "negative", "critical"] },
  { id: "danger-bg", label: "Error box fill", kind: "color", fallback: "#fde8e6", names: ["danger-tint", "danger-bg", "error-bg", "destructive-bg", "danger-subtle", "error-subtle", "danger-soft", "danger-light"] },
  { id: "on-danger-bg", label: "Text in the error box", kind: "color", fallback: "#111111", names: ["on-danger-tint", "on-danger-bg", "on-error-bg", "danger-foreground", "destructive-foreground", "on-danger"] },
  { id: "highlight", label: "Marker highlight", kind: "color", fallback: "#dbeafe", names: ["highlight", "marker", "mark"] },
  { id: "inverse", label: "Dark section", kind: "color", fallback: "#111111", names: ["inverse", "surface-inverse", "bg-inverse", "inverse-surface", "dark"] },
  { id: "on-inverse", label: "Text on the dark section", kind: "color", fallback: "#ffffff", names: ["on-inverse", "inverse-foreground", "on-dark", "text-inverse", "fg-inverse"] },
  { id: "radius", label: "Corners (buttons, fields)", kind: "dimension", fallback: "8px", names: ["radius-md", "radius-m", "radius", "rounded-md", "corner-md"] },
  { id: "radius-large", label: "Corners (cards)", kind: "dimension", fallback: "12px", names: ["radius-lg", "radius-large", "rounded-lg", "corner-lg", "radius-xl"] },
  { id: "font-body", label: "Body font", kind: "fontFamily", fallback: "system-ui, sans-serif", names: ["font-body", "font-sans", "font-text", "font-base", "font-family-body", "font-family-sans"] },
  { id: "font-heading", label: "Heading font", kind: "fontFamily", fallback: "system-ui, sans-serif", names: ["font-heading", "font-display", "font-title", "font-headline", "font-family-heading", "font-family-display"] },
  { id: "shadow", label: "Card shadow", kind: "shadow", fallback: "none", names: ["shadow-md", "shadow", "shadow-card", "shadow-lift", "shadow-lg", "shadow-sm", "elevation-2", "elevation-1"] },
];

/** A role map: for every role, the name of the token that plays it, or null. */
export type RoleMap = Record<RoleId, string | null>;

// ---------- 2. Guessing and cleaning a role map ----------

const COLOR_PREFIX = /^colou?r-/;

/**
  Guesses a role map from token names, for a token set that passed the gate. Only a token of the role's type can
  play it; the first of a role's usual names that exists wins (so `foreground` beats `ink` for "Main text" however the
  tokens are ordered); among tokens with the same name after dropping a leading `color-`, the first in the set wins.
  A role nothing fits is null. The same token may play several roles.
*/
export function guessRoleMap(set: TokenSet): RoleMap {
  const map = {} as RoleMap;
  for (const role of ROLES) {
    const candidates = set.tokens.filter((token) => token.type === role.kind);
    let found: string | null = null;
    for (const pattern of role.names) {
      const hit = candidates.find((token) => token.name.replace(COLOR_PREFIX, "") === pattern);
      if (hit !== undefined) {
        found = hit.name;
        break;
      }
    }
    map[role.id] = found;
  }
  return map;
}

/**
  Makes any value into a role map that is safe to use with `set`: unknown roles are dropped, and a role keeps its
  token only if that token exists in the set and has the role's type. Run on every map from the UI or from storage,
  because the set may have changed (a token deleted or retyped) since the map was made.
*/
export function sanitizeRoleMap(set: TokenSet, input: unknown): RoleMap {
  const given = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const map = {} as RoleMap;
  for (const role of ROLES) {
    const name = Object.hasOwn(given, role.id) ? given[role.id] : null;
    const usable = typeof name === "string" && set.tokens.some((token) => token.name === name && token.type === role.kind);
    map[role.id] = usable ? name : null;
  }
  return map;
}

// ---------- 3. What each role looks like in one mode ----------

export type RoleStatus = "mapped" | "unset" | "unmapped";
export type RoleRow = {
  role: RoleId;
  /** The token playing the role, or null when none is chosen. */
  token: string | null;
  /** The value the preview uses: the token's value in this mode, or the role's fallback. */
  value: string;
  /** mapped: a real value. unset: the token has no value in this mode. unmapped: no token chosen. */
  status: RoleStatus;
};

/** Every role's value in `mode` (throws `RangeError` for a mode the set doesn't have). */
export function previewRoles(set: TokenSet, mode: string, roleMap: unknown): RoleRow[] {
  const resolved = resolveMode(set, mode);
  const clean = sanitizeRoleMap(set, roleMap);
  return ROLES.map((role): RoleRow => {
    const token = clean[role.id];
    if (token === null) return { role: role.id, token, value: role.fallback, status: "unmapped" };
    const value = resolved.get(token);
    if (value === undefined) return { role: role.id, token, value: role.fallback, status: "unset" };
    return { role: role.id, token, value, status: "mapped" };
  });
}

/** The CSS variables the preview stage reads: `--dt-<role>: <value>` for every role. */
export function previewVars(set: TokenSet, mode: string, roleMap: unknown): Record<string, string> {
  return Object.fromEntries(previewRoles(set, mode, roleMap).map((row) => [`--dt-${row.role}`, row.value]));
}

// ---------- 3b. Using the site's own fonts in the preview ----------

// The sample (NotLinkedIn) names its fonts ("Courier Prime"), but next/font gives them an obfuscated family name in a
// production build and exposes each one as a CSS variable instead. This is the fixed list of those variables, so the
// preview can draw the sample in the site's real, already-loaded fonts. Keys are lower-case family names.
export const SITE_FONT_VARIABLES: Record<string, string> = Object.assign(Object.create(null), {
  "rubik dirt": "--font-rubik-dirt",
  "archivo black": "--font-archivo-black",
  "courier prime": "--font-courier-prime",
  "permanent marker": "--font-permanent-marker",
  archivo: "--font-archivo",
});

const FONT_ROLE_VARS = ["--dt-font-body", "--dt-font-heading"];

/**
  Replaces a family the site has loaded (`"Courier Prime"`) with the variable that holds it
  (`var(--font-courier-prime)`) in the two font variables, keeping the other families as fallbacks. Every other value
  is passed through. The `var()` text comes from the fixed table above, never from the token set. Returns a copy.
*/
export function withSiteFonts(vars: Record<string, string>): Record<string, string> {
  const out = { ...vars };
  for (const name of FONT_ROLE_VARS) {
    if (!Object.hasOwn(out, name)) continue;
    out[name] = out[name]
      .split(",")
      .map((family) => {
        const key = family.trim().replace(/^["']|["']$/g, "").toLowerCase();
        return Object.hasOwn(SITE_FONT_VARIABLES, key) ? `var(${SITE_FONT_VARIABLES[key]})` : family.trim();
      })
      .join(", ");
  }
  return out;
}

// ---------- 4. Contrast pairs ----------

export type PairSpec = {
  id: string;
  label: string;
  /** The role of the text (or mark) colour. */
  text: RoleId;
  /** The role of what it sits on. */
  background: RoleId;
  /** `large` only for things that are not small text (a border is a mark, not text). */
  size: TextSize;
  /** For a see-through background: the role of what is behind it. */
  ground?: RoleId;
};

export const PAIRS: readonly PairSpec[] = [
  { id: "text-on-surface", label: "Main text on the page", text: "text", background: "surface", size: "small" },
  { id: "text-on-raised", label: "Main text on cards and fields", text: "text", background: "surface-raised", size: "small" },
  { id: "soft-on-surface", label: "Secondary text on the page", text: "text-soft", background: "surface", size: "small" },
  { id: "soft-on-raised", label: "Secondary text on cards", text: "text-soft", background: "surface-raised", size: "small" },
  { id: "placeholder-on-raised", label: "Placeholder text in a field", text: "placeholder", background: "surface-raised", size: "small" },
  { id: "link-on-surface", label: "Links on the page", text: "link", background: "surface", size: "small" },
  { id: "link-on-raised", label: "Links on cards", text: "link", background: "surface-raised", size: "small" },
  { id: "emphasis-on-surface", label: "Small coloured text on the page", text: "emphasis", background: "surface", size: "small" },
  { id: "emphasis-on-raised", label: "Small coloured text on cards", text: "emphasis", background: "surface-raised", size: "small" },
  { id: "danger-on-surface", label: "Error text on the page", text: "danger", background: "surface", size: "small" },
  { id: "accent-label", label: "Label on the main button", text: "on-accent", background: "accent", size: "small" },
  { id: "danger-bg-label", label: "Text in the error box", text: "on-danger-bg", background: "danger-bg", size: "small" },
  { id: "inverse-label", label: "Text on the dark section", text: "on-inverse", background: "inverse", size: "small" },
  { id: "highlight-text", label: "Text under a marker highlight", text: "text", background: "highlight", size: "small", ground: "surface" },
  { id: "border-on-surface", label: "Borders and rules (a mark, not text)", text: "border", background: "surface", size: "large" },
];

/**
  checked: measured. unmapped: a role in the pair has no token. unset: a token has no value in this mode.
  unreadable: a value is a colour the tool can't compute with (a name, oklch(), color-mix()...), so it is not measured.
*/
export type PairStatus = "checked" | "unmapped" | "unset" | "unreadable";

/** The sentence shown in place of a ratio when a pair could not be measured. */
export const PAIR_STATUS_TEXT: Record<PairStatus, string> = Object.assign(Object.create(null), {
  checked: "Measured",
  unmapped: "Not checked: a role in this pair has no token chosen",
  unset: "Not checked: a token has no value in this mode",
  unreadable: "Not checked: the colour is one this tool can't measure",
});

export type PairRow = {
  id: string;
  label: string;
  size: TextSize;
  textRole: RoleId;
  backgroundRole: RoleId;
  /** The two values as they would be drawn (null when unmapped or unset, never a fallback). */
  textValue: string | null;
  backgroundValue: string | null;
  status: PairStatus;
  /** Only when `checked`. */
  ratio: number | null;
  verdict: Verdict | null;
};

/** Measures every pair in `mode`. Throws `RangeError` for a mode the set doesn't have. */
export function contrastRows(set: TokenSet, mode: string, roleMap: unknown): PairRow[] {
  const rows = new Map(previewRoles(set, mode, roleMap).map((row) => [row.role, row]));
  const real = (role: RoleId): string | null => {
    const row = rows.get(role) as RoleRow;
    return row.status === "mapped" ? row.value : null;
  };
  const statusOf = (role: RoleId) => (rows.get(role) as RoleRow).status;

  return PAIRS.map((pair): PairRow => {
    const textValue = real(pair.text);
    const backgroundValue = real(pair.background);
    const base = {
      id: pair.id,
      label: pair.label,
      size: pair.size,
      textRole: pair.text,
      backgroundRole: pair.background,
      textValue,
      backgroundValue,
    };
    const missing = [statusOf(pair.text), statusOf(pair.background)];
    const notChecked = (status: PairStatus): PairRow => ({ ...base, status, ratio: null, verdict: null });
    if (missing.includes("unmapped")) return notChecked("unmapped");
    if (textValue === null || backgroundValue === null) return notChecked("unset");

    const ground = pair.ground === undefined ? undefined : (real(pair.ground) ?? undefined);
    const ratio = contrastBetween(textValue, backgroundValue, ground);
    if (ratio === null) return notChecked("unreadable");
    return { ...base, status: "checked", ratio, verdict: verdict(ratio, pair.size) };
  });
}

export type ContrastSummary = { passing: number; failing: number; notChecked: number };

/** How many pairs pass, fail, or could not be measured (shown as words above the table). */
export function summarize(rows: readonly PairRow[]): ContrastSummary {
  const summary = { passing: 0, failing: 0, notChecked: 0 };
  for (const row of rows) {
    if (row.verdict === null) summary.notChecked += 1;
    else if (row.verdict.passes) summary.passing += 1;
    else summary.failing += 1;
  }
  return summary;
}
