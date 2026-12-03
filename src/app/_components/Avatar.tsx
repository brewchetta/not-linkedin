// A round profile picture, reused in the nav bar, search results, the public
// profile and the edit page, so the look lives in ONE place.
//
// It's a Server Component (no "use client"): it only turns props into HTML, so
// it needs no browser JavaScript.

// Each size is a Tailwind width/height pair plus a text size for the initial.
// They're written out in full (not built by string concatenation) because Tailwind
// finds class names by scanning the source for complete strings.
const SIZES = {
  sm: "h-8 w-8 text-sm",
  md: "h-14 w-14 text-xl",
  lg: "h-28 w-28 text-4xl",
} as const;

// The pixel size to tell the browser, matching the classes above. Giving <img> real
// width/height stops the page from jumping around while the picture loads.
const PIXELS = { sm: 32, md: 56, lg: 112 } as const;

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
  // `shrink-0` stops flexbox squashing the circle when the neighbouring text is long.
  const base = `${SIZES[size]} shrink-0 rounded-full`;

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
        // object-cover crops a non-square photo to fill the circle instead of squashing it.
        className={`${base} object-cover ring-2 ring-white/20`}
      />
    );
  }

  // No photo yet: a lime circle showing the first letter of the name.
  return (
    <span
      // The letter is decoration; role="img" + aria-label tells screen readers what it stands for.
      role="img"
      aria-label={`${name} (no profile photo)`}
      className={`${base} inline-flex items-center justify-center bg-lime-pop font-black text-ink`}
    >
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}
