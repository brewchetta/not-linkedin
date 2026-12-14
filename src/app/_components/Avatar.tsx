// A square profile picture, reused in the nav bar, search results, the public
// profile and the edit page, so the look lives in ONE place.
// (It used to be round. The punk look has no rounded corners: a square photo with a
// thick bone border and a hard shadow reads like a polaroid pinned to a wall.)
//
// It's a Server Component (no "use client"): it only turns props into HTML, so
// it needs no browser JavaScript.

// Each size is a Tailwind width/height pair plus a text size for the initial.
// They're written out in full (not built by string concatenation) because Tailwind
// finds class names by scanning the source for complete strings.
const SIZES = {
  sm: "h-8 w-8 text-lg",
  md: "h-14 w-14 text-3xl",
  // `card`: the search result cards, about 10% bigger than md (56px -> 62px).
  card: "h-[62px] w-[62px] text-3xl",
  // `fill`: take the whole size of the parent box (which must be `relative` and sets the size itself).
  // Used by the search cards so the photo is as tall as the text beside it.
  fill: "absolute inset-0 h-full w-full text-5xl",
  lg: "h-28 w-28 text-6xl",
} as const;

// The pixel size to tell the browser, matching the classes above. Giving <img> real
// width/height stops the page from jumping around while the picture loads.
const PIXELS = { sm: 32, md: 56, card: 62, fill: 120, lg: 112 } as const;

// Only the big avatar gets the hard shadow and tilt (it's the one that is a "poster" on a
// profile); in the nav and in lists a shadow would just be clutter.
const EXTRAS = {
  sm: "",
  md: "",
  card: "",
  fill: "",
  lg: "-rotate-3 shadow-[6px_6px_0_var(--color-signal)]",
} as const;

export default function Avatar({
  url,
  name,
  size = "md",
}: {
  // The photo's public URL, or null/undefined if the account hasn't uploaded one.
  url?: string | null;
  // Used for the alt text and to pick the fallback initial.
  name: string;
  size?: keyof typeof SIZES;
}) {
  // `shrink-0` stops flexbox squashing the square when the neighbouring text is long.
  const base = `${SIZES[size]} ${EXTRAS[size]} shrink-0`;

  if (url) {
    return (
      // A plain <img> (like IndustryBanner) rather than next/image: it avoids having to
      // list our Supabase host in next.config.ts, and avatars are tiny files anyway.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={url}
        alt={`${name}'s profile photo`}
        width={PIXELS[size]}
        height={PIXELS[size]}
        // object-cover crops a non-square photo to fill the square instead of squashing it.
        className={`${base} border-2 border-bone object-cover`}
      />
    );
  }

  // No photo yet: a yellow block showing the first letter of the name, in the display font.
  return (
    <span
      // The letter is decoration; role="img" + aria-label tells screen readers what it stands for.
      role="img"
      aria-label={`${name} (no profile photo)`}
      className={`${base} inline-flex items-center justify-center border-2 border-bone bg-acid font-display leading-none text-ink`}
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}
