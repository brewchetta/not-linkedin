"use client";

// A sideways-scrolling row of cards with "previous" / "next" arrows and a position label,
// used for the news stories on a company's profile (see CompanyStock.tsx).
//
// How it works, in plain terms:
//   - The row is an ordinary scrolling box (`overflow-x-auto`) with CSS "scroll snap", so each
//     card stops neatly at the left edge. That alone already gives swiping on a phone, a
//     trackpad or mouse wheel, and arrow-key scrolling once the row has keyboard focus, and it
//     works before (or without) any JavaScript.
//   - This component only ADDS the arrows and the "Stories 1-2 of 10" label. They need to know
//     how far the row has scrolled, which only the browser can tell, so this is a client
//     component. The arrows WRAP AROUND: "next" on the last cards jumps back to the first, and
//     "previous" on the first card jumps to the end. (Swiping or scrolling by hand does not loop.) The cards themselves are passed in as `children`, so they are still rendered
//     on the server (the pictures, text and links are plain HTML).
//   - The arithmetic (which card is at the left edge, when to switch an arrow off, the label)
//     lives in src/lib/carousel.ts, where it is unit-tested.
import { Children, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { carouselLabel, carouselState, carouselTarget, type CarouselMeasure, type CarouselState } from "@/lib/carousel";

export default function NewsCarousel({ label, children }: { label: string; children: ReactNode }) {
  const rowRef = useRef<HTMLUListElement>(null);
  // `null` until the browser has measured the row. While it is null (including on the server)
  // the arrows are not drawn: they would do nothing without JavaScript.
  const [state, setState] = useState<CarouselState | null>(null);
  const count = Children.count(children);

  // Reads the row's size and position, or null when it can't be measured yet.
  const readMeasure = useCallback((): CarouselMeasure | null => {
    const row = rowRef.current;
    const firstCard = row?.firstElementChild as HTMLElement | null;
    if (!row || !firstCard) return null;
    return {
      scrollLeft: row.scrollLeft,
      clientWidth: row.clientWidth,
      scrollWidth: row.scrollWidth,
      cardWidth: firstCard.offsetWidth,
      // The gap between cards is set in CSS (`gap-4`); ask the browser rather than repeating the number.
      gap: parseFloat(getComputedStyle(row).columnGap) || 0,
      count,
    };
  }, [count]);

  // Stores what the arrows and the label need.
  const measure = useCallback(() => {
    const m = readMeasure();
    if (m) setState(carouselState(m));
  }, [readMeasure]);

  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    measure();
    // Re-measure while scrolling, and when the window (and so the row) changes size.
    row.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      row.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [measure]);

  // One press scrolls by exactly one card, and wraps around at the ends (see carouselTarget).
  // Smooth scrolling is skipped for people who asked their system to reduce motion.
  function move(direction: "previous" | "next") {
    const row = rowRef.current;
    const m = readMeasure();
    if (!row || !m) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollTo({ left: carouselTarget(direction, m), behavior: reduced ? "auto" : "smooth" });
  }

  // Everything fits without scrolling: no arrows needed.
  const scrollable = state !== null && !(state.atStart && state.atEnd);

  return (
    // role="region" + aria-roledescription tell a screen reader this is a carousel and name it.
    <div role="region" aria-roledescription="carousel" aria-label={label}>
      {/* The row is exactly as wide as the column it sits in (an earlier version made it wider than
          the column; that was taken back out).
          `tabIndex={0}` lets a keyboard user focus the row and scroll it with the arrow keys (a
          scrolling box is otherwise not reachable); the ring is drawn outside, in the focus colour.
          `snap-x snap-mandatory` + `snap-start` on each card make cards stop at the left edge. */}
      {/* On phones (owner, Dec 18 2026) there is NO carousel: below `sm` the list is a plain vertical stack
          (`flex-col`, `overflow-visible`), one story on top of the next, and the cards are full width (see
          CompanyStock.tsx). From `sm` up it is the sideways row again (`sm:flex-row`, `sm:overflow-x-auto`,
          snapping). Because a stacked list never scrolls sideways, `scrollable` below is false there, so the
          arrows and the position label stay hidden by themselves, and the list is not made a keyboard stop
          or described as "scrolls sideways" (it is only when it can actually scroll, or before we know). */}
      <ul
        ref={rowRef}
        tabIndex={state === null || scrollable ? 0 : undefined}
        aria-label={state === null || scrollable ? `${label}, scrolls sideways` : label}
        className="m-0 flex list-none flex-col gap-4 p-0 pb-3 sm:snap-x sm:snap-mandatory sm:flex-row sm:overflow-x-auto sm:[scrollbar-width:thin] focus-visible:outline-4 focus-visible:outline-offset-4 focus-visible:outline-fg"
      >
        {children}
      </ul>

      {/* One line under the row: the previous arrow at the far left, the next arrow at the far right,
          and the position label in the middle (`flex-1 text-center` lets it take the space between). */}
      {scrollable && state && (
        <div className="mt-3 flex items-center gap-3">
          {/* Never switched off: at either end the arrow wraps around to the other end. */}
          <button type="button" onClick={() => move("previous")} aria-label="Previous story" className="h-11 w-11 p-0 text-xl">
            ←
          </button>
          {/* aria-live="polite": a screen reader announces the new position after each press. */}
          <p className="eyebrow m-0 flex-1 text-center text-muted" aria-live="polite">
            {carouselLabel(state, count)}
          </p>
          {/* The "next" arrow comes after the label, so the line reads: previous, position, next. */}
          <button type="button" onClick={() => move("next")} aria-label="Next story" className="h-11 w-11 p-0 text-xl">
            →
          </button>
        </div>
      )}
    </div>
  );
}
