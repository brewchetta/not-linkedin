// The arithmetic behind the Barter / Trade map (src/app/_components/BarterMap.tsx): which map
// tiles to show, and how many pixels a mile is, so circles can be drawn at TRUE SCALE on top.
//
// WHY NOT A MAP LIBRARY: the map is a still picture, not something you pan or zoom, so a library
// (and its CSS, markers and event handling) would be far more than needed. "Slippy map" tiles are
// 256 pixel squares addressed by zoom level z and column x / row y, and the sums below turn a
// latitude / longitude into those numbers. Kept here, with no `@/` or `server-only` imports, they
// can be unit-tested (map-tiles.test.ts) against hand-worked values.
//
// PRIVACY: asking a tile server for a tile tells it the area being viewed (and the viewer's IP).
// That is why the map only loads after the person presses "Show map" (BarterMap.tsx), and why the
// centre is already the ROUNDED point (about 5 km grid), never an exact address.

export const TILE_SIZE = 256;
export const MIN_ZOOM = 3;
export const MAX_ZOOM = 15;
const METERS_PER_MILE = 1609.344;
// Metres covered by one pixel at the equator on zoom 0 (the Earth's circumference, 40,075,016.686 m, over 256 px).
const EQUATOR_METERS_PER_PIXEL_Z0 = 156543.03392;

// Where a latitude / longitude falls on the whole-world map at a zoom level, in pixels from its
// top-left corner (Web Mercator, the projection every slippy map uses). The world is
// 256 * 2^z pixels wide.
export function worldPixel(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const size = TILE_SIZE * 2 ** zoom;
  const sin = Math.sin((lat * Math.PI) / 180);
  return {
    x: ((lng + 180) / 360) * size,
    // The standard Mercator row: 0.5 - ln((1 + sin) / (1 - sin)) / (4 pi).
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size,
  };
}

// How many real metres one screen pixel covers at this latitude and zoom. Mercator stretches
// distances away from the equator, so it shrinks with cos(latitude).
export function metersPerPixel(lat: number, zoom: number): number {
  return (EQUATOR_METERS_PER_PIXEL_Z0 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
}

// A distance in miles as pixels on the picture (at the centre's latitude).
export function milesToPixels(miles: number, lat: number, zoom: number): number {
  return (miles * METERS_PER_MILE) / metersPerPixel(lat, zoom);
}

// The closest zoom (bigger number = closer) at which a circle of `radiusMiles` still fits inside a
// square picture `sizePx` wide, leaving `paddingPx` of room at each edge for its outline. Clamped
// to MIN_ZOOM..MAX_ZOOM so a tiny or huge radius never asks for absurd tiles.
export function zoomForRadius(radiusMiles: number, lat: number, sizePx: number, paddingPx = 12): number {
  for (let z = MAX_ZOOM; z > MIN_ZOOM; z--) {
    if (milesToPixels(radiusMiles, lat, z) <= sizePx / 2 - paddingPx) return z;
  }
  return MIN_ZOOM;
}

export type Tile = { x: number; y: number; z: number; left: number; top: number };

// The tiles that cover a `width` x `height` pixel picture (a square when `height` is left out)
// centred on the point, each with the pixel position of its top-left corner INSIDE the picture
// (can be negative: the edge tiles stick out and are clipped).
// Columns wrap around the date line (x modulo 2^z); rows past the poles are skipped.
export function tilesFor(lat: number, lng: number, zoom: number, width: number, height = width): Tile[] {
  const centre = worldPixel(lat, lng, zoom);
  return tilesAround(centre.x, centre.y, zoom, width, height);
}

// The same, for a view whose centre is given as a WORLD PIXEL (what an interactive map keeps while
// it is being dragged), not as a latitude / longitude.
export function tilesAround(centreX: number, centreY: number, zoom: number, width: number, height = width): Tile[] {
  const originX = centreX - width / 2; // world pixel at the picture's left edge
  const originY = centreY - height / 2; // ... and its top edge
  const count = 2 ** zoom;
  const tiles: Tile[] = [];
  for (let ty = Math.floor(originY / TILE_SIZE); ty <= Math.floor((originY + height - 1) / TILE_SIZE); ty++) {
    if (ty < 0 || ty >= count) continue;
    for (let tx = Math.floor(originX / TILE_SIZE); tx <= Math.floor((originX + width - 1) / TILE_SIZE); tx++) {
      tiles.push({
        x: ((tx % count) + count) % count,
        y: ty,
        z: zoom,
        left: tx * TILE_SIZE - originX,
        top: ty * TILE_SIZE - originY,
      });
    }
  }
  return tiles;
}

// ---------- An interactive view: a zoom level and the world pixel in the middle of the picture ----------
// Moving the map changes only these three numbers; the tiles and the circles are drawn from them.
export type View = { zoom: number; cx: number; cy: number };

// Whole zoom levels only (tiles exist for whole levels), kept inside MIN_ZOOM..MAX_ZOOM.
export function clampZoom(zoom: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(zoom)));
}

// A view centred on a latitude / longitude.
export function viewAt(lat: number, lng: number, zoom: number): View {
  const p = worldPixel(lat, lng, zoom);
  return { zoom, cx: p.x, cy: p.y };
}

// Drag the picture by (dx, dy) screen pixels: the picture moves WITH the pointer, so the centre of
// the view moves the other way. The vertical centre is kept inside the world (no scrolling past
// the poles); the horizontal one is not limited, because the map repeats around the globe.
export function panView(view: View, dx: number, dy: number): View {
  const worldSize = TILE_SIZE * 2 ** view.zoom;
  return { ...view, cx: view.cx - dx, cy: Math.max(0, Math.min(worldSize, view.cy - dy)) };
}

// Change the zoom level while keeping the spot under (anchorX, anchorY) (screen pixels inside a
// width x height picture) exactly where it is, like zooming at the mouse pointer. Going one level
// closer doubles every world pixel, so the world point under the anchor is doubled, and the new
// centre is whatever puts that point back under the anchor.
export function zoomView(view: View, newZoom: number, anchorX: number, anchorY: number, width: number, height: number): View {
  const zoom = clampZoom(newZoom);
  if (zoom === view.zoom) return view;
  const scale = 2 ** (zoom - view.zoom);
  const pointX = view.cx - width / 2 + anchorX; // the world point under the anchor
  const pointY = view.cy - height / 2 + anchorY;
  const worldSize = TILE_SIZE * 2 ** zoom;
  return {
    zoom,
    cx: pointX * scale - (anchorX - width / 2),
    cy: Math.max(0, Math.min(worldSize, pointY * scale - (anchorY - height / 2))),
  };
}

// ---------- Gestures and keys, as plain decisions (so they can be tested) ----------
// A two-finger pinch zooms one level: spreading the fingers to 1.4 times the starting distance or
// more zooms in, pinching to 0.7 or less zooms out, anything between does nothing. Returns +1, -1 or 0.
export const PINCH_IN_RATIO = 1.4;
export const PINCH_OUT_RATIO = 0.7;
export function pinchStep(startDistance: number, endDistance: number): 1 | -1 | 0 {
  if (!(startDistance > 0) || !(endDistance >= 0)) return 0;
  const ratio = endDistance / startDistance;
  if (ratio >= PINCH_IN_RATIO) return 1;
  if (ratio <= PINCH_OUT_RATIO) return -1;
  return 0;
}

// What a key does while the map has focus: arrows pan by KEY_PAN_PX, + and - zoom, Home or 0 puts
// the map back. `dx` / `dy` are the amounts to hand to panView (the picture moves, so the ARROW
// direction is the opposite sign: pressing right shows what is to the right).
export const KEY_PAN_PX = 100;
export type MapKeyAction = { kind: "pan"; dx: number; dy: number } | { kind: "zoom"; step: 1 | -1 } | { kind: "reset" };
export function mapKeyAction(key: string): MapKeyAction | null {
  switch (key) {
    case "ArrowLeft":
      return { kind: "pan", dx: KEY_PAN_PX, dy: 0 };
    case "ArrowRight":
      return { kind: "pan", dx: -KEY_PAN_PX, dy: 0 };
    case "ArrowUp":
      return { kind: "pan", dx: 0, dy: KEY_PAN_PX };
    case "ArrowDown":
      return { kind: "pan", dx: 0, dy: -KEY_PAN_PX };
    case "+":
    case "=":
      return { kind: "zoom", step: 1 };
    case "-":
    case "_":
      return { kind: "zoom", step: -1 };
    case "Home":
    case "0":
      return { kind: "reset" };
    default:
      return null;
  }
}

// Where a latitude / longitude lands on the picture for this view, in pixels from its top-left
// corner. Used to keep the circles around the person's point while the map is moved.
export function pointOnView(view: View, lat: number, lng: number, width: number, height: number): { x: number; y: number } {
  const p = worldPixel(lat, lng, view.zoom);
  return { x: p.x - (view.cx - width / 2), y: p.y - (view.cy - height / 2) };
}

// OpenStreetMap's standard tile address. Fixed host and path: nothing from a person or the
// database goes into it except three small integers made by tilesFor().
export function tileUrl(tile: Pick<Tile, "x" | "y" | "z">): string {
  return `https://tile.openstreetmap.org/${tile.z}/${tile.x}/${tile.y}.png`;
}
