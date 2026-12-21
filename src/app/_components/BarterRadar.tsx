// The "radar" picture for Barter / Trade: concentric rings, one per distance band the search can
// reach, each labelled with how many people are in it.
//
// WHY A DRAWING AND NOT A MAP: a real map would need map tiles from an outside service (it would
// learn where members are searching from) and would invite showing exact positions. The rings show
// only what the database is willing to say, a distance BAND, so nothing here can point at a home.
//
// Server Component (no "use client"): it only turns numbers into SVG. The drawing is decoration
// (`aria-hidden`); the list underneath it says the same thing in words, so colour and shape are
// never the only signal.
import { bandsWithinRadius, countByBand } from "@/lib/geo";

export default function BarterRadar({ people, radius }: { people: { band: number }[]; radius: number }) {
  const shown = bandsWithinRadius(radius);
  const counts = countByBand(people).filter((c) => shown.includes(c.band));
  const size = 320;
  const centre = size / 2;
  const maxR = 150;
  const n = counts.length;
  // Ring i (0 = nearest) reaches (i + 1) / n of the way to the edge. Drawn from the outside in,
  // so each nearer ring paints over the middle of the farther one.
  const ringRadius = (i: number) => ((i + 1) / n) * maxR;

  return (
    <figure className="m-0">
      <svg
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={`People by distance within ${radius} miles`}
        className="mx-auto block h-auto w-full max-w-xs"
      >
        {[...counts].reverse().map((c) => {
          const i = counts.indexOf(c);
          return (
            <circle
              key={c.band}
              cx={centre}
              cy={centre}
              r={ringRadius(i)}
              fill="var(--color-raised)"
              stroke="var(--color-line)"
              strokeWidth={2}
              // Farther rings are dashed, so the rings differ by pattern and not only by size.
              strokeDasharray={i === 0 ? undefined : i === 1 ? "10 4" : "3 5"}
            />
          );
        })}
        {counts.map((c, i) => {
          // The number sits at the top of its ring's band, halfway between the inner and outer edge.
          const inner = i === 0 ? 0 : ringRadius(i - 1);
          const y = centre - (inner + ringRadius(i)) / 2 + (i === 0 ? 14 : 6);
          return (
            <text key={c.band} x={centre} y={y} textAnchor="middle" fontSize={20} fontWeight={700} fill="var(--color-fg)">
              {c.count}
            </text>
          );
        })}
        <circle cx={centre} cy={centre + 34} r={7} fill="var(--color-accent)" stroke="var(--color-line)" strokeWidth={2} />
      </svg>
      <figcaption className="mt-3">
        <ul className="m-0 list-none p-0 text-sm">
          {counts.map((c) => (
            <li key={c.band} className="flex justify-between gap-4 border-b border-line py-1">
              <span>{c.label}</span>
              <strong>{c.count === 1 ? "1 person" : `${c.count} people`}</strong>
            </li>
          ))}
        </ul>
        <p className="mb-0 mt-2 text-xs text-muted">
          Distances are rounded to a band on purpose, so nobody&apos;s exact location is ever shown. The dot is you.
        </p>
      </figcaption>
    </figure>
  );
}
