// Developer handoff for the motion tools (/resources/motion-tools), part 1: the shared rules, the CSS snippet and the
// JSON spec. (Web Animations and GSAP are in motion-export-js.ts, SwiftUI and Jetpack Compose in motion-export-native.ts.)
//
// HOW THE CSS WORKS, AND WHY. Each track is its own `@keyframes` rule and its own entry in the `animation` list, so
// every track keeps its own duration, delay, easing, plays, direction and fill, exactly like the tool's stage. The
// catch: two tracks that both write `transform` (say x and scale) would overwrite each other. So the parts of a
// transform, a filter and a clip each animate a REGISTERED CUSTOM PROPERTY (`--mt-x`, `--mt-scale`, ...: `@property`
// rules, in every current browser), and the element's `transform` is built from those once. Opacity, corner radius
// and the colours have no such problem and animate the real property.
//
// TOKENS. A value, duration, delay or curve that came from a design token is written as `var(--token-name, <value>)`:
// it follows the token when the person's own CSS defines it, and still works when pasted on its own. The JSON spec
// lists every token used.
//
// SAFETY. Like the design token exporters, every exporter first runs the spec through the gate (`parseMotionSpec`)
// and throws when it fails; only the clean copy is written. Names are a small alphabet (no `*`, `/` or quotes), class
// names are kebab-case, numbers are numbers: nothing from the spec can break out of a comment, a string or a rule.
//
// Pure: no framework imports, no network, no clock (motion-export.test.ts).
import { isValidName } from "./design-tokens.ts";
import { easingCss, round, type Easing } from "./easing.ts";
import type { MotionTokenValues } from "./motion-tokens.ts";
import { safetyFlags } from "./motion-safety.ts";
import {
  BREAKPOINTS,
  TRIGGERS,
  parseMotionSpec,
  propertyById,
  reducedSpec,
  resolveSpec,
  totalMs,
  type BreakpointFactors,
  type BreakpointId,
  type EasingRef,
  type KeyframeValue,
  type MotionSpec,
  type PropertyInfo,
  type ResolvedSpec,
  type TimeRef,
  type Track,
} from "./motion-spec.ts";

// ---------- 1. Shared ----------

/** The one gate, for every exporter. Throws for a spec that did not pass it (a bug in the caller, not user data). */
export function checkedSpec(input: MotionSpec): MotionSpec {
  const result = parseMotionSpec(input);
  if (!result.ok) throw new RangeError(`not a valid motion spec (${result.error}): refusing to export it`);
  return result.spec;
}

/** Resolves for a breakpoint, throwing when a token is missing (the tool only offers export for specs that resolve). */
export function resolvedOrThrow(spec: MotionSpec, tokens: MotionTokenValues, breakpoint: BreakpointId = "desktop"): ResolvedSpec {
  const result = resolveSpec(spec, tokens, breakpoint);
  if (!result.ok) throw new RangeError(`the spec can't be resolved (${result.problem.code}): refusing to export it`);
  return result.spec;
}

/** A class name must be a legal kebab-case name (the token name rule), so it is safe in a selector and a string. */
export function checkedClass(className: string): string {
  if (!isValidName(className)) throw new RangeError("not a valid class name");
  return className;
}

/** "Card Hover (v2)" -> "card-hover-v2"; "motion" when nothing usable is left. At most 40 characters. */
export function slugOf(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "motion" : slug.slice(0, 40).replace(/-+$/, "");
}

/** A number as code writes it: at most 4 decimals, no "-0". */
export const num = (n: number): string => String(round(n, 4));

/** The trigger's words, for comments ("plays on hover"). */
export function triggerLabel(trigger: string): string {
  return (TRIGGERS.find((t) => t.id === trigger) as (typeof TRIGGERS)[number]).label;
}

/** Every token the spec names (times, curves, values), sorted, once each. */
export function tokensUsed(spec: MotionSpec): string[] {
  const names = new Set<string>();
  const add = (ref: unknown) => {
    if (typeof ref === "object" && ref !== null && "token" in ref) names.add((ref as { token: string }).token);
  };
  for (const track of spec.tracks) {
    add(track.duration);
    add(track.delay);
    add(track.easing);
    for (const frame of track.keyframes) {
      add(frame.value);
      add(frame.easing);
    }
  }
  return [...names].sort();
}

// ---------- 2. How each property is written in CSS ----------

/** A registered custom property: its name, `@property` syntax and identity value. */
export type CssVar = { name: string; syntax: string; initial: string };

const v = (name: string, syntax: string, initial: string): CssVar => ({ name, syntax, initial });

/** Properties animated through a registered custom property (everything that is part of a transform, filter or clip). */
export const CSS_VARS: Record<string, CssVar> = Object.assign(Object.create(null), {
  x: v("--mt-x", "<length>", "0px"),
  y: v("--mt-y", "<length>", "0px"),
  scale: v("--mt-scale", "<number>", "1"),
  scaleX: v("--mt-scale-x", "<number>", "1"),
  scaleY: v("--mt-scale-y", "<number>", "1"),
  rotate: v("--mt-rotate", "<angle>", "0deg"),
  skewX: v("--mt-skew-x", "<angle>", "0deg"),
  skewY: v("--mt-skew-y", "<angle>", "0deg"),
  blur: v("--mt-blur", "<length>", "0px"),
  brightness: v("--mt-brightness", "<number>", "1"),
  saturate: v("--mt-saturate", "<number>", "1"),
  clipTop: v("--mt-clip-top", "<percentage>", "0%"),
  clipRight: v("--mt-clip-right", "<percentage>", "0%"),
  clipBottom: v("--mt-clip-bottom", "<percentage>", "0%"),
  clipLeft: v("--mt-clip-left", "<percentage>", "0%"),
});

/** Properties animated directly, by their CSS name. */
export const CSS_DIRECT: Record<string, string> = Object.assign(Object.create(null), {
  opacity: "opacity",
  radius: "border-radius",
  backgroundColor: "background-color",
  color: "color",
});

/** The CSS property a keyframe writes for this track's property. */
export function keyframeProperty(id: string): string {
  return Object.hasOwn(CSS_VARS, id) ? CSS_VARS[id].name : CSS_DIRECT[id];
}

/** The plain-words description for the JSON spec: what the track changes on the element. */
export function cssTarget(id: string): string {
  if (Object.hasOwn(CSS_DIRECT, id)) return CSS_DIRECT[id];
  const { group } = propertyById(id) as PropertyInfo;
  const where = group === "filter" ? "filter" : group === "clip" ? "clip-path" : "transform";
  return `${where} (through ${CSS_VARS[id].name})`;
}

/**
  The declarations that build `transform`, `filter` and `clip-path` from the custom properties, for the properties
  the spec uses (only those, so an element's own filter or clip is left alone when nothing animates it).
*/
export function compositeDeclarations(used: ReadonlySet<string>): string[] {
  const has = (id: string) => used.has(id);
  const ref = (id: string) => `var(${CSS_VARS[id].name})`;
  const lines: string[] = [];
  const transform: string[] = [];
  if (has("x") || has("y")) transform.push(`translate(${has("x") ? ref("x") : "0px"}, ${has("y") ? ref("y") : "0px"})`);
  if (has("rotate")) transform.push(`rotate(${ref("rotate")})`);
  if (has("scale") || has("scaleX") || has("scaleY")) {
    const axis = (own: string) => {
      const terms = ["scale", own].filter(has).map(ref);
      return terms.length === 1 ? terms[0] : terms.length === 2 ? `calc(${terms[0]} * ${terms[1]})` : "1";
    };
    transform.push(`scale(${axis("scaleX")}, ${axis("scaleY")})`);
  }
  if (has("skewX") || has("skewY")) transform.push(`skew(${has("skewX") ? ref("skewX") : "0deg"}, ${has("skewY") ? ref("skewY") : "0deg"})`);
  if (transform.length > 0) lines.push(`transform: ${transform.join(" ")};`);
  const filter = (["blur", "brightness", "saturate"] as const).filter(has).map((id) => `${id}(${ref(id)})`);
  if (filter.length > 0) lines.push(`filter: ${filter.join(" ")};`);
  if (["clipTop", "clipRight", "clipBottom", "clipLeft"].some(has)) {
    const edge = (id: string) => (has(id) ? ref(id) : "0%");
    lines.push(`clip-path: inset(${edge("clipTop")} ${edge("clipRight")} ${edge("clipBottom")} ${edge("clipLeft")});`);
  }
  return lines;
}

// ---------- 3. Values as CSS text ----------

const unitOf = (property: PropertyInfo) => property.unit;

/** A token's value as CSS text, for a `var()` fallback. */
function tokenCss(property: PropertyInfo, token: string, tokens: MotionTokenValues): string {
  const pool = property.tokens === "distances" ? tokens.distances : tokens.numbers;
  return `${num(pool.get(token) as number)}${unitOf(property)}`;
}

/**
  A keyframe value as CSS: a number with the property's unit, a token as `var(--token, fallback)` (times its factor),
  a colour as hex. On-screen distances are multiplied by `--mt-distance` when the spec scales distances at a breakpoint.
*/
export function valueCss(property: PropertyInfo, value: KeyframeValue, tokens: MotionTokenValues, scaleDistances: boolean): string {
  if (typeof value === "object" && "color" in value) return value.color;
  // The value as a product of terms, written as ONE calc() (never calc(calc(...))): a number, or a token and its factor,
  // then the breakpoint's distance variable. Zero stays a plain zero, whatever it is multiplied by.
  const terms =
    typeof value === "number"
      ? [`${num(value)}${unitOf(property)}`]
      : [`var(--${value.token}, ${tokenCss(property, value.token, tokens)})`, ...(value.factor === 1 ? [] : [num(value.factor)])];
  if (value === 0) return terms[0];
  if (scaleDistances && property.distance) terms.push("var(--mt-distance, 1)");
  return terms.length === 1 ? terms[0] : `calc(${terms.join(" * ")})`;
}

/** A duration or delay as CSS, times a factor (a breakpoint's duration factor). */
export function timeCss(ref: TimeRef, tokens: MotionTokenValues, factor = 1): string {
  if (typeof ref === "number") return `${num(ref * factor)}ms`;
  const base = `var(--${ref.token}, ${num(tokens.durations.get(ref.token) as number)}ms)`;
  return factor === 1 ? base : `calc(${base} * ${num(factor)})`;
}

/** An easing as CSS: the curve, steps or spring as `linear()`, or a curve token as `var(--token, cubic-bezier(...))`. */
export function easingRefCss(ref: EasingRef, tokens: MotionTokenValues): string {
  if (!("token" in ref)) return easingCss(ref);
  const points = tokens.curves.get(ref.token) as readonly number[];
  return `var(--${ref.token}, cubic-bezier(${points.map(num).join(", ")}))`;
}

// ---------- 4. CSS ----------

/** The selector that starts the animation, for the trigger. */
export function triggerSelector(trigger: string, className: string): string {
  const sel = `.${className}`;
  switch (trigger) {
    case "hover":
      return `${sel}:hover`;
    case "press":
      return `${sel}:active`;
    case "focus":
      return `${sel}:focus-visible`;
    case "toggle":
      return `${sel}.is-on,\n${sel}[aria-pressed="true"],\n${sel}[aria-checked="true"],\n${sel}[aria-expanded="true"]`;
    case "in-view":
      return `${sel}.is-in-view`;
    default:
      return sel;
  }
}

const TRIGGER_NOTES: Record<string, string> = Object.assign(Object.create(null), {
  toggle: "Add the class is-on (or set aria-pressed, aria-checked or aria-expanded to true) to play it.",
  "in-view": "Add the class is-in-view when it scrolls into view (an IntersectionObserver is the usual way).",
});

type CssPieces = { properties: Set<string>; base: string[]; animated: string[]; media: string[]; keyframes: string[]; notes: string[] };

// Indents every line, including the lines inside a multi-line entry (a selector list), leaving blank lines blank.
const indent = (lines: readonly string[], by = "  ") =>
  lines.flatMap((line) => line.split("\n")).map((line) => (line === "" ? "" : `${by}${line}`));

// One `@keyframes` rule per track. A keyframe with its own easing names it (it shapes the segment that starts there).
function keyframesRule(name: string, track: Track, tokens: MotionTokenValues, scaleDistances: boolean): string {
  const property = propertyById(track.property) as PropertyInfo;
  const cssName = keyframeProperty(property.id);
  const body = track.keyframes.map((frame, i) => {
    const decls = [`${cssName}: ${valueCss(property, frame.value, tokens, scaleDistances)};`];
    if (frame.easing !== undefined && i < track.keyframes.length - 1) decls.push(`animation-timing-function: ${easingRefCss(frame.easing, tokens)};`);
    return `  ${num(frame.offset * 100)}% { ${decls.join(" ")} }`;
  });
  return `@keyframes ${name} {\n${body.join("\n")}\n}`;
}

// One entry of the `animation` list: name duration easing delay plays direction fill.
function animationEntry(name: string, track: Track, tokens: MotionTokenValues): string {
  const plays = track.iterations === "infinite" ? "infinite" : String(track.iterations);
  return `${name} ${timeCss(track.duration, tokens)} ${easingRefCss(track.easing, tokens)} ${timeCss(track.delay, tokens)} ${plays} ${track.direction} ${track.fill}`;
}

// The `animation` declaration: one entry on its line, several on their own lines.
const animationDeclaration = (entries: readonly string[]): string[] =>
  entries.length === 0
    ? ["animation: none;"]
    : entries.length === 1
      ? [`animation: ${entries[0]};`]
      : ["animation:", ...entries.map((e, i) => `  ${e}${i === entries.length - 1 ? ";" : ","}`)];

function cssPieces(input: MotionSpec, tokens: MotionTokenValues, className: string): CssPieces {
  const spec = checkedSpec(input);
  resolvedOrThrow(spec, tokens); // every token must exist before anything is written
  const cls = checkedClass(className);
  const slug = `${cls}-${slugOf(spec.name)}`;
  const used = new Set(spec.tracks.map((t) => t.property));
  const varsUsed = new Set([...used].filter((id) => Object.hasOwn(CSS_VARS, id)));
  const scalesDistance =
    spec.tracks.some((t) => (propertyById(t.property) as PropertyInfo).distance) &&
    (spec.breakpoints.tablet.distance !== 1 || spec.breakpoints.phone.distance !== 1);
  const trig = triggerSelector(spec.trigger, cls);

  const keyframes = spec.tracks.map((track, i) => keyframesRule(`${slug}-${i + 1}-${track.property.toLowerCase()}`, track, tokens, scalesDistance));
  const entries = spec.tracks.map((track, i) => animationEntry(`${slug}-${i + 1}-${track.property.toLowerCase()}`, track, tokens));

  const base = [`.${cls} {`, `  transform-origin: ${num(spec.origin.x)}% ${num(spec.origin.y)}%;`, ...indent(compositeDeclarations(varsUsed)), "}"];
  const animated = spec.tracks.length === 0 ? [] : [`${trig} {`, ...indent(animationDeclaration(entries)), "}"];

  // Breakpoints: narrower screens can be quicker and move less. A block is written only where it changes something
  // compared with what that width would otherwise get: the tablet block applies to phones too (max-width 1023px covers
  // them), so the phone block is compared with the TABLET's factors, not desktop's. Phone comes last so it wins.
  const media: string[] = [];
  const needed = variantsNeeded(spec);
  for (const bp of BREAKPOINTS) {
    if (bp.id === "desktop" || spec.tracks.length === 0 || !needed[bp.id]) continue;
    const f = spec.breakpoints[bp.id];
    const before = bp.id === "phone" ? effectiveTablet(spec) : DESKTOP_FACTORS;
    const inner: string[] = [];
    if (scalesDistance && f.distance !== before.distance) inner.push(`.${cls} { --mt-distance: ${num(f.distance)}; }`);
    if (f.duration !== before.duration) {
      inner.push(`${trig} {`);
      inner.push(`  animation-duration: ${spec.tracks.map((t) => timeCss(t.duration, tokens, f.duration)).join(", ")};`);
      inner.push(`  animation-delay: ${spec.tracks.map((t) => timeCss(t.delay, tokens, f.duration)).join(", ")};`);
      inner.push("}");
    }
    media.push(`/* ${bp.label}: ${num(f.duration)}x the time, ${num(f.distance)}x the distance. */\n@media (max-width: ${bp.maxWidth}px) {\n${indent(inner).join("\n")}\n}`);
  }

  // Reduced motion, last so it wins over the breakpoints.
  if (spec.reduced !== "keep" && spec.tracks.length > 0) {
    const reduced = reducedSpec(spec);
    const names = reduced.tracks.map((track, i) => `${slug}-reduced-${i + 1}-${track.property.toLowerCase()}`);
    keyframes.push(...reduced.tracks.map((track, i) => keyframesRule(names[i], track, tokens, scalesDistance)));
    const list = reduced.tracks.map((track, i) => animationEntry(names[i], track, tokens));
    media.push(
      `/* For people who asked their system for less motion (${spec.reduced === "fade" ? "movement jumps to its end; fades and colours stay" : "everything jumps to its end"}). */\n@media (prefers-reduced-motion: reduce) {\n${indent([`${trig} {`, ...indent(animationDeclaration(list)), "}"]).join("\n")}\n}`,
    );
  }

  const notes = Object.hasOwn(TRIGGER_NOTES, spec.trigger) ? [TRIGGER_NOTES[spec.trigger]] : [];
  return { properties: varsUsed, base, animated, media, keyframes, notes };
}

function propertyRules(ids: Iterable<string>): string[] {
  // Fixed order (the CSS_VARS order), whatever order the tracks came in.
  const wanted = new Set(ids);
  return Object.keys(CSS_VARS)
    .filter((id) => wanted.has(id))
    .map((id) => {
      const p = CSS_VARS[id];
      return `@property ${p.name} {\n  syntax: "${p.syntax}";\n  inherits: false;\n  initial-value: ${p.initial};\n}`;
    });
}

function header(spec: MotionSpec, notes: readonly string[]): string[] {
  const tokens = tokensUsed(spec);
  return [
    `/* ${spec.name}: plays ${triggerLabel(spec.trigger).toLowerCase()}. Made with the NotLinkedIn motion tools. */`,
    ...(tokens.length > 0 ? [`/* Design tokens used: ${tokens.join(", ")}. Each var() carries the token's value as a fallback. */`] : []),
    ...notes.map((note) => `/* ${note} */`),
  ];
}

/**
  The animation as CSS for an element with class `className`: the `@property` rules it needs, the element's base
  rule, the trigger rule with the `animation` list, breakpoint and reduced-motion media queries, then the keyframes.
*/
export function toCss(spec: MotionSpec, tokens: MotionTokenValues, className = "motion"): string {
  const pieces = cssPieces(spec, tokens, className);
  const clean = checkedSpec(spec);
  const blocks = [
    header(clean, pieces.notes).join("\n"),
    ...propertyRules(pieces.properties),
    pieces.base.join("\n"),
    ...(pieces.animated.length > 0 ? [pieces.animated.join("\n")] : ["/* No tracks: this element doesn't animate. */"]),
    ...pieces.media,
    ...pieces.keyframes,
  ];
  return `${blocks.join("\n\n")}\n`;
}

// ---------- 5. JSON spec ----------

function easingJson(ref: EasingRef, tokens: MotionTokenValues): Record<string, unknown> {
  if ("token" in ref) {
    const points = tokens.curves.get(ref.token) as readonly number[];
    return { kind: "bezier", token: ref.token, points: [...points], css: easingRefCss(ref, tokens) };
  }
  return { ...easingFields(ref), css: easingCss(ref) };
}

function easingFields(easing: Easing): Record<string, unknown> {
  if (easing.kind === "bezier") return { kind: "bezier", points: [...easing.points] };
  if (easing.kind === "steps") return { kind: "steps", count: easing.count, position: easing.position };
  return { kind: "spring", stiffness: easing.stiffness, damping: easing.damping, mass: easing.mass };
}

function timeJson(ref: TimeRef, tokens: MotionTokenValues): { ms: number; token?: string } {
  if (typeof ref === "number") return { ms: ref };
  return { ms: tokens.durations.get(ref.token) as number, token: ref.token };
}

function valueJson(property: PropertyInfo, value: KeyframeValue, tokens: MotionTokenValues): Record<string, unknown> {
  if (typeof value === "number") return { value, unit: property.unit };
  if ("color" in value) return { value: value.color };
  const pool = property.tokens === "distances" ? tokens.distances : tokens.numbers;
  return { value: round((pool.get(value.token) as number) * value.factor, 4), unit: property.unit, token: value.token, factor: value.factor };
}

function trackJson(track: Track, tokens: MotionTokenValues): Record<string, unknown> {
  const property = propertyById(track.property) as PropertyInfo;
  const frames = track.keyframes.map((frame, i) => ({
    offset: frame.offset,
    ...valueJson(property, frame.value, tokens),
    ...(frame.easing !== undefined && i < track.keyframes.length - 1 && { easing: easingJson(frame.easing, tokens) }),
  }));
  return {
    property: property.id,
    label: property.label,
    css: cssTarget(property.id),
    from: valueJson(property, track.keyframes[0].value, tokens),
    to: valueJson(property, track.keyframes[track.keyframes.length - 1].value, tokens),
    keyframes: frames,
    duration: timeJson(track.duration, tokens),
    delay: timeJson(track.delay, tokens),
    easing: easingJson(track.easing, tokens),
    iterations: track.iterations,
    direction: track.direction,
    fill: track.fill,
  };
}

/**
  The handoff spec as data: per track the property, from and to values, every keyframe, duration, delay, easing
  (with its CSS), plays, direction and fill; the trigger; the tokens used; the breakpoints; the reduced-motion version;
  the total length (null when something loops forever) and the safety warnings, as fixed codes.
*/
export function toJsonSpec(input: MotionSpec, tokens: MotionTokenValues, className = "motion"): string {
  const spec = checkedSpec(input);
  const cls = checkedClass(className);
  const resolved = resolvedOrThrow(spec, tokens);
  const total = totalMs(resolved);
  const reduced = reducedSpec(spec);
  const data = {
    name: spec.name,
    selector: `.${cls}`,
    trigger: { id: spec.trigger, label: triggerLabel(spec.trigger), selector: triggerSelector(spec.trigger, cls).replace(/\n/g, " ") },
    transformOrigin: `${num(spec.origin.x)}% ${num(spec.origin.y)}%`,
    totalMs: Number.isFinite(total) ? round(total, 4) : null,
    tokensUsed: tokensUsed(spec),
    tracks: spec.tracks.map((t) => trackJson(t, tokens)),
    breakpoints: Object.fromEntries(
      BREAKPOINTS.filter((bp) => bp.id !== "desktop").map((bp) => [
        bp.id,
        { maxWidth: bp.maxWidth, durationFactor: spec.breakpoints[bp.id as "tablet" | "phone"].duration, distanceFactor: spec.breakpoints[bp.id as "tablet" | "phone"].distance },
      ]),
    ),
    reducedMotion: { strategy: spec.reduced, tracks: reduced.tracks.map((t) => trackJson(t, tokens)) },
    warnings: safetyFlags(spec, resolved).map((f) => ({ code: f.code, level: f.level, ...(f.track !== undefined && { track: f.track }) })),
  };
  return `${JSON.stringify(data, null, 2)}\n`;
}

// ---------- 6. Choosing a format ----------

export type MotionExportFormat = "css" | "json" | "waapi" | "gsap" | "swiftui" | "compose";

/** The formats in display order, with a file extension and type for the download. */
export const MOTION_EXPORT_FORMATS: readonly { id: MotionExportFormat; label: string; extension: string; mime: string }[] = [
  { id: "css", label: "CSS", extension: ".css", mime: "text/css" },
  { id: "json", label: "JSON spec", extension: ".motion.json", mime: "application/json" },
  { id: "waapi", label: "Web Animations (JavaScript)", extension: ".waapi.js", mime: "text/javascript" },
  { id: "gsap", label: "GSAP (JavaScript)", extension: ".gsap.js", mime: "text/javascript" },
  { id: "swiftui", label: "SwiftUI (iOS)", extension: ".swift", mime: "text/plain" },
  { id: "compose", label: "Jetpack Compose (Android)", extension: ".kt", mime: "text/plain" },
];

/** A safe download name: the animation's slug plus the format's extension. */
export function motionFilename(name: string, format: MotionExportFormat): string {
  const { extension } = MOTION_EXPORT_FORMATS.find((f) => f.id === format) as (typeof MOTION_EXPORT_FORMATS)[number];
  return `${slugOf(name)}${extension}`;
}

const DESKTOP_FACTORS = { duration: 1, distance: 1 } as const;

// Two sets of factors differ in a way this spec can notice (distance only matters when a track moves on screen).
function differs(spec: MotionSpec, a: BreakpointFactors, b: BreakpointFactors): boolean {
  const hasDistance = spec.tracks.some((t) => (propertyById(t.property) as PropertyInfo).distance);
  return a.duration !== b.duration || (hasDistance && a.distance !== b.distance);
}

// What a tablet-width screen gets: the tablet factors if they change anything, else desktop's.
function effectiveTablet(spec: MotionSpec): BreakpointFactors {
  return differs(spec, spec.breakpoints.tablet, DESKTOP_FACTORS) ? spec.breakpoints.tablet : DESKTOP_FACTORS;
}

/**
  Which breakpoint variants an export must spell out. Shared by every exporter so they agree with each other and
  with the stage: the tablet variant when it differs from desktop; the phone variant when it differs from what a phone
  would otherwise get (the tablet's, since a tablet rule's max-width covers phones too).
*/
export function variantsNeeded(spec: MotionSpec): { tablet: boolean; phone: boolean } {
  return {
    tablet: differs(spec, spec.breakpoints.tablet, DESKTOP_FACTORS),
    phone: differs(spec, spec.breakpoints.phone, effectiveTablet(spec)),
  };
}
