// A round profile picture, reused in the nav bar, search results, the public
// profile and the edit page, so the look lives in ONE place.
// Both design systems (worker and corporate) draw avatars as circles. The colours come from the
// `.avatar` class in globals.css, which has one look per side: an ink circle with a paper initial
// on the worker side, a soft blue-grey circle with an ink initial on the corporate side.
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
  // `watch`: the watchlist cards. 64px on phones, where the card stacks and the logo has room to be seen
  // (owner, Dec 18 2026), and the small 32px (`sm`) from the `sm` breakpoint up, where it sits beside the text.
  watch: "h-16 w-16 text-4xl sm:h-8 sm:w-8 sm:text-lg",
} as const;

// The pixel size to tell the browser, matching the classes above. Giving <img> real
// width/height stops the page from jumping around while the picture loads.
const PIXELS = { sm: 32, md: 56, card: 62, fill: 120, lg: 112, watch: 64 } as const;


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
  const base = `avatar ${SIZES[size]} shrink-0`;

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
        className={`${base} object-cover`}
      />
    );
  }

  // No photo yet: a circle showing the first letter of the name (colours and font from `.avatar`).
  return (
    <span
      // The letter is decoration; role="img" + aria-label tells screen readers what it stands for.
      role="img"
      aria-label={`${name} (no profile photo)`}
      className={base}
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}
