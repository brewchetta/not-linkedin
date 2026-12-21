// The decisions behind the swipe deck (src/app/_components/SwipeDeck.tsx) as plain functions.
//
// The deck is a client component that only works in a browser, but WHAT a drag means (a yes, a
// pass, or "not far enough, spring back") and WHICH key does what are simple rules. Kept here
// they can be unit-tested, including the edge cases that are easy to get wrong in a browser:
// a drag that is mostly vertical (the person is scrolling the page), and a quick flick that is
// short but fast.

export type SwipeChoice = "yes" | "pass";

// A drag counts as a swipe once the card has moved this far sideways (pixels)...
export const SWIPE_DISTANCE_PX = 90;
// ...or a quick flick faster than this (pixels per millisecond) that has moved at least
// MIN_FLICK_PX, so a tiny twitch is not read as a decision.
export const SWIPE_VELOCITY = 0.5;
export const MIN_FLICK_PX = 30;

// What a finished drag means. dx / dy are how far the pointer moved (right and down are
// positive), ms is how long the drag lasted.
//   * Mostly vertical drags are ignored: on a phone the same gesture scrolls the page.
//   * Right = yes, left = pass.
export function decideSwipe(dx: number, dy: number, ms: number): SwipeChoice | null {
  if (Math.abs(dy) > Math.abs(dx)) return null;
  const velocity = ms > 0 ? Math.abs(dx) / ms : 0;
  const far = Math.abs(dx) >= SWIPE_DISTANCE_PX;
  const flick = velocity >= SWIPE_VELOCITY && Math.abs(dx) >= MIN_FLICK_PX;
  if (!far && !flick) return null;
  return dx > 0 ? "yes" : "pass";
}

// What a key press does on the deck: arrows (and y / n) decide, "s" or the down arrow skips
// the card without recording anything. Returns null for every other key.
export function keyAction(key: string): SwipeChoice | "skip" | null {
  switch (key) {
    case "ArrowRight":
    case "y":
    case "Y":
      return "yes";
    case "ArrowLeft":
    case "n":
    case "N":
      return "pass";
    case "ArrowDown":
    case "s":
    case "S":
      return "skip";
    default:
      return null;
  }
}

// How far to tilt the card while it is being dragged, in degrees: a gentle lean that follows the
// finger, capped so a long drag cannot spin the card.
export function tiltFor(dx: number): number {
  return Math.max(-12, Math.min(12, dx / 20));
}
