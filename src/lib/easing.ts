// Easing maths for the motion tools (/resources/motion-tools): how far along an animation is (0 to 1) at a given
// moment, for the three kinds of easing the tool offers.
//
//   bezier  A CSS `cubic-bezier(x1, y1, x2, y2)` curve: the everyday easing of the web, iOS and Android.
//   steps   CSS `steps(n, position)`: jumps instead of gliding (a typewriter, a sprite sheet, a ticking clock).
//   spring  A physical spring (stiffness, damping, mass), the default feel of SwiftUI and Jetpack Compose. CSS has no
//           spring, so it is written out as a CSS `linear(...)` curve sampled from the physics (supported by every
//           current browser), and as the native spring call for iOS and Android.
//
// WHY THE PREVIEW USES THIS AND NOT THE BROWSER. The tool's stage draws each frame from `easingAt` (see
// motion-spec.ts `sampleTrack`), so scrubbing, pausing and changing the speed are exact and the same in every browser,
// and the very maths the stage uses is unit tested here with hand-worked values. The exported CSS describes the same
// curves, so the browser draws what the stage showed.
//
// THE BEZIER MATHS IN ONE PARAGRAPH. A CSS curve is a cubic Bezier from (0, 0) to (1, 1) with two control points.
// Both coordinates are polynomials in a hidden parameter t: x(t) = 3(1-t)^2 t x1 + 3(1-t) t^2 x2 + t^3, and y(t)
// the same with y1, y2. CSS gives us x (the share of the duration that has passed) and asks for y (the share of
// the change that has happened), so we first SOLVE x(t) = x for t (Newton's method, which is fast, with bisection as
// a safety net, which always works because x(t) only ever rises when x1 and x2 are between 0 and 1), then return y(t).
//
// Pure: no framework imports, no network, no clock (easing.test.ts).
import { MAX_BEZIER_Y, MIN_BEZIER_Y, type BezierPoints } from "./design-tokens.ts";

// ---------- 1. The easing kinds and their limits (policy numbers; pinned as literals in the test) ----------

export type StepPosition = "start" | "end" | "both" | "none";
export const STEP_POSITIONS: readonly StepPosition[] = ["end", "start", "both", "none"];

export type Easing =
  | { kind: "bezier"; points: BezierPoints }
  | { kind: "steps"; count: number; position: StepPosition }
  | { kind: "spring"; stiffness: number; damping: number; mass: number };

export const MAX_STEPS = 60;
export const SPRING_LIMITS = {
  stiffness: { min: 1, max: 1000 },
  damping: { min: 1, max: 100 },
  mass: { min: 0.1, max: 10 },
} as const;

// ---------- 2. Cubic Bezier ----------

// The polynomial for one coordinate at parameter t (a = the first control value, b = the second).
function bezierCoordinate(a: number, b: number, t: number): number {
  const u = 1 - t;
  return 3 * u * u * t * a + 3 * u * t * t * b + t * t * t;
}
// Its slope (derivative) at t, for Newton's method.
function bezierSlope(a: number, b: number, t: number): number {
  const u = 1 - t;
  return 3 * u * u * a + 6 * u * t * (b - a) + 3 * t * t * (1 - b);
}

/** The point on the curve at the hidden parameter t (0 to 1). Exposed for the curve editor and for testing the solver. */
export function bezierPointAt(points: BezierPoints, t: number): { x: number; y: number } {
  const [x1, y1, x2, y2] = points;
  return { x: bezierCoordinate(x1, x2, t), y: bezierCoordinate(y1, y2, t) };
}

const SOLVE_EPSILON = 1e-7;

/** Solves x(t) = x for t. Newton's method first (a few steps usually suffice), bisection if Newton wanders. */
export function solveBezierT(x1: number, x2: number, x: number): number {
  let t = x;
  for (let i = 0; i < 8; i += 1) {
    const error = bezierCoordinate(x1, x2, t) - x;
    if (Math.abs(error) < SOLVE_EPSILON) return t;
    const slope = bezierSlope(x1, x2, t);
    if (Math.abs(slope) < 1e-6) break; // a flat spot: Newton would jump far away
    t -= error / slope;
  }
  // Bisection: x(t) rises from 0 to 1, so the answer is always between lo and hi.
  let lo = 0;
  let hi = 1;
  t = x;
  for (let i = 0; i < 60; i += 1) {
    const value = bezierCoordinate(x1, x2, t);
    if (Math.abs(value - x) < SOLVE_EPSILON) return t;
    if (value < x) lo = t;
    else hi = t;
    t = (lo + hi) / 2;
  }
  return t;
}

/** The curve's y at time share x (0 to 1). Exact at both ends; y may go below 0 or above 1 for overshooting curves. */
export function bezierAt(points: BezierPoints, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const [x1, y1, x2, y2] = points;
  if (x1 === y1 && x2 === y2) return x; // a straight line: no need to solve
  return bezierCoordinate(y1, y2, solveBezierT(x1, x2, x));
}

// ---------- 3. Steps ----------

/**
  CSS `steps(count, position)` at time share x, following the CSS Easing spec: the output jumps `count` times (plus
  one at the start for `start`/`both`, minus one for `none`) and is divided into `jumps` equal levels.
*/
export function stepsAt(count: number, position: StepPosition, x: number): number {
  if (x <= 0) return position === "start" || position === "both" ? 1 / jumpsOf(count, position) : 0;
  if (x >= 1) return 1;
  let step = Math.floor(x * count);
  if (position === "start" || position === "both") step += 1;
  return step / jumpsOf(count, position);
}
// How many jumps the output makes: `both` adds one, `none` takes one away (CSS requires count >= 2 for `none`).
function jumpsOf(count: number, position: StepPosition): number {
  if (position === "both") return count + 1;
  if (position === "none") return count - 1;
  return count;
}

// ---------- 4. Springs ----------

/**
  How far a spring released from 0 has travelled towards 1 after `seconds`, with no starting speed. The classic damped
  harmonic oscillator, solved exactly (no stepping). w0 = sqrt(k / m) is how fast it would swing with no damping,
  zeta = c / (2 sqrt(k m)) is the damping ratio: below 1 it overshoots and wobbles, exactly 1 is the quickest with no
  overshoot, above 1 it creeps in slowly. `u` is the distance still to go (1 at the start, 0 at rest).
*/
export function springAt(stiffness: number, damping: number, mass: number, seconds: number): number {
  if (seconds <= 0) return 0;
  const w0 = Math.sqrt(stiffness / mass);
  const zeta = dampingRatio(stiffness, damping, mass);
  let u: number;
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    u = Math.exp(-zeta * w0 * seconds) * (Math.cos(wd * seconds) + ((zeta * w0) / wd) * Math.sin(wd * seconds));
  } else if (zeta === 1) {
    u = Math.exp(-w0 * seconds) * (1 + w0 * seconds);
  } else {
    const root = Math.sqrt(zeta * zeta - 1);
    const r1 = -w0 * (zeta - root);
    const r2 = -w0 * (zeta + root);
    u = (r2 * Math.exp(r1 * seconds) - r1 * Math.exp(r2 * seconds)) / (r2 - r1);
  }
  return 1 - u;
}

/** zeta = c / (2 sqrt(k m)): the damping ratio, the number Jetpack Compose's `spring()` takes. */
export function dampingRatio(stiffness: number, damping: number, mass: number): number {
  return damping / (2 * Math.sqrt(stiffness * mass));
}

/** The spring counts as settled once it stays within 0.1% of the end. */
export const SPRING_SETTLE = 0.001;
/** The longest a spring may take to settle (10 s): past this it is not a UI animation. */
export const MAX_SPRING_MS = 10_000;

/**
  How long the spring takes to settle (stay within SPRING_SETTLE of the end), in whole milliseconds rounded up to the
  next 10. Found by walking backwards from MAX_SPRING_MS in 1 ms steps to the last moment it was still outside the
  band. Capped at MAX_SPRING_MS.
*/
export function springSettleMs(stiffness: number, damping: number, mass: number): number {
  // The answer depends only on the three numbers, and the stage asks for it on every frame, so it is remembered (the
  // search is up to 10,000 evaluations). The cache is bounded so a long session of slider drags can't grow it forever.
  const key = `${stiffness}|${damping}|${mass}`;
  const cached = settleCache.get(key);
  if (cached !== undefined) return cached;
  let settled = 0;
  for (let ms = MAX_SPRING_MS; ms >= 0; ms -= 1) {
    if (Math.abs(1 - springAt(stiffness, damping, mass, ms / 1000)) >= SPRING_SETTLE) {
      settled = Math.min(MAX_SPRING_MS, Math.ceil((ms + 1) / 10) * 10);
      break;
    }
  }
  if (settleCache.size >= SETTLE_CACHE_SIZE) settleCache.clear();
  settleCache.set(key, settled);
  return settled;
}
const SETTLE_CACHE_SIZE = 200;
const settleCache = new Map<string, number>();

/** How many points the CSS `linear()` version of a spring has. Enough to look smooth, short enough to read. */
export const SPRING_SAMPLES = 40;

/** The spring as a CSS `linear(...)` easing, sampled evenly over its settle time and rounded to 4 decimals. */
export function springLinear(stiffness: number, damping: number, mass: number): string {
  const settle = springSettleMs(stiffness, damping, mass) / 1000;
  const values: string[] = [];
  for (let i = 0; i <= SPRING_SAMPLES; i += 1) {
    const value = i === SPRING_SAMPLES ? 1 : springAt(stiffness, damping, mass, (settle * i) / SPRING_SAMPLES);
    values.push(String(round(value, 4)));
  }
  return `linear(${values.join(", ")})`;
}

// ---------- 5. One entry point for every kind ----------

/** How far along (usually 0 to 1; an overshooting curve or a spring can go outside) at time share x (0 to 1). */
export function easingAt(easing: Easing, x: number): number {
  if (easing.kind === "bezier") return bezierAt(easing.points, x);
  if (easing.kind === "steps") return stepsAt(easing.count, easing.position, x);
  if (x >= 1) return 1;
  // A spring's own time is its settle time: x = 1 is the moment it comes to rest.
  const settle = springSettleMs(easing.stiffness, easing.damping, easing.mass) / 1000;
  return springAt(easing.stiffness, easing.damping, easing.mass, x * settle);
}

/** The CSS text for an easing: `cubic-bezier(...)`, `steps(...)`, or a spring as `linear(...)`. */
export function easingCss(easing: Easing): string {
  if (easing.kind === "bezier") return `cubic-bezier(${easing.points.map((n) => round(n, 4)).join(", ")})`;
  if (easing.kind === "steps") return `steps(${easing.count}, jump-${easing.position})`;
  return springLinear(easing.stiffness, easing.damping, easing.mass);
}

/** A number rounded to `places` decimals, with no "-0" (so it prints cleanly in CSS and code). */
export function round(value: number, places: number): number {
  const factor = 10 ** places;
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? 0 : rounded;
}

// ---------- 6. Validation ----------

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const inRange = (n: unknown, min: number, max: number): n is number => typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;

/**
  The only way to get an `Easing` from data you don't control (a slider, an imported spec). Returns a clean copy with
  only the known fields, or `null`. Bezier x values 0 to 1 and y values MIN_BEZIER_Y to MAX_BEZIER_Y (the token rules);
  steps 1 to MAX_STEPS whole steps (2 or more for `none`, as CSS requires); springs within SPRING_LIMITS.
*/
export function parseEasing(input: unknown): Easing | null {
  if (!isRecord(input)) return null;
  if (input.kind === "bezier") {
    const p = input.points;
    if (!Array.isArray(p) || p.length !== 4) return null;
    const [x1, y1, x2, y2] = p;
    if (!inRange(x1, 0, 1) || !inRange(x2, 0, 1) || !inRange(y1, MIN_BEZIER_Y, MAX_BEZIER_Y) || !inRange(y2, MIN_BEZIER_Y, MAX_BEZIER_Y)) return null;
    return { kind: "bezier", points: [x1, y1, x2, y2] };
  }
  if (input.kind === "steps") {
    const { count, position } = input;
    if (!STEP_POSITIONS.includes(position as StepPosition)) return null;
    if (!Number.isInteger(count) || !inRange(count, position === "none" ? 2 : 1, MAX_STEPS)) return null;
    return { kind: "steps", count, position: position as StepPosition };
  }
  if (input.kind === "spring") {
    const { stiffness, damping, mass } = input;
    const L = SPRING_LIMITS;
    if (!inRange(stiffness, L.stiffness.min, L.stiffness.max) || !inRange(damping, L.damping.min, L.damping.max) || !inRange(mass, L.mass.min, L.mass.max)) {
      return null;
    }
    return { kind: "spring", stiffness, damping, mass };
  }
  return null;
}

// ---------- 7. Named curves ----------

/**
  Ready-made curves for the picker. The five CSS keywords (with the exact numbers the CSS spec defines for them), the
  Material Design 3 curves, and the common "easings.net" style curves. Every one is a legal cubicBezier token value.
*/
export const EASING_PRESETS: readonly { id: string; label: string; points: BezierPoints }[] = [
  { id: "linear", label: "Linear", points: [0, 0, 1, 1] },
  { id: "ease", label: "Ease (CSS default)", points: [0.25, 0.1, 0.25, 1] },
  { id: "ease-in", label: "Ease in", points: [0.42, 0, 1, 1] },
  { id: "ease-out", label: "Ease out", points: [0, 0, 0.58, 1] },
  { id: "ease-in-out", label: "Ease in and out", points: [0.42, 0, 0.58, 1] },
  { id: "standard", label: "Standard (Material 3)", points: [0.2, 0, 0, 1] },
  { id: "emphasized-decelerate", label: "Emphasized enter (Material 3)", points: [0.05, 0.7, 0.1, 1] },
  { id: "emphasized-accelerate", label: "Emphasized exit (Material 3)", points: [0.3, 0, 0.8, 0.15] },
  { id: "sine-out", label: "Sine out", points: [0.61, 1, 0.88, 1] },
  { id: "quad-out", label: "Quad out", points: [0.5, 1, 0.89, 1] },
  { id: "cubic-out", label: "Cubic out", points: [0.33, 1, 0.68, 1] },
  { id: "quart-out", label: "Quart out", points: [0.25, 1, 0.5, 1] },
  { id: "expo-out", label: "Expo out", points: [0.16, 1, 0.3, 1] },
  { id: "circ-out", label: "Circ out", points: [0, 0.55, 0.45, 1] },
  { id: "expo-in-out", label: "Expo in and out", points: [0.87, 0, 0.13, 1] },
  { id: "back-out", label: "Back out (overshoot)", points: [0.34, 1.56, 0.64, 1] },
  { id: "back-in", label: "Back in (anticipate)", points: [0.36, 0, 0.66, -0.56] },
  { id: "back-in-out", label: "Back in and out", points: [0.68, -0.6, 0.32, 1.6] },
];

/** Ready-made springs, named for how they feel. */
export const SPRING_PRESETS: readonly { id: string; label: string; stiffness: number; damping: number; mass: number }[] = [
  { id: "gentle", label: "Gentle", stiffness: 120, damping: 14, mass: 1 },
  { id: "snappy", label: "Snappy", stiffness: 400, damping: 30, mass: 1 },
  { id: "bouncy", label: "Bouncy", stiffness: 300, damping: 10, mass: 1 },
  { id: "wobbly", label: "Wobbly", stiffness: 180, damping: 6, mass: 1 },
  { id: "stiff", label: "Stiff, no bounce", stiffness: 400, damping: 40, mass: 1 },
  { id: "slow", label: "Slow and heavy", stiffness: 60, damping: 15, mass: 2 },
];

// ---------- 8. Drawing the curve ----------

/**
  The curve as points for an SVG polyline in a `size` x `size` box (y grows downwards, so 1 is at the top), leaving
  `pad` pixels around it for overshoot. `samples` + 1 points, evenly spaced in time. Works for every kind.
*/
export function curvePoints(easing: Easing, size: number, pad: number, samples = 64): string {
  const span = size - 2 * pad;
  const out: string[] = [];
  for (let i = 0; i <= samples; i += 1) {
    const x = i / samples;
    const y = easingAt(easing, x);
    out.push(`${round(pad + x * span, 2)},${round(pad + (1 - y) * span, 2)}`);
  }
  return out.join(" ");
}
