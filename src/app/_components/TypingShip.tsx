// A small pirate ship bobbing on the waves: the "is typing" picture in the Barter / Trade chat drawer
// (BarterChat.tsx). It is pure decoration: `aria-hidden`, because the drawer always prints the words
// "<name> is typing…" next to it, so the picture is never the only signal (and screen readers hear
// the words, not a drawing).
//
// Why an inline SVG and not an image file? It draws in `currentColor`, so it takes the text colour of
// whichever look (worker or corporate) is on, in light or dark, with no extra file to load.
// The motion lives in globals.css (`.typing-ship*`): the ship rocks and the waves roll, but only for
// people who have not asked their system for less motion, and it pauses while the pointer is over it.
export default function TypingShip() {
  return (
    <svg
      className="typing-ship"
      viewBox="0 0 48 32"
      width="48"
      height="32"
      aria-hidden="true"
      focusable="false"
    >
      {/* The ship (rocks as one piece around its keel). */}
      <g className="typing-ship-boat">
        {/* Flag at the top of the mast. */}
        <path d="M24 3 L31 5.5 L24 8 Z" fill="currentColor" />
        {/* Mast. */}
        <line x1="24" y1="3" x2="24" y2="21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        {/* Sail: page-coloured with an outline, so it reads as cloth against the dark hull. */}
        <path d="M24 9 Q33 13.5 24 19 Z" fill="var(--color-page)" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M23 9 Q15 13.5 23 18 Z" fill="var(--color-page)" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        {/* Hull with a raised stern. */}
        <path d="M9 20 H39 L35 27 H14 Z" fill="currentColor" />
        <path d="M33 20 L39 16.5 V20 Z" fill="currentColor" />
      </g>
      {/* Two rolling waves under the hull. */}
      <path
        className="typing-ship-waves"
        d="M-8 29 Q-4 26 0 29 T8 29 T16 29 T24 29 T32 29 T40 29 T48 29 T56 29"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}
