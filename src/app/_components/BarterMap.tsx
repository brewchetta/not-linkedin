"use client";
// The distance picture on the Barter / Trade dashboard: a real map, as wide as the page, with a
// circle for each distance band edge drawn at TRUE SCALE around the viewer's own rounded point.
//
// DEFAULT AND OPT-OUT (owner, Dec 2026): the map shows by default. Map tiles come from
// OpenStreetMap's servers, and asking for a tile tells that server the area being viewed and the
// viewer's IP address. So the dashboard says so next to the map and offers "Hide map",
// which switches to the same numbers drawn as rings with NO outside request (BarterRadar.tsx).
// That choice is remembered in this browser only (localStorage, a per-viewer convenience: if
// storage is blocked the map simply shows again). It is not saved on the server.
//
// WHAT THE MAP SHOWS: the viewer's ROUNDED point (a 5 km grid, see migration 0051) in the centre
// and one circle per band edge up to the search radius, with the counts in the list underneath.
// It does NOT show people: the database only says which band someone is in, so no individual
// position exists to draw, and nobody can be pinpointed.
//
// HOW IT IS DRAWN: a still picture (no panning or zooming) at the container's real pixel width,
// so tiles stay sharp and the text keeps its true size (never scaled below 14px). The arithmetic
// (which tiles, how many pixels a mile is) is in src/lib/map-tiles.ts. The tiles and circles live
// in one SVG so they line up exactly.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { BANDS } from "@/lib/geo";
import { TILE_SIZE, milesToPixels, tileUrl, tilesFor, zoomForRadius } from "@/lib/map-tiles";
import { BandLegend, RadarDrawing } from "./BarterRadar";

const STORAGE_KEY = "barter-map"; // "off" = the viewer chose plain rings
const CHANGE_EVENT = "barter-map-change"; // fired in this tab when the choice changes (the browser's own `storage` event only fires in OTHER tabs)

// If storage is blocked the choice is kept here instead, so the buttons still work until the page is left.
let memoryChoice: boolean | null = null;

function readChoice(): boolean {
  if (memoryChoice !== null) return memoryChoice;
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== "off";
  } catch {
    return true; // storage unavailable: the default is the map
  }
}
function subscribeChoice(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}
function choose(map: boolean) {
  memoryChoice = map;
  try {
    if (map) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, "off");
  } catch {
    /* storage unavailable: memoryChoice above carries the choice */
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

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
  // The saved choice, read from browser storage the React way (useSyncExternalStore): the server
  // and the first browser render both say "map", then the real value takes over.
  const useMap = useSyncExternalStore(subscribeChoice, readChoice, () => true);
  // The width of the container in pixels; 0 until measured (nothing is drawn, and so no tile is
  // requested, before then).
  const [width, setWidth] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  // Keep `width` equal to the container's width, including when the window is resized.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setWidth(Math.floor(el.getBoundingClientRect().width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const note = "Distances are rounded to a band on purpose, so nobody's exact location is ever shown. The dot is you.";
  const mapOn = useMap && center !== null;

  return (
    // Layout (owner, Dec 2026): the map text (counts, notes, button) sits to the LEFT of the map from
    // `md` up. The text comes first in the markup, and below `md` the column is reversed so the map
    // still shows on top with its text underneath on a phone.
    <figure className="m-0 mb-8 flex w-full flex-col-reverse gap-6 md:flex-row md:items-start md:gap-12">
      <figcaption className="text-left md:w-64 md:shrink-0">
        <BandLegend people={people} radius={radius} note={note} />
        {mapOn ? (
          <>
            <p className="mb-0 mt-2 text-xs text-muted">
              Map ©{" "}
              <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
                OpenStreetMap contributors
              </a>
              . Circles are drawn to scale around the rounded centre point. The map pictures come from OpenStreetMap&apos;s servers,
              which can see your IP address and roughly which area you are looking at. Hide the map to stop those requests.
            </p>
            <p className="mb-0 mt-3">
              <button type="button" className="btn btn-secondary" onClick={() => choose(false)}>
                Hide map
              </button>
            </p>
          </>
        ) : (
          center && (
            <p className="mb-0 mt-3">
              <button type="button" className="btn btn-secondary" onClick={() => choose(true)}>
                Show map
              </button>
            </p>
          )
        )}
      </figcaption>
      {/* Measured box: always rendered, so the width is known before the first tile is asked for. */}
      <div ref={box} className="min-w-0 flex-1">
        {mapOn && center && width > 0 && <MapPicture radius={radius} center={center} width={width} />}
        {!mapOn && <RadarDrawing people={people} radius={radius} />}
      </div>
    </figure>
  );
}

// The map itself: tiles plus circles, in an SVG exactly `width` pixels wide.
// It takes no people at all: the counts are in the list beneath, and the map draws only circles.
function MapPicture({ radius, center, width }: { radius: number; center: { lat: number; lng: number }; width: number }) {
  // Wide and not too tall: about 55% of the width, kept between 240 and 440 pixels.
  const height = Math.min(440, Math.max(240, Math.round(width * 0.55)));
  // The circle must fit the SHORTER side, so zoom is chosen from that.
  const zoom = zoomForRadius(radius, center.lat, Math.min(width, height));
  const tiles = tilesFor(center.lat, center.lng, zoom, width, height);
  // One circle per band edge up to the search radius (5, 10, 25, 50, 100 miles that are <= it).
  const edges = BANDS.map((b) => b.max).filter((m) => Number.isFinite(m) && m <= radius);
  if (!edges.includes(radius)) edges.push(radius);
  const rings = edges.map((miles) => ({ miles, r: milesToPixels(miles, center.lat, zoom) }));
  const cx = width / 2;
  const cy = height / 2;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`Map with circles for ${edges.join(", ")} miles around your rounded location`}
      className="block border-2 border-line bg-raised"
    >
      {tiles.map((t) => (
        <image key={`${t.z}/${t.x}/${t.y}`} href={tileUrl(t)} x={t.left} y={t.top} width={TILE_SIZE} height={TILE_SIZE} />
      ))}
      {rings.map(({ miles, r }, i) => {
        const last = i === rings.length - 1;
        return (
          <g key={miles}>
            {/* A light halo under each ring so the dark line stays visible on dark parts of the map. */}
            <circle cx={cx} cy={cy} r={r} fill="none" stroke="#ffffff" strokeOpacity={0.85} strokeWidth={6} />
            <circle
              cx={cx}
              cy={cy}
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
            x={cx}
            y={cy - r + 18}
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
      <circle cx={cx} cy={cy} r={7} fill="var(--color-accent)" stroke="var(--color-fg)" strokeWidth={2.5} />
    </svg>
  );
}
