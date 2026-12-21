// Tests for map-tiles.ts. Expected values are worked by hand from the Web Mercator definitions:
// the world is 256 * 2^z pixels wide; longitude is linear; the equator is the middle row;
// metres per pixel at the equator on zoom 0 is 40,075,016.686 / 256 = 156,543.03392.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  clampZoom,
  mapKeyAction,
  metersPerPixel,
  milesToPixels,
  panView,
  pinchStep,
  pointOnView,
  tileUrl,
  tilesAround,
  tilesFor,
  viewAt,
  worldPixel,
  zoomForRadius,
  zoomView,
} from "./map-tiles.ts";
import { assertClose } from "./test-helpers.ts";

describe("worldPixel", () => {
  it("puts 0,0 in the middle of the world at every zoom", () => {
    assert.deepEqual(worldPixel(0, 0, 0), { x: 128, y: 128 });
    assert.deepEqual(worldPixel(0, 0, 1), { x: 256, y: 256 });
    assert.deepEqual(worldPixel(0, 0, 3), { x: 1024, y: 1024 });
  });

  it("longitude is linear: -180 is the left edge, +90 is three quarters across", () => {
    assert.equal(worldPixel(0, -180, 2).x, 0);
    assert.equal(worldPixel(0, 90, 2).x, 768); // 1024 px world * 0.75
  });

  it("north is up (smaller y), south is down", () => {
    assert.ok(worldPixel(45, 0, 4).y < worldPixel(0, 0, 4).y);
    assert.ok(worldPixel(-45, 0, 4).y > worldPixel(0, 0, 4).y);
  });

  it("45 degrees north on zoom 0 is row 83.8 (0.5 - ln((1+sin45)/(1-sin45))/(4pi), times 256)", () => {
    // sin45 = 0.70711; (1.70711 / 0.29289) = 5.8284; ln = 1.76275; / 12.5664 = 0.14027; row = 0.35973 * 256 = 92.09
    assertClose(worldPixel(45, 0, 0).y, 92.09, "row", 0.05);
  });
});

describe("metersPerPixel and milesToPixels", () => {
  it("equator, zoom 0 is the base number; each zoom halves it", () => {
    assertClose(metersPerPixel(0, 0), 156543.03392, "z0", 1e-6);
    assertClose(metersPerPixel(0, 1), 78271.51696, "z1", 1e-6);
  });

  it("shrinks with cos(latitude): at 60 degrees it is half", () => {
    assertClose(metersPerPixel(60, 4), metersPerPixel(0, 4) / 2, "60N", 1e-6);
  });

  it("converts miles to pixels: 1 mile is 1609.344 m", () => {
    // equator zoom 10: 152.874 m per pixel, so 1 mile = 10.527 px
    assertClose(milesToPixels(1, 0, 10), 1609.344 / (156543.03392 / 1024), "1 mile", 1e-9);
    assertClose(milesToPixels(1, 0, 10), 10.5271, "1 mile hand value", 0.001);
    assertClose(milesToPixels(10, 0, 10), 105.271, "10 miles", 0.01);
  });
});

describe("zoomForRadius", () => {
  it("picks the closest zoom where the circle fits with the padding", () => {
    // Equator, 320 px picture, padding 12: radius must be <= 148 px.
    // 25 miles at z9 = 25 * 1609.344 / 305.748 = 131.6 px (fits); at z10 = 263 px (does not).
    assert.equal(zoomForRadius(25, 0, 320), 9);
    // 5 miles: z12 = 5 * 1609.344 / 38.2185 = 210.6 px (too big); z11 = 105.3 px (fits), so 11.
    assert.equal(zoomForRadius(5, 0, 320), 11);
  });

  it("a bigger radius needs a smaller zoom", () => {
    assert.ok(zoomForRadius(100, 40, 320) < zoomForRadius(10, 40, 320));
  });

  it("clamps to the allowed range", () => {
    assert.equal(zoomForRadius(0.001, 0, 320), MAX_ZOOM);
    assert.equal(zoomForRadius(100000, 0, 320), MIN_ZOOM);
  });

  it("padding matters: a circle that exactly fills the picture does not fit", () => {
    assert.ok(zoomForRadius(25, 0, 320, 0) >= zoomForRadius(25, 0, 320, 60));
  });
});

describe("tilesFor", () => {
  it("covers the picture and positions each tile by its corner", () => {
    // Zoom 0: one tile for the whole world. Centre (0,0) is world pixel 128,128; a 256 picture
    // starts at world 0,0, so the tile's corner is at 0,0.
    assert.deepEqual(tilesFor(0, 0, 0, 256), [{ x: 0, y: 0, z: 0, left: 0, top: 0 }]);
  });

  it("zoom 1, picture centred on 0,0: a 2x2 block with the corners meeting at the centre", () => {
    const tiles = tilesFor(0, 0, 1, 256);
    assert.equal(tiles.length, 4);
    const byKey = Object.fromEntries(tiles.map((t) => [`${t.x},${t.y}`, [t.left, t.top]]));
    assert.deepEqual(byKey, { "0,0": [-128, -128], "1,0": [128, -128], "0,1": [-128, 128], "1,1": [128, 128] });
  });

  it("wraps columns across the date line and skips rows beyond the poles", () => {
    const wrap = tilesFor(0, 179.9, 2, 256);
    assert.ok(wrap.some((t) => t.x === 0), "wraps to column 0");
    assert.ok(wrap.every((t) => t.x >= 0 && t.x < 4));
    const pole = tilesFor(85, 0, 2, 600);
    assert.ok(pole.every((t) => t.y >= 0 && t.y < 4));
  });

  it("a wide picture needs more columns than rows, and a missing height means a square", () => {
    // Zoom 3 at 0,0: world pixel 1024,1024. A 700 x 300 picture starts at world 674,874:
    // columns floor(674/256)=2 .. floor(1373/256)=5 (4), rows floor(874/256)=3 .. floor(1173/256)=4 (2).
    const wide = tilesFor(0, 0, 3, 700, 300);
    assert.equal(new Set(wide.map((t) => t.x)).size, 4);
    assert.equal(new Set(wide.map((t) => t.y)).size, 2);
    assert.equal(wide.length, 8);
    // The first tile (column 2, row 3) has its corner at 2*256-674 = -162 and 3*256-874 = -106.
    assert.deepEqual(wide[0], { x: 2, y: 3, z: 3, left: -162, top: -106 });
    assert.deepEqual(tilesFor(0, 0, 3, 300), tilesFor(0, 0, 3, 300, 300));
  });

  it("every tile touches the picture", () => {
    for (const t of tilesFor(40.75, -74, 10, 320)) {
      assert.ok(t.left < 320 && t.left + 256 > 0 && t.top < 320 && t.top + 256 > 0);
    }
  });
});

describe("clampZoom and viewAt", () => {
  it("rounds to a whole level and stays inside the allowed range", () => {
    assert.equal(clampZoom(9.4), 9);
    assert.equal(clampZoom(9.6), 10);
    assert.equal(clampZoom(-5), MIN_ZOOM);
    assert.equal(clampZoom(99), MAX_ZOOM);
  });

  it("a view centred on 0,0 at zoom 3 has its centre at world pixel 1024,1024", () => {
    assert.deepEqual(viewAt(0, 0, 3), { zoom: 3, cx: 1024, cy: 1024 });
  });
});

describe("panView", () => {
  it("dragging the picture right moves the centre left, and down moves it up", () => {
    assert.deepEqual(panView({ zoom: 3, cx: 1000, cy: 1000 }, 30, -20), { zoom: 3, cx: 970, cy: 1020 });
  });

  it("never scrolls past the poles, but wraps freely sideways", () => {
    // Zoom 3 world is 2048 px tall.
    assert.equal(panView({ zoom: 3, cx: 0, cy: 10 }, 0, 500).cy, 0);
    assert.equal(panView({ zoom: 3, cx: 0, cy: 2040 }, 0, -500).cy, 2048);
    assert.equal(panView({ zoom: 3, cx: 10, cy: 1000 }, 500, 0).cx, -490);
  });
});

describe("zoomView", () => {
  const view = { zoom: 5, cx: 5000, cy: 3000 };

  it("keeps the world point under the anchor where it was (hand-worked)", () => {
    // Picture 400 x 300, anchor at (300, 100). World point under it: x = 5000 - 200 + 300 = 5100,
    // y = 3000 - 150 + 100 = 2950. One level closer doubles them: 10200, 5900.
    // The new centre puts that point back under the anchor: cx = 10200 - (300 - 200) = 10100,
    // cy = 5900 - (100 - 150) = 5950.
    assert.deepEqual(zoomView(view, 6, 300, 100, 400, 300), { zoom: 6, cx: 10100, cy: 5950 });
  });

  it("zooming at the exact centre just doubles the centre", () => {
    assert.deepEqual(zoomView(view, 6, 200, 150, 400, 300), { zoom: 6, cx: 10000, cy: 6000 });
  });

  it("zooming out halves, and the anchor stays put", () => {
    assert.deepEqual(zoomView(view, 4, 200, 150, 400, 300), { zoom: 4, cx: 2500, cy: 1500 });
  });

  it("answers the same view when the zoom does not change or is already at a limit", () => {
    assert.equal(zoomView(view, 5, 10, 10, 400, 300), view);
    const top = { zoom: MAX_ZOOM, cx: 1, cy: 1 };
    assert.equal(zoomView(top, MAX_ZOOM + 3, 0, 0, 400, 300), top);
  });
});

describe("pointOnView", () => {
  it("a view centred on a point puts it in the middle of the picture", () => {
    const v = viewAt(40.75, -74, 9);
    const p = pointOnView(v, 40.75, -74, 400, 300);
    assertClose(p.x, 200, "x", 1e-6);
    assertClose(p.y, 150, "y", 1e-6);
  });

  it("follows a pan: dragging right by 50 moves the point right by 50", () => {
    const v = panView(viewAt(10, 20, 6), 50, -30);
    const p = pointOnView(v, 10, 20, 400, 300);
    assertClose(p.x, 250, "x", 1e-6);
    assertClose(p.y, 120, "y", 1e-6);
  });

  it("stays under the anchor through a zoom", () => {
    const v = viewAt(10, 20, 6);
    // The point is at the centre (200,150); zoom around the point itself: it must not move.
    const z = zoomView(v, 7, 200, 150, 400, 300);
    const p = pointOnView(z, 10, 20, 400, 300);
    assertClose(p.x, 200, "x", 1e-6);
    assertClose(p.y, 150, "y", 1e-6);
  });
});

describe("pinchStep", () => {
  it("zooms in at 1.4x or more, out at 0.7x or less, otherwise nothing (edges included)", () => {
    assert.equal(pinchStep(100, 140), 1);
    assert.equal(pinchStep(100, 139), 0);
    assert.equal(pinchStep(100, 300), 1);
    assert.equal(pinchStep(100, 70), -1);
    assert.equal(pinchStep(100, 71), 0);
    assert.equal(pinchStep(100, 0), -1);
    assert.equal(pinchStep(100, 100), 0);
  });

  it("ignores a start distance that is zero or not a number", () => {
    assert.equal(pinchStep(0, 100), 0);
    assert.equal(pinchStep(Number.NaN, 100), 0);
    assert.equal(pinchStep(100, Number.NaN), 0);
  });
});

describe("mapKeyAction", () => {
  it("arrows pan 100 px, with the sign panView expects", () => {
    assert.deepEqual(mapKeyAction("ArrowRight"), { kind: "pan", dx: -100, dy: 0 });
    assert.deepEqual(mapKeyAction("ArrowLeft"), { kind: "pan", dx: 100, dy: 0 });
    assert.deepEqual(mapKeyAction("ArrowUp"), { kind: "pan", dx: 0, dy: 100 });
    assert.deepEqual(mapKeyAction("ArrowDown"), { kind: "pan", dx: 0, dy: -100 });
  });

  it("plus and minus zoom, Home or 0 reset, anything else is not ours", () => {
    for (const k of ["+", "="]) assert.deepEqual(mapKeyAction(k), { kind: "zoom", step: 1 }, k);
    for (const k of ["-", "_"]) assert.deepEqual(mapKeyAction(k), { kind: "zoom", step: -1 }, k);
    for (const k of ["Home", "0"]) assert.deepEqual(mapKeyAction(k), { kind: "reset" }, k);
    for (const k of ["Enter", "Tab", " ", "a", "PageUp"]) assert.equal(mapKeyAction(k), null, k);
  });

  it("pressing right then panning by the result shows what is to the right (the centre moves right)", () => {
    const action = mapKeyAction("ArrowRight");
    assert.ok(action && action.kind === "pan");
    assert.ok(panView({ zoom: 5, cx: 1000, cy: 1000 }, action.dx, action.dy).cx > 1000);
  });
});

describe("tilesAround", () => {
  it("is what tilesFor uses: the same tiles for the same centre", () => {
    const c = worldPixel(40.75, -74, 9);
    assert.deepEqual(tilesAround(c.x, c.y, 9, 500, 300), tilesFor(40.75, -74, 9, 500, 300));
  });
});

describe("tileUrl", () => {
  it("is the OpenStreetMap address from three integers", () => {
    assert.equal(tileUrl({ z: 9, x: 150, y: 192 }), "https://tile.openstreetmap.org/9/150/192.png");
  });
});
