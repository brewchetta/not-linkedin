// Developer handoff for the motion tools, part 2: JavaScript. Two flavours of the same animation:
//
//   toWaapi  The Web Animations API (`element.animate`), built into every current browser: no library.
//   toGsap   GSAP 3 (gsap.com), for teams that already use it. The snippet uses GSAP's CustomEase plugin for curves;
//            the tool itself never loads GSAP (it is only text for the person to paste).
//
// Both write the animation with its numbers already worked out (tokens become their values; the JSON spec says which
// token each came from), one VARIANT per breakpoint that changes something plus the reduced-motion variant, and pick
// the variant when the animation plays, so a phone, a tablet and "reduce motion" each get what the stage showed.
//
// Same safety as the CSS export: the gate first (`checkedSpec`), a kebab-case class name, numbers and fixed words only.
//
// Pure: no framework imports, no network, no clock (motion-export-js.test.ts).
import { easingCss, springSettleMs, type Easing } from "./easing.ts";
import {
  CSS_DIRECT,
  CSS_VARS,
  checkedClass,
  checkedSpec,
  compositeDeclarations,
  num,
  resolvedOrThrow,
  slugOf,
  tokensUsed,
  triggerLabel,
  variantsNeeded,
} from "./motion-export.ts";
import type { MotionTokenValues } from "./motion-tokens.ts";
import { reducedSpec, type MotionSpec, type ResolvedSpec, type ResolvedTrack, type ResolvedValue, type Rgb } from "./motion-spec.ts";

// ---------- 1. Shared ----------

/** `{ r, g, b }` -> `#rrggbb`. */
export function rgbHex(c: Rgb): string {
  return `#${[c.r, c.g, c.b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

/** A resolved value as CSS text with the property's unit (colours as hex). */
export function resolvedCss(track: ResolvedTrack, value: ResolvedValue): string {
  return typeof value === "number" ? `${num(value)}${track.property.unit}` : rgbHex(value);
}

/** The variants an export spells out, in the order they are checked when it plays. */
export type Variant = { id: "reduced" | "phone" | "tablet" | "desktop"; spec: ResolvedSpec };

export function variantsOf(spec: MotionSpec, tokens: MotionTokenValues): Variant[] {
  const needed = variantsNeeded(spec);
  return [
    ...(spec.reduced !== "keep" ? [{ id: "reduced" as const, spec: resolvedOrThrow(reducedSpec(spec), tokens) }] : []),
    ...(needed.phone ? [{ id: "phone" as const, spec: resolvedOrThrow(spec, tokens, "phone") }] : []),
    ...(needed.tablet ? [{ id: "tablet" as const, spec: resolvedOrThrow(spec, tokens, "tablet") }] : []),
    { id: "desktop" as const, spec: resolvedOrThrow(spec, tokens, "desktop") },
  ];
}

const CONDITIONS: Record<Variant["id"], string> = {
  reduced: "(prefers-reduced-motion: reduce)",
  phone: "(max-width: 639px)",
  tablet: "(max-width: 1023px)",
  desktop: "",
};

// The lines that start the animation, for the trigger (`play` is the snippet's own function), and the lines that
// undo them (GSAP's matchMedia rebuilds everything when the screen or motion setting changes, so it must remove its
// listeners first or they would pile up).
function triggerWiring(trigger: string): { setup: string[]; cleanup: string[] } {
  const listen = (event: string, handler = "play") => ({
    setup: [`element.addEventListener("${event}", ${handler});`],
    cleanup: [`element.removeEventListener("${event}", ${handler});`],
  });
  switch (trigger) {
    case "hover":
      return listen("pointerenter");
    case "press":
      return listen("pointerdown");
    case "focus": {
      const wired = listen("focus", "onFocus");
      return { setup: ["const onFocus = () => {", '  if (element.matches(":focus-visible")) play();', "};", ...wired.setup], cleanup: wired.cleanup };
    }
    case "toggle":
      return { setup: ['// Call play() when the element is switched on (where you set aria-pressed="true", for example).'], cleanup: [] };
    case "in-view":
      return {
        setup: [
          "const observer = new IntersectionObserver((entries) => {",
          "  if (entries.some((entry) => entry.isIntersecting)) {",
          "    play();",
          "    observer.disconnect();",
          "  }",
          "});",
          "observer.observe(element);",
        ],
        cleanup: ["observer.disconnect();"],
      };
    default:
      return { setup: ["play();"], cleanup: [] };
  }
}

// The custom properties a spec animates must be registered before they can animate; same list as the CSS @property rules.
// `native` lists properties the library animates itself (GSAP has its own x, scale, rotation...), which are left out.
function registration(spec: MotionSpec, className: string, native: ReadonlySet<string> = new Set()): string[] {
  const used = new Set(spec.tracks.map((t) => t.property));
  const vars = Object.keys(CSS_VARS).filter((id) => used.has(id) && !native.has(id));
  const lines = [`const element = document.querySelector(".${className}");`];
  if (vars.length > 0) {
    lines.push("", "// The parts of a transform, filter or clip animate custom properties, which must be registered first.", "for (const property of [");
    for (const id of vars) {
      const p = CSS_VARS[id];
      lines.push(`  { name: "${p.name}", syntax: "${p.syntax}", inherits: false, initialValue: "${p.initial}" },`);
    }
    lines.push("]) {", "  try {", "    CSS.registerProperty(property);", "  } catch {", "    // Already registered (for example by the CSS export's @property rules).", "  }", "}");
    for (const decl of compositeDeclarations(new Set(vars))) {
      const colon = decl.indexOf(": ");
      const prop = decl.slice(0, colon);
      const value = decl.slice(colon + 2, -1);
      const camel = prop.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      lines.push(`element.style.${camel} = "${value}";`);
    }
  }
  lines.push(`element.style.transformOrigin = "${num(spec.origin.x)}% ${num(spec.origin.y)}%";`);
  return lines;
}

function header(spec: MotionSpec, what: string): string[] {
  const tokens = tokensUsed(spec);
  return [
    `// ${spec.name}: ${what}`,
    `// Plays ${triggerLabel(spec.trigger).toLowerCase()}. Made with the NotLinkedIn motion tools.`,
    ...(tokens.length > 0 ? [`// Design tokens are written as their values here (${tokens.join(", ")}); the JSON spec says where each is used.`] : []),
  ];
}

// The JS property name a keyframe or tween writes: a custom property as a quoted string, the rest in camelCase.
function jsProperty(id: string): string {
  if (Object.hasOwn(CSS_VARS, id)) return `"${CSS_VARS[id].name}"`;
  return CSS_DIRECT[id].replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

const playsJs = (iterations: number) => (Number.isFinite(iterations) ? String(iterations) : "Infinity");

// ---------- 2. Web Animations ----------

function waapiTrack(track: ResolvedTrack): string[] {
  const key = jsProperty(track.property.id);
  const frames = track.keyframes.map((frame, i) => {
    const easing = i < track.keyframes.length - 1 ? `, easing: "${easingCss(frame.easing)}"` : "";
    return `      { offset: ${num(frame.offset)}, ${key}: "${resolvedCss(track, frame.value)}"${easing} },`;
  });
  return [
    "    {",
    `      // ${track.property.label}`,
    "      keyframes: [",
    ...frames.map((line) => `  ${line}`),
    "      ],",
    `      options: { duration: ${num(track.durationMs)}, delay: ${num(track.delayMs)}, iterations: ${playsJs(track.iterations)}, direction: "${track.direction}", fill: "${track.fill}" },`,
    "    },",
  ];
}

/**
  The animation as Web Animations API code for the element with class `className`. Per-keyframe easings (as CSS does
  it: each shapes the segment that starts there), one list of tracks per variant, and `play()` picks the variant from
  media queries each time it runs.
*/
export function toWaapi(input: MotionSpec, tokens: MotionTokenValues, className = "motion"): string {
  const spec = checkedSpec(input);
  const cls = checkedClass(className);
  const variants = variantsOf(spec, tokens);
  const lines = [...header(spec, "Web Animations API (built into every current browser, no library needed)."), "", ...registration(spec, cls), "", "const TRACKS = {"];
  for (const variant of variants) {
    lines.push(`  ${variant.id}: [`, ...variant.spec.tracks.flatMap(waapiTrack), "  ],");
  }
  lines.push("};", "", "// Picks the version for this screen and the person's motion setting, each time it plays.", "function tracksNow() {");
  for (const variant of variants) {
    if (variant.id !== "desktop") lines.push(`  if (matchMedia("${CONDITIONS[variant.id]}").matches) return TRACKS.${variant.id};`);
  }
  lines.push(
    "  return TRACKS.desktop;",
    "}",
    "",
    "let running = [];",
    "function play() {",
    "  for (const animation of running) animation.cancel();",
    "  running = tracksNow().map(({ keyframes, options }) => element.animate(keyframes, options));",
    "}",
    "",
    ...triggerWiring(spec.trigger).setup,
  );
  return `${lines.join("\n")}\n`;
}

// ---------- 3. GSAP ----------

// The JS that defines `springEase`, added to a GSAP snippet only when a spring is used. It is the same maths as
// easing.ts `springAt` (motion-export-js.test.ts runs this text and compares the two).
export const SPRING_EASE_JS = [
  "// A physical spring (stiffness, damping, mass) as an ease; p is the share of its settle time.",
  "function springEase(stiffness, damping, mass, settleSeconds) {",
  "  const w0 = Math.sqrt(stiffness / mass);",
  "  const zeta = damping / (2 * Math.sqrt(stiffness * mass));",
  "  return (p) => {",
  "    if (p >= 1) return 1;",
  "    const t = p * settleSeconds;",
  "    if (zeta < 1) {",
  "      const wd = w0 * Math.sqrt(1 - zeta * zeta);",
  "      return 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t));",
  "    }",
  "    if (zeta === 1) return 1 - Math.exp(-w0 * t) * (1 + w0 * t);",
  "    const root = Math.sqrt(zeta * zeta - 1);",
  "    const r1 = -w0 * (zeta - root);",
  "    const r2 = -w0 * (zeta + root);",
  "    return 1 - (r2 * Math.exp(r1 * t) - r1 * Math.exp(r2 * t)) / (r2 - r1);",
  "  };",
  "}",
];

/** The time-reversed curve (for a track that plays backwards): x1, y1, x2, y2 -> 1 - x2, 1 - y2, 1 - x1, 1 - y1. */
export function mirrorPoints(points: readonly number[]): [number, number, number, number] {
  const [x1, y1, x2, y2] = points;
  return [1 - x2, 1 - y2, 1 - x1, 1 - y1];
}

// A steps easing as a JS function of p (the CSS Easing spec's maths, as easing.ts `stepsAt`).
function stepsJs(count: number, position: string): string {
  if (position === "start") return `(p) => (p <= 0 ? 1 / ${count} : Math.min(1, (Math.floor(p * ${count}) + 1) / ${count}))`;
  if (position === "both") return `(p) => (p >= 1 ? 1 : (Math.floor(p * ${count}) + 1) / ${count + 1})`;
  if (position === "none") return `(p) => (p >= 1 ? 1 : Math.floor(p * ${count}) / ${count - 1})`;
  return `(p) => (p >= 1 ? 1 : Math.floor(p * ${count}) / ${count})`;
}

/** A GSAP `ease` value: "none" for a straight line, CustomEase for a curve, a function for steps and springs. */
export function gsapEase(easing: Easing, mirrored: boolean, id: string): string {
  if (easing.kind === "bezier") {
    const [x1, y1, x2, y2] = mirrored ? mirrorPoints(easing.points) : easing.points;
    if (x1 === y1 && x2 === y2) return '"none"';
    return `CustomEase.create("${id}", "M0,0 C${num(x1)},${num(y1)} ${num(x2)},${num(y2)} 1,1")`;
  }
  const forward =
    easing.kind === "steps"
      ? stepsJs(easing.count, easing.position)
      : `springEase(${num(easing.stiffness)}, ${num(easing.damping)}, ${num(easing.mass)}, ${num(springSettleMs(easing.stiffness, easing.damping, easing.mass) / 1000)})`;
  return mirrored ? `((ease) => (p) => 1 - ease(1 - p))(${forward})` : forward;
}

// GSAP's own name and value for a property: transforms use GSAP's shorthands (rotation, x...), the custom properties
// and colours are strings, plain numbers stay numbers.
const GSAP_NAMES: Record<string, string> = Object.assign(Object.create(null), {
  x: "x",
  y: "y",
  scale: "scale",
  scaleX: "scaleX",
  scaleY: "scaleY",
  rotate: "rotation",
  skewX: "skewX",
  skewY: "skewY",
  opacity: "opacity",
});

function gsapPair(track: ResolvedTrack, value: ResolvedValue): string {
  const id = track.property.id;
  if (Object.hasOwn(GSAP_NAMES, id)) return `${GSAP_NAMES[id]}: ${num(value as number)}`;
  return `${jsProperty(id)}: "${resolvedCss(track, value)}"`;
}

function gsapTrack(track: ResolvedTrack, id: string): string[] {
  const backwards = track.direction === "reverse" || track.direction === "alternate-reverse";
  const yoyo = track.direction === "alternate" || track.direction === "alternate-reverse";
  // Played backwards: the keyframes in reverse order, each segment's curve time-reversed.
  const frames = backwards
    ? [...track.keyframes].reverse().map((f, i, all) => ({ offset: 1 - f.offset, value: f.value, easing: (all[i + 1] ?? f).easing, mirrored: true }))
    : track.keyframes.map((f) => ({ offset: f.offset, value: f.value, easing: f.easing, mirrored: false }));
  const repeat = Number.isFinite(track.iterations) ? track.iterations - 1 : -1;
  const timing = `duration: ${num(track.durationMs / 1000)}, repeat: ${repeat}, yoyo: ${yoyo}, immediateRender: ${track.fill === "backwards" || track.fill === "both"}`;
  const at = num(track.delayMs / 1000);
  const comment = `  // ${track.property.label}`;
  if (frames.length === 2) {
    return [comment, `  tl.fromTo(element, { ${gsapPair(track, frames[0].value)} }, { ${gsapPair(track, frames[1].value)}, ease: ${gsapEase(frames[0].easing, frames[0].mirrored, `${id}-1`)}, ${timing} }, ${at});`];
  }
  // More than two keyframes: GSAP's percentage keyframes, where an ease shapes the move INTO its keyframe (so each
  // segment's ease goes on the keyframe that ends it).
  const keys = frames.map((frame, i) => {
    const ease = i === 0 ? "" : `, ease: ${gsapEase(frames[i - 1].easing, frames[i - 1].mirrored, `${id}-${i}`)}`;
    return `      "${num(frame.offset * 100)}%": { ${gsapPair(track, frame.value)}${ease} },`;
  });
  return [comment, "  tl.to(element, {", "    keyframes: {", ...keys, "    },", `    ${timing},`, `  }, ${at});`];
}

/**
  The animation as GSAP 3 code: one function per variant that adds the tracks to a paused timeline, chosen with
  `gsap.matchMedia()` (which also rebuilds it when the screen or the motion setting changes). Each track starts at its
  delay on the timeline. The person loads GSAP and CustomEase themselves.
*/
export function toGsap(input: MotionSpec, tokens: MotionTokenValues, className = "motion"): string {
  const spec = checkedSpec(input);
  const cls = checkedClass(className);
  const variants = variantsOf(spec, tokens);
  const slug = `${cls}-${slugOf(spec.name)}`;
  const usesSpring = variants.some((v) => v.spec.tracks.some((t) => t.keyframes.some((f) => f.easing.kind === "spring")));
  const lines = [
    ...header(spec, "GSAP 3 (https://gsap.com)."),
    "// Load gsap and its CustomEase plugin yourself, pinned to an exact version.",
    "gsap.registerPlugin(CustomEase);",
    "",
    ...registration(spec, cls, new Set(Object.keys(GSAP_NAMES))),
    ...(usesSpring ? ["", ...SPRING_EASE_JS] : []),
    "",
    "const VARIANTS = {",
  ];
  for (const variant of variants) {
    lines.push(`  ${variant.id}(tl) {`);
    variant.spec.tracks.forEach((track, i) => lines.push(...gsapTrack(track, `${slug}-${variant.id}-${i + 1}`).map((line) => `  ${line}`)));
    lines.push("  },");
  }
  const conditions = variants.filter((v) => v.id !== "desktop").map((v) => `${v.id}: "${CONDITIONS[v.id]}"`);
  const pick = variants
    .filter((v) => v.id !== "desktop")
    .map((v) => `context.conditions.${v.id} ? VARIANTS.${v.id} : `)
    .join("");
  const wiring = triggerWiring(spec.trigger);
  lines.push(
    "};",
    "",
    "const mm = gsap.matchMedia();",
    `mm.add({ ${[...conditions, 'all: "all"'].join(", ")} }, (context) => {`,
    "  const tl = gsap.timeline({ paused: true });",
    `  (${pick}VARIANTS.desktop)(tl);`,
    "  const play = () => tl.restart(true);",
    ...wiring.setup.map((line) => `  ${line}`),
    ...(wiring.cleanup.length > 0 ? ["  return () => {", ...wiring.cleanup.map((line) => `    ${line}`), "  };"] : []),
    "});",
  );
  return `${lines.join("\n")}\n`;
}
