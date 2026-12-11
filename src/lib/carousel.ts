// The arithmetic behind the news-story carousel (src/app/_components/NewsCarousel.tsx).
//
// Why a separate file with no `@/` or `server-only` imports? The carousel itself is a React
// component that only works in a browser, but WHICH card is at the left edge, whether an arrow
// has to wrap around and which number to print are plain sums over a few measurements. Kept
// here they can be unit-tested with `npm test` (see carousel.test.ts), including the edge cases
// that are easy to get wrong in a browser: fractional scroll positions, the last cards, a row
// that is too short to scroll at all.

// What the browser tells us about the scrolling row, in pixels.
export type CarouselMeasure = {
  scrollLeft: number; // how far the row has been scrolled sideways
  clientWidth: number; // the visible width of the row
  scrollWidth: number; // the full width of all the cards together
  cardWidth: number; // the width of one card
  gap: number; // the space between two cards
  count: number; // how many cards there are
};

// Browsers report scroll positions as fractions (a zoomed page can say 0.4 or 1199.6), so
// "at the start" / "at the end" allow this many pixels of slack instead of demanding an exact 0.
export const EDGE_TOLERANCE_PX = 2;

export type CarouselState = {
  first: number; // 0-based index of the card at the left edge
  visible: number; // how many whole cards fit in the row at once (at least 1)
  atStart: boolean; // nothing further to the left ("previous" then wraps to the far end)
  atEnd: boolean; // nothing further to the right ("next" then wraps to the start)
};

export function carouselState(m: CarouselMeasure): CarouselState {
  const step = m.cardWidth + m.gap;
  // Nothing sensible can be worked out without a real card width (the row is not laid out yet,
  // or it is hidden): report a calm "everything off" state instead of dividing by zero.
  if (!(step > 0) || m.count <= 0) return { first: 0, visible: 1, atStart: true, atEnd: true };

  // How many whole cards fit: the gap after the last visible card is not needed, hence `+ gap`.
  const visible = Math.max(1, Math.min(m.count, Math.floor((m.clientWidth + m.gap) / step)));
  const atStart = m.scrollLeft <= EDGE_TOLERANCE_PX;
  const atEnd = m.scrollLeft + m.clientWidth >= m.scrollWidth - EDGE_TOLERANCE_PX;

  // The card at the left edge is the nearest multiple of the step; at the very end the row
  // cannot scroll further, so the left card is simply "the last `visible` cards start here".
  let first = Math.min(m.count - 1, Math.max(0, Math.round(m.scrollLeft / step)));
  if (atEnd) first = Math.max(0, m.count - visible);
  if (atStart) first = 0;
  return { first, visible, atStart, atEnd };
}

// Where to scroll to for one press of an arrow: one whole card left or right of where the row is,
// and WRAPPING AROUND at the ends: "next" on the last cards jumps back to the very start, and
// "previous" on the first card jumps to the far end (the position of the last cards). That is why
// the arrows are never switched off while the row can scroll. (The browser stops at the real ends
// by itself for the ordinary steps, so they never need the maximum.)
// Note this wraps the ARROWS only: swiping or scrolling past an end does not loop, because the
// cards are not duplicated (a copy of every card would repeat each story for screen readers).
export function carouselTarget(direction: "previous" | "next", m: CarouselMeasure): number {
  const step = m.cardWidth + m.gap;
  if (!(step > 0)) return 0;
  const state = carouselState(m);
  if (direction === "next" && state.atEnd) return 0;
  if (direction === "previous" && state.atStart) return Math.max(0, m.scrollWidth - m.clientWidth);
  const current = Math.round(m.scrollLeft / step);
  return Math.max(0, current + (direction === "next" ? 1 : -1)) * step;
}

// The words next to the arrows: "Story 3 of 10" when one card fits, "Stories 3–4 of 10" when more.
export function carouselLabel(state: Pick<CarouselState, "first" | "visible">, count: number): string {
  if (count <= 0) return "";
  const first = state.first + 1;
  const last = Math.min(count, state.first + state.visible);
  return first === last ? `Story ${first} of ${count}` : `Stories ${first}–${last} of ${count}`;
}
