// Developer handoff for the motion tools, part 3: native apps.
//
//   toSwiftUI   SwiftUI on iOS 17 or later, with `keyframeAnimator`: each track becomes a KeyframeTrack whose keyframes
//               carry the exact curve (`UnitCurve.bezier`), a SwiftUI `Spring`, or holds and jumps for steps.
//   toCompose   Jetpack Compose, with one `Animatable` per property and a `keyframes` spec per track (`CubicBezierEasing`,
//               a step or spring `Easing`), repeated with `repeatable` / `infiniteRepeatable`.
//
// WHICH NUMBERS. Native apps run on phones and tablets, so the snippets use the spec's PHONE values (its phone
// breakpoint), and they include the reduced-motion version behind a `reduceMotion` flag (iOS: the Reduce Motion
// setting, `@Environment(\.accessibilityReduceMotion)`; Android: the caller decides, for example from the animator
// duration scale, and "Remove animations" also makes Compose jump to the end by itself). One CSS pixel is written as
// one point (iOS) or one dp (Android), which is what both platforms mean by their unit at 1x.
//
// WHAT DOES NOT TRANSLATE is said in a comment in the snippet, never silently dropped: skew, brightness and saturation
// in Compose have no modifier, so they are listed for the developer to apply their own way.
//
// Same safety as the other exporters: the gate first, then numbers and fixed words only. The animation's name goes
// into comments and, as letters and digits only, into type and function names.
//
// Pure: no framework imports, no network, no clock (motion-export-native.test.ts).
import { stepsAt, type Easing } from "./easing.ts";
import { checkedSpec, num, resolvedOrThrow, slugOf, triggerLabel } from "./motion-export.ts";
import { mirrorPoints, rgbHex } from "./motion-export-js.ts";
import type { MotionTokenValues } from "./motion-tokens.ts";
import { reducedSpec, type MotionSpec, type ResolvedSpec, type ResolvedTrack, type ResolvedValue, type Rgb } from "./motion-spec.ts";

// ---------- 1. Shared ----------

/** "card-hover-v2" -> "CardHoverV2" (letters and digits only; a leading digit gets a "Motion" prefix). */
export function pascalName(name: string): string {
  const pascal = slugOf(name)
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
  return /^[0-9]/.test(pascal) ? `Motion${pascal}` : pascal;
}

/** One play of a track, in order, as the segments both platforms need. */
export type Segment = { to: ResolvedValue; ms: number; easing: Easing; mirrored: boolean };

/** The keyframes of one play, reversed (offsets flipped, each segment's curve time-reversed) when it plays backwards. */
export function playFrames(track: ResolvedTrack, backwards: boolean): { offset: number; value: ResolvedValue; easing: Easing; mirrored: boolean }[] {
  if (!backwards) return track.keyframes.map((f) => ({ offset: f.offset, value: f.value, easing: f.easing, mirrored: false }));
  const reversed = [...track.keyframes].reverse();
  return reversed.map((f, i) => ({ offset: 1 - f.offset, value: f.value, easing: (reversed[i + 1] ?? f).easing, mirrored: true }));
}

/** The segments of one play: from each keyframe to the next, with the time between them. */
export function playSegments(track: ResolvedTrack, backwards: boolean): Segment[] {
  const frames = playFrames(track, backwards);
  return frames.slice(1).map((frame, i) => ({
    to: frame.value,
    ms: (frame.offset - frames[i].offset) * track.durationMs,
    easing: frames[i].easing,
    mirrored: frames[i].mirrored,
  }));
}

const startsBackwards = (direction: string) => direction === "reverse" || direction === "alternate-reverse";

// A colour or number between two values (for the levels of a steps easing).
function mix(a: ResolvedValue, b: ResolvedValue, t: number): ResolvedValue {
  if (typeof a === "number") return a + ((b as number) - a) * t;
  const c = b as Rgb;
  const ch = (x: number, y: number) => Math.round(x + (y - x) * t);
  return { r: ch(a.r, c.r), g: ch(a.g, c.g), b: ch(a.b, c.b) };
}

/**
  The levels a steps segment holds, in order, from `from` to `to`: one per step, at the step's middle (so the edges
  can't be misread), time-reversed when mirrored. Then the segment ends on `to`.
*/
export function stepLevels(easing: Extract<Easing, { kind: "steps" }>, mirrored: boolean, from: ResolvedValue, to: ResolvedValue): ResolvedValue[] {
  const levels: ResolvedValue[] = [];
  for (let k = 0; k < easing.count; k += 1) {
    const mid = (k + 0.5) / easing.count;
    const level = mirrored ? 1 - stepsAt(easing.count, easing.position, 1 - mid) : stepsAt(easing.count, easing.position, mid);
    levels.push(mix(from, to, level));
  }
  return levels;
}

const sameValue = (a: ResolvedValue, b: ResolvedValue) => JSON.stringify(a) === JSON.stringify(b);

function header(spec: MotionSpec, comment: string, what: string): string[] {
  return [
    `${comment} ${spec.name}: ${what}`,
    `${comment} Plays ${triggerLabel(spec.trigger).toLowerCase()}. Made with the NotLinkedIn motion tools.`,
    `${comment} Uses the phone values; 1 CSS pixel is written as 1 point or dp.`,
  ];
}

// ---------- 2. SwiftUI ----------

const SWIFT_TYPES: Record<string, string> = Object.assign(Object.create(null), {
  x: "CGFloat",
  y: "CGFloat",
  blur: "CGFloat",
  radius: "CGFloat",
  clipTop: "CGFloat",
  clipRight: "CGFloat",
  clipBottom: "CGFloat",
  clipLeft: "CGFloat",
  backgroundColor: "Color.Resolved",
  color: "Color.Resolved",
});
const swiftType = (id: string) => (Object.hasOwn(SWIFT_TYPES, id) ? SWIFT_TYPES[id] : "Double");

function swiftValue(value: ResolvedValue): string {
  if (typeof value === "number") return num(value);
  return `Color.Resolved(colorSpace: .sRGB, red: ${num(value.r / 255)}, green: ${num(value.g / 255)}, blue: ${num(value.b / 255)})`;
}

const seconds = (ms: number) => num(ms / 1000);

// The keyframes of one segment in SwiftUI.
function swiftSegment(current: ResolvedValue, seg: Segment): string[] {
  const to = swiftValue(seg.to);
  const d = seconds(seg.ms);
  if (seg.ms === 0) return [`MoveKeyframe(${to})`];
  if (seg.easing.kind === "steps") {
    const lines: string[] = [];
    for (const level of stepLevels(seg.easing, seg.mirrored, current, seg.to)) {
      lines.push(`MoveKeyframe(${swiftValue(level)})`, `LinearKeyframe(${swiftValue(level)}, duration: ${seconds(seg.ms / seg.easing.count)})`);
    }
    return [...lines, `MoveKeyframe(${to})`];
  }
  if (seg.easing.kind === "spring") {
    const { mass, stiffness, damping } = seg.easing;
    return [`SpringKeyframe(${to}, duration: ${d}, spring: Spring(mass: ${num(mass)}, stiffness: ${num(stiffness)}, damping: ${num(damping)}))`];
  }
  const [x1, y1, x2, y2] = seg.mirrored ? mirrorPoints(seg.easing.points) : seg.easing.points;
  if (x1 === y1 && x2 === y2) return [`LinearKeyframe(${to}, duration: ${d})`];
  return [`LinearKeyframe(${to}, duration: ${d}, timingCurve: .bezier(startControlPoint: UnitPoint(x: ${num(x1)}, y: ${num(y1)}), endControlPoint: UnitPoint(x: ${num(x2)}, y: ${num(y2)})))`];
}

/**
  Every keyframe of a track for a whole run: the delay as a hold, then each play. A forever loop is written as ONE
  cycle that SwiftUI repeats: one play, or two (there and back) for an alternating loop, so it swings like CSS instead of
  jumping back. `initial` is the value the animator's values struct starts at: when the track starts somewhere else
  (the reduced-motion branch shares the full branch's struct), it JUMPS there first instead of sliding there during
  the delay.
*/
export function swiftTrack(track: ResolvedTrack, initial?: ResolvedValue): string[] {
  const alternates = track.direction === "alternate" || track.direction === "alternate-reverse";
  const plays = Number.isFinite(track.iterations) ? track.iterations : alternates ? 2 : 1;
  const first = playFrames(track, startsBackwards(track.direction))[0].value;
  const lines: string[] = [];
  let current = first;
  if (initial !== undefined && !sameValue(initial, first)) lines.push(`MoveKeyframe(${swiftValue(first)})`);
  if (track.delayMs > 0) lines.push(`LinearKeyframe(${swiftValue(first)}, duration: ${seconds(track.delayMs)})`);
  for (let n = 0; n < plays; n += 1) {
    const backwards = track.direction === "reverse" || (track.direction === "alternate" && n % 2 === 1) || (track.direction === "alternate-reverse" && n % 2 === 0);
    const frames = playFrames(track, backwards);
    if (!sameValue(current, frames[0].value)) lines.push(`MoveKeyframe(${swiftValue(frames[0].value)})`);
    current = frames[0].value;
    for (const seg of playSegments(track, backwards)) {
      lines.push(...swiftSegment(current, seg));
      current = seg.to;
    }
  }
  return [`KeyframeTrack(\\.${track.property.id}) {`, ...lines.map((line) => `  ${line}`), "}"];
}

// The modifiers that apply the animated values to the view, for the properties in use.
function swiftApply(used: ReadonlySet<string>, origin: { x: number; y: number }): string[] {
  const has = (id: string) => used.has(id);
  const anchor = `UnitPoint(x: ${num(origin.x / 100)}, y: ${num(origin.y / 100)})`;
  const lines: string[] = [];
  if (has("opacity")) lines.push(".opacity(value.opacity)");
  if (has("backgroundColor")) lines.push(".background(Color(value.backgroundColor))");
  if (has("color")) lines.push(".foregroundStyle(Color(value.color))");
  if (has("radius")) lines.push(".clipShape(RoundedRectangle(cornerRadius: value.radius))");
  if (["clipTop", "clipRight", "clipBottom", "clipLeft"].some(has)) {
    const e = (id: string) => (has(id) ? `value.${id}` : "0");
    lines.push(`.clipShape(InsetRect(top: ${e("clipTop")}, right: ${e("clipRight")}, bottom: ${e("clipBottom")}, left: ${e("clipLeft")}))`);
  }
  if (has("blur")) lines.push(".blur(radius: value.blur)");
  if (has("brightness")) lines.push(".brightness(value.brightness - 1) // SwiftUI adds brightness; CSS multiplies, so 1 means no change");
  if (has("saturate")) lines.push(".saturation(value.saturate)");
  if (has("skewX") || has("skewY")) {
    const t = (id: string) => (has(id) ? `tan(value.${id} * .pi / 180)` : "0");
    lines.push(`.transformEffect(CGAffineTransform(a: 1, b: ${t("skewY")}, c: ${t("skewX")}, d: 1, tx: 0, ty: 0)) // skews from the top-left corner`);
  }
  if (has("scale") || has("scaleX") || has("scaleY")) {
    const axis = (own: string) => ["scale", own].filter(has).map((id) => `value.${id}`).join(" * ") || "1";
    lines.push(`.scaleEffect(x: ${axis("scaleX")}, y: ${axis("scaleY")}, anchor: ${anchor})`);
  }
  if (has("rotate")) lines.push(`.rotationEffect(.degrees(value.rotate), anchor: ${anchor})`);
  if (has("x") || has("y")) lines.push(`.offset(x: ${has("x") ? "value.x" : "0"}, y: ${has("y") ? "value.y" : "0"})`);
  return lines;
}

export const SWIFT_INSET_RECT = [
  "/// Clips the given percentage (0 to 100) off each edge, like CSS clip-path: inset().",
  "struct InsetRect: Shape {",
  "  var top: CGFloat, right: CGFloat, bottom: CGFloat, left: CGFloat",
  "  func path(in rect: CGRect) -> Path {",
  "    Path(CGRect(",
  "      x: rect.minX + rect.width * left / 100,",
  "      y: rect.minY + rect.height * top / 100,",
  "      width: rect.width * max(0, 1 - (left + right) / 100),",
  "      height: rect.height * max(0, 1 - (top + bottom) / 100)",
  "    ))",
  "  }",
  "}",
];

const SWIFT_TRIGGERS: Record<string, string> = Object.assign(Object.create(null), {
  load: "Toggle `trigger` in .onAppear to play it.",
  hover: "Toggle `trigger` in .onHover when the pointer enters (iPad and Mac).",
  press: "Toggle `trigger` when a press starts (for example from a ButtonStyle's isPressed).",
  focus: "Toggle `trigger` when the view gains focus (@FocusState).",
  toggle: "Toggle `trigger` when the control is switched on.",
  "in-view": "Toggle `trigger` in .onAppear of the view inside your ScrollView.",
});

/** The animation as SwiftUI code: a values struct, then a View extension that plays it with keyframeAnimator. */
export function toSwiftUI(input: MotionSpec, tokens: MotionTokenValues): string {
  const spec = checkedSpec(input);
  const name = pascalName(spec.name);
  const full = resolvedOrThrow(spec, tokens, "phone");
  const reduced = resolvedOrThrow(reducedSpec(spec), tokens, "phone");
  const used = new Set(full.tracks.map((t) => t.property.id));
  // Start values: each property's first keyframe in its first track (what shows before anything plays).
  const starts = new Map<string, ResolvedValue>();
  for (const track of full.tracks) {
    if (!starts.has(track.property.id)) starts.set(track.property.id, playFrames(track, startsBackwards(track.direction))[0].value);
  }
  // Each branch decides for itself whether it loops forever: the reduced version turns forever loops into one play or
  // a hold, so it must NOT repeat even when the full version does.
  const loopsForever = (resolved: ResolvedSpec) => resolved.tracks.some((t) => !Number.isFinite(t.iterations));
  const animatorFor = (resolved: ResolvedSpec) =>
    loopsForever(resolved) ? `keyframeAnimator(initialValue: ${name}Values(), repeating: true)` : `keyframeAnimator(initialValue: ${name}Values(), trigger: trigger)`;
  const loops = loopsForever(full);
  const branch = (resolved: ResolvedSpec) => [
    `${animatorFor(resolved)} { content, value in`,
    "  content",
    ...swiftApply(used, spec.origin).map((line) => `    ${line}`),
    "} keyframes: { _ in",
    ...resolved.tracks.flatMap((t) => swiftTrack(t, starts.get(t.property.id))).map((line) => `  ${line}`),
    "}",
  ];
  const lines = [
    ...header(spec, "//", "SwiftUI, iOS 17 or later (keyframeAnimator)."),
    `// ${SWIFT_TRIGGERS[spec.trigger]}${loops ? " It loops forever, so it starts on its own." : ""}`,
    "import SwiftUI",
    "",
    `struct ${name}Values {`,
    ...[...starts].map(([id, value]) => `  var ${id}: ${swiftType(id)} = ${swiftValue(value)}`),
    "}",
    "",
    ...(["clipTop", "clipRight", "clipBottom", "clipLeft"].some((id) => used.has(id)) ? [...SWIFT_INSET_RECT, ""] : []),
    "extension View {",
    `  /// ${spec.name}. Pass reduceMotion from @Environment(\\.accessibilityReduceMotion).`,
    "  @ViewBuilder",
    `  func ${name.charAt(0).toLowerCase()}${name.slice(1)}Motion(trigger: Bool, reduceMotion: Bool) -> some View {`,
    "    if reduceMotion {",
    ...branch(reduced).map((line) => `      ${line}`),
    "    } else {",
    ...branch(full).map((line) => `      ${line}`),
    "    }",
    "  }",
    "}",
  ];
  return `${lines.join("\n")}\n`;
}

// ---------- 3. Jetpack Compose ----------

function kotlinValue(value: ResolvedValue): string {
  if (typeof value === "number") return `${num(value)}f`;
  return `Color(0xFF${rgbHex(value).slice(1).toUpperCase()})`;
}

// A steps easing as a Compose `Easing` (the CSS Easing spec's maths, as easing.ts `stepsAt`).
function kotlinSteps(count: number, position: string): string {
  if (position === "start") return `Easing { f -> if (f >= 1f) 1f else minOf(1f, (floor(f * ${count}) + 1f) / ${count}f) }`;
  if (position === "both") return `Easing { f -> if (f >= 1f) 1f else (floor(f * ${count}) + 1f) / ${count + 1}f }`;
  if (position === "none") return `Easing { f -> if (f >= 1f) 1f else floor(f * ${count}) / ${count - 1}f }`;
  return `Easing { f -> if (f >= 1f) 1f else floor(f * ${count}) / ${count}f }`;
}

/** A Compose `Easing` for a segment (time-reversed when mirrored). */
export function kotlinEasing(easing: Easing, mirrored: boolean): string {
  if (easing.kind === "bezier") {
    const [x1, y1, x2, y2] = mirrored ? mirrorPoints(easing.points) : easing.points;
    if (x1 === y1 && x2 === y2) return "LinearEasing";
    return `CubicBezierEasing(${num(x1)}f, ${num(y1)}f, ${num(x2)}f, ${num(y2)}f)`;
  }
  const forward = easing.kind === "steps" ? kotlinSteps(easing.count, easing.position) : `springEasing(${num(easing.stiffness)}f, ${num(easing.damping)}f, ${num(easing.mass)}f)`;
  return mirrored ? `Easing { f -> 1f - (${forward}).transform(1f - f) }` : forward;
}

export const KOTLIN_SPRING = [
  "// A physical spring (stiffness, damping, mass) as an Easing; f is the share of its settle time (0.1% from rest).",
  "fun springEasing(stiffness: Float, damping: Float, mass: Float): Easing {",
  "  val w0 = sqrt(stiffness / mass)",
  "  val zeta = damping / (2f * sqrt(stiffness * mass))",
  "  fun at(t: Float): Float = when {",
  "    zeta < 1f -> {",
  "      val wd = w0 * sqrt(1f - zeta * zeta)",
  "      1f - exp(-zeta * w0 * t) * (cos(wd * t) + (zeta * w0 / wd) * sin(wd * t))",
  "    }",
  "    zeta == 1f -> 1f - exp(-w0 * t) * (1f + w0 * t)",
  "    else -> {",
  "      val root = sqrt(zeta * zeta - 1f)",
  "      val r1 = -w0 * (zeta - root)",
  "      val r2 = -w0 * (zeta + root)",
  "      1f - (r2 * exp(r1 * t) - r1 * exp(r2 * t)) / (r2 - r1)",
  "    }",
  "  }",
  "  var settle = 10f",
  "  while (settle > 0f && abs(1f - at(settle - 0.001f)) < 0.001f) settle -= 0.001f",
  "  return Easing { f -> if (f >= 1f) 1f else at(f * settle) }",
  "}",
];

/** The Compose statements that play one track (inside a coroutine `launch { }`). */
export function composeTrack(track: ResolvedTrack, variable: string): string[] {
  const backwards = startsBackwards(track.direction);
  const frames = playFrames(track, backwards);
  const end = Number.isFinite(track.iterations) ? playFrames(track, endsBackwards(track))[frames.length - 1].value : frames[frames.length - 1].value;
  const lines = [`${variable}.snapTo(${kotlinValue(frames[0].value)})`];
  if (track.delayMs > 0) lines.push(`delay(${Math.round(track.delayMs)})`);
  // A zero-length track (a reduced-motion hold) just jumps to its end; no second jump when it already starts there.
  if (track.durationMs === 0) return sameValue(frames[0].value, end) ? lines : [...lines, `${variable}.snapTo(${kotlinValue(end)})`];
  const total = Math.round(track.durationMs);
  const keys = frames.slice(0, -1).map((frame) => `${kotlinValue(frame.value)} at ${Math.round(frame.offset * total)} using ${kotlinEasing(frame.easing, frame.mirrored)}`);
  const keyframes = [`keyframes {`, `  durationMillis = ${total}`, ...keys.map((k) => `  ${k}`), "}"];
  const alternates = track.direction === "alternate" || track.direction === "alternate-reverse";
  const mode = alternates ? "RepeatMode.Reverse" : "RepeatMode.Restart";
  // `animation = keyframes { ... },` as an argument: the block indented, a comma after its closing brace.
  const argument = ["  animation = " + keyframes[0], ...keyframes.slice(1, -1).map((k) => `  ${k}`), "  },"];
  let spec: string[];
  if (!Number.isFinite(track.iterations)) spec = ["infiniteRepeatable(", ...argument, `  repeatMode = ${mode},`, ")"];
  else if (track.iterations === 1) spec = keyframes;
  else spec = ["repeatable(", `  iterations = ${track.iterations},`, ...argument, `  repeatMode = ${mode},`, ")"];
  lines.push(`${variable}.animateTo(`, `  targetValue = ${kotlinValue(frames[frames.length - 1].value)},`, `  animationSpec = ${spec[0]}`, ...spec.slice(1).map((s) => `  ${s}`), ")");
  // A repeated Reverse animation with an even number of plays ends where it started, but Compose stops on the target.
  if (Number.isFinite(track.iterations) && !sameValue(end, frames[frames.length - 1].value)) lines.push(`${variable}.snapTo(${kotlinValue(end)})`);
  return lines;
}

// Whether the final play of a finite track runs backwards.
function endsBackwards(track: ResolvedTrack): boolean {
  const last = track.iterations - 1;
  if (track.direction === "reverse") return true;
  if (track.direction === "alternate") return last % 2 === 1;
  if (track.direction === "alternate-reverse") return last % 2 === 0;
  return false;
}

// The Modifier chain that shows the values, for the properties in use; unsupported ones are named in a comment.
function composeApply(used: ReadonlySet<string>, origin: { x: number; y: number }): string[] {
  const has = (id: string) => used.has(id);
  const lines: string[] = [];
  const layer: string[] = [];
  if (has("x")) layer.push("translationX = x.value.dp.toPx()");
  if (has("y")) layer.push("translationY = y.value.dp.toPx()");
  if (has("rotate")) layer.push("rotationZ = rotate.value");
  if (has("scale") || has("scaleX")) layer.push(`scaleX = ${["scale", "scaleX"].filter(has).map((id) => `${id}.value`).join(" * ")}`);
  if (has("scale") || has("scaleY")) layer.push(`scaleY = ${["scale", "scaleY"].filter(has).map((id) => `${id}.value`).join(" * ")}`);
  if (has("opacity")) layer.push("alpha = opacity.value");
  if (["clipTop", "clipRight", "clipBottom", "clipLeft"].some(has)) {
    const e = (id: string) => (has(id) ? `${id}.value` : "0f");
    layer.push("clip = true");
    layer.push(
      `shape = GenericShape { size, _ -> addRect(Rect(size.width * ${e("clipLeft")} / 100f, size.height * ${e("clipTop")} / 100f, size.width * (1f - ${e("clipRight")} / 100f), size.height * (1f - ${e("clipBottom")} / 100f))) }`,
    );
  }
  if (layer.length > 0) {
    lines.push(".graphicsLayer {", `  transformOrigin = TransformOrigin(${num(origin.x / 100)}f, ${num(origin.y / 100)}f)`, ...layer.map((l) => `  ${l}`), "}");
  }
  if (has("radius")) lines.push(".clip(RoundedCornerShape(radius.value.dp))");
  if (has("blur")) lines.push(".blur(blur.value.dp) // Android 12 or later");
  if (has("backgroundColor")) lines.push(".background(backgroundColor.value)");
  const unsupported = ["skewX", "skewY", "brightness", "saturate", "color"].filter(has);
  if (unsupported.length > 0) {
    lines.push(`// Not a Modifier in Compose; read the values and apply them your own way: ${unsupported.map((id) => `${id}.value`).join(", ")}${has("color") ? " (color is the text colour)" : ""}.`);
  }
  return lines;
}

/** The animation as Jetpack Compose code: a Modifier that plays it whenever `trigger` changes. */
export function toCompose(input: MotionSpec, tokens: MotionTokenValues): string {
  const spec = checkedSpec(input);
  const name = pascalName(spec.name);
  const full = resolvedOrThrow(spec, tokens, "phone");
  const reduced = resolvedOrThrow(reducedSpec(spec), tokens, "phone");
  const used = new Set(full.tracks.map((t) => t.property.id));
  const starts = new Map<string, ResolvedValue>();
  for (const track of full.tracks) {
    if (!starts.has(track.property.id)) starts.set(track.property.id, playFrames(track, startsBackwards(track.direction))[0].value);
  }
  const usesSpring = [...full.tracks, ...reduced.tracks].some((t) => t.keyframes.some((f) => f.easing.kind === "spring"));
  const launches = (resolved: ResolvedSpec) => resolved.tracks.flatMap((track) => ["launch {", ...composeTrack(track, track.property.id).map((l) => `  ${l}`), "}"]);
  const lines = [
    ...header(spec, "//", "Jetpack Compose (androidx.compose.animation.core)."),
    "// Change `trigger` to play it (for example a counter you increase on press, toggle or first composition).",
    ...(usesSpring ? ["", ...KOTLIN_SPRING] : []),
    "",
    `@Composable`,
    `fun Modifier.${name.charAt(0).toLowerCase()}${name.slice(1)}Motion(trigger: Any?, reduceMotion: Boolean): Modifier {`,
    ...[...starts].map(([id, value]) => `  val ${id} = remember { Animatable(${kotlinValue(value)}) }`),
    "  LaunchedEffect(trigger, reduceMotion) {",
    "    if (reduceMotion) {",
    ...launches(reduced).map((l) => `      ${l}`),
    "    } else {",
    ...launches(full).map((l) => `      ${l}`),
    "    }",
    "  }",
    "  return this",
    ...composeApply(used, spec.origin).map((l) => `    ${l}`),
    "}",
  ];
  return `${lines.join("\n")}\n`;
}
