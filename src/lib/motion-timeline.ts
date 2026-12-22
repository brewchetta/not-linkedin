// The playback clock of the motion tools' stage (/resources/motion-tools): how long the scrubber is, and where the
// playhead goes on each animation frame (speed, looping, a short rest at the end before a loop starts again).
//
// WHY A PURE FILE. The stage calls `advance` from `requestAnimationFrame`, about 60 times a second. Keeping the
// arithmetic here (no clock, no DOM) means the rules (a loop restarts after a pause, a single play stops at the end,
// a forever-looping animation still gets a finite scrubber) are unit tested, and the component only feeds it the time
// that passed.
//
// Pure: no framework imports, no network, no clock (motion-timeline.test.ts).
import { activeMs, type ResolvedSpec } from "./motion-spec.ts";

/** The shortest scrubber, so a 100 ms press is still easy to scrub through. */
export const MIN_TIMELINE_MS = 1000;
/** A forever-looping track shows this many plays on the scrubber. */
export const LOOP_PLAYS_SHOWN = 3;
/** How long the playhead rests on the end before a loop starts again (so the end state can be seen). */
export const END_REST_MS = 600;
/** The playback speed range (0.1x is slow motion for checking curves; 2x is double speed). */
export const SPEED = { min: 0.1, max: 2, step: 0.05 } as const;

/**
  How long the scrubber is, for one or more animations played together (an ad's layers): the latest end of any track,
  where a forever-looping track counts LOOP_PLAYS_SHOWN plays; never shorter than MIN_TIMELINE_MS.
*/
export function timelineMs(specs: readonly ResolvedSpec[]): number {
  let end = 0;
  for (const spec of specs) {
    for (const track of spec.tracks) {
      const length = Number.isFinite(track.iterations) ? activeMs(track) : track.durationMs * LOOP_PLAYS_SHOWN;
      end = Math.max(end, track.delayMs + length);
    }
  }
  return Math.max(MIN_TIMELINE_MS, end);
}

export type Clock = { /** ms since the start; may run past `end` while resting there */ time: number; playing: boolean };

/**
  The clock after `elapsedMs` of real time at `speed`. Past the end it rests for END_REST_MS (scaled by speed, so the
  rest feels the same at any speed), then loops back to 0 or, without looping, stops exactly at the end.
*/
export function advance(clock: Clock, elapsedMs: number, speed: number, end: number, loop: boolean): Clock {
  if (!clock.playing) return clock;
  const time = clock.time + elapsedMs * speed;
  if (time < end + END_REST_MS * speed) return { time, playing: true };
  return loop ? { time: 0, playing: true } : { time: end, playing: false };
}

/** The time to SHOW for a clock (the playhead never goes past the end while it rests there). */
export const shownTime = (clock: Clock, end: number): number => Math.min(clock.time, end);

/** "250 ms" under a second, "1.25 s" from one second up (at most two decimals). */
export function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${Math.round(ms / 10) / 100} s`;
}
