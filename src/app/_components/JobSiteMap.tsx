"use client";
// Where an ON-SITE same-day job is (migration 0058): a real map centred on the job site's ZIP, with
// the job's radius drawn as a circle at TRUE SCALE. It can be dragged and zoomed, like the Barter /
// Trade map. Remote jobs have no place, so no map.
//
// WHAT THE POINT IS: the centre of the job's ZIP code, looked up on the SERVER from the table bundled
// with the app (src/lib/zip-lookup.ts) and passed in as two numbers. It is no more precise than the
// ZIP, which every viewer of the job already sees; it is NOT the job's street address, and the page
// says so. Nobody's own location is drawn: workers are never placed on a map.
//
// PRIVACY OF THE VIEWER: map pictures ("tiles") come from OpenStreetMap's servers, which then see
// the viewer's IP address and the area being looked at. So the note under the map says so, and
// "Hide map" swaps it for plain words with NO outside request. That choice is remembered in this
// browser only (localStorage, a per-viewer convenience; if storage is blocked the map just shows
// again). It is separate from the Barter map's choice.
//
// WHY A SEPARATE COMPONENT FROM BarterMap.tsx: that one draws distance bands around the VIEWER's own
// point, with its legend and radar fallback. This draws one marker and one circle for a JOB. Both use
// the same tested arithmetic in src/lib/map-tiles.ts (tiles, drag, zoom, keys), so only the drawing
// and the wiring are repeated here.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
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

const STORAGE_KEY = "same-day-map"; // "off" = the viewer chose to hide job maps
const CHANGE_EVENT = "same-day-map-change"; // tells every map on this page (an inbox can have several) to follow the choice

// If storage is blocked the choice lives here until the page is left.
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
  lat: number; // the centre of the job's ZIP (from the server's ZIP table)
  lng: number;
  zip: string; // shown in the words, so the map is never the only way to learn where the job is
  // How far away a worker may be, drawn as a circle. Given on the company's job page; left out in a
  // worker's inbox, where the radius isn't sent (it says nothing a worker needs) and only the site shows.
  radiusMi?: number;
};

// With no circle to fit, the map starts zoomed to about this many miles around the site: a town and
// its surroundings, enough to recognise where it is.
const AREA_MILES = 5;

export default function JobSiteMap({ lat, lng, zip, radiusMi }: Props) {
  // The saved choice, read the React way: the server and the first browser render both say "map".
  const showMap = useSyncExternalStore(subscribeChoice, readChoice, () => true);
  // The container's width in pixels; 0 until measured, and nothing (so no tile) is drawn before then.
  const [width, setWidth] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  // Where the viewer moved the map; null = the starting view (centred on the site, circle fitted).
  const [moved, setMoved] = useState<View | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setWidth(Math.floor(el.getBoundingClientRect().width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Wide and not too tall: about half the width, between 220 and 360 pixels.
  const height = Math.min(360, Math.max(220, Math.round(width * 0.5)));
  const start = width > 0 ? viewAt(lat, lng, zoomForRadius(radiusMi ?? AREA_MILES, lat, Math.min(width, height))) : null;
  const view = moved ?? start;
  const zoomBy = (step: 1 | -1, ax = width / 2, ay = height / 2) => {
    if (view) setMoved(zoomView(view, view.zoom + step, ax, ay, width, height));
  };

  return (
    // Extra room above and below (owner, Dec 2026), so the map and its caption stand apart from the text around them.
    <figure className="m-0 grid grid-cols-1 gap-2 py-4">
      {/* Always rendered, so the width is known before the first tile is asked for. */}
      <div ref={box} className="min-w-0">
        {showMap && view && width > 0 && (
          <Picture
            lat={lat}
            lng={lng}
            zip={zip}
            radiusMi={radiusMi}
            view={view}
            width={width}
            height={height}
            onMove={setMoved}
            onZoom={zoomBy}
            onReset={() => setMoved(null)}
          />
        )}
      </div>
      <figcaption className="text-sm text-fg-soft">
        {showMap ? (
          <>
            The dot is the middle of ZIP {zip}, not the job&apos;s address
            {radiusMi ? `; the circle is ${radiusMi} miles around it` : ""}. Drag to move
            the map; zoom with the buttons, a double-click, Ctrl + scroll or a pinch. Map ©{" "}
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
              OpenStreetMap contributors
            </a>
            . The map pictures come from OpenStreetMap&apos;s servers, which can see your IP address and the area you look at.{" "}
            <button type="button" className="underline" onClick={() => choose(false)}>
              Hide maps
            </button>
          </>
        ) : (
          <>
            Map hidden: the job is in ZIP {zip}
            {radiusMi ? `, and takes workers within ${radiusMi} miles` : ""}.{" "}
            <button type="button" className="underline" onClick={() => choose(true)}>
              Show maps
            </button>{" "}
            (loads pictures from OpenStreetMap).
          </>
        )}
      </figcaption>
    </figure>
  );
}

// One square control on the map. Plain shared tokens, not a `.btn` (those are far too big for a map);
// `disabled` plus a dimmed look, so it isn't colour alone.
function MapButton({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: React.ReactNode }) {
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

// The map itself: tiles, the circle and the dot, plus every way of moving it. It keeps no view of its
// own; a new View goes up through `onMove` (the same pattern as BarterMap.tsx).
function Picture({
  lat,
  lng,
  zip,
  radiusMi,
  view,
  width,
  height,
  onMove,
  onZoom,
  onReset,
}: Props & {
  view: View;
  width: number;
  height: number;
  onMove: (view: View) => void;
  onZoom: (step: 1 | -1, anchorX?: number, anchorY?: number) => void;
  onReset: () => void;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  // Pointers down on the map: one = drag, two = pinch.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ start: number; last: number } | null>(null);
  const lastWheel = useRef(0);

  // Ctrl (or Cmd) + scroll zooms; plain scrolling still scrolls the page. Needs a native, non-passive
  // listener so it can stop the page from scrolling (React's onWheel is passive).
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const now = Date.now();
      if (now - lastWheel.current < 200) return; // one level per flick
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
    if (pointers.current.size === 1) onMove(panView(view, e.clientX - before.x, e.clientY - before.y));
    else if (pinch.current && pointers.current.size === 2) pinch.current.last = distance();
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
  const at = pointOnView(view, lat, lng, width, height);
  const r = radiusMi ? milesToPixels(radiusMi, lat, view.zoom) : 0;

  return (
    <div
      className="relative"
      role="group"
      tabIndex={0}
      onKeyDown={onKeyDown}
      aria-label={`Map of the job site area around ZIP ${zip}${radiusMi ? `, with a ${radiusMi} mile circle` : ""}. Arrow keys move the map, plus and minus zoom, Home re-centres.`}
    >
      <svg
        ref={svgRef}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        aria-hidden="true"
        // `touch-none`: a finger drag moves the map, not the page.
        className="block cursor-grab touch-none select-none border-2 border-line bg-raised active:cursor-grabbing"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onDoubleClick={onDoubleClick}
      >
        {/* Only three whole numbers from tileUrl ever reach the tile host: never a ZIP, a name or an id. */}
        {tiles.map((t) => (
          <image key={`${t.z}/${t.x}/${t.y}`} href={tileUrl(t)} x={t.left} y={t.top} width={TILE_SIZE} height={TILE_SIZE} />
        ))}
        {/* The radius (company view only): a white halo under a dark line, so it shows on light and dark parts of the map. */}
        {radiusMi ? (
          <>
            <circle cx={at.x} cy={at.y} r={r} fill="none" stroke="#ffffff" strokeOpacity={0.85} strokeWidth={6} />
            <circle cx={at.x} cy={at.y} r={r} fill="var(--color-fg)" fillOpacity={0.08} stroke="var(--color-fg)" strokeWidth={2.5} strokeDasharray="10 4" />
            <text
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
              {radiusMi} mi
            </text>
          </>
        ) : null}
        <circle cx={at.x} cy={at.y} r={8} fill="var(--color-accent)" stroke="var(--color-fg)" strokeWidth={2.5} />
      </svg>
      {/* Controls on the map, top right: siblings of the <svg>, so pressing one never starts a drag. */}
      <div className="absolute right-2 top-2 flex flex-col gap-2" role="group" aria-label="Map controls">
        <MapButton label="Zoom in" disabled={view.zoom >= MAX_ZOOM} onClick={() => onZoom(1)}>
          <span aria-hidden="true" className="text-2xl font-bold leading-none">+</span>
        </MapButton>
        <MapButton label="Zoom out" disabled={view.zoom <= MIN_ZOOM} onClick={() => onZoom(-1)}>
          <span aria-hidden="true" className="text-2xl font-bold leading-none">−</span>
        </MapButton>
        <MapButton label="Re-centre the map on the job site" disabled={false} onClick={onReset}>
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
