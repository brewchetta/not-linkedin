// The ready-made animations of the motion tools (/resources/motion-tools):
//
//   MICROINTERACTIONS  eight small UI animations (button press, toggle, menu open, toast, card hover, loading,
//                      error shake, success check), each a whole `MotionSpec` built on the motion tokens, so picking
//                      one shows which tokens a polished interaction uses.
//   AD ENTRANCES       ways for one layer of an ad (photo, headline, button...) to arrive or draw attention, as
//                      tracks with a start time, for the ad timeline (motion-ad.ts).
//
// Every preset passes `parseMotionSpec` (a test checks each one), uses only tokens that exist in MOTION_SAMPLE (a test
// resolves each one against it), and raises no danger or warning unless the preset is about exactly that (the
// spinner loops forever and is flagged, which is what the tool should teach). Info-level notes are fine: the success
// check's 600 ms spring gets the "slow feedback" note on purpose, because a celebratory bounce may take a little longer.
//
// Pure data and builders, no framework imports (motion-library.test.ts).
import type { Easing } from "./easing.ts";
import { MOTION_SPEC_VERSION, type EasingRef, type Keyframe, type KeyframeValue, type MotionSpec, type TimeRef, type Track, type TriggerId } from "./motion-spec.ts";

// ---------- 1. Small builders ----------

const tok = (token: string, factor = 1) => ({ token, factor });
const time = (token: string) => ({ token });
const curve = (token: string) => ({ token });
const bezier = (x1: number, y1: number, x2: number, y2: number): Easing => ({ kind: "bezier", points: [x1, y1, x2, y2] });
const spring = (stiffness: number, damping: number, mass = 1): Easing => ({ kind: "spring", stiffness, damping, mass });

type TrackOptions = Partial<Omit<Track, "property" | "keyframes">>;

/** A track from a list of values (spread evenly from 0% to 100%) or explicit [offset, value] pairs. */
function track(property: string, frames: readonly KeyframeValue[] | readonly (readonly [number, KeyframeValue])[], options: TrackOptions = {}): Track {
  const pairs = frames as readonly unknown[];
  const keyframes: Keyframe[] = pairs.map((frame, i) =>
    Array.isArray(frame) ? { offset: frame[0] as number, value: frame[1] as KeyframeValue } : { offset: i / (pairs.length - 1), value: frame as KeyframeValue },
  );
  return {
    property,
    keyframes,
    duration: time("duration-md"),
    delay: 0,
    easing: curve("ease-standard"),
    iterations: 1,
    direction: "normal",
    fill: "both",
    ...options,
  };
}

function spec(name: string, trigger: TriggerId, tracks: Track[], origin = { x: 50, y: 50 }): MotionSpec {
  return {
    version: MOTION_SPEC_VERSION,
    name,
    trigger,
    origin,
    tracks,
    // Phones get slightly quicker UI motion; distances stay, because a component (a toggle's knob, a shaking field)
    // is the same size on every screen, so moving it less would misplace it.
    breakpoints: { tablet: { duration: 1, distance: 1 }, phone: { duration: 0.85, distance: 1 } },
    reduced: "fade",
  };
}

// ---------- 2. Microinteractions ----------

/** What the stage draws for a microinteraction (the element the animation is applied to). */
export type MicroElement = "button" | "toggle" | "menu" | "toast" | "card" | "spinner" | "field" | "check";

export type Microinteraction = { id: string; label: string; element: MicroElement; description: string; spec: MotionSpec };

export const MICROINTERACTIONS: readonly Microinteraction[] = [
  {
    id: "button-press",
    label: "Button press",
    element: "button",
    description: "The button shrinks a little while held, so the press feels physical.",
    spec: spec("Button press", "press", [track("scale", [1, tok("scale-press")], { duration: time("duration-xs") })]),
  },
  {
    id: "toggle",
    label: "Toggle switch",
    element: "toggle",
    description: "The knob slides across and changes colour. The colour change is kept in reduced motion, so the new state is still clear.",
    spec: spec("Toggle switch", "toggle", [
      track("x", [0, tok("distance-md", 1.25)], { duration: time("duration-sm") }),
      track("backgroundColor", [{ color: "#4b5563" }, { color: "#15803d" }], { duration: time("duration-sm") }),
    ]),
  },
  {
    id: "menu-open",
    label: "Menu open",
    element: "menu",
    description: "The menu fades in and unfolds downward from its top edge.",
    spec: spec(
      "Menu open",
      "toggle",
      [
        track("opacity", [0, 1], { duration: time("duration-sm"), easing: curve("ease-enter") }),
        track("y", [tok("distance-sm", -1), 0], { easing: curve("ease-enter") }),
        track("scaleY", [0.9, 1], { easing: curve("ease-enter") }),
      ],
      { x: 50, y: 0 },
    ),
  },
  {
    id: "toast",
    label: "Toast",
    element: "toast",
    description: "A message rises into view with an emphasized curve, then waits.",
    spec: spec("Toast", "load", [
      track("y", [tok("distance-lg"), 0], { duration: time("duration-lg"), easing: curve("ease-emphasized") }),
      track("opacity", [0, 1], { duration: time("duration-md") }),
    ]),
  },
  {
    id: "card-hover",
    label: "Card hover",
    element: "card",
    description: "The card lifts slightly toward the pointer.",
    spec: spec("Card hover", "hover", [
      track("y", [0, tok("distance-xs", -1)], { duration: time("duration-sm") }),
      track("scale", [1, tok("scale-hover")], { duration: time("duration-sm") }),
    ]),
  },
  {
    id: "loading",
    label: "Loading spinner",
    element: "spinner",
    description: "A steady turn with a linear curve. It loops forever, so the safety check reminds you to stop it when loading ends.",
    spec: spec("Loading spinner", "load", [track("rotate", [0, 360], { duration: 800, easing: curve("ease-linear"), iterations: "infinite", fill: "none" })]),
  },
  {
    id: "error-shake",
    label: "Form error shake",
    element: "field",
    description: "The field shakes side to side and its text turns red. In reduced motion only the colour changes.",
    spec: spec("Form error shake", "toggle", [
      track(
        "x",
        [
          [0, 0],
          [0.15, -8],
          [0.3, 8],
          [0.45, -6],
          [0.6, 6],
          [0.75, -3],
          [0.9, 3],
          [1, 0],
        ],
        { duration: 400, easing: bezier(0.36, 0, 0.66, 1) },
      ),
      track("color", [{ color: "#1f2937" }, { color: "#b91c1c" }], { duration: time("duration-sm") }),
    ]),
  },
  {
    id: "success-check",
    label: "Success check",
    element: "check",
    description: "The tick draws itself from left to right while its badge springs to full size.",
    spec: spec("Success check", "toggle", [
      track("clipRight", [100, 0], { duration: 300, delay: 100, easing: bezier(0.65, 0, 0.35, 1) }),
      track("scale", [0.6, 1], { duration: 600, easing: spring(300, 14) }),
    ]),
  },
];

// ---------- 3. Ad entrances ----------

/** How an ad layer arrives or draws attention: tracks to add, given when it starts (ms after the ad starts). */
export type AdEntrance = { id: string; label: string; tracks: (start: number) => Track[] };

const enter = (start: number, extra: TrackOptions = {}): TrackOptions => ({ delay: start as TimeRef, ...extra });
const EMPHASIZED: EasingRef = curve("ease-emphasized");

export const AD_ENTRANCES: readonly AdEntrance[] = [
  { id: "none", label: "No animation", tracks: () => [] },
  { id: "fade-in", label: "Fade in", tracks: (s) => [track("opacity", [0, 1], enter(s, { duration: time("duration-xl") }))] },
  {
    id: "fade-up",
    label: "Fade up",
    tracks: (s) => [
      track("opacity", [0, 1], enter(s, { duration: time("duration-lg") })),
      track("y", [tok("distance-lg"), 0], enter(s, { duration: time("duration-xl"), easing: EMPHASIZED })),
    ],
  },
  {
    id: "slide-from-right",
    label: "Slide in from the right",
    tracks: (s) => [
      track("opacity", [0, 1], enter(s, { duration: time("duration-md") })),
      track("x", [tok("distance-2xl"), 0], enter(s, { duration: time("duration-xl"), easing: EMPHASIZED })),
    ],
  },
  {
    id: "slide-from-left",
    label: "Slide in from the left",
    tracks: (s) => [
      track("opacity", [0, 1], enter(s, { duration: time("duration-md") })),
      track("x", [tok("distance-2xl", -1), 0], enter(s, { duration: time("duration-xl"), easing: EMPHASIZED })),
    ],
  },
  {
    id: "drop-in",
    label: "Drop in with a bounce",
    tracks: (s) => [
      track("opacity", [0, 1], enter(s, { duration: time("duration-sm") })),
      track("y", [tok("distance-2xl", -1), 0], enter(s, { duration: 900, easing: spring(300, 12) })),
    ],
  },
  {
    id: "pop",
    label: "Pop",
    tracks: (s) => [
      track("opacity", [0, 1], enter(s, { duration: time("duration-sm") })),
      track("scale", [tok("scale-enter"), 1], enter(s, { duration: time("duration-lg"), easing: curve("ease-overshoot") })),
    ],
  },
  {
    id: "slow-zoom",
    label: "Slow zoom (for photos)",
    tracks: (s) => [track("scale", [1.15, 1], enter(s, { duration: 6000, easing: bezier(0.25, 0.1, 0.25, 1) }))],
  },
  {
    id: "blur-in",
    label: "Come into focus",
    tracks: (s) => [
      track("opacity", [0, 1], enter(s, { duration: time("duration-lg") })),
      track("blur", [12, 0], enter(s, { duration: time("duration-xl") })),
    ],
  },
  { id: "wipe", label: "Wipe in from the left", tracks: (s) => [track("clipRight", [100, 0], enter(s, { duration: time("duration-xl"), easing: EMPHASIZED }))] },
  {
    id: "typewriter",
    label: "Typewriter (steps)",
    tracks: (s) => [track("clipRight", [100, 0], enter(s, { duration: 1200, easing: { kind: "steps", count: 16, position: "end" } }))],
  },
  {
    id: "tilt-in",
    label: "Tilt in",
    tracks: (s) => [
      track("opacity", [0, 1], enter(s, { duration: time("duration-md") })),
      track("rotate", [-12, 0], enter(s, { duration: time("duration-xl"), easing: curve("ease-overshoot") })),
      track("scale", [0.9, 1], enter(s, { duration: time("duration-xl"), easing: curve("ease-overshoot") })),
    ],
  },
  {
    id: "pulse",
    label: "Pulse to draw the eye",
    tracks: (s) => [track("scale", [1, 1.06], enter(s, { duration: 500, easing: bezier(0.45, 0, 0.55, 1), iterations: 4, direction: "alternate", fill: "none" }))],
  },
];

export function adEntranceById(id: string): AdEntrance | undefined {
  return AD_ENTRANCES.find((e) => e.id === id);
}
