// Accessibility checks for an animation in the motion tools (/resources/motion-tools): flashing, large movement,
// motion that plays on its own for too long, a reduced-motion choice that keeps the movement, and feedback that is
// too slow to feel connected to the action.
//
// WHERE THE RULES COME FROM.
//   - Flashing: WCAG 2.3.1 "Three Flashes or Below Threshold". A flash is a PAIR of opposing changes in brightness;
//     more than three flashes within one second can trigger seizures. We treat a change of 0.1 or more in opacity or
//     brightness, or of 10% or more in a colour's relative luminance (WCAG's own threshold), as one change.
//   - Large movement: WCAG 2.3.3 "Animation from Interactions" and the vestibular guidance behind
//     `prefers-reduced-motion`: big slides, zooms and spins can cause dizziness and nausea.
//   - Plays on its own: WCAG 2.2.2 "Pause, Stop, Hide": motion that starts automatically and lasts more than five
//     seconds needs a way to pause it.
//   - Slow feedback: not a WCAG rule, a usability one. A response to a hover or a press that takes more than half a
//     second no longer feels like a response.
//
// These are warnings shown next to the animation, never a block: the person decides. Each one is a fixed code with
// fixed wording (no text from the spec), and a "danger" level for the one that can cause physical harm.
//
// Pure: no framework imports, no network, no clock (motion-safety.test.ts).
import { relativeLuminance } from "./color-contrast.ts";
import { activeMs, totalMs, type MotionSpec, type ResolvedSpec, type ResolvedTrack, type Rgb } from "./motion-spec.ts";

// ---------- 1. Thresholds (policy numbers; pinned as literals in the test) ----------

/** WCAG 2.3.1: no more than three flashes in any one second. */
export const MAX_FLASHES_PER_SECOND = 3;
/** The smallest change in opacity or brightness that counts toward a flash. */
export const FLASH_CHANGE = 0.1;
/** The smallest change in relative luminance (0 to 1) that counts toward a flash (WCAG's 10%). */
export const FLASH_LUMINANCE_CHANGE = 0.1;
/** A slide of this many pixels or more is "large" movement. */
export const LARGE_DISTANCE_PX = 250;
/** Growing or shrinking to this many times the smallest size or more is "large". */
export const LARGE_SCALE_RATIO = 2;
/** Turning this many degrees or more is "large". */
export const LARGE_ROTATE_DEG = 180;
/** Skewing this many degrees or more is "large". */
export const LARGE_SKEW_DEG = 30;
/** WCAG 2.2.2: automatic motion longer than this needs a pause control. */
export const AUTOPLAY_LIMIT_MS = 5000;
/** Feedback to a hover, press, focus or toggle slower than this feels disconnected. */
export const SLOW_FEEDBACK_MS = 500;

// ---------- 2. The flags ----------

export type SafetyCode = "flashing" | "large-movement" | "autoplay-long" | "reduced-keeps-movement" | "slow-feedback";
export type SafetyLevel = "danger" | "warning" | "info";
export type SafetyFlag = { code: SafetyCode; level: SafetyLevel; /** The track it is about (0-based), when it is about one. */ track?: number };

export const SAFETY_MESSAGES: Record<SafetyCode, string> = Object.assign(Object.create(null), {
  flashing: `This flashes more than ${MAX_FLASHES_PER_SECOND} times a second. That can cause seizures (WCAG 2.3.1): slow it down or make the change smaller.`,
  "large-movement":
    "This is large movement (a long slide, a big zoom or a spin). It can make people with vestibular disorders dizzy: keep it for moments that matter, and keep the reduced motion version.",
  "autoplay-long": `This plays on its own for more than ${AUTOPLAY_LIMIT_MS / 1000} seconds (or forever). WCAG 2.2.2 asks for a way to pause or stop it: add a pause button, or make it shorter.`,
  "reduced-keeps-movement":
    "The reduced motion version keeps the movement. People who asked their system for less motion will still see it: choose \"Keep fades, drop the movement\".",
  "slow-feedback": `A response to a hover, press, focus or toggle that takes more than ${SLOW_FEEDBACK_MS} ms stops feeling like a response. Try something shorter.`,
});

export function safetyMessage(code: string): string | undefined {
  return Object.hasOwn(SAFETY_MESSAGES, code) ? SAFETY_MESSAGES[code as SafetyCode] : undefined;
}

// ---------- 3. Flashing ----------

// The number that matters for flashing, for one keyframe value: opacity and brightness as they are, a colour as its
// relative luminance. Other properties don't flash.
function flashLevel(value: number | Rgb): number {
  if (typeof value === "number") return value;
  return relativeLuminance({ ...value, a: 1 });
}
const FLASH_PROPERTIES = new Set(["opacity", "brightness", "backgroundColor", "color"]);

/**
  How many CHANGES (one-way swings big enough to count) one play of the track makes. Consecutive moves in the same
  direction are merged first (0 -> 0.5 -> 1 is one change, not two). A looping track that does not alternate also
  jumps from its last value back to its first at each new play, which counts too.
*/
export function changesPerPlay(track: ResolvedTrack): number {
  const levels = track.keyframes.map((frame) => flashLevel(frame.value));
  const alternates = track.direction === "alternate" || track.direction === "alternate-reverse";
  if (track.iterations > 1 && !alternates) levels.push(levels[0]);
  const threshold = typeof track.keyframes[0].value === "number" ? FLASH_CHANGE : FLASH_LUMINANCE_CHANGE;
  let changes = 0;
  let run = 0;
  for (let i = 1; i <= levels.length; i += 1) {
    const end = i === levels.length;
    const delta = end ? 0 : levels[i] - levels[i - 1];
    // A HOLD (no change) is not a change of direction: the run carries on through it, so 0 -> 0.5, hold, -> 1 is one
    // change, as WCAG counts only opposing changes. A move in a new direction, or the end, closes the run; a run big
    // enough is one change.
    if (!end && delta === 0) continue;
    if (end || Math.sign(delta) !== Math.sign(run)) {
      if (Math.abs(run) >= threshold) changes += 1;
      run = delta;
    } else {
      run += delta;
    }
  }
  return changes;
}

/** Does this track flash more than three times in a second? (A flash is a pair of changes.) */
export function flashes(track: ResolvedTrack): boolean {
  if (!FLASH_PROPERTIES.has(track.property.id) || track.durationMs === 0) return false;
  const perPlay = changesPerPlay(track);
  const totalFlashes = (perPlay * track.iterations) / 2;
  const perSecond = perPlay / 2 / (track.durationMs / 1000);
  return totalFlashes > MAX_FLASHES_PER_SECOND && perSecond > MAX_FLASHES_PER_SECOND;
}

// ---------- 4. Large movement ----------

/** Does this track move things a long way (see the LARGE_* thresholds)? Non-movement properties never do. */
export function isLargeMovement(track: ResolvedTrack): boolean {
  if (!track.property.movement) return false;
  const values = track.keyframes.map((frame) => frame.value as number);
  const span = Math.max(...values) - Math.min(...values);
  switch (track.property.group) {
    case "move":
      return span >= LARGE_DISTANCE_PX;
    case "rotate":
      // A spin that loops forever turns without end, however small one play is.
      return span >= LARGE_ROTATE_DEG || (span > 0 && track.iterations === Infinity);
    case "skew":
      return span >= LARGE_SKEW_DEG;
    default: {
      // scale, scaleX, scaleY: compare sizes, ignoring the sign of a flip; growing from (almost) nothing is large.
      const sizes = values.map(Math.abs);
      const smallest = Math.min(...sizes);
      const largest = Math.max(...sizes);
      return largest > 0 && (smallest === 0 ? true : largest / smallest >= LARGE_SCALE_RATIO);
    }
  }
}

// ---------- 5. All checks ----------

const FEEDBACK_TRIGGERS = new Set(["hover", "press", "focus", "toggle"]);

/**
  Every flag for a spec, in a fixed order: flashing tracks, large-movement tracks, then the whole-animation checks.
  `resolved` is the spec resolved for the breakpoint being looked at (so a phone's shorter distances are what is
  measured); `spec` is the spec as written (for its reduced-motion choice).
*/
export function safetyFlags(spec: MotionSpec, resolved: ResolvedSpec): SafetyFlag[] {
  const flags: SafetyFlag[] = [];
  resolved.tracks.forEach((track, i) => {
    if (flashes(track)) flags.push({ code: "flashing", level: "danger", track: i });
  });
  resolved.tracks.forEach((track, i) => {
    if (isLargeMovement(track)) flags.push({ code: "large-movement", level: "warning", track: i });
  });
  const total = totalMs(resolved);
  const automatic = resolved.trigger === "load" || resolved.trigger === "in-view";
  if (automatic && total > AUTOPLAY_LIMIT_MS) flags.push({ code: "autoplay-long", level: "warning" });
  if (spec.reduced === "keep" && resolved.tracks.some((t) => t.property.movement && activeMs(t) > 0)) {
    flags.push({ code: "reduced-keeps-movement", level: "warning" });
  }
  if (FEEDBACK_TRIGGERS.has(resolved.trigger) && Number.isFinite(total) && total > SLOW_FEEDBACK_MS) {
    flags.push({ code: "slow-feedback", level: "info" });
  }
  return flags;
}
