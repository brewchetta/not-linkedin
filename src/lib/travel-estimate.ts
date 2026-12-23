// Travel time estimates for same-day jobs, from Mapbox's Directions API (an OUTSIDE service).
//
// A worker who has opted in (same_day_workers.travel_opt_in, migration 0058) presses "Estimate travel
// time" on ONE on-site bid. The Server Action (src/app/same-day-actions.ts) then:
//   1. asks the database for their own ROUNDED point and the job's ZIP (same_day_travel_points),
//   2. takes a per-account and a whole-app budget (fail closed),
//   3. calls estimateTravel() below, and shows the answer ONCE. Nothing is stored: Mapbox's terms
//      don't say Directions results may be kept, so we don't keep them.
//
// Why a separate file with no `@/` or `server-only` imports? So `npm test` can check the request we
// build and every kind of answer Mapbox can give, with a stubbed `fetch` (never a real request). The
// access token is passed IN by the server; it never appears in this file or in the browser.
//
// PRIVACY: what Mapbox receives is two points with TWO decimals (about 1 km of precision at most,
// and the worker's point is already on the 0.05 degree grid, about 5 km) plus, for driving, the
// shift's start time. No name, no id, no ZIP, no job text. buildDirectionsUrl enforces the two
// decimals itself, so a more precise point can never leak through a caller's mistake.
//
// "The model proposes, code decides" applies to outside APIs too: readDirections accepts only a
// well-formed answer with a sane duration, and treats anything else as a failure.

export const MAPBOX_DIRECTIONS_BASE = "https://api.mapbox.com/directions/v5/";
export const TRAVEL_TIMEOUT_MS = 8000; // a slow answer is worse than none: the person is waiting
// A same-day trip longer than this is not a real answer (a bad route or a bad response).
export const MAX_TRIP_SECONDS = 12 * 60 * 60;

// How the worker would travel. Each maps to a Mapbox profile (from the Directions API docs):
// driving uses live and predicted traffic; walking and cycling don't depend on the time.
export const TRAVEL_MODES = {
  driving: { profile: "mapbox/driving-traffic", label: "by car" },
  walking: { profile: "mapbox/walking", label: "on foot" },
  cycling: { profile: "mapbox/cycling", label: "by bike" },
} as const;
export type TravelMode = keyof typeof TRAVEL_MODES;

// A mode from a form field, or null. `Object.hasOwn`, so "constructor" or "__proto__" can't pass.
export function parseTravelMode(raw: unknown): TravelMode | null {
  return typeof raw === "string" && Object.hasOwn(TRAVEL_MODES, raw) ? (raw as TravelMode) : null;
}

// ---------- Fixed messages (shown on the page; never Mapbox's own text) ----------
export const TRAVEL_ERRORS = {
  not_ready: "Travel estimates need travel estimates switched on and a saved ZIP, and only work for on-site jobs.",
  unavailable: "Travel estimates aren't available right now.",
  rate_limited: "You've asked for a lot of estimates. Please wait a little and try again.",
  busy: "Travel estimates are busy right now. Please try again later.",
  no_route: "Mapbox couldn't find a route between your area and the job site.",
  failed: "Sorry, the travel estimate didn't work. Please try again.",
} as const;
export type TravelErrorCode = keyof typeof TRAVEL_ERRORS;

export function travelError(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(TRAVEL_ERRORS, code) ? TRAVEL_ERRORS[code as TravelErrorCode] : null;
}

// The words Mapbox's terms ask us to show users of the Directions API: estimates can be wrong, and the
// road (signs, closures, conditions) always wins.
export const MAPBOX_DISCLAIMER =
  "Estimates come from Mapbox and can be wrong. Always follow road signs, closures and conditions on the road, not the estimate.";
export const MAPBOX_TERMS_URL = "https://www.mapbox.com/legal/tos";

// ---------- The request ----------
type Point = { lat: number; lng: number };
export type TripInput = {
  from: Point; // the worker's rounded point
  to: Point; // the centre of the job's ZIP
  mode: TravelMode;
  departAt: string | null; // the shift's start (ISO), used for driving only
};

// One coordinate as Mapbox wants it: "lng,lat", each to two decimals (see PRIVACY above).
function coord(p: Point): string {
  return `${p.lng.toFixed(2)},${p.lat.toFixed(2)}`;
}

// Is this point a real place on the globe? (Checked before anything is sent.)
export function isPoint(p: unknown): p is Point {
  if (typeof p !== "object" || p === null) return false;
  const { lat, lng } = p as Record<string, unknown>;
  return typeof lat === "number" && typeof lng === "number" && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

// The full request URL. `depart_at` (traffic at the shift's start) is only sent for driving, and only
// when the start is at least a minute away: Mapbox documents it for its driving profiles only, and a
// time in the past isn't a departure. Its format is "YYYY-MM-DDThh:mm:ssZ" (UTC, no milliseconds).
// The smallest useful answer is asked for: no route shape, no turn-by-turn steps, no alternatives.
export function buildDirectionsUrl(trip: TripInput, token: string, nowMs: number): string {
  const { profile } = TRAVEL_MODES[trip.mode];
  const q = new URLSearchParams({ alternatives: "false", overview: "false", steps: "false" });
  const start = trip.departAt ? Date.parse(trip.departAt) : NaN;
  if (trip.mode === "driving" && Number.isFinite(start) && start >= nowMs + 60_000) {
    q.set("depart_at", new Date(start).toISOString().replace(/\.\d{3}Z$/, "Z"));
  }
  q.set("access_token", token);
  return `${MAPBOX_DIRECTIONS_BASE}${profile}/${coord(trip.from)};${coord(trip.to)}?${q.toString()}`;
}

// ---------- The answer ----------
// Why it failed, as a fixed word for the log (never Mapbox's message text).
export type TravelFailure = "no_route" | "unauthorized" | "rate_limited" | "bad_request" | "server_error" | "bad_response" | "network";
export type TravelResult = { ok: true; seconds: number; meters: number } | { ok: false; reason: TravelFailure };

// Reads Mapbox's answer. Success is HTTP 200 WITH `code: "Ok"` and a first route whose duration and
// distance are sane numbers; Mapbox answers "no route" with HTTP 200 too, so the code is checked, not
// just the status (Directions API docs).
export function readDirections(status: number, body: unknown): TravelResult {
  if (status === 401 || status === 403) return { ok: false, reason: "unauthorized" };
  if (status === 429) return { ok: false, reason: "rate_limited" };
  if (status >= 500) return { ok: false, reason: "server_error" };
  if (status !== 200) return { ok: false, reason: "bad_request" };
  if (typeof body !== "object" || body === null) return { ok: false, reason: "bad_response" };
  const { code, routes } = body as { code?: unknown; routes?: unknown };
  if (code === "NoRoute" || code === "NoSegment") return { ok: false, reason: "no_route" };
  if (code !== "Ok" || !Array.isArray(routes) || routes.length === 0) return { ok: false, reason: "bad_response" };
  const route = routes[0] as { duration?: unknown; distance?: unknown };
  const { duration, distance } = route ?? {};
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0 || duration > MAX_TRIP_SECONDS) {
    return { ok: false, reason: "bad_response" };
  }
  if (typeof distance !== "number" || !Number.isFinite(distance) || distance < 0) return { ok: false, reason: "bad_response" };
  return { ok: true, seconds: duration, meters: distance };
}

// Calls Mapbox once, with a timeout. Never throws: a network error or a timeout is a failure like
// any other. `fetchImpl` is the real fetch in the app; the tests stub the global one.
export async function estimateTravel(trip: TripInput, token: string, nowMs: number, fetchImpl: typeof fetch = fetch): Promise<TravelResult> {
  if (!isPoint(trip.from) || !isPoint(trip.to)) return { ok: false, reason: "bad_request" };
  let res: Response;
  try {
    res = await fetchImpl(buildDirectionsUrl(trip, token, nowMs), {
      // No cookies, no referrer: Mapbox learns nothing about which page asked.
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.timeout(TRAVEL_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, reason: "network" };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // Not JSON: readDirections turns a null body into "bad_response" (or uses the status).
  }
  return readDirections(res.status, body);
}

// ---------- In words ----------
// "under 5 min", "about 25 min", "about 1 hr", "about 1 hr 10 min". Rounded UP to the next 5 minutes:
// an estimate that's a little long is more useful than one that makes someone late.
export function travelTimeLabel(seconds: number): string {
  const minutes = Math.max(0, Math.ceil(seconds / 60));
  if (minutes < 5) return "under 5 min";
  const rounded = Math.ceil(minutes / 5) * 5;
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  if (hours === 0) return `about ${rest} min`;
  return `about ${hours} hr${rest ? ` ${rest} min` : ""}`;
}

// "about 1.5 miles" style distance, one decimal under 10 miles, whole miles above.
export function distanceMilesLabel(meters: number): string {
  const miles = meters / 1609.344;
  return miles < 10 ? `${miles.toFixed(1)} mi` : `${Math.round(miles)} mi`;
}

// The full sentence the page shows: "About 25 min by car (12.3 mi), leaving at the shift's start."
export function travelSentence(result: { seconds: number; meters: number }, mode: TravelMode, usedDeparture: boolean): string {
  const time = travelTimeLabel(result.seconds);
  const when = mode === "driving" ? (usedDeparture ? ", in traffic expected when the shift starts" : ", in traffic right now") : "";
  return `${time.charAt(0).toUpperCase()}${time.slice(1)} ${TRAVEL_MODES[mode].label} (${distanceMilesLabel(result.meters)})${when}.`;
}

// Whether buildDirectionsUrl would send a departure time for this trip (so the sentence can say which
// traffic the estimate is for).
export function usesDeparture(trip: TripInput, nowMs: number): boolean {
  return new URL(buildDirectionsUrl(trip, "x", nowMs)).searchParams.has("depart_at");
}
