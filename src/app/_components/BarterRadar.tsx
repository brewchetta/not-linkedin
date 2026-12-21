// The two plain pieces of the Barter / Trade distance picture, used by BarterMap.tsx:
//   * RadarDrawing: concentric rings, one per distance band the search can reach, each labelled
//     with how many people are in it. This is what shows BEFORE the viewer chooses to load the real
//     map, and it needs no outside request at all.
//   * BandLegend: the same counts as a list in words, so colour and shape are never the only signal
//     (and a screen reader gets the numbers).
//
// No "use client" and no server-only imports: they only turn numbers into markup, so they work
// both when the dashboard page renders them and inside the client component that imports them.
import { bandsWithinRadius, countByBand } from "@/lib/geo";

function visibleCounts(people: { band: number }[], radius: number) {
  const shown = bandsWithinRadius(radius);
  return countByBand(people).filter((c) => shown.includes(c.band));
}

export function RadarDrawing({ people, radius }: { people: { band: number }[]; radius: number }) {
  const counts = visibleCounts(people, radius);
  const size = 320;
  const centre = size / 2;
  const maxR = 150;
  const n = counts.length;
  // Ring i (0 = nearest) reaches (i + 1) / n of the way to the edge. Drawn from the outside in,
  // so each nearer ring paints over the middle of the farther one.
  const ringRadius = (i: number) => ((i + 1) / n) * maxR;

  return (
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
  );
}

export function BandLegend({ people, radius, note }: { people: { band: number }[]; radius: number; note: string }) {
  const counts = visibleCounts(people, radius);
  return (
    <>
      <ul className="m-0 list-none p-0 text-sm">
        {counts.map((c) => (
          <li key={c.band} className="flex justify-between gap-4 border-b border-line py-1">
            <span>{c.label}</span>
            <strong>{c.count === 1 ? "1 person" : `${c.count} people`}</strong>
          </li>
        ))}
      </ul>
      <p className="mb-0 mt-2 text-xs text-muted">{note}</p>
    </>
  );
}
