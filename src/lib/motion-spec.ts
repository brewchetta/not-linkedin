// The animation model of the motion tools (/resources/motion-tools): what ONE animation is as data, the one strict
// gate every animation passes, and the maths that says what the animated element looks like at any moment.
//
// THE MODEL, in one paragraph. A MOTION SPEC is a named animation with a TRIGGER (what starts it: page load, hover,
// press, focus, a toggle, scrolling into view), a transform ORIGIN, and 0 to MAX_TRACKS TRACKS. A track animates ONE
// property (opacity, x, scale, rotate, blur, a clip edge, a colour...) through 2 to MAX_KEYFRAMES KEYFRAMES (an offset
// from 0 to 1 and a value), with its own duration, delay, easing, number of plays, direction and fill, exactly the
// knobs of a CSS animation. Durations, delays, easings and values may be TOKENS (`duration-md`, `ease-standard`,
// `distance-md` times a factor) instead of numbers, so the handoff names the design token it uses. Two BREAKPOINTS
// (phone, tablet; desktop is the base) scale the durations and distances, and a REDUCED MOTION strategy says what
// happens for people who ask their system for less motion.
//
// WHY ONE STRICT GATE (`parseMotionSpec`). A spec ends up in a `style` attribute on the stage and in code people paste
// into their projects, and it can be imported from a file. So nothing is drawn or exported unless the whole spec
// passed the gate: only known property ids, numbers within each property's range, kebab-case token names, colours
// as `#rrggbb` only, size limits. Free text (the name) is limited to letters, digits and a little punctuation so it
// can sit in a CSS comment or a code string without escaping.
//
// CSS SEMANTICS, on purpose. Easing applies to each segment between two keyframes (as CSS does it), a later track
// wins over an earlier one on the same property while it is in effect, and `fill` decides what shows before the delay
// and after the end. The stage draws from `sampleSpec` below, so it shows exactly what the exported CSS will do.
//
// Pure: no framework imports, no network, no clock (motion-spec.test.ts).
import { isValidName } from "./design-tokens.ts";
import { easingAt, parseEasing, round, type Easing } from "./easing.ts";
import type { MotionTokenValues } from "./motion-tokens.ts";

// ---------- 1. Limits (policy numbers; pinned as literals in the test) ----------

export const MOTION_SPEC_VERSION = 1;
export const MAX_TRACKS = 12;
export const MAX_KEYFRAMES = 10;
/** One play of a track: 10 seconds (an ad's slow zoom is long; UI motion is far shorter). */
export const MAX_DURATION_MS = 10_000;
export const MAX_DELAY_MS = 10_000;
export const MAX_ITERATIONS = 20;
export const MAX_SPEC_NAME_LENGTH = 40;
/** How far a token value may be multiplied (-1 flips a distance, 0.5 halves it). */
export const MAX_TOKEN_FACTOR = 10;
/** Breakpoint factors: how much faster or slower, nearer or further, on a phone or a tablet. */
export const BREAKPOINT_DURATION_FACTOR = { min: 0.25, max: 2 } as const;
export const BREAKPOINT_DISTANCE_FACTOR = { min: 0, max: 2 } as const;

// ---------- 2. Properties ----------

export type PropertyKind = "number" | "color";
export type PropertyGroup = "fade" | "move" | "scale" | "rotate" | "skew" | "filter" | "clip" | "shape" | "colour";

export type PropertyInfo = {
  id: string;
  label: string;
  kind: PropertyKind;
  group: PropertyGroup;
  /** The CSS unit the value is written in ("" for a plain number). */
  unit: "" | "px" | "deg" | "%";
  min: number;
  max: number;
  /** The slider step. */
  step: number;
  /** The value when nothing animates it (identity: opacity 1, scale 1, x 0...). Colours have none: unset means "as styled". */
  rest: number;
  /** Which token kind can stand in for a value: distances for lengths, numbers for plain numbers. */
  tokens?: "distances" | "numbers";
  /** Moves things across the screen or in depth: what reduced motion removes and the safety checks measure. */
  movement: boolean;
  /** Scaled by a breakpoint's distance factor (on-screen distances only). */
  distance: boolean;
};

const P = (info: Omit<PropertyInfo, "movement" | "distance"> & Partial<Pick<PropertyInfo, "movement" | "distance">>): PropertyInfo => ({
  movement: false,
  distance: false,
  ...info,
});

/**
  Every property a track can animate. The ranges are wide enough for real work (an ad layer sliding in from off the
  frame, a spinner turning three times) and narrow enough that a typo can't throw an element off into the next room.
*/
export const PROPERTIES: readonly PropertyInfo[] = [
  P({ id: "opacity", label: "Opacity", kind: "number", group: "fade", unit: "", min: 0, max: 1, step: 0.01, rest: 1, tokens: "numbers" }),
  P({ id: "x", label: "Move sideways (x)", kind: "number", group: "move", unit: "px", min: -2000, max: 2000, step: 1, rest: 0, tokens: "distances", movement: true, distance: true }),
  P({ id: "y", label: "Move up and down (y)", kind: "number", group: "move", unit: "px", min: -2000, max: 2000, step: 1, rest: 0, tokens: "distances", movement: true, distance: true }),
  P({ id: "scale", label: "Scale", kind: "number", group: "scale", unit: "", min: 0, max: 5, step: 0.01, rest: 1, tokens: "numbers", movement: true }),
  P({ id: "scaleX", label: "Scale width", kind: "number", group: "scale", unit: "", min: -5, max: 5, step: 0.01, rest: 1, tokens: "numbers", movement: true }),
  P({ id: "scaleY", label: "Scale height", kind: "number", group: "scale", unit: "", min: -5, max: 5, step: 0.01, rest: 1, tokens: "numbers", movement: true }),
  P({ id: "rotate", label: "Rotate", kind: "number", group: "rotate", unit: "deg", min: -1080, max: 1080, step: 1, rest: 0, movement: true }),
  P({ id: "skewX", label: "Skew sideways", kind: "number", group: "skew", unit: "deg", min: -80, max: 80, step: 1, rest: 0, movement: true }),
  P({ id: "skewY", label: "Skew up and down", kind: "number", group: "skew", unit: "deg", min: -80, max: 80, step: 1, rest: 0, movement: true }),
  P({ id: "blur", label: "Blur", kind: "number", group: "filter", unit: "px", min: 0, max: 100, step: 0.5, rest: 0, tokens: "distances" }),
  P({ id: "brightness", label: "Brightness", kind: "number", group: "filter", unit: "", min: 0, max: 3, step: 0.01, rest: 1, tokens: "numbers" }),
  P({ id: "saturate", label: "Saturation", kind: "number", group: "filter", unit: "", min: 0, max: 3, step: 0.01, rest: 1, tokens: "numbers" }),
  P({ id: "clipLeft", label: "Clip from the left", kind: "number", group: "clip", unit: "%", min: 0, max: 100, step: 1, rest: 0 }),
  P({ id: "clipRight", label: "Clip from the right", kind: "number", group: "clip", unit: "%", min: 0, max: 100, step: 1, rest: 0 }),
  P({ id: "clipTop", label: "Clip from the top", kind: "number", group: "clip", unit: "%", min: 0, max: 100, step: 1, rest: 0 }),
  P({ id: "clipBottom", label: "Clip from the bottom", kind: "number", group: "clip", unit: "%", min: 0, max: 100, step: 1, rest: 0 }),
  P({ id: "radius", label: "Corner radius", kind: "number", group: "shape", unit: "px", min: 0, max: 500, step: 1, rest: 0, tokens: "distances" }),
  P({ id: "backgroundColor", label: "Background colour", kind: "color", group: "colour", unit: "", min: 0, max: 0, step: 0, rest: 0 }),
  P({ id: "color", label: "Text colour", kind: "color", group: "colour", unit: "", min: 0, max: 0, step: 0, rest: 0 }),
];

/** The property with this id, or undefined (own lookup, so "constructor" finds nothing). */
export function propertyById(id: unknown): PropertyInfo | undefined {
  return PROPERTIES.find((p) => p.id === id);
}

// ---------- 3. The spec's shape ----------

export const TRIGGERS = [
  { id: "load", label: "When it appears (page load, ad start)" },
  { id: "hover", label: "On hover" },
  { id: "press", label: "While pressed" },
  { id: "focus", label: "On keyboard focus" },
  { id: "toggle", label: "When switched on" },
  { id: "in-view", label: "When scrolled into view" },
] as const;
export type TriggerId = (typeof TRIGGERS)[number]["id"];

export const DIRECTIONS = ["normal", "reverse", "alternate", "alternate-reverse"] as const;
export type Direction = (typeof DIRECTIONS)[number];
export const FILLS = ["none", "forwards", "backwards", "both"] as const;
export type Fill = (typeof FILLS)[number];
export const REDUCED_STRATEGIES = [
  { id: "fade", label: "Keep fades and colour changes, drop the movement (recommended)" },
  { id: "static", label: "No animation at all: jump straight to the end" },
  { id: "keep", label: "Keep the full animation (only for motion that is not movement)" },
] as const;
export type ReducedStrategy = (typeof REDUCED_STRATEGIES)[number]["id"];

/** A token reference: the token's value times `factor` (for numbers and distances; always 1 for times and curves). */
export type TokenRef = { token: string; factor: number };
/** A colour value, `#rrggbb` only (lower case), the one format every exporter and native platform can take as is. */
export type ColorValue = { color: string };
export type KeyframeValue = number | TokenRef | ColorValue;
/** An easing, or a cubicBezier token. */
export type EasingRef = Easing | { token: string };
/** A time in milliseconds, or a duration token. */
export type TimeRef = number | { token: string };

export type Keyframe = {
  offset: number;
  value: KeyframeValue;
  /** The easing from this keyframe to the next; when left out, the track's easing. Ignored on the last keyframe. */
  easing?: EasingRef;
};

export type Track = {
  property: string;
  keyframes: Keyframe[];
  duration: TimeRef;
  delay: TimeRef;
  easing: EasingRef;
  /** Whole plays, 1 to MAX_ITERATIONS, or "infinite". */
  iterations: number | "infinite";
  direction: Direction;
  fill: Fill;
};

export type BreakpointId = "desktop" | "tablet" | "phone";
export type BreakpointFactors = { duration: number; distance: number };

export type MotionSpec = {
  version: typeof MOTION_SPEC_VERSION;
  name: string;
  trigger: TriggerId;
  /** transform-origin in percent of the element's box (50, 50 is the centre). */
  origin: { x: number; y: number };
  tracks: Track[];
  breakpoints: { tablet: BreakpointFactors; phone: BreakpointFactors };
  reduced: ReducedStrategy;
};

/** The widths the breakpoints mean, matching Tailwind's `sm` (640) and `lg` (1024): phone below 640, tablet below 1024. */
export const BREAKPOINTS: readonly { id: BreakpointId; label: string; maxWidth: number | null; stageWidth: number }[] = [
  { id: "desktop", label: "Desktop", maxWidth: null, stageWidth: 1024 },
  { id: "tablet", label: "Tablet", maxWidth: 1023, stageWidth: 768 },
  { id: "phone", label: "Phone", maxWidth: 639, stageWidth: 375 },
];

// ---------- 4. The gate: parseMotionSpec ----------

export type SpecErrorCode =
  | "not-a-spec"
  | "bad-version"
  | "bad-name"
  | "bad-trigger"
  | "bad-origin"
  | "bad-tracks"
  | "too-many-tracks"
  | "bad-property"
  | "bad-keyframes"
  | "bad-value"
  | "bad-easing"
  | "bad-duration"
  | "bad-delay"
  | "bad-iterations"
  | "bad-direction"
  | "bad-fill"
  | "bad-breakpoints"
  | "bad-reduced";

// One plain sentence per failure, numbers from the same constants. Never contains text from the input.
export const SPEC_ERRORS: Record<SpecErrorCode, string> = Object.assign(Object.create(null), {
  "not-a-spec": "That is not a motion spec.",
  "bad-version": `This spec is from a different version of the tool (this one reads version ${MOTION_SPEC_VERSION}).`,
  "bad-name": `The name must be 1 to ${MAX_SPEC_NAME_LENGTH} letters, numbers, spaces or . _ , & ( ) ' -`,
  "bad-trigger": "The trigger must be one of the listed triggers.",
  "bad-origin": "The transform origin must be two percentages from 0 to 100.",
  "bad-tracks": "An animation's tracks must be a list (an empty list means no animation).",
  "too-many-tracks": `An animation can have at most ${MAX_TRACKS} tracks.`,
  "bad-property": "A track animates a property the tool does not know.",
  "bad-keyframes": `A track needs 2 to ${MAX_KEYFRAMES} keyframes, starting at 0%, ending at 100%, each later than the one before.`,
  "bad-value": "A keyframe value is outside the property's range, or the wrong kind of value for it.",
  "bad-easing": "An easing is not a valid curve, steps or spring.",
  "bad-duration": `A duration must be 0 to ${MAX_DURATION_MS} milliseconds, or a duration token.`,
  "bad-delay": `A delay must be 0 to ${MAX_DELAY_MS} milliseconds, or a duration token.`,
  "bad-iterations": `A track plays 1 to ${MAX_ITERATIONS} times, or forever.`,
  "bad-direction": "The direction must be normal, reverse, alternate or alternate-reverse.",
  "bad-fill": "The fill must be none, forwards, backwards or both.",
  "bad-breakpoints": `Breakpoint speed must be ${BREAKPOINT_DURATION_FACTOR.min} to ${BREAKPOINT_DURATION_FACTOR.max} times, distance ${BREAKPOINT_DISTANCE_FACTOR.min} to ${BREAKPOINT_DISTANCE_FACTOR.max} times.`,
  "bad-reduced": "The reduced motion choice must be one of the listed choices.",
});

export function specErrorMessage(code: string): string | undefined {
  return Object.hasOwn(SPEC_ERRORS, code) ? SPEC_ERRORS[code as SpecErrorCode] : undefined;
}

export type SpecResult = { ok: true; spec: MotionSpec } | { ok: false; error: SpecErrorCode; track?: number };

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const isNum = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const inRange = (n: unknown, min: number, max: number): n is number => isNum(n) && n >= min && n <= max;
// The same alphabet as a token set's name (design-tokens.ts LABEL): safe inside a CSS comment and a code string.
const LABEL = /^[\p{L}\p{N} ._,&()'-]+$/u;
const isLabel = (x: unknown): x is string =>
  typeof x === "string" && x.length >= 1 && x.length <= MAX_SPEC_NAME_LENGTH && x === x.trim() && LABEL.test(x);
const HEX6 = /^#[0-9a-f]{6}$/;

function tokenRef(x: unknown): { token: string } | null {
  return isRecord(x) && isValidName(x.token) ? { token: x.token } : null;
}

function parseTime(x: unknown, max: number): TimeRef | null {
  if (inRange(x, 0, max)) return x;
  return tokenRef(x);
}

function parseEasingRef(x: unknown): EasingRef | null {
  return tokenRef(x) ?? parseEasing(x);
}

function parseValue(x: unknown, property: PropertyInfo): KeyframeValue | null {
  if (property.kind === "color") {
    return isRecord(x) && typeof x.color === "string" && HEX6.test(x.color) ? { color: x.color } : null;
  }
  if (inRange(x, property.min, property.max)) return x;
  if (property.tokens !== undefined && isRecord(x) && isValidName(x.token) && inRange(x.factor, -MAX_TOKEN_FACTOR, MAX_TOKEN_FACTOR)) {
    return { token: x.token, factor: x.factor };
  }
  return null;
}

type TrackResult = { ok: true; track: Track } | { ok: false; error: SpecErrorCode };

function parseTrack(raw: unknown): TrackResult {
  const fail = (error: SpecErrorCode): TrackResult => ({ ok: false, error });
  if (!isRecord(raw)) return fail("bad-property");
  const property = propertyById(raw.property);
  if (property === undefined) return fail("bad-property");

  const rawFrames = raw.keyframes;
  if (!Array.isArray(rawFrames) || rawFrames.length < 2 || rawFrames.length > MAX_KEYFRAMES) return fail("bad-keyframes");
  const keyframes: Keyframe[] = [];
  for (const [i, frame] of rawFrames.entries()) {
    if (!isRecord(frame) || !inRange(frame.offset, 0, 1)) return fail("bad-keyframes");
    if (i === 0 && frame.offset !== 0) return fail("bad-keyframes");
    if (i === rawFrames.length - 1 && frame.offset !== 1) return fail("bad-keyframes");
    if (i > 0 && frame.offset <= keyframes[i - 1].offset) return fail("bad-keyframes");
    const value = parseValue(frame.value, property);
    if (value === null) return fail("bad-value");
    let easing: EasingRef | undefined;
    if (frame.easing !== undefined) {
      const parsed = parseEasingRef(frame.easing);
      if (parsed === null) return fail("bad-easing");
      easing = parsed;
    }
    keyframes.push({ offset: frame.offset, value, ...(easing !== undefined && { easing }) });
  }

  const duration = parseTime(raw.duration, MAX_DURATION_MS);
  if (duration === null) return fail("bad-duration");
  const delay = parseTime(raw.delay, MAX_DELAY_MS);
  if (delay === null) return fail("bad-delay");
  const easing = parseEasingRef(raw.easing);
  if (easing === null) return fail("bad-easing");
  const iterations = raw.iterations;
  if (iterations !== "infinite" && !(Number.isInteger(iterations) && inRange(iterations, 1, MAX_ITERATIONS))) return fail("bad-iterations");
  if (!(DIRECTIONS as readonly unknown[]).includes(raw.direction)) return fail("bad-direction");
  if (!(FILLS as readonly unknown[]).includes(raw.fill)) return fail("bad-fill");

  return {
    ok: true,
    track: {
      property: property.id,
      keyframes,
      duration,
      delay,
      easing,
      iterations: iterations as number | "infinite",
      direction: raw.direction as Direction,
      fill: raw.fill as Fill,
    },
  };
}

function parseFactors(x: unknown): BreakpointFactors | null {
  if (!isRecord(x)) return null;
  const { duration, distance } = x;
  if (!inRange(duration, BREAKPOINT_DURATION_FACTOR.min, BREAKPOINT_DURATION_FACTOR.max)) return null;
  if (!inRange(distance, BREAKPOINT_DISTANCE_FACTOR.min, BREAKPOINT_DISTANCE_FACTOR.max)) return null;
  return { duration, distance };
}

/**
  The only way to get a `MotionSpec` from data you don't control (an import, a slider, a preset edited by hand).
  Returns a CLEAN COPY holding only the known fields, or the first problem found (with the track's index when the
  problem is inside a track). Token names are checked for shape here; whether the token exists is checked when the
  spec is resolved against a token set (`resolveSpec`), because tokens can be edited while the spec stays.
*/
export function parseMotionSpec(input: unknown): SpecResult {
  if (!isRecord(input)) return { ok: false, error: "not-a-spec" };
  if (input.version !== MOTION_SPEC_VERSION) return { ok: false, error: "bad-version" };
  if (!isLabel(input.name)) return { ok: false, error: "bad-name" };
  if (!TRIGGERS.some((t) => t.id === input.trigger)) return { ok: false, error: "bad-trigger" };
  const origin = input.origin;
  if (!isRecord(origin) || !inRange(origin.x, 0, 100) || !inRange(origin.y, 0, 100)) return { ok: false, error: "bad-origin" };

  const rawTracks = input.tracks;
  // An empty list is allowed: it is an element that doesn't animate (an ad layer set to "No animation").
  if (!Array.isArray(rawTracks)) return { ok: false, error: "bad-tracks" };
  if (rawTracks.length > MAX_TRACKS) return { ok: false, error: "too-many-tracks" };
  const tracks: Track[] = [];
  for (const [i, raw] of rawTracks.entries()) {
    const result = parseTrack(raw);
    if (!result.ok) return { ok: false, error: result.error, track: i };
    tracks.push(result.track);
  }

  const bp = input.breakpoints;
  const tablet = isRecord(bp) ? parseFactors(bp.tablet) : null;
  const phone = isRecord(bp) ? parseFactors(bp.phone) : null;
  if (tablet === null || phone === null) return { ok: false, error: "bad-breakpoints" };
  if (!REDUCED_STRATEGIES.some((r) => r.id === input.reduced)) return { ok: false, error: "bad-reduced" };

  return {
    ok: true,
    spec: {
      version: MOTION_SPEC_VERSION,
      name: input.name,
      trigger: input.trigger as TriggerId,
      origin: { x: origin.x, y: origin.y },
      tracks,
      breakpoints: { tablet, phone },
      reduced: input.reduced as ReducedStrategy,
    },
  };
}

// ---------- 5. Resolving tokens and breakpoints ----------

export type Rgb = { r: number; g: number; b: number };
export type ResolvedValue = number | Rgb;

export type ResolvedKeyframe = { offset: number; value: ResolvedValue; easing: Easing };
export type ResolvedTrack = {
  property: PropertyInfo;
  keyframes: ResolvedKeyframe[];
  durationMs: number;
  delayMs: number;
  /** Whole plays, or Infinity. */
  iterations: number;
  direction: Direction;
  fill: Fill;
};
export type ResolvedSpec = { name: string; trigger: TriggerId; origin: { x: number; y: number }; tracks: ResolvedTrack[] };

export type ResolveProblem = { code: "missing-token" | "out-of-range"; track: number; token?: string };
export type ResolveResult = { ok: true; spec: ResolvedSpec } | { ok: false; problem: ResolveProblem };

/** The breakpoint's factors (desktop is the base: 1 and 1). */
export function factorsFor(spec: MotionSpec, breakpoint: BreakpointId): BreakpointFactors {
  return breakpoint === "desktop" ? { duration: 1, distance: 1 } : spec.breakpoints[breakpoint];
}

/** `#rrggbb` -> channels (the gate already checked the shape). */
export function hexToRgb(hex: string): Rgb {
  return { r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) };
}

/**
  The spec with every token replaced by its number and the breakpoint's factors applied: durations and delays times
  the duration factor, on-screen distances (x, y) times the distance factor. Fails when a token doesn't exist (or is
  the wrong kind), or when a token's value, after its factor, falls outside the property's range.
*/
export function resolveSpec(spec: MotionSpec, tokens: MotionTokenValues, breakpoint: BreakpointId = "desktop"): ResolveResult {
  const factors = factorsFor(spec, breakpoint);
  const tracks: ResolvedTrack[] = [];
  for (const [index, track] of spec.tracks.entries()) {
    const property = propertyById(track.property) as PropertyInfo;
    const problem = (code: ResolveProblem["code"], token?: string): ResolveResult => ({
      ok: false,
      problem: { code, track: index, ...(token !== undefined && { token }) },
    });

    const time = (ref: TimeRef): number | string => {
      if (typeof ref === "number") return ref;
      const ms = tokens.durations.get(ref.token);
      return ms === undefined ? ref.token : ms;
    };
    const duration = time(track.duration);
    if (typeof duration === "string") return problem("missing-token", duration);
    const delay = time(track.delay);
    if (typeof delay === "string") return problem("missing-token", delay);

    const easingOf = (ref: EasingRef): Easing | string => {
      if (!("token" in ref)) return ref;
      const points = tokens.curves.get(ref.token);
      return points === undefined ? ref.token : { kind: "bezier", points };
    };
    const trackEasing = easingOf(track.easing);
    if (typeof trackEasing === "string") return problem("missing-token", trackEasing);

    const keyframes: ResolvedKeyframe[] = [];
    for (const frame of track.keyframes) {
      const easing = frame.easing === undefined ? trackEasing : easingOf(frame.easing);
      if (typeof easing === "string") return problem("missing-token", easing);
      let value: ResolvedValue;
      if (typeof frame.value === "number") value = frame.value;
      else if ("color" in frame.value) value = hexToRgb(frame.value.color);
      else {
        const pool = property.tokens === "distances" ? tokens.distances : tokens.numbers;
        const base = pool.get(frame.value.token);
        if (base === undefined) return problem("missing-token", frame.value.token);
        value = base * frame.value.factor;
        if (value < property.min || value > property.max) return problem("out-of-range", frame.value.token);
      }
      if (property.distance) value = (value as number) * factors.distance;
      keyframes.push({ offset: frame.offset, value, easing });
    }

    tracks.push({
      property,
      keyframes,
      durationMs: duration * factors.duration,
      delayMs: delay * factors.duration,
      iterations: track.iterations === "infinite" ? Infinity : track.iterations,
      direction: track.direction,
      fill: track.fill,
    });
  }
  return { ok: true, spec: { name: spec.name, trigger: spec.trigger, origin: spec.origin, tracks } };
}

// ---------- 6. Sampling: what a track looks like at a moment ----------

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** A track's value at iteration progress p (0 to 1): find the keyframe segment, ease within it, interpolate. */
export function valueAtProgress(track: ResolvedTrack, p: number): ResolvedValue {
  const frames = track.keyframes;
  let i = 0;
  while (i < frames.length - 2 && p > frames[i + 1].offset) i += 1;
  const from = frames[i];
  const to = frames[i + 1];
  const local = Math.min(1, Math.max(0, (p - from.offset) / (to.offset - from.offset)));
  const eased = easingAt(from.easing, local);
  if (typeof from.value === "number") return lerp(from.value, to.value as number, eased);
  const a = from.value;
  const b = to.value as Rgb;
  // Colours: channel by channel, clamped (an overshooting curve can't make a channel go past 0 or 255).
  const channel = (x: number, y: number) => Math.min(255, Math.max(0, Math.round(lerp(x, y, eased))));
  return { r: channel(a.r, b.r), g: channel(a.g, b.g), b: channel(a.b, b.b) };
}

// Whether iteration number `n` (0 = the first) plays backwards.
function reversed(direction: Direction, n: number): boolean {
  if (direction === "reverse") return true;
  if (direction === "alternate") return n % 2 === 1;
  if (direction === "alternate-reverse") return n % 2 === 0;
  return false;
}

/**
  The track's value `ms` milliseconds after the trigger, or `null` when it has no effect then (before its delay
  without a backwards fill, after its end without a forwards fill). Follows CSS: an iteration boundary shows the END
  of the iteration that just finished; a zero duration jumps straight to the end state.
*/
export function sampleTrack(track: ResolvedTrack, ms: number): ResolvedValue | null {
  const local = ms - track.delayMs;
  const fillsBack = track.fill === "backwards" || track.fill === "both";
  const fillsForward = track.fill === "forwards" || track.fill === "both";
  if (local < 0) return fillsBack ? valueAtProgress(track, reversed(track.direction, 0) ? 1 : 0) : null;
  if (local >= activeMs(track)) {
    if (!fillsForward) return null;
    return endValue(track);
  }
  const iteration = Math.floor(local / track.durationMs);
  const p = (local - iteration * track.durationMs) / track.durationMs;
  return valueAtProgress(track, reversed(track.direction, iteration) ? 1 - p : p);
}

/** The value the track holds once it has finished (a finite track; forever-looping ones never finish). */
export function endValue(track: ResolvedTrack): ResolvedValue {
  const last = Number.isFinite(track.iterations) ? track.iterations - 1 : 0;
  return valueAtProgress(track, reversed(track.direction, last) ? 0 : 1);
}

/** How long the track runs after its delay: duration times plays (Infinity for a forever loop; 0 for a zero duration,
 *  where 0 x Infinity would otherwise be NaN). */
export function activeMs(track: ResolvedTrack): number {
  return track.durationMs === 0 ? 0 : track.durationMs * track.iterations;
}

/** When the last track ends (ms after the trigger), or Infinity when any track loops forever. */
export function totalMs(spec: ResolvedSpec): number {
  let end = 0;
  for (const track of spec.tracks) end = Math.max(end, track.delayMs + activeMs(track));
  return end;
}

/** Each property's value at `ms`, a later track winning over an earlier one on the same property (as in CSS). */
export function sampleSpec(spec: ResolvedSpec, ms: number): Map<string, ResolvedValue> {
  const values = new Map<string, ResolvedValue>();
  for (const track of spec.tracks) {
    const value = sampleTrack(track, ms);
    if (value !== null) values.set(track.property.id, value);
  }
  return values;
}

// ---------- 7. From values to CSS (for the stage) ----------

export type FrameStyle = {
  opacity?: string;
  transform?: string;
  transformOrigin: string;
  filter?: string;
  clipPath?: string;
  borderRadius?: string;
  backgroundColor?: string;
  color?: string;
};

const n = (value: number, places = 3) => String(round(value, places));
export const rgbCss = (c: Rgb): string => `rgb(${c.r}, ${c.g}, ${c.b})`;

/**
  The inline style for one frame: only what some track sets (so the element keeps its own styles otherwise). The
  transform order is fixed, as in the exported CSS: translate, rotate, scale, skew. Every number came through the
  gate, so the text is always well-formed.
*/
export function frameStyle(values: Map<string, ResolvedValue>, origin: { x: number; y: number }): FrameStyle {
  const num = (id: string, fallback: number) => (values.has(id) ? (values.get(id) as number) : fallback);
  const style: FrameStyle = { transformOrigin: `${n(origin.x)}% ${n(origin.y)}%` };
  if (values.has("opacity")) style.opacity = n(num("opacity", 1));

  const parts: string[] = [];
  if (values.has("x") || values.has("y")) parts.push(`translate(${n(num("x", 0), 2)}px, ${n(num("y", 0), 2)}px)`);
  if (values.has("rotate")) parts.push(`rotate(${n(num("rotate", 0), 2)}deg)`);
  if (values.has("scale") || values.has("scaleX") || values.has("scaleY")) {
    const s = num("scale", 1);
    parts.push(`scale(${n(s * num("scaleX", 1))}, ${n(s * num("scaleY", 1))})`);
  }
  if (values.has("skewX") || values.has("skewY")) parts.push(`skew(${n(num("skewX", 0), 2)}deg, ${n(num("skewY", 0), 2)}deg)`);
  if (parts.length > 0) style.transform = parts.join(" ");

  const filters: string[] = [];
  if (values.has("blur")) filters.push(`blur(${n(Math.max(0, num("blur", 0)), 2)}px)`);
  if (values.has("brightness")) filters.push(`brightness(${n(Math.max(0, num("brightness", 1)))})`);
  if (values.has("saturate")) filters.push(`saturate(${n(Math.max(0, num("saturate", 1)))})`);
  if (filters.length > 0) style.filter = filters.join(" ");

  if (["clipTop", "clipRight", "clipBottom", "clipLeft"].some((id) => values.has(id))) {
    const c = (id: string) => `${n(Math.min(100, Math.max(0, num(id, 0))), 2)}%`;
    style.clipPath = `inset(${c("clipTop")} ${c("clipRight")} ${c("clipBottom")} ${c("clipLeft")})`;
  }
  if (values.has("radius")) style.borderRadius = `${n(Math.max(0, num("radius", 0)), 2)}px`;
  if (values.has("backgroundColor")) style.backgroundColor = rgbCss(values.get("backgroundColor") as Rgb);
  if (values.has("color")) style.color = rgbCss(values.get("color") as Rgb);
  return style;
}

// ---------- 8. Reduced motion ----------

/**
  The version of the spec for people whose system asks for less motion (`prefers-reduced-motion: reduce`):
    fade    movement tracks hold their END value from the moment they would have started (so a switched-on toggle still
            shows its knob on the right) instead of moving; everything else stays, but a forever loop plays once.
    static  every track holds its end value: nothing animates.
    keep    unchanged (motion-safety.ts warns when this keeps movement).
  A held track becomes two equal keyframes with a zero duration, which CSS, the stage and every exporter already
  understand as "jump to this value".
*/
export function reducedSpec(spec: MotionSpec): MotionSpec {
  if (spec.reduced === "keep") return spec;
  const tracks = spec.tracks.map((track): Track => {
    const property = propertyById(track.property) as PropertyInfo;
    const hold = spec.reduced === "static" || property.movement;
    if (!hold) return track.iterations === "infinite" ? { ...track, iterations: 1 } : track;
    const end = endKeyframeValue(track);
    return {
      ...track,
      keyframes: [
        { offset: 0, value: end },
        { offset: 1, value: end },
      ],
      duration: 0,
      iterations: 1,
      direction: "normal",
    };
  });
  return { ...spec, tracks };
}

// The keyframe (as written, tokens and all) the track ends on: the last one, or the first when the final play runs
// backwards. A forever loop counts as ending after its first play.
function endKeyframeValue(track: Track): KeyframeValue {
  const plays = track.iterations === "infinite" ? 1 : track.iterations;
  const frames = track.keyframes;
  return reversed(track.direction, plays - 1) ? frames[0].value : frames[frames.length - 1].value;
}

// ---------- 9. A new, empty-ish spec ----------

/** A fresh spec: one opacity fade from 0 to 1 on load, 250 ms, standard easing, no breakpoint changes. */
export function blankSpec(name = "New animation"): MotionSpec {
  return {
    version: MOTION_SPEC_VERSION,
    name,
    trigger: "load",
    origin: { x: 50, y: 50 },
    tracks: [blankTrack("opacity")],
    breakpoints: { tablet: { duration: 1, distance: 1 }, phone: { duration: 1, distance: 1 } },
    reduced: "fade",
  };
}

/** A new track for a property, going from a sensible start to the property's rest value. */
export function blankTrack(propertyId: string): Track {
  const property = propertyById(propertyId) as PropertyInfo;
  const START: Record<string, KeyframeValue> = Object.assign(Object.create(null), {
    opacity: 0,
    x: -40,
    y: 24,
    scale: 0.8,
    scaleX: 0,
    scaleY: 0,
    rotate: -90,
    skewX: 10,
    skewY: 10,
    blur: 8,
    brightness: 2,
    saturate: 0,
    clipLeft: 100,
    clipRight: 100,
    clipTop: 100,
    clipBottom: 100,
    radius: 48,
    backgroundColor: { color: "#ffffff" },
    color: { color: "#000000" },
  });
  const end: KeyframeValue = property.kind === "color" ? (property.id === "color" ? { color: "#ffffff" } : { color: "#1d4ed8" }) : property.rest;
  return {
    property: property.id,
    keyframes: [
      { offset: 0, value: START[property.id] },
      { offset: 1, value: end },
    ],
    duration: 250,
    delay: 0,
    easing: { kind: "bezier", points: [0.2, 0, 0, 1] },
    iterations: 1,
    direction: "normal",
    fill: "both",
  };
}
