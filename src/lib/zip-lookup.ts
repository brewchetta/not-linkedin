// ZIP code to map point, for Barter / Trade. No outside service is called: the table lives in
// zip-data.ts (US Census ZCTA centroids, built by scripts/build-zip-data.ts).
//
// Why not a geocoder? It would send every member's home area to a third party, need an API key
// and a budget, and could be down. A ZIP centroid is exactly as precise as we want to be anyway:
// the database rounds it to a 5 km grid before saving.
//
// Limit worth showing on the page: US ZIP codes only.
import { ZIP_DATA } from "./zip-data.ts";

export type ZipPoint = { lat: number; lng: number };

// Built the first time it is needed (about 34,000 lines) and then reused for the life of the
// server process.
let table: Map<string, ZipPoint> | null = null;

function load(): Map<string, ZipPoint> {
  if (table) return table;
  const map = new Map<string, ZipPoint>();
  for (const line of ZIP_DATA.split("\n")) {
    const [zip, lat, lng] = line.split(",");
    if (zip && lat && lng) map.set(zip, { lat: Number(lat), lng: Number(lng) });
  }
  table = map;
  return map;
}

// Accepts "25301" or "25301-1234" (ZIP+4) with spaces around it; returns the 5 digits or null.
// Anything else (letters, 4 digits, a postcode from another country) is refused.
export function parseZip(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const m = /^(\d{5})(?:-\d{4})?$/.exec(input.trim());
  return m ? m[1] : null;
}

// The centroid for a ZIP, or null when the ZIP is not in the table (a made-up number).
export function lookupZip(input: unknown): ZipPoint | null {
  const zip = parseZip(input);
  if (!zip) return null;
  return load().get(zip) ?? null;
}
