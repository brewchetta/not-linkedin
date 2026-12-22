// The motion tools' starting DESIGN TOKENS (/resources/motion-tools): a duration scale, easing curves, delays, a
// distance scale and a few scale factors, as an ordinary `TokenSet`.
//
// WHY A TOKEN SET. It is the same model the design tools use (design-tokens.ts), so the same gate checks it, the same
// editor rows edit it and the same exporters write it as CSS variables, design tokens JSON or a Tailwind theme. The
// motion tool adds nothing to that pipeline; it only READS tokens: an animation can say "duration-md" instead of
// "250ms", and the handoff spec then names the token it uses (so a developer wires it to the variable, not a copy).
//
// The values follow common practice (Material 3 and Apple's guidelines put most UI motion between 100 and 500 ms;
// exits are a little quicker than entrances). They are a starting point the person edits.
//
// Pure data and small readers, no framework imports (motion-tokens.test.ts).
import { bezierPoints, durationMs, resolveMode, type BezierPoints, type Token, type TokenSet, type TokenType } from "./design-tokens.ts";

const t = (name: string, type: TokenType, value: string, description?: string): Token => ({
  name,
  type,
  ...(description !== undefined && { description }),
  values: { base: value },
});

export const MOTION_SAMPLE: TokenSet = {
  version: 1,
  name: "Motion",
  modes: ["base"],
  tokens: [
    t("duration-instant", "duration", "0ms", "No animation, for reduced motion"),
    t("duration-xs", "duration", "100ms", "Presses and toggles"),
    t("duration-sm", "duration", "150ms", "Small changes, hovers"),
    t("duration-md", "duration", "250ms", "Most UI motion"),
    t("duration-lg", "duration", "400ms", "Panels, dialogs, larger moves"),
    t("duration-xl", "duration", "600ms", "Full-screen and ad entrances"),
    t("duration-2xl", "duration", "1000ms", "Slow reveals"),
    t("delay-none", "duration", "0ms"),
    t("delay-xs", "duration", "50ms", "Stagger between list items"),
    t("delay-sm", "duration", "100ms"),
    t("delay-md", "duration", "200ms"),
    t("delay-lg", "duration", "400ms"),
    t("delay-xl", "duration", "800ms"),
    t("ease-linear", "cubicBezier", "cubic-bezier(0, 0, 1, 1)", "Spinners and progress"),
    t("ease-standard", "cubicBezier", "cubic-bezier(0.2, 0, 0, 1)", "Things that move on screen"),
    t("ease-enter", "cubicBezier", "cubic-bezier(0, 0, 0.2, 1)", "Things arriving, decelerating"),
    t("ease-exit", "cubicBezier", "cubic-bezier(0.4, 0, 1, 1)", "Things leaving, accelerating"),
    t("ease-emphasized", "cubicBezier", "cubic-bezier(0.05, 0.7, 0.1, 1)", "Hero moments"),
    t("ease-overshoot", "cubicBezier", "cubic-bezier(0.34, 1.56, 0.64, 1)", "Playful pops"),
    t("ease-anticipate", "cubicBezier", "cubic-bezier(0.36, 0, 0.66, -0.56)", "A wind-up before leaving"),
    t("distance-xs", "dimension", "4px"),
    t("distance-sm", "dimension", "8px"),
    t("distance-md", "dimension", "16px"),
    t("distance-lg", "dimension", "32px"),
    t("distance-xl", "dimension", "64px"),
    t("distance-2xl", "dimension", "128px"),
    t("scale-press", "number", "0.96", "A pressed button"),
    t("scale-hover", "number", "1.03", "A lifted card"),
    t("scale-pop", "number", "1.1", "Attention, a badge"),
    t("scale-enter", "number", "0.8", "Where a pop-in starts"),
  ],
};

// ---------- Reading tokens as numbers ----------

/** Pixels per rem when a distance token is written in rem (the browser default). */
export const PX_PER_REM = 16;

/** What the motion tool can use from a token set: each usable token's number, by name and kind. */
export type MotionTokenValues = {
  /** duration tokens, in milliseconds (durations AND delays: both are type `duration`). */
  durations: Map<string, number>;
  /** cubicBezier tokens, as four numbers. */
  curves: Map<string, BezierPoints>;
  /** dimension tokens written in px or rem, in pixels (other units such as % or vw have no fixed pixel size). */
  distances: Map<string, number>;
  /** number tokens (scale factors, opacities). */
  numbers: Map<string, number>;
};

const PX_OR_REM = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem)$/;

/**
  Every token in `mode` that the motion tool can use, resolved (inheritance and aliases followed) and turned into a
  number. A token that is unset in the mode, or a dimension in a unit with no fixed pixel size, is left out, so the
  pickers only offer tokens that really have a value. The set must have passed `parseTokenSet`.
*/
export function motionTokenValues(set: TokenSet, mode: string): MotionTokenValues {
  const resolved = resolveMode(set, mode);
  const out: MotionTokenValues = { durations: new Map(), curves: new Map(), distances: new Map(), numbers: new Map() };
  for (const token of set.tokens) {
    const value = resolved.get(token.name);
    if (value === undefined) continue;
    if (token.type === "duration") out.durations.set(token.name, durationMs(value) as number);
    else if (token.type === "cubicBezier") out.curves.set(token.name, bezierPoints(value) as BezierPoints);
    else if (token.type === "number") out.numbers.set(token.name, Number(value));
    else if (token.type === "dimension") {
      if (value === "0") out.distances.set(token.name, 0);
      const match = PX_OR_REM.exec(value);
      if (match) out.distances.set(token.name, Number(match[1]) * (match[2] === "rem" ? PX_PER_REM : 1));
    }
  }
  return out;
}
