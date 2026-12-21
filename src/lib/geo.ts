// Distance maths for Barter / Trade (migration 0051).
//
// Why a pure file with no `@/` or `server-only` imports? So `npm test` can import it, and so the
// numbers the PAGE shows (radius choices, band names) can be pinned next to the numbers the
// DATABASE uses (see geo.test.ts, which reads 0051 and checks they agree).
//
// PRIVACY: members are never shown a coordinate or an exact distance. The database stores a
// location rounded to a 0.05 degree grid and answers searches with a distance BAND only, so
// repeated searches cannot be combined to pin down where someone lives.

// The grid the database rounds every stored location to (about 5 km squares).
export const GRID_DEGREES = 0.05;

// Mean Earth radius in miles, the same constant barter_miles() uses in SQL.
export const EARTH_RADIUS_MILES = 3958.8;

// Radius choices in miles. The database snaps any other number to the next lower one of these.
export const RADIUS_OPTIONS = [5, 10, 25, 50, 100] as const;
export const DEFAULT_RADIUS = 25;

// The distance bands search results fall into. `max` is the exclusive upper edge in miles
// (barter_search uses `< 5`, `< 10`, ...); the last band has no upper edge.
export const BANDS = [
  { band: 1, max: 5, label: "Under 5 mi" },
  { band: 2, max: 10, label: "5 to 10 mi" },
  { band: 3, max: 25, label: "10 to 25 mi" },
  { band: 4, max: 50, label: "25 to 50 mi" },
  { band: 5, max: Infinity, label: "50 mi and over" },
] as const;

export type Band = (typeof BANDS)[number]["band"];

const toRadians = (deg: number) => (deg * Math.PI) / 180;

// Great-circle ("as the crow flies") distance in miles between two points, by the haversine
// formula. `Math.min(1, ...)` guards against a value a hair over 1 from rounding, which would
// make asin() return NaN for opposite points on the globe.
export function haversineMiles(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const a =
    Math.sin(toRadians(lat2 - lat1) / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(toRadians(lng2 - lng1) / 2) ** 2;
  return EARTH_RADIUS_MILES * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

// Rounds one coordinate to the grid, as set_my_barter() does. toFixed(2) removes the tiny
// floating-point tails (0.05 * 814 is 40.699999999999996) so the result prints as 40.70.
export function roundToGrid(value: number): number {
  return Number((Math.round(value / GRID_DEGREES) * GRID_DEGREES).toFixed(2));
}

// Which band a distance in miles belongs to.
export function bandForMiles(miles: number): Band {
  // A distance that is not a number (NaN) is below no edge, so it lands in the farthest band
  // instead of throwing.
  return (BANDS.find((b) => miles < b.max) ?? BANDS[BANDS.length - 1]).band;
}

// The label for a band number coming back from the database; anything unknown is treated as the
// farthest band rather than throwing, because the value arrives over the network.
export function bandLabel(band: number): string {
  return BANDS.find((b) => b.band === band)?.label ?? BANDS[BANDS.length - 1].label;
}

// Reads a radius from a URL or form value. Only the five allowed choices are accepted; anything
// else (missing, text, negative, 7) falls back to the default instead of reaching the database.
export function parseRadius(value: unknown): number {
  const n = Number(Array.isArray(value) ? value[0] : value);
  return (RADIUS_OPTIONS as readonly number[]).includes(n) ? n : DEFAULT_RADIUS;
}

// How many people fall in each band, for the radar picture. Always returns all five bands (in
// order) so the picture keeps its shape when a band is empty.
export function countByBand(people: { band: number }[]): { band: Band; label: string; count: number }[] {
  return BANDS.map((b) => ({
    band: b.band,
    label: b.label,
    count: people.filter((p) => p.band === b.band).length,
  }));
}

// Which bands a given search radius can actually contain: a 10 mile search never shows the
// 25 to 50 band, so the radar greys those rings out.
export function bandsWithinRadius(radius: number): Band[] {
  return BANDS.filter((b, i) => i === 0 || BANDS[i - 1].max < radius).map((b) => b.band);
}
