// Tests for travel-estimate.ts (Mapbox Directions API calls for same-day travel estimates). Every
// test stubs `fetch`: no real request is ever made. The expected URLs and labels are written out by
// hand, never built with the code under test.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchCall, jsonResponse, stubFetch } from "./test-helpers.ts";
import {
  MAPBOX_DIRECTIONS_BASE,
  MAPBOX_DISCLAIMER,
  MAX_TRIP_SECONDS,
  TRAVEL_ERRORS,
  TRAVEL_MODES,
  TRAVEL_TIMEOUT_MS,
  buildDirectionsUrl,
  distanceMilesLabel,
  estimateTravel,
  isPoint,
  parseTravelMode,
  readDirections,
  travelError,
  travelSentence,
  travelTimeLabel,
  usesDeparture,
  type TripInput,
} from "./travel-estimate.ts";

// Tue Dec 22 2026, 15:00 UTC (10 AM Eastern).
const NOW = Date.parse("2026-12-22T15:00:00Z");
// From Saint Albans WV's grid point to Charleston WV's ZIP centre (zip-data.ts), starting at 2 PM Eastern.
const trip: TripInput = {
  from: { lat: 38.35, lng: -81.85 },
  to: { lat: 38.35, lng: -81.63 },
  mode: "driving",
  departAt: "2026-12-22T19:00:00.000Z",
};
const ok = { code: "Ok", routes: [{ duration: 1260, distance: 19800 }] };

describe("pinned values", () => {
  it("the endpoint, profiles and limits", () => {
    assert.equal(MAPBOX_DIRECTIONS_BASE, "https://api.mapbox.com/directions/v5/");
    assert.deepEqual(
      Object.fromEntries(Object.entries(TRAVEL_MODES).map(([k, v]) => [k, v.profile])),
      { driving: "mapbox/driving-traffic", walking: "mapbox/walking", cycling: "mapbox/cycling" },
    );
    assert.equal(TRAVEL_TIMEOUT_MS, 8000);
    assert.equal(MAX_TRIP_SECONDS, 43200);
    // Mapbox's terms ask that users are told estimates can be wrong and the road comes first.
    assert.match(MAPBOX_DISCLAIMER, /can be wrong/);
    assert.match(MAPBOX_DISCLAIMER, /road/);
  });
});

describe("reading the form", () => {
  it("takes only the three modes", () => {
    assert.equal(parseTravelMode("driving"), "driving");
    assert.equal(parseTravelMode("cycling"), "cycling");
    for (const bad of ["", "Driving", "transit", "constructor", "__proto__", 3, null]) assert.equal(parseTravelMode(bad), null, String(bad));
  });

  it("looks up only real error codes", () => {
    assert.equal(travelError("no_route"), TRAVEL_ERRORS.no_route);
    assert.equal(travelError("toString"), null);
    assert.equal(travelError(undefined), null);
  });

  it("knows a point on the globe (both sides of each edge)", () => {
    assert.ok(isPoint({ lat: 90, lng: -180 }));
    assert.ok(isPoint({ lat: -90, lng: 180 }));
    for (const bad of [{ lat: 90.01, lng: 0 }, { lat: 0, lng: -180.01 }, { lat: "38", lng: 0 }, { lat: 1 }, null, "38,-81"]) {
      assert.equal(isPoint(bad), false, JSON.stringify(bad));
    }
  });
});

describe("the request", () => {
  it("is the smallest Directions request, coordinates lng,lat to two decimals, with traffic at the shift's start", () => {
    assert.equal(
      buildDirectionsUrl(trip, "tok", NOW),
      "https://api.mapbox.com/directions/v5/mapbox/driving-traffic/-81.85,38.35;-81.63,38.35" +
        "?alternatives=false&overview=false&steps=false&depart_at=2026-12-22T19%3A00%3A00Z&access_token=tok",
    );
  });

  it("never sends more than two decimals, whatever it's given", () => {
    const url = buildDirectionsUrl({ ...trip, from: { lat: 38.371234, lng: -81.848765 } }, "tok", NOW);
    assert.ok(url.includes("/-81.85,38.37;"), url);
  });

  it("sends a departure time only for driving, and only when the start is at least a minute away (both sides)", () => {
    const at = (iso: string | null, mode: TripInput["mode"] = "driving") => usesDeparture({ ...trip, departAt: iso, mode }, NOW);
    assert.equal(at("2026-12-22T15:01:00Z"), true); // exactly a minute away
    assert.equal(at("2026-12-22T15:00:59Z"), false); // just under
    assert.equal(at("2026-12-22T14:00:00Z"), false); // already started
    assert.equal(at(null), false);
    assert.equal(at("not a date"), false);
    assert.equal(at("2026-12-22T19:00:00Z", "walking"), false);
    assert.equal(at("2026-12-22T19:00:00Z", "cycling"), false);
  });

  it("walking and cycling use their own profiles and no departure time", () => {
    assert.equal(
      buildDirectionsUrl({ ...trip, mode: "walking" }, "tok", NOW),
      "https://api.mapbox.com/directions/v5/mapbox/walking/-81.85,38.35;-81.63,38.35?alternatives=false&overview=false&steps=false&access_token=tok",
    );
  });
});

describe("reading the answer", () => {
  it("accepts a well-formed route", () => {
    assert.deepEqual(readDirections(200, ok), { ok: true, seconds: 1260, meters: 19800 });
    assert.deepEqual(readDirections(200, { code: "Ok", routes: [{ duration: 0, distance: 0 }] }), { ok: true, seconds: 0, meters: 0 });
  });

  it("checks Mapbox's code, not just the HTTP status", () => {
    assert.deepEqual(readDirections(200, { code: "NoRoute", routes: [] }), { ok: false, reason: "no_route" });
    assert.deepEqual(readDirections(200, { code: "NoSegment" }), { ok: false, reason: "no_route" });
    assert.deepEqual(readDirections(200, { code: "Ok", routes: [] }), { ok: false, reason: "bad_response" });
    assert.deepEqual(readDirections(200, { code: "Something", routes: ok.routes }), { ok: false, reason: "bad_response" });
  });

  it("maps HTTP failures to fixed reasons", () => {
    assert.deepEqual(readDirections(401, {}), { ok: false, reason: "unauthorized" });
    assert.deepEqual(readDirections(403, {}), { ok: false, reason: "unauthorized" });
    assert.deepEqual(readDirections(429, {}), { ok: false, reason: "rate_limited" });
    assert.deepEqual(readDirections(422, { code: "InvalidInput" }), { ok: false, reason: "bad_request" });
    assert.deepEqual(readDirections(404, {}), { ok: false, reason: "bad_request" });
    assert.deepEqual(readDirections(500, {}), { ok: false, reason: "server_error" });
    assert.deepEqual(readDirections(503, null), { ok: false, reason: "server_error" });
  });

  it("refuses durations and distances that can't be real (both sides of the cap)", () => {
    const route = (duration: unknown, distance: unknown = 1000) => readDirections(200, { code: "Ok", routes: [{ duration, distance }] });
    assert.deepEqual(route(43200), { ok: true, seconds: 43200, meters: 1000 });
    assert.deepEqual(route(43201), { ok: false, reason: "bad_response" });
    for (const bad of [-1, NaN, Infinity, "600", null]) assert.deepEqual(route(bad), { ok: false, reason: "bad_response" }, String(bad));
    for (const bad of [-1, NaN, "5", null]) assert.deepEqual(route(600, bad), { ok: false, reason: "bad_response" }, String(bad));
    // A route with no distance at all.
    assert.deepEqual(readDirections(200, { code: "Ok", routes: [{ duration: 600 }] }), { ok: false, reason: "bad_response" });
    assert.deepEqual(readDirections(200, null), { ok: false, reason: "bad_response" });
    assert.deepEqual(readDirections(200, "Ok"), { ok: false, reason: "bad_response" });
    assert.deepEqual(readDirections(200, { code: "Ok", routes: [null] }), { ok: false, reason: "bad_response" });
  });
});

describe("calling Mapbox (fetch stubbed)", () => {
  it("makes one request with no cookies or referrer and a timeout, and returns the route", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(ok));
    assert.deepEqual(await estimateTravel(trip, "tok", NOW), { ok: true, seconds: 1260, meters: 19800 });
    assert.equal(stub.mock.callCount(), 1);
    const { url, init } = fetchCall(stub);
    assert.ok(url.startsWith("https://api.mapbox.com/directions/v5/mapbox/driving-traffic/-81.85,38.35;-81.63,38.35?"), url);
    assert.equal(init.credentials, "omit");
    assert.equal(init.referrerPolicy, "no-referrer");
    assert.ok(init.signal instanceof AbortSignal);
  });

  it("a network error or a timeout is a failure, never a throw", async (t) => {
    stubFetch(t, async () => {
      throw new Error("ECONNRESET");
    });
    assert.deepEqual(await estimateTravel(trip, "tok", NOW), { ok: false, reason: "network" });
  });

  it("an answer that isn't JSON is a failure (the status still decides first)", async (t) => {
    stubFetch(t, async () => new Response("<html>oops</html>", { status: 200 }));
    assert.deepEqual(await estimateTravel(trip, "tok", NOW), { ok: false, reason: "bad_response" });
  });

  it("a bad token is reported as unauthorized", async (t) => {
    stubFetch(t, async () => jsonResponse({ message: "Not Authorized - Invalid Token" }, 401));
    assert.deepEqual(await estimateTravel(trip, "bad", NOW), { ok: false, reason: "unauthorized" });
  });

  it("refuses a point off the globe without calling Mapbox", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(ok));
    assert.deepEqual(await estimateTravel({ ...trip, from: { lat: 95, lng: 0 } }, "tok", NOW), { ok: false, reason: "bad_request" });
    assert.equal(stub.mock.callCount(), 0);
  });
});

describe("in words", () => {
  it("rounds up to the next 5 minutes", () => {
    assert.equal(travelTimeLabel(0), "under 5 min");
    assert.equal(travelTimeLabel(239), "under 5 min"); // 3 min 59 s -> 4 min
    assert.equal(travelTimeLabel(241), "about 5 min"); // 4 min 1 s -> 5 min
    assert.equal(travelTimeLabel(1260), "about 25 min"); // 21 min -> 25
    assert.equal(travelTimeLabel(3600), "about 1 hr");
    assert.equal(travelTimeLabel(3601), "about 1 hr 5 min");
    assert.equal(travelTimeLabel(4200), "about 1 hr 10 min");
  });

  it("shows distance in miles", () => {
    assert.equal(distanceMilesLabel(19800), "12 mi"); // 12.30 mi
    assert.equal(distanceMilesLabel(16093.44), "10 mi");
    assert.equal(distanceMilesLabel(16000), "9.9 mi");
    assert.equal(distanceMilesLabel(2414), "1.5 mi");
  });

  it("says which traffic a driving estimate is for", () => {
    const r = { seconds: 1260, meters: 2414 };
    assert.equal(travelSentence(r, "driving", true), "About 25 min by car (1.5 mi), in traffic expected when the shift starts.");
    assert.equal(travelSentence(r, "driving", false), "About 25 min by car (1.5 mi), in traffic right now.");
    assert.equal(travelSentence(r, "walking", false), "About 25 min on foot (1.5 mi).");
    assert.equal(travelSentence(r, "cycling", true), "About 25 min by bike (1.5 mi).");
  });
});
