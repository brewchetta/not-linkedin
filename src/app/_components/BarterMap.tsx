"use client";
// The distance picture on the Barter / Trade dashboard: concentric rings for the distance bands,
// and, if the viewer asks for it, a real map underneath them with the rings at TRUE SCALE.
//
// WHY A BUTTON: real map tiles come from OpenStreetMap's servers. Asking for a tile tells that
// server the area being viewed and the viewer's IP address, which would break the page's promise
// that your location isn't sent to an outside service. So nothing is requested until the person
// presses "Show map" (and the choice is not remembered: it asks again next visit). Before that,
// the same numbers are drawn as plain rings (BarterRadar.tsx), with no outside request.
//
// WHAT THE MAP SHOWS: the viewer's own ROUNDED point (a 5 km grid, see migration 0051) at the
// centre and one circle per distance band edge up to the search radius, with the counts in the
// list underneath. It does NOT show people: the database only says which band someone is in, so
// no individual position exists to draw, and nobody can be pinpointed.
//
// HOW IT IS DRAWN: a still picture (no panning or zooming). src/lib/map-tiles.ts does the
// arithmetic: which tiles cover the picture and how many pixels a mile is at that zoom. The tiles
// and circles live in one SVG, so they scale together.
import { useState } from "react";
import { BANDS } from "@/lib/geo";
import { TILE_SIZE, milesToPixels, tileUrl, tilesFor, zoomForRadius } from "@/lib/map-tiles";
import { BandLegend, RadarDrawing } from "./BarterRadar";

const SIZE = 320; // the picture is SIZE x SIZE "units"; the SVG scales to fit the column

export default function BarterMap({
  people,
  radius,
  center,
}: {
  people: { band: number }[];
  radius: number;
  // The viewer's rounded point, or null when it could not be loaded (then only the rings show).
  center: { lat: number; lng: number } | null;
}) {
  const [showMap, setShowMap] = useState(false);

  const note = "Distances are rounded to a band on purpose, so nobody's exact location is ever shown. The dot is you.";

  if (!showMap || !center) {
    return (
      <figure className="m-0">
        <RadarDrawing people={people} radius={radius} />
        <figcaption className="mt-3">
          <BandLegend people={people} radius={radius} note={note} />
          {center && (
            <div className="mt-4">
              <button type="button" className="btn btn-secondary" onClick={() => setShowMap(true)}>
                Show map
              </button>
              <p className="mb-0 mt-2 text-xs text-muted">
                Loading the map asks OpenStreetMap&apos;s servers for map pictures, so they can see your IP address and roughly
                which area you are looking at. Nothing is sent until you press the button.
              </p>
            </div>
          )}
        </figcaption>
      </figure>
    );
  }

  const zoom = zoomForRadius(radius, center.lat, SIZE);
  const tiles = tilesFor(center.lat, center.lng, zoom, SIZE);
  // One circle per band edge up to the search radius (5, 10, 25, 50, 100 miles that are <= it).
  const edges = BANDS.map((b) => b.max).filter((m) => Number.isFinite(m) && m <= radius);
  if (!edges.includes(radius)) edges.push(radius);
  const rings = edges.map((miles) => ({ miles, r: milesToPixels(miles, center.lat, zoom) }));
  const c = SIZE / 2;

  return (
    <figure className="m-0">
      <svg
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        role="img"
        aria-label={`Map with circles for ${edges.join(", ")} miles around your rounded location`}
        className="mx-auto block h-auto w-full max-w-xs border-2 border-line bg-raised"
      >
        {tiles.map((t) => (
          <image key={`${t.z}/${t.x}/${t.y}`} href={tileUrl(t)} x={t.left} y={t.top} width={TILE_SIZE} height={TILE_SIZE} />
        ))}
        {rings.map(({ miles, r }, i) => {
          const last = i === rings.length - 1;
          return (
            <g key={miles}>
              {/* A light halo under each ring so the dark line stays visible on dark parts of the map. */}
              <circle cx={c} cy={c} r={r} fill="none" stroke="#ffffff" strokeOpacity={0.85} strokeWidth={6} />
              <circle
                cx={c}
                cy={c}
                r={r}
                fill={last ? "var(--color-fg)" : "none"}
                fillOpacity={last ? 0.08 : 0}
                stroke="var(--color-fg)"
                strokeWidth={2.5}
                // Pattern as well as size tells the rings apart (never colour alone).
                strokeDasharray={i === 0 ? undefined : i === 1 ? "10 4" : "3 5"}
              />
            </g>
          );
        })}
        {rings.map(({ miles, r }, i) => {
          // Label a ring only when there is room above its neighbour, so labels never pile up.
          const gap = r - (i === 0 ? 0 : rings[i - 1].r);
          if (gap < 22 && i !== rings.length - 1) return null;
          return (
            <text
              key={miles}
              x={c}
              y={c - r + 18}
              textAnchor="middle"
              fontSize={16}
              fontWeight={700}
              fill="#111111"
              stroke="#ffffff"
              strokeWidth={4}
              paintOrder="stroke"
            >
              {miles} mi
            </text>
          );
        })}
        <circle cx={c} cy={c} r={7} fill="var(--color-accent)" stroke="var(--color-fg)" strokeWidth={2.5} />
      </svg>
      <figcaption className="mt-3">
        <BandLegend people={people} radius={radius} note={note} />
        <p className="mb-0 mt-2 text-xs text-muted">
          Map ©{" "}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
            OpenStreetMap contributors
          </a>
          . Circles are drawn to scale around the rounded centre point.
        </p>
        <p className="mb-0 mt-2">
          <button type="button" className="btn btn-secondary" onClick={() => setShowMap(false)}>
            Hide map
          </button>
        </p>
      </figcaption>
    </figure>
  );
}
