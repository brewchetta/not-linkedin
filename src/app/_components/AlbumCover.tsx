// The "album cover" artwork: a black megaphone on a pale (bone) starburst, red background,
// the title across the top and a record-sleeve strip along the bottom. It is the hero
// picture of the login page, drawn entirely as SVG (no image file), so it stays sharp at
// any size and costs no extra request.
//
// It's a Server Component (no "use client"): it is just markup. The drawing is a single
// 1000 x 1000 coordinate system (`viewBox`), and CSS decides how big it is shown, so every
// number below is in that imaginary 1000-unit square, not in screen pixels.
//
// The `id`s inside <defs> (the dot pattern, the fade mask, the megaphone shape) are global
// to the whole HTML page, so use this component ONCE per page. A second copy would share
// (and fight over) the same ids.

// Fonts for text inside the SVG. SVG text can use CSS variables through `style`,
// so it follows the same font tokens as the rest of the site (see globals.css).
const DISPLAY = { fontFamily: "var(--font-display)" } as const;
const MONO = { fontFamily: "var(--font-mono)", fontWeight: 700 } as const;

// The three-colour palette, repeated here as plain values because SVG attributes like
// `fill` can't use Tailwind classes. (CSS variables would also work, but literals keep the
// artwork identical if someone copies the SVG out of the page.)
const INK = "#0B0B0B";
const BONE = "#F1EBDD";
// The cover's red is the SAME red as the site's buttons and cards (`--color-red`, the one red for every red background), read from the stylesheet
// so it can never drift from them: an inline SVG can use CSS variables in `style`. (It used to be its own
// brighter #FF2A1F, which looked different from every other red on the page.)
const RED = "var(--color-red)";

// An 18-point starburst centred on (500, 520): 36 corner points alternating between a far
// radius (380) and a near radius (300), computed once with cos/sin and pasted here so the
// component needs no maths at render time.
const STAR =
  "500,140 552.1,224.6 630,162.9 650,260.2 744.3,228.9 729.8,327.2 829.1,330 781.9,417.4 874.2,454 800,520 874.2,586 781.9,622.6 829.1,710 729.8,712.8 744.3,811.1 650,779.8 630,877.1 552.1,815.4 500,900 447.9,815.4 370,877.1 350,779.8 255.7,811.1 270.2,712.8 170.9,710 218.1,622.6 125.8,586 200,520 125.8,454 218.1,417.4 170.9,330 270.2,327.2 255.7,228.9 350,260.2 370,162.9 447.9,224.6";

// Barcode bars on the bottom strip: [x, width] pairs. Purely decorative.
const BARS: [number, number][] = [
  [730, 6.6], [738.8, 4.4], [745.4, 8.8], [756.4, 4.4], [767.4, 2.2], [771.8, 6.6], [782.8, 2.2],
  [793.8, 2.2], [800.4, 2.2], [809.2, 4.4], [815.8, 2.2], [824.6, 2.2], [831.2, 8.8], [846, 4.4],
  [854, 2.2], [861, 8.8], [874, 2.2], [882, 6.6], [896, 2.2], [904, 4.4],
];

export default function AlbumCover({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 1000 1000"
      // A text description for screen readers, since the picture carries the brand message.
      role="img"
      aria-label="Album cover for NotLinkedIn, The Worker-Owned LP: a black megaphone on a pale starburst against a red background"
      className={className}
    >
      <defs>
        {/* Halftone dots: a tiny repeating tile with one black dot, like a newspaper photo. */}
        <pattern id="cover-dots" width="20" height="20" patternUnits="userSpaceOnUse">
          <circle cx="10" cy="10" r="5.5" fill={INK} />
        </pattern>
        {/* A diagonal fade (white = show, black = hide) so the dots only fill the bottom-left corner. */}
        <linearGradient id="cover-fade" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#fff" />
          <stop offset="0.6" stopColor="#000" />
        </linearGradient>
        <mask id="cover-dotmask">
          <rect width="1000" height="1000" fill="url(#cover-fade)" />
        </mask>
        {/* The megaphone's outline, defined once and drawn twice below (a red "misprint" copy
            offset behind the black one). No fill here: each <use> chooses the colour. */}
        <g id="cover-mega">
          <polygon points="350,430 660,300 660,740 350,610" />
          <rect x="250" y="425" width="110" height="190" rx="18" />
          <rect x="400" y="600" width="76" height="170" rx="14" />
          <ellipse cx="660" cy="520" rx="44" ry="222" />
        </g>
      </defs>

      {/* Background and halftone. */}
      <rect width="1000" height="1000" style={{ fill: RED }} />
      <rect width="1000" height="1000" fill="url(#cover-dots)" mask="url(#cover-dotmask)" />

      {/* The starburst: a black copy shifted down-right is the hard shadow, then the pale one on top. */}
      <g transform="translate(500 500) scale(.86) translate(-500 -520)">
        <polygon points={STAR} fill={INK} transform="translate(22 22)" />
        <polygon points={STAR} fill={BONE} stroke={INK} strokeWidth="9" strokeLinejoin="round" />
      </g>

      {/* The megaphone, tilted 14 degrees, with sound waves coming out of it. */}
      <g transform="rotate(-14 500 520)">
        <use href="#cover-mega" style={{ fill: RED }} transform="translate(-14 12)" />
        <use href="#cover-mega" fill={INK} />
        <polygon points="350,500 660,470 660,496 350,530" fill={BONE} />
        <ellipse cx="660" cy="520" rx="44" ry="222" fill="none" stroke={BONE} strokeWidth="10" />
        <ellipse cx="660" cy="520" rx="26" ry="196" fill={INK} />
        <g fill="none" stroke={INK} strokeWidth="20" strokeLinecap="round">
          <path d="M730 380 Q790 520 730 660" />
          <path d="M790 320 Q890 520 790 720" />
          <path d="M845 270 Q955 520 845 770" />
        </g>
      </g>

      {/* Title across the top. `textLength` forces the text to be exactly 900 units wide, so it
          fills the cover edge to edge whatever the font's real width is. The ink copy, offset by 8,
          is a shadow. The face is bone (5.1:1 on this red); ink text would only be 3.3:1. */}
      <text x="58" y="198" style={DISPLAY} fontSize="196" textLength="900" lengthAdjust="spacingAndGlyphs" fill={INK}>
        NOT LINKEDIN
      </text>
      <text x="50" y="190" style={DISPLAY} fontSize="196" textLength="900" lengthAdjust="spacingAndGlyphs" fill={BONE}>
        NOT LINKEDIN
      </text>

      {/* Round stamp, top right. */}
      <g transform="rotate(12 835 330)">
        <circle cx="835" cy="330" r="92" fill={BONE} stroke={INK} strokeWidth="6" />
        <circle cx="835" cy="330" r="78" fill="none" stroke={INK} strokeWidth="2" />
        <text x="835" y="292" textAnchor="middle" style={MONO} fontSize="15" fill={INK}>OWNED BY</text>
        <text x="835" y="352" textAnchor="middle" style={DISPLAY} fontSize="64" fill={INK}>100%</text>
        <text x="835" y="380" textAnchor="middle" style={MONO} fontSize="15" fill={INK}>THE WORKERS</text>
      </g>

      {/* "Advisory" sticker, bottom left: a joke on the music-industry warning label. */}
      <g transform="rotate(-6 185 764)">
        <rect x="50" y="705" width="270" height="118" fill={BONE} stroke={INK} strokeWidth="6" />
        <rect x="50" y="705" width="270" height="40" fill={INK} />
        <text x="185" y="734" textAnchor="middle" style={MONO} fontSize="22" fill={BONE}>ADVISORY</text>
        <text x="185" y="790" textAnchor="middle" style={DISPLAY} fontSize="46" fill={INK}>EXPLICIT</text>
        <text x="185" y="813" textAnchor="middle" style={MONO} fontSize="16" textLength="230" lengthAdjust="spacingAndGlyphs" fill={INK}>
          SALARIES AND REVIEWS
        </text>
      </g>

      {/* The black strip along the bottom, like the spine text on a record sleeve. */}
      <rect y="850" width="1000" height="150" fill={INK} />
      <text x="50" y="940" style={DISPLAY} fontSize="88" textLength="640" lengthAdjust="spacingAndGlyphs" fill={BONE}>
        THE WORKER-OWNED LP
      </text>
      <text x="50" y="978" style={MONO} fontSize="20" textLength="640" lengthAdjust="spacingAndGlyphs" fill={BONE}>
        FOR THE PEOPLE WHO DO THE WORK
      </text>
      <text x="730" y="905" style={MONO} fontSize="24" fill={BONE}>NL-001 / SIDE A</text>
      <g fill={BONE}>
        {BARS.map(([x, w]) => (
          <rect key={x} x={x} y="925" width={w} height="48" />
        ))}
      </g>
    </svg>
  );
}
