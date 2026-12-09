// The timing and maths of the pirate-ship intro that plays on the login page.
//
// Everything here is a PURE function of time (`t`, in seconds since the intro started): give it a
// number, get numbers back. It touches no page, no clock and no browser, which is why it can live
// in src/lib and be tested with `npm test`. The component (src/app/_components/ShipIntro.tsx) asks
// "what does the scene look like at t = 3.2 s?" on every animation frame and applies the answers.
//
// The scene itself (a linocut-style pirate ship rocking across waves, then an "All hands on deck"
// end card with a skull-and-crossbones stamp) was first made as a Motion film artifact; this file
// is a port of its timeline, so the numbers below match that film.

// ---------------------------------------------------------------------------------------------
// Policy numbers: how long each part of the intro lasts. Named constants so the tests can pin
// them once and so changing the length of the intro is a one-line change.
// ---------------------------------------------------------------------------------------------

/** The "All hands on deck" end card (red wash, stamp, words) starts this many seconds in. */
export const END_CARD_AT = 5;
/** The fade from the full-screen intro into the login page starts here (unless skipped sooner). */
export const FADE_START = 7.4;
/** ...and takes this long. */
export const FADE_SECONDS = 1.2;
/** When everything is finished. The slow camera push-in runs for exactly this long. */
export const TOTAL_SECONDS = FADE_START + FADE_SECONDS;

/** The scene is drawn on a 1920 x 1080 canvas and scaled to fit the screen. */
export const STAGE_WIDTH = 1920;
export const STAGE_HEIGHT = 1080;

// ---------------------------------------------------------------------------------------------
// Small helpers: easing and interpolation. An "easing" bends a 0..1 progress value so motion
// starts or stops smoothly instead of moving at a constant speed.
// ---------------------------------------------------------------------------------------------

/** Pin a number between 0 and 1. */
export function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

/** Progress (0..1) of time `t` through the window from `from` to `to`; 0 before it, 1 after it. */
export function seg(t: number, from: number, to: number): number {
  return clamp01((t - from) / (to - from));
}

/** Linear blend: `a` when p = 0, `b` when p = 1. */
export function lerp(a: number, b: number, p: number): number {
  return a + (b - a) * p;
}

/** "Ease out" (cubic): fast at first, slowing to a stop. */
export function easeOut(p: number): number {
  return 1 - Math.pow(1 - p, 3);
}

/** "Ease in-out" (cubic): slow, fast, slow. */
export function easeInOut(p: number): number {
  return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
}

/** "Ease out back": overshoots the target a little and settles back, like a stamp thumping down. */
export function easeOutBack(p: number, overshoot: number): number {
  const c3 = overshoot + 1;
  return 1 + c3 * Math.pow(p - 1, 3) + overshoot * Math.pow(p - 1, 2);
}

/**
 * A tiny seeded random number generator (mulberry32). The wave "gouge marks" must be the same
 * every time the intro is drawn, so we can't use Math.random(): the same seed always gives the
 * same sequence of numbers between 0 and 1.
 */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------------------------
// The scene at time t.
// ---------------------------------------------------------------------------------------------

/** Slow camera push-in over the whole intro (0 at the start, 1 at the end, eased). */
export function pushProgress(t: number): number {
  return easeInOut(seg(t, 0, TOTAL_SECONDS));
}

/** Where the ship is and how it moves: it sails right while rocking and bobbing on the swell. */
export function shipPose(t: number): { x: number; y: number; rotate: number } {
  const push = pushProgress(t);
  return {
    x: lerp(760, 1060, push),
    y: 748 + 8 * Math.sin(t * 1.45 + 1.2),
    rotate: 2.4 * Math.sin(t * 1.45),
  };
}

/** Each sail swells a little, out of step with the others (`i` is the sail's number). */
export function sailScaleX(t: number, i: number): number {
  return 1 + 0.022 * Math.sin(t * 1.6 + i * 1.3);
}

/** The Jolly Roger flag flutters: a wobble (skew, in degrees) and a width change. */
export function flagFlutter(t: number): { skew: number; scaleX: number } {
  return { skew: 6 * Math.sin(t * 5.1), scaleX: 0.94 + 0.06 * Math.sin(t * 3.7 + 1) };
}

/** The two pennants (little flags on the masts) flutter faster; `phase` keeps them out of step. */
export function pennantSkew(t: number, phase: number): number {
  return 9 * Math.sin(t * 4.3 + phase);
}

/** A cloud drifts right and floats up and down. `x0`/`y0` is its home spot, `i` its number. */
export function cloudPosition(t: number, x0: number, y0: number, i: number): { x: number; y: number } {
  return { x: x0 + t * 10, y: y0 + 5 * Math.sin(t * 0.6 + i) };
}

/**
 * A band of waves slides left forever. The band repeats every `period` pixels, so sliding by
 * `t * speed` modulo `period` never shows a seam. It also bobs up and down by `bob` pixels.
 */
export function waveOffset(t: number, speed: number, period: number, bob: number, phase: number): { x: number; y: number } {
  return { x: -((t * speed) % period), y: bob * Math.sin(t * 1.3 + phase) };
}

/** A foam streak behind the ship: how far along its life (0..1) it is, and how visible. */
export function foamStreak(t: number, i: number, shipX: number): { x: number; y: number; opacity: number } {
  const life = (t * 0.55 + i / 9) % 1;
  return { x: shipX + 270 - life * 520, y: 756 + (i % 3) * 13, opacity: Math.sin(Math.PI * life) };
}

/** Everything about the end card (red wash, stamp, words, underline) at time t. */
export function endCard(t: number): {
  scrimOpacity: number;
  stampOpacity: number;
  stampScale: number;
  stampRotate: number;
  wordsOpacity: number;
  wordsShift: number;
  barScale: number;
} {
  const words = easeOut(seg(t, END_CARD_AT + 0.3, END_CARD_AT + 1));
  return {
    // The red wash behind the words fades up over 0.8 s.
    scrimOpacity: easeOut(seg(t, END_CARD_AT, END_CARD_AT + 0.8)),
    // The stamp appears at once (0.15 s) and thumps down from 1.4x size, overshooting a touch.
    stampOpacity: easeOut(seg(t, END_CARD_AT, END_CARD_AT + 0.15)),
    stampScale: lerp(1.4, 1, easeOutBack(seg(t, END_CARD_AT, END_CARD_AT + 0.7), 1.6)),
    stampRotate: -7 + 1.2 * Math.sin(t * 0.9),
    // The words slide in from the right (80 px to 0) while fading in.
    wordsOpacity: words,
    wordsShift: lerp(80, 0, words),
    // The underline bar draws from left to right.
    barScale: easeOut(seg(t, END_CARD_AT + 1.5, END_CARD_AT + 2.3)),
  };
}

/**
 * How far the fade into the login page has got (0 = intro fully showing, 1 = login fully showing).
 * `fadeStartsAt` is normally FADE_START, but "Skip" passes the moment the visitor pressed it so the
 * fade begins right then.
 */
export function fadeProgress(t: number, fadeStartsAt: number): number {
  return easeInOut(seg(t, fadeStartsAt, fadeStartsAt + FADE_SECONDS));
}

// ---------------------------------------------------------------------------------------------
// Fitting the 1920 x 1080 canvas to any screen.
// ---------------------------------------------------------------------------------------------

export type IntroLayout = {
  /** How much to scale the canvas so it COVERS the screen (like CSS `object-fit: cover`). */
  scale: number;
  /** The part of the canvas that is actually visible, in canvas pixels (the rest is cropped). */
  visibleWidth: number;
  visibleHeight: number;
  /** Where the end-card words go, and how big, in canvas pixels. */
  wordsLeft: number;
  wordsTop: number;
  wordsWidth: number;
  wordsFontSize: number;
  /** Where the stamp's centre goes, and its size multiplier. */
  stampX: number;
  stampY: number;
  stampSize: number;
};

/**
 * Works out how to place the scene for a screen of `viewportWidth` x `viewportHeight` pixels.
 *
 * The canvas is scaled to cover the screen, so on a screen that isn't 16:9 some of it is cropped:
 * the sides on a tall phone, the top and bottom on a very wide window. The ship and the sea
 * are centred, so they survive that. The end-card words and stamp are NOT centred, so they are
 * placed relative to the VISIBLE part and never end up off-screen. On a tall (portrait) screen
 * the words take most of the width and the stamp drops below them.
 */
export function introLayout(rawWidth: number, rawHeight: number): IntroLayout {
  // A window can briefly report a size of 0 (while it is being resized, or hidden). Dividing by a
  // zero scale would give NaN, and NaN in an SVG transform is an error, so fall back to the canvas size.
  const viewportWidth = rawWidth > 0 ? rawWidth : STAGE_WIDTH;
  const viewportHeight = rawHeight > 0 ? rawHeight : STAGE_HEIGHT;
  const scale = Math.max(viewportWidth / STAGE_WIDTH, viewportHeight / STAGE_HEIGHT);
  const visibleWidth = viewportWidth / scale;
  const visibleHeight = viewportHeight / scale;
  const left = (STAGE_WIDTH - visibleWidth) / 2;
  const top = (STAGE_HEIGHT - visibleHeight) / 2;
  const portrait = viewportWidth < viewportHeight;
  return {
    scale,
    visibleWidth,
    visibleHeight,
    wordsLeft: left + visibleWidth * (portrait ? 0.1 : 0.06),
    wordsTop: top + visibleHeight * 0.14,
    wordsWidth: visibleWidth * (portrait ? 0.8 : 0.52),
    wordsFontSize: visibleWidth * (portrait ? 0.19 : 0.104),
    stampX: left + visibleWidth * (portrait ? 0.5 : 0.73),
    stampY: top + visibleHeight * (portrait ? 0.66 : 0.4),
    // The stamp is 548 canvas pixels across at size 1; on a narrow view shrink it to fit.
    stampSize: Math.min(1, visibleWidth / 1200),
  };
}
