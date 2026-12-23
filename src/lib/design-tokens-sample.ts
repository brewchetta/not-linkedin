// NotLinkedIn's own design tokens, as a `TokenSet`: the built-in sample of the design tools, and the real-world
// fixture the importer, exporters and previews are tested against.
//
// SOURCE OF TRUTH: `src/app/globals.css`. The `@theme` block there holds the WORKER values (the base mode) and the
// `[data-side="corporate"]` block holds the CORPORATE overrides. This file is a copy of those two blocks in the
// token model's shape, and `design-tokens-sample.test.ts` reads globals.css and fails if the two disagree, so editing
// one without the other is caught.
//
// Differences from the CSS, all deliberate:
//   - Names drop the leading `--` (`--color-page` is the token `color-page`).
//   - A whole-value `var(--x)` is an alias: `--color-muted: var(--color-fg-soft)` is `{color-fg-soft}`.
//   - Font stacks name their first family ("Rubik Dirt") instead of pointing at next/font's `var(--font-rubik-dirt)`,
//     because a token value may not contain `var()`. The test checks the variable's suffix is that family's name.
//   - The corporate-only tokens (`glass`, `shadow-lift`, ...) have no worker value: they are "unset" on the worker look.
//
// Pure data, no framework imports (design-tokens-sample.test.ts).
import type { Token, TokenSet, TokenType } from "./design-tokens.ts";

// `base` is the worker value (null = the token exists only on the corporate look); `corporate` is the override, if any.
function token(name: string, type: TokenType, base: string | null, corporate?: string): Token {
  const values: Record<string, string> = {};
  if (base !== null) values.worker = base;
  if (corporate !== undefined) values.corporate = corporate;
  return { name, type, values };
}

const color = (name: string, base: string, corporate?: string) => token(`color-${name}`, "color", base, corporate);
const radius = (name: string, corporate: string) => token(`radius-${name}`, "dimension", "0", corporate);

export const NOTLINKEDIN_SAMPLE: TokenSet = {
  version: 1,
  name: "NotLinkedIn",
  modes: ["worker", "corporate"],
  tokens: [
    // Semantic colours: what pages use. Each has a worker value and (usually) a corporate override.
    color("page", "#f0ece4", "#eef0f3"),
    color("raised", "#f8f5ef", "#ffffff"),
    color("fg", "#111111", "#15171a"),
    color("fg-soft", "#5e594f", "#4a5360"),
    color("fg-faint", "#706a5f", "#4a5360"),
    color("line", "#111111", "#636b78"),
    color("accent", "#e2241f", "#15171a"),
    color("on-accent", "#000000", "#ffffff"),
    color("accent-hover", "#111111", "#47698f"),
    color("link", "#111111", "#2f5d8a"),
    color("link-hover", "#c21d17", "#15171a"),
    color("danger", "#c21d17", "#b42318"),
    color("bar-low", "#c21d17", "#636b78"),
    color("danger-tint", "#e2241f", "#f6e5e3"),
    color("on-danger-tint", "#000000", "#15171a"),
    color("emphasis", "#c21d17", "#47698f"),
    color("highlight", "rgba(226, 36, 31, 0.32)", "#cfe0f1"),
    color("inverse", "#111111", "#15171a"),
    color("on-inverse", "#f0ece4", "#ffffff"),
    color("on-inverse-soft", "#d8d2c4", "#d3dee9"),
    // Text boxes that stand apart from their card (Edit profile, Dec 2026), the editor toolbar strip on top of
    // one, and the edges and dividers inside that strip.
    color("field", "#e1ded9", "#e3e9f0"),
    color("field-bar", "#d5d2cd", "#d7dce3"),
    color("tool-edge", "#111111", "#4a5360"),
    // The old name for secondary text: an alias, so it follows `color-fg-soft` on both looks.
    color("muted", "{color-fg-soft}"),

    // Worker palette (named colours of the worker design system). `ink` is also the corporate near-black.
    color("ink", "#111111", "#15171a"),
    color("paper", "#f0ece4"),
    color("paper-raised", "#f8f5ef"),
    color("red", "#e2241f"),
    color("score-shadow", "#3a3a3a"),
    color("red-ink", "#c21d17"),

    // Corporate palette.
    color("slate", "#4a5360"),
    color("steel", "#47698f"),
    color("sky", "#cfe0f1"),
    color("sky-ink", "#2e3b47"),
    color("mist", "#eef0f3"),
    color("control-border", "#636b78"),

    // Corners: none on the worker look, soft on the corporate look.
    radius("xs", "6px"),
    radius("sm", "8px"),
    radius("md", "12px"),
    radius("lg", "18px"),
    radius("xl", "22px"),
    radius("2xl", "28px"),
    radius("3xl", "28px"),
    radius("4xl", "32px"),

    // Fonts: worker uses four faces, corporate uses Archivo for everything.
    token("font-display", "fontFamily", '"Rubik Dirt", Impact, "Arial Black", sans-serif', "Archivo, Arial, system-ui, sans-serif"),
    token("font-heading", "fontFamily", '"Archivo Black", "Arial Black", sans-serif', "Archivo, Arial, system-ui, sans-serif"),
    token("font-sans", "fontFamily", '"Courier Prime", "Courier New", monospace', "Archivo, system-ui, sans-serif"),
    token("font-mono", "fontFamily", '"Courier Prime", "Courier New", monospace', "Archivo, system-ui, sans-serif"),
    token("font-marker", "fontFamily", '"Permanent Marker", "Comic Sans MS", cursive', "Archivo, system-ui, sans-serif"),

    // The type scale: small text is bigger than Tailwind's default (nothing below 14px). Same on both looks.
    token("text-xs", "dimension", "0.875rem"),
    token("text-xs--line-height", "number", "1.45"),
    token("text-sm", "dimension", "1rem"),
    token("text-sm--line-height", "number", "1.5"),

    // A card's shadow on each look: the soft drop shadow `.card-lift` draws on the worker side, and on the corporate
    // side an alias of the glass card's own shadow (the wrapper draws nothing extra there).
    token("shadow-card", "shadow", "0 6px 14px rgba(17, 17, 17, 0.14)", "{shadow-glass}"),

    // Corporate-only: the glass panels and soft shadows. Unset on the worker look.
    token("glass", "color", null, "rgba(255, 255, 255, 0.58)"),
    token("glass-strong", "color", null, "rgba(255, 255, 255, 0.75)"),
    token("glass-max", "color", null, "rgba(255, 255, 255, 0.9)"),
    token("shadow-glass", "shadow", null, "inset 0 0 0 1px rgba(255, 255, 255, 0.85), 0 20px 50px rgba(40, 52, 70, 0.1)"),
    token("shadow-lift", "shadow", null, "0 16px 40px rgba(40, 52, 70, 0.14)"),
    token("glass-blur", "dimension", null, "22px"),
    token("wide", "dimension", null, "125%"),
  ],
};
