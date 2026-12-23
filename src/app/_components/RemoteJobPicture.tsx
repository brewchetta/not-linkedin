// The picture a REMOTE same-day job shows where an on-site job shows its map (owner, Dec 2026): a
// laptop, so remote and on-site cards have the same shape and a remote card isn't a map-shaped gap.
//
// SAME SIZE AS THE MAP: JobSiteMap.tsx draws its map half as tall as it is wide, kept between 220 and 360
// pixels (`Math.min(360, Math.max(220, width * 0.5))`). Here the same rule is plain CSS: a 2:1 box
// (`aspect-[2/1]`) with `min-h-[220px]` / `max-h-[360px]`, the same border and background, and the same
// padding and caption spacing as the map's <figure>. No JavaScript needed, so this is a Server Component.
//
// The drawing is our own simple line art in the shared colour tokens, so it follows the worker and
// corporate looks. It is decoration: `aria-hidden`, with the caption saying the same thing in words.
export default function RemoteJobPicture() {
  return (
    <figure className="m-0 grid grid-cols-1 gap-2 py-4">
      <div className="flex aspect-[2/1] max-h-[360px] min-h-[220px] w-full items-center justify-center overflow-hidden border-2 border-line bg-raised">
        <svg viewBox="0 0 400 200" className="h-full w-full" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
          {/* The lid: a dark frame around a light screen. */}
          <rect x="120" y="34" width="160" height="104" rx="8" fill="var(--color-fg)" />
          <rect x="130" y="44" width="140" height="84" rx="3" fill="var(--color-page)" />
          {/* On the screen: a window with a title bar and a few lines of text, and a "sent" dot. */}
          <rect x="142" y="56" width="116" height="10" rx="2" fill="var(--color-fg-soft)" opacity="0.35" />
          <circle cx="149" cy="61" r="2.5" fill="var(--color-accent)" />
          <rect x="142" y="76" width="92" height="6" rx="3" fill="var(--color-fg-soft)" opacity="0.6" />
          <rect x="142" y="89" width="108" height="6" rx="3" fill="var(--color-fg-soft)" opacity="0.6" />
          <rect x="142" y="102" width="70" height="6" rx="3" fill="var(--color-fg-soft)" opacity="0.6" />
          <rect x="222" y="112" width="30" height="9" rx="4.5" fill="var(--color-accent)" />
          {/* The base: a wider deck with a notch to open the lid, and a soft shadow underneath. */}
          <ellipse cx="200" cy="164" rx="118" ry="6" fill="var(--color-fg)" opacity="0.12" />
          <path d="M96 140 H304 L320 156 Q321 160 316 160 H84 Q79 160 80 156 Z" fill="var(--color-fg)" />
          <rect x="180" y="140" width="40" height="5" rx="2.5" fill="var(--color-fg-soft)" opacity="0.5" />
        </svg>
      </div>
      <figcaption className="text-sm text-fg-soft">Remote job: done from wherever you are, so there&apos;s no job site to show on a map.</figcaption>
    </figure>
  );
}
