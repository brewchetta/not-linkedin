"use client";
// The distance picture on the Barter / Trade dashboard: a real map, as wide as the space allows,
// with a circle for each distance band edge drawn at TRUE SCALE around the viewer's own rounded
// point. The map can be MOVED and ZOOMED (it was a still picture at first); the circles stay put
// on the person's point and keep their real size as the zoom changes.
//
// DEFAULT AND OPT-OUT (owner, Dec 2026): the map shows by default. Map tiles come from
// OpenStreetMap's servers, and asking for a tile tells that server the area being viewed and the
// viewer's IP address. So the dashboard says so next to the map and offers "Hide map",
// which switches to the same numbers drawn as rings with NO outside request (BarterRadar.tsx).
// Moving the map asks for the tiles of the new area, so it is the same disclosure. That choice is
// remembered in this browser only (localStorage, a per-viewer convenience: if storage is blocked
// the map simply shows again). It is not saved on the server.
//
// WHAT THE MAP SHOWS: the viewer's ROUNDED point (a 5 km grid, see migration 0051) and one circle
// per band edge up to the search radius, with the counts in the list beside it. It does NOT show
// people: the database only says which band someone is in, so no individual position exists to
// draw, and nobody can be pinpointed. Moving the map reveals nothing more than the tiles.
//
// HOW IT WORKS: the view is just a zoom level and a centre (see `View` in src/lib/map-tiles.ts).
// Dragging, pinching, double-clicking, Ctrl + scroll, the keys and the buttons all turn into a new
// View through the pure functions there (panView, zoomView), which are unit-tested. The picture is
// drawn at the container's real pixel width so tiles stay sharp and text keeps its true size.
//
// WHY NOT A MAP LIBRARY: a distance picture needs drag, whole-level zoom and a few keys, which
// are small and testable here. A library (Leaflet) would add dependencies, its own CSS and a lot
// of code we don't use; the price is no fractional zoom, no momentum and no rotation.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { BANDS } from "@/lib/geo";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  TILE_SIZE,
  mapKeyAction,
  milesToPixels,
  panView,
  pinchStep,
  pointOnView,
  tileUrl,
  tilesAround,
  viewAt,
  zoomForRadius,
  zoomView,
  type View,
} from "@/lib/map-tiles";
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

type Props = {
  people: { band: number }[];
  radius: number;
  // The viewer's rounded point, or null when it could not be loaded (then only the rings show).
  center: { lat: number; lng: number } | null;
};

// `key={radius}`: a new search radius starts a fresh view (zoomed to fit the new circles) instead
// of keeping wherever the person had dragged the old one.
export default function BarterMap(props: Props) {
  return <Figure key={props.radius} {...props} />;
}

function Figure({ people, radius, center }: Props) {
  // The saved choice, read from browser storage the React way (useSyncExternalStore): the server
  // and the first browser render both say "map", then the real value takes over.
  const useMap = useSyncExternalStore(subscribeChoice, readChoice, () => true);
  // The width of the container in pixels; 0 until measured (nothing is drawn, and so no tile is
  // requested, before then).
  const [width, setWidth] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  // Where the person has moved the map to. null = the starting view (centred on them, zoomed to
  // fit the search radius).
  const [moved, setMoved] = useState<View | null>(null);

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

  // Wide and not too tall: about 55% of the width, kept between 240 and 440 pixels.
  const height = Math.min(440, Math.max(240, Math.round(width * 0.55)));
  // The starting view: the circle must fit the SHORTER side, so zoom is chosen from that.
  const start: View | null =
    mapOn && center && width > 0 ? viewAt(center.lat, center.lng, zoomForRadius(radius, center.lat, Math.min(width, height))) : null;
  const view = moved ?? start;

  const zoomBy = (step: 1 | -1, ax = width / 2, ay = height / 2) => {
    if (view) setMoved(zoomView(view, view.zoom + step, ax, ay, width, height));
  };

  return (
    // Layout (owner, Dec 2026): the map text (counts, notes, buttons) sits to the LEFT of the map from
    // `md` up. The text comes first in the markup, and below `md` the column is reversed so the map
    // still shows on top with its text underneath on a phone.
    <figure className="m-0 mb-8 flex w-full flex-col-reverse gap-6 md:flex-row md:items-start md:gap-12">
      <figcaption className="text-left md:w-64 md:shrink-0">
        <BandLegend people={people} radius={radius} note={note} />
        {mapOn ? (
          <>
            <p className="mb-0 mt-2 text-xs text-muted">
              Drag the map to move it. Zoom with the + and − buttons on the map, a double-click, Ctrl + scroll, or a two-finger
              pinch; the target button puts the map back. With the map selected, the arrow keys move it, + and - zoom, and Home
              re-centres.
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
        {mapOn && center && view && width > 0 && (
          <MapPicture
            radius={radius}
            center={center}
            view={view}
            width={width}
            height={height}
            onMove={setMoved}
            onZoom={zoomBy}
            onReset={() => setMoved(null)}
          />
        )}
        {!mapOn && <RadarDrawing people={people} radius={radius} />}
        {/* Credit and privacy note sit directly UNDER the map (owner, Dec 2026). The OpenStreetMap credit is
            required wherever its tiles are shown, so it stays with the picture. */}
        {mapOn && (
          <p className="mb-0 mt-2 text-xs text-muted">
            Map ©{" "}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
              OpenStreetMap contributors
            </a>
            . Circles are drawn to scale around the rounded centre point. The map pictures come from OpenStreetMap&apos;s servers,
            which can see your IP address and roughly which area you are looking at, including after you move the map. Hide the
            map to stop those requests.
          </p>
        )}
      </div>
    </figure>
  );
}

// One square control button on the map. Plain styling from the shared tokens (it is NOT a `.btn`:
// those are big, tilted worker-side buttons, far too large to sit on a map). A dimmed look plus
// `disabled` shows when it can't be used, so it isn't colour alone.
function MapButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-11 w-11 cursor-pointer items-center justify-center border-2 border-line bg-raised text-fg shadow-sm hover:bg-page disabled:cursor-not-allowed disabled:opacity-50"
    >
      {children}
    </button>
  );
}

// The map itself: tiles plus circles, in an SVG exactly `width` pixels wide, and every way of
// moving it. It holds no view of its own: it reports a new View upward through `onMove`.
function MapPicture({
  radius,
  center,
  view,
  width,
  height,
  onMove,
  onZoom,
  onReset,
}: {
  radius: number;
  center: { lat: number; lng: number };
  view: View;
  width: number;
  height: number;
  onMove: (view: View) => void;
  onZoom: (step: 1 | -1, anchorX?: number, anchorY?: number) => void;
  onReset: () => void;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  // Every finger / mouse button currently down on the map, by pointer id: one means "drag", two
  // means "pinch".
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ start: number; last: number } | null>(null);
  const lastWheel = useRef(0);

  // Ctrl (or Cmd) + scroll zooms. This needs a NATIVE listener (React's onWheel is passive, and a
  // passive listener can't stop the page from scrolling). Plain scrolling is left alone, so the
  // page never gets "stuck" on the map; a trackpad pinch arrives as Ctrl + scroll too.
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const now = Date.now();
      if (now - lastWheel.current < 200) return; // one level per flick, not one per event
      lastWheel.current = now;
      const rect = el.getBoundingClientRect();
      onZoom(e.deltaY < 0 ? 1 : -1, e.clientX - rect.left, e.clientY - rect.top);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [onZoom]);

  const distance = () => {
    const [a, b] = [...pointers.current.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };

  function onPointerDown(e: React.PointerEvent<SVGSVGElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) pinch.current = { start: distance(), last: distance() };
  }
  function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    const before = pointers.current.get(e.pointerId);
    if (!before) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) {
      // One pointer: the picture follows it.
      onMove(panView(view, e.clientX - before.x, e.clientY - before.y));
    } else if (pinch.current && pointers.current.size === 2) {
      pinch.current.last = distance();
    }
  }
  function onPointerEnd(e: React.PointerEvent<SVGSVGElement>) {
    if (pinch.current && pointers.current.size === 2) {
      // A pinch is decided when the first finger lifts, around the point between the two.
      const [a, b] = [...pointers.current.values()];
      const rect = e.currentTarget.getBoundingClientRect();
      const step = pinchStep(pinch.current.start, pinch.current.last);
      if (step !== 0) onZoom(step, (a.x + b.x) / 2 - rect.left, (a.y + b.y) / 2 - rect.top);
      pinch.current = null;
    }
    pointers.current.delete(e.pointerId);
  }
  function onDoubleClick(e: React.MouseEvent<SVGSVGElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    onZoom(1, e.clientX - rect.left, e.clientY - rect.top);
  }
  function onKeyDown(e: React.KeyboardEvent) {
    const action = mapKeyAction(e.key);
    if (!action) return;
    e.preventDefault();
    if (action.kind === "pan") onMove(panView(view, action.dx, action.dy));
    else if (action.kind === "zoom") onZoom(action.step);
    else onReset();
  }

  const tiles = tilesAround(view.cx, view.cy, view.zoom, width, height);
  // The person's point on the picture NOW (it moves as the map is dragged).
  const at = pointOnView(view, center.lat, center.lng, width, height);
  // One circle per band edge up to the search radius (5, 10, 25, 50, 100 miles that are <= it).
  const edges = BANDS.map((b) => b.max).filter((m) => Number.isFinite(m) && m <= radius);
  if (!edges.includes(radius)) edges.push(radius);
  const rings = edges.map((miles) => ({ miles, r: milesToPixels(miles, center.lat, view.zoom) }));

  return (
    // `relative`: the controls below are positioned against this box, on top of the map.
    <div
      className="relative"
      role="group"
      tabIndex={0}
      onKeyDown={onKeyDown}
      aria-label={`Map with circles for ${edges.join(", ")} miles around your rounded location. Arrow keys move the map, plus and minus zoom, Home re-centres.`}
    >
      <svg
        ref={svgRef}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        aria-hidden="true"
        // `touch-none`: a finger drag moves the map instead of scrolling the page; the page can still be
        // scrolled from anywhere beside the map.
        className="block cursor-grab touch-none select-none border-2 border-line bg-raised active:cursor-grabbing"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onDoubleClick={onDoubleClick}
      >
        {tiles.map((t) => (
          <image key={`${t.z}/${t.x}/${t.y}`} href={tileUrl(t)} x={t.left} y={t.top} width={TILE_SIZE} height={TILE_SIZE} />
        ))}
        {rings.map(({ miles, r }, i) => {
          const last = i === rings.length - 1;
          return (
            <g key={miles}>
              {/* A light halo under each ring so the dark line stays visible on dark parts of the map. */}
              <circle cx={at.x} cy={at.y} r={r} fill="none" stroke="#ffffff" strokeOpacity={0.85} strokeWidth={6} />
              <circle
                cx={at.x}
                cy={at.y}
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
              x={at.x}
              y={at.y - r + 18}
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
        <circle cx={at.x} cy={at.y} r={7} fill="var(--color-accent)" stroke="var(--color-fg)" strokeWidth={2.5} />
      </svg>
      {/* The controls sit ON the map, top right. They are siblings of the <svg> (not inside it), so
          pressing one never starts a drag. Each is a 44px square, the comfortable touch size, with
          its job in `aria-label` because the face is only a symbol. */}
      <div className="absolute right-2 top-2 flex flex-col gap-2" role="group" aria-label="Map controls">
        <MapButton label="Zoom in" disabled={view.zoom >= MAX_ZOOM} onClick={() => onZoom(1)}>
          <span aria-hidden="true" className="text-2xl font-bold leading-none">+</span>
        </MapButton>
        <MapButton label="Zoom out" disabled={view.zoom <= MIN_ZOOM} onClick={() => onZoom(-1)}>
          {/* A true minus sign (U+2212): the same width as the plus. */}
          <span aria-hidden="true" className="text-2xl font-bold leading-none">−</span>
        </MapButton>
        {/* Always enabled: a dimmed icon was nearly invisible, and pressing it at the start view simply changes nothing. */}
        <MapButton label="Re-centre the map on your location" disabled={false} onClick={onReset}>
          {/* A target: a ring with four ticks, the usual "back to my location" symbol. */}
          {/* `shrink-0` and an explicit size: inside the flex button the icon was squeezed to 2px wide. */}
          <svg viewBox="0 0 24 24" width="22" height="22" className="block h-[22px] w-[22px] shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="6" />
            <circle cx="12" cy="12" r="1.5" fill="currentColor" />
            <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
          </svg>
        </MapButton>
      </div>
    </div>
  );
}
