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
  const originX = centre.x - width / 2; // world pixel at the picture's left edge
  const originY = centre.y - height / 2; // ... and its top edge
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

// OpenStreetMap's standard tile address. Fixed host and path: nothing from a person or the
// database goes into it except three small integers made by tilesFor().
export function tileUrl(tile: Pick<Tile, "x" | "y" | "z">): string {
  return `https://tile.openstreetmap.org/${tile.z}/${tile.x}/${tile.y}.png`;
}
