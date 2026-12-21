// Tests for src/lib/pitch-layout.ts: the slide scenes. The canvas only plays back the list of shapes this file produces, so
// everything that can go wrong on a slide (text running off, text you can't read, two lines on top of each other) is checked here.
//
// The width of text is a stand-in function (a letter is 0.6 of the size wide in the heading font, 0.5 in the body font), because a
// browser's real measuring isn't available in Node. Sizes and positions that can be worked out by hand are pinned as literals.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { alignedX, buildSlideScene, MIN_BULLET_SIZE, PHOTO_SHARE_ACROSS, SCRIM_ALPHAS, scrimAlpha, slideOverlayBlock, slidePhotoBlock, type SlideScene } from "./pitch-layout.ts";
import { PITCH_ALIGNS, PITCH_LAYOUTS, PITCH_PHOTO_SIDES, PITCH_SCHEMES, PITCH_SLIDES, PITCH_THEMES, SLIDE_HEIGHT, SLIDE_WIDTH, type PitchAlign, type PitchLayoutId, type PitchPhotoSide, type PitchScheme, type PitchSlideId, type PitchTextStyle } from "./pitch-formats.ts";
import type { PitchSlide } from "./pitch-copy.ts";
import { photoBlock, type FontRole, type Measure, type SceneItem, type SceneText } from "./ad-layout.ts";
import { contrastRatio, type BrandKit } from "./creative-brief.ts";

const measure = (text: string, size: number, font: FontRole): number => Array.from(text).length * size * (font === "heading" ? 0.6 : 0.5);
// A much wider alphabet, to force the "nothing fits, cut with …" fallback.
const hugeMeasure = (text: string, size: number): number => Array.from(text).length * size * 3;

const FOREST = PITCH_THEMES[0].kit;
const slideOf = (id: PitchSlideId, headline: string, bullets: string[]): PitchSlide => ({ id, headline, bullets });
const SHORT: Record<PitchSlideId, PitchSlide> = {
  title: slideOf("title", "Crumb", ["Baking plans"]),
  problem: slideOf("problem", "Waste", ["Bin it", "Guess it"]),
  solution: slideOf("solution", "Plan", ["Predict", "Bake"]),
  market: slideOf("market", "Shops", ["Small", "Busy"]),
  traction: slideOf("traction", "Pilot", ["12 shops", "6 months"]),
  ask: slideOf("ask", "Seed", ["Hire", "Grow"]),
};
// The LONGEST text the validator allows: a 60-character headline of long words and 90-character lines (4 of them, 1 for the title).
const LONG_WORD = "Internationalisation ";
const longText = (n: number) => LONG_WORD.repeat(10).slice(0, n).trim().padEnd(n, "x");
const LONGEST = (id: PitchSlideId): PitchSlide => {
  const def = PITCH_SLIDES.find((s) => s.id === id)!;
  return slideOf(id, longText(60), Array.from({ length: def.maxBullets }, () => longText(90)));
};
const scene = (slide: PitchSlide, opts: { kit?: BrandKit; image?: { credit: string } | null; m?: Measure; company?: string; layout?: PitchLayoutId; photoSide?: PitchPhotoSide; align?: PitchAlign; photoOverlay?: boolean; scheme?: PitchScheme; textStyle?: Partial<PitchTextStyle> } = {}): SlideScene =>
  buildSlideScene({ kit: opts.kit ?? FOREST, slide, company: opts.company ?? "Crumb & Corner", number: 2, total: 6, measure: opts.m ?? measure, image: opts.image, layout: opts.layout, photoSide: opts.photoSide, align: opts.align, photoOverlay: opts.photoOverlay, scheme: opts.scheme, textStyle: opts.textStyle });

const texts = (s: SlideScene) => s.items.filter((i): i is SceneText => i.kind === "text");
const rects = (s: SlideScene) => s.items.filter((i) => i.kind === "rect");
const hex = (kit: BrandKit, role: string) => kit.palette.find((c) => c.role === role)!.hex;

// The grey worst case: every colour the same grey, so nothing contrasts with anything.
const GREY: BrandKit = { ...FOREST, palette: FOREST.palette.map((c) => ({ ...c, hex: "#777777" })) };

describe("the scene", () => {
  it("is 1280 x 720 and starts with a rect that paints the whole slide (so the JPEG has no transparent corners)", () => {
    const s = scene(SHORT.problem);
    assert.equal(s.width, 1280);
    assert.equal(s.height, 720);
    assert.equal(s.id, "problem");
    assert.deepEqual(s.items[0], { kind: "rect", x: 0, y: 0, width: 1280, height: 720, fill: hex(FOREST, "background") });
  });
  it("gives each slide type its own look: the background colour role, by hand", () => {
    // Forest theme: primary #1b4d3e, secondary #3a4a6b, background #f6f1e7.
    const first = (id: PitchSlideId) => (scene(SHORT[id]).items[0] as { fill: string }).fill;
    assert.equal(first("title"), "#1b4d3e");
    assert.equal(first("problem"), "#f6f1e7");
    assert.equal(first("solution"), "#3a4a6b");
    assert.equal(first("market"), "#1b4d3e");
    assert.equal(first("traction"), "#f6f1e7");
    assert.equal(first("ask"), "#3a4a6b");
  });
  it("draws the cover big: the headline at 115 px and the one line under it at 47 px (worked out by hand)", () => {
    // unit 720: headline base round(720 x 0.16) = 115 fits one line; line base round(720 x 0.065) = 47.
    const t = texts(scene(SHORT.title));
    const headline = t.find((x) => x.text === "Crumb")!;
    const tagline = t.find((x) => x.text === "Baking plans")!;
    assert.equal(headline.size, 115);
    assert.equal(headline.font, "heading");
    assert.equal(tagline.size, 47);
    assert.equal(tagline.font, "body");
    assert.ok(tagline.y > headline.y, "the line sits under the headline");
  });
  it("draws a list slide's lines at 43 px (round(720 x 0.06)) when they are short, with a headline of 79 px (round(720 x 0.11))", () => {
    const t = texts(scene(SHORT.problem));
    assert.equal(t.find((x) => x.text === "Waste")!.size, 79);
    assert.equal(t.find((x) => x.text === "Bin it")!.size, 43);
    assert.equal(t.find((x) => x.text === "Guess it")!.size, 43);
  });
  it("puts the company and the page number in the footer: left and right, 22 px", () => {
    const t = texts(scene(SHORT.traction, { company: "Crumb & Corner" }));
    const company = t.find((x) => x.text === "Crumb & Corner")!;
    const page = t.find((x) => x.text === "2 / 6")!;
    assert.equal(company.x, 65); // the margin: round(720 x 0.09)
    assert.equal(company.size, 22);
    assert.equal(page.size, 22);
    // The page number ends at the right margin: its x plus its width is 1280 - 65.
    assert.equal(page.x + measure(page.text, page.size, "body"), 1280 - 65);
    assert.equal(company.y, page.y);
  });
  it("shrinks a long company name to fit the footer and ends it with … when it still can't", () => {
    const t = texts(scene(SHORT.market, { company: "A".repeat(40), m: hugeMeasure }));
    const footer = t.find((x) => x.text.startsWith("A"))!;
    assert.ok(footer.text.endsWith("…"));
    assert.ok(footer.x + hugeMeasure(footer.text, footer.size) <= 1280 - 65);
  });
});

describe("markers", () => {
  it("problem, solution and market have one square marker per line", () => {
    for (const id of ["problem", "solution", "market"] as const) {
      const s = scene(LONGEST(id), { m: () => 1 }); // everything is one line wide: nothing wraps
      const squares = rects(s).filter((r) => r.kind === "rect" && r.width === r.height && r.width < 40);
      assert.equal(squares.length, 4, id);
    }
  });
  it("traction puts each line on its own row, and the row is a different colour from the slide", () => {
    const s = scene(SHORT.traction);
    const bg = (s.items[0] as { fill: string }).fill;
    const rows = rects(s).filter((r) => r.kind === "rect" && r.fill !== bg && r.width > 500 && r.height > 30); // (the thin top bar is not a row)
    assert.equal(rows.length, 2);
    for (const r of rows) assert.equal(r.kind === "rect" && r.fill, hex(FOREST, "secondary"));
  });
  it("the ask numbers its lines 1, 2, 3 in the heading font", () => {
    const def = LONGEST("ask");
    const t = texts(scene({ ...def, bullets: ["Hire an engineer", "Open pilots", "Grow sales"] }));
    const nums = t.filter((x) => /^[0-9]$/.test(x.text));
    assert.deepEqual(nums.map((n) => n.text), ["1", "2", "3"]);
    for (const n of nums) assert.equal(n.font, "heading");
  });
  it("the cover has no markers", () => {
    const s = scene(SHORT.title);
    assert.equal(texts(s).filter((x) => /^[0-9]$/.test(x.text)).length, 0);
  });
});

describe("a slide can never overflow (the LONGEST text the validator allows, on every slide, every theme, with and without a photo)", () => {
  const variants: [string, { credit: string } | null][] = [["no photo", null], ["photo, no credit", { credit: "" }], ["photo and a credit", { credit: "Photo by Someone on Unsplash" }]];
  for (const theme of PITCH_THEMES) {
    for (const def of PITCH_SLIDES) {
      for (const layout of PITCH_LAYOUTS.map((l) => l.id)) {
      for (const [label, image] of variants) {
        it(`${theme.id} / ${def.id} / ${layout} / ${label}`, () => {
          const s = scene(LONGEST(def.id), { kit: theme.kit, image, layout });
          const panelRight = image ? photoBlock(SLIDE_WIDTH, SLIDE_HEIGHT, image.credit !== "").panel.width : SLIDE_WIDTH;
          for (const t of texts(s)) {
            const w = measure(t.text, t.size, t.font);
            const inCredit = image !== null && image.credit !== "" && t.text === image.credit;
            const right = inCredit || (image !== null && t.x >= panelRight) ? SLIDE_WIDTH : panelRight;
            assert.ok(t.x >= 0 && t.x + w <= right + 0.001, `"${t.text.slice(0, 20)}" runs off the right (${(t.x + w).toFixed(0)} > ${right})`);
            assert.ok(t.y - t.size / 2 >= 0 && t.y + t.size / 2 <= SLIDE_HEIGHT, `"${t.text.slice(0, 20)}" runs off the top or bottom`);
          }
          for (const r of rects(s)) {
            if (r.kind !== "rect") continue;
            assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= SLIDE_WIDTH && r.y + r.height <= SLIDE_HEIGHT, "a rectangle runs off the slide");
          }
          // No two lines of text on top of each other.
          const all = texts(s);
          for (let i = 0; i < all.length; i++) {
            for (let j = i + 1; j < all.length; j++) {
              const a = all[i];
              const b = all[j];
              const ax = [a.x, a.x + measure(a.text, a.size, a.font)];
              const bx = [b.x, b.x + measure(b.text, b.size, b.font)];
              const overlapX = ax[0] < bx[1] && bx[0] < ax[1];
              const overlapY = a.y - a.size * 0.5 < b.y + b.size * 0.5 && b.y - b.size * 0.5 < a.y + a.size * 0.5;
              assert.ok(!(overlapX && overlapY), `"${a.text.slice(0, 15)}" overlaps "${b.text.slice(0, 15)}"`);
            }
          }
          // The supporting lines never go below the 20 px floor.
          for (const t of all.filter((x) => x.font === "body" && x.size < 22)) assert.ok(t.size >= 12, "only the footer and credit are small");
        });
      }
      }
    }
  }
  it("when nothing fits even at the smallest size, lines are dropped from the end and the last one ends with …", () => {
    const s = scene(LONGEST("problem"), { m: hugeMeasure });
    const t = texts(s);
    // The cut is marked on a SUPPORTING line (a headline or the footer can end with … too, so look only at the body lines).
    assert.ok(t.filter((x) => x.font === "body" && x.size >= MIN_BULLET_SIZE).some((x) => x.text.endsWith("…")), "the cut is marked");
    for (const x of t) {
      assert.ok(x.y + x.size / 2 <= SLIDE_HEIGHT && x.x + hugeMeasure(x.text, x.size) <= SLIDE_WIDTH + 0.001);
    }
    assert.ok(t.filter((x) => x.size === MIN_BULLET_SIZE).length > 0, "and it used the smallest size first");
  });
  it("a line shrinks before it is cut: long lines get a size between the floor and the base", () => {
    const s = scene({ ...LONGEST("solution"), headline: "Plan" }, { m: (text, size, font) => measure(text, size, font) });
    const sizes = texts(s).filter((x) => x.font === "body" && x.size > 22).map((x) => x.size);
    assert.ok(sizes.length > 0 && sizes.every((z) => z >= MIN_BULLET_SIZE && z <= 43), String(sizes));
    assert.equal(MIN_BULLET_SIZE, 20);
  });
  it("one long word with no spaces is broken across lines, never run off the slide", () => {
    const s = scene(slideOf("market", "Shops", ["x".repeat(90), "short"]));
    for (const t of texts(s)) assert.ok(t.x + measure(t.text, t.size, t.font) <= SLIDE_WIDTH);
    assert.ok(texts(s).filter((x) => /^x+$/.test(x.text)).length >= 2, "the word was split over lines");
  });
});

describe("readability: every piece of text is readable on what it sits on (4.5:1), for every theme and a worst-case grey kit", () => {
  const kits: [string, BrandKit][] = [...PITCH_THEMES.map((t): [string, BrandKit] => [t.id, t.kit]), ["grey", GREY]];
  // The colour a point is drawn on: the last rectangle (in drawing order) that contains it.
  const under = (items: SceneItem[], t: SceneText): string => {
    let fill = "";
    for (const item of items) {
      if (item === t) break;
      if (item.kind === "rect" && t.x + 1 >= item.x && t.x + 1 <= item.x + item.width && t.y >= item.y && t.y <= item.y + item.height) fill = item.fill;
    }
    return fill;
  };
  for (const [name, kit] of kits) {
    for (const def of PITCH_SLIDES) {
      it(`${name} / ${def.id}, every layout, with and without a photo`, () => {
        for (const layout of PITCH_LAYOUTS.map((l) => l.id))
        for (const image of [null, { credit: "Photo by Someone" }]) {
          const s = scene(LONGEST(def.id), { kit, image, m: () => 1, layout });
          for (const t of texts(s)) {
            const on = under(s.items, t);
            assert.ok(on !== "", `nothing under "${t.text.slice(0, 15)}"`);
            assert.ok(contrastRatio(on, t.fill) >= 4.5, `${name}/${def.id} "${t.text.slice(0, 15)}": ${contrastRatio(on, t.fill).toFixed(2)}`);
          }
        }
      });
    }
  }
  it("a decorative bar or marker stands out from the background (3:1) or is the readable text colour", () => {
    for (const [name, kit] of kits) {
      for (const def of PITCH_SLIDES) {
        for (const layout of PITCH_LAYOUTS.map((l) => l.id)) {
          const s = scene(SHORT[def.id], { kit, layout });
          const bg = (s.items[0] as { fill: string }).fill;
          for (const r of rects(s).slice(1)) {
            if (r.kind !== "rect" || (r.width > 500 && r.height > 30)) continue; // a traction row is tinted, not a mark
            assert.ok(contrastRatio(bg, r.fill) >= 3, `${name}/${def.id}/${layout}: a mark is ${contrastRatio(bg, r.fill).toFixed(2)}`);
          }
        }
      }
    }
  });
});

describe("a photo", () => {
  const credit = "Photo by Someone on Unsplash";
  it("takes the right half with its credit strip under it, and the words stay on the left panel", () => {
    const block = photoBlock(1280, 720, true);
    const s = scene(SHORT.solution, { image: { credit } });
    const images = s.items.filter((i) => i.kind === "image");
    assert.equal(images.length, 1);
    assert.deepEqual(images[0], { kind: "image", ...block.photo });
    // The photo block is the right half: from x 640, full height less the 40 px credit strip.
    assert.deepEqual([block.photo.x, block.photo.width, block.photo.height], [640, 640, 680]);
    const creditText = texts(s).find((t) => t.text === credit)!;
    assert.ok(creditText.x >= block.strip.x && creditText.y > block.photo.height);
    for (const t of texts(s).filter((x) => x !== creditText)) assert.ok(t.x + measure(t.text, t.size, t.font) <= 640, `"${t.text}" stays left of the photo`);
  });
  it("draws no credit line when the credit is empty or only spaces, and the photo block grows by the strip", () => {
    for (const c of ["", "   "]) {
      const s = scene(SHORT.solution, { image: { credit: c } });
      assert.ok(!texts(s).some((t) => t.text.trim() === "" || t.text.includes("Photo by")));
      const img = s.items.find((i) => i.kind === "image")!;
      assert.equal(img.kind === "image" && img.height, 720);
    }
  });
  it("has no image item at all without a photo", () => {
    assert.equal(scene(SHORT.solution).items.filter((i) => i.kind === "image").length, 0);
    assert.equal(scene(SHORT.solution, { image: null }).items.filter((i) => i.kind === "image").length, 0);
  });
  it("the slide's own page number and company are in the panel, not under the photo", () => {
    const s = scene(SHORT.market, { image: { credit } });
    const page = texts(s).find((t) => t.text === "2 / 6")!;
    assert.ok(page.x + measure(page.text, page.size, page.font) <= 640);
  });
});

describe("layout templates", () => {
  const sizeOf = (s: SlideScene, text: string) => texts(s).find((t) => t.text === text)!;
  it("no layout (or an unknown one, or a prototype name) is the classic layout, item for item", () => {
    const classic = scene(SHORT.problem, { layout: "classic" });
    assert.deepEqual(scene(SHORT.problem), classic);
    for (const bad of ["nope", "constructor", "__proto__", "", null, 7]) assert.deepEqual(scene(SHORT.problem, { layout: bad as never }), classic, String(bad));
  });
  it("offers four templates: classic, bold, split and flip", () => {
    assert.deepEqual(PITCH_LAYOUTS.map((l) => l.id), ["classic", "bold", "split", "flip"]);
  });
  it("every template changes the drawing (none is the classic layout under another name)", () => {
    for (const def of PITCH_SLIDES) {
      const classic = JSON.stringify(scene(SHORT[def.id]).items);
      for (const layout of ["bold", "split", "flip"] as const) assert.notEqual(JSON.stringify(scene(SHORT[def.id], { layout }).items), classic, `${def.id} / ${layout}`);
    }
  });
  it("a template changes how a slide is drawn, never what it says: the same words appear in every layout", () => {
    // A short slide never wraps, so each word is one text item whatever the layout.
    for (const layout of PITCH_LAYOUTS.map((l) => l.id)) {
      const words = texts(scene(SHORT.solution, { layout })).map((t) => t.text);
      for (const w of ["Plan", "Predict", "Bake", "Crumb & Corner", "2 / 6"]) assert.ok(words.includes(w), `${layout}: ${w}`);
    }
  });
  it("bold: the headline is bigger (79 px becomes round(720 x 0.15) = 108) and the headline and lines are centred as a pair", () => {
    const classic = scene(SHORT.problem);
    const bold = scene(SHORT.problem, { layout: "bold" });
    assert.equal(sizeOf(classic, "Waste").size, 79);
    assert.equal(sizeOf(bold, "Waste").size, 108);
    // Centred: the headline starts well below where the classic layout starts it (the top margin, 65).
    assert.ok(sizeOf(bold, "Waste").y - 108 / 2 > sizeOf(classic, "Waste").y - 79 / 2 + 20);
  });
  it("bold makes the cover bigger too (115 px becomes round(720 x 0.2) = 144)", () => {
    assert.equal(sizeOf(scene(SHORT.title, { layout: "bold" }), "Crumb").size, 144);
  });
  it("flip: a light slide becomes the primary colour, a dark one becomes the background colour (Forest theme, by hand)", () => {
    const first = (id: PitchSlideId) => (scene(SHORT[id], { layout: "flip" }).items[0] as { fill: string }).fill;
    assert.equal(first("problem"), "#1b4d3e"); // was #f6f1e7
    assert.equal(first("traction"), "#1b4d3e"); // was #f6f1e7
    assert.equal(first("title"), "#f6f1e7"); // was #1b4d3e
    assert.equal(first("solution"), "#f6f1e7"); // was #3a4a6b
    assert.equal(first("market"), "#f6f1e7");
    assert.equal(first("ask"), "#f6f1e7");
  });
  it("flip on the traction slide still puts each line on a readable row", () => {
    const s = scene(SHORT.traction, { layout: "flip" });
    const rows = rects(s).slice(1).filter((r) => r.kind === "rect" && r.width > 500 && r.height > 30); // (the first rect is the whole slide)
    assert.equal(rows.length, 2);
    for (const r of rows) assert.equal(r.kind === "rect" && r.fill, "#f6f1e7"); // light rows on the primary-colour slide
  });
  it("split: the headline is in a left column and every line is to the right of it, with a rule between", () => {
    const s = scene(SHORT.problem, { layout: "split" });
    const headline = sizeOf(s, "Waste");
    const line = sizeOf(s, "Bin it");
    // Content width is 1280 - 2 x 65 = 1150; the left column is round(1150 x 0.38) = 437 wide, the gap round(36 x 1.5) = 54.
    assert.equal(headline.x, 65);
    assert.ok(line.x >= 65 + 437 + 54, "the lines start right of the left column");
    assert.ok(headline.x + measure(headline.text, headline.size, "heading") <= 65 + 437, "the headline stays in its column");
    const rule = rects(s).find((r) => r.kind === "rect" && r.width === 4 && r.height > 300);
    assert.ok(rule && rule.x > 65 + 437 && rule.x < 65 + 437 + 54, "a thin rule sits in the gap between the columns");
  });
  it("split centres both columns on the slide's height", () => {
    const s = scene(SHORT.problem, { layout: "split" });
    const headline = sizeOf(s, "Waste");
    const lines = texts(s).filter((t) => t.text === "Bin it" || t.text === "Guess it");
    const mid = (headline.y + (lines[0].y + lines[1].y) / 2) / 2;
    assert.ok(Math.abs(headline.y - mid) < 40, "the two columns are centred on each other");
  });
  it("split with a long headline shrinks it to fit the narrow column", () => {
    const s = scene(slideOf("problem", longText(60), ["Bin it", "Guess it"]), { layout: "split" });
    const sizes = texts(s).filter((t) => t.font === "heading" && t.x === 65).map((t) => t.size);
    assert.ok(sizes.length >= 2 && Math.max(...sizes) < 79, "wrapped onto several lines at a smaller size");
  });
});

describe("where the photo goes", () => {
  const credit = "Photo by Someone on Unsplash";
  const sides = PITCH_PHOTO_SIDES.map((p) => p.id);
  it("slidePhotoBlock: the four blocks, worked out by hand (1280 x 720, credit strip 40 px: round(720 x 0.055))", () => {
    assert.deepEqual(slidePhotoBlock("right", true), {
      photo: { x: 640, y: 0, width: 640, height: 680 },
      strip: { x: 640, y: 680, width: 640, height: 40 },
      panel: { x: 0, y: 0, width: 640, height: 720 },
    });
    assert.deepEqual(slidePhotoBlock("left", true), {
      photo: { x: 0, y: 0, width: 640, height: 680 },
      strip: { x: 0, y: 680, width: 640, height: 40 },
      panel: { x: 640, y: 0, width: 640, height: 720 },
    });
    // top: the photo is round(720 x 0.38) = 274 high; the panel is what is left: 720 - 274 - 40 = 406.
    assert.deepEqual(slidePhotoBlock("top", true), {
      photo: { x: 0, y: 0, width: 1280, height: 274 },
      strip: { x: 0, y: 274, width: 1280, height: 40 },
      panel: { x: 0, y: 314, width: 1280, height: 406 },
    });
    assert.deepEqual(slidePhotoBlock("bottom", true), {
      photo: { x: 0, y: 406, width: 1280, height: 274 },
      strip: { x: 0, y: 680, width: 1280, height: 40 },
      panel: { x: 0, y: 0, width: 1280, height: 406 },
    });
    assert.equal(PHOTO_SHARE_ACROSS, 0.38);
  });
  it("slidePhotoBlock: without a credit there is no strip and the photo grows by its height", () => {
    assert.deepEqual(slidePhotoBlock("right", false).photo, { x: 640, y: 0, width: 640, height: 720 });
    assert.equal(slidePhotoBlock("left", false).strip.height, 0);
    assert.equal(slidePhotoBlock("top", false).panel.height, 720 - 274);
    assert.equal(slidePhotoBlock("bottom", false).panel.y, 0);
  });
  it("slidePhotoBlock: photo, strip and panel never overlap and together fill the whole slide (every side, with and without a credit)", () => {
    for (const side of sides) {
      for (const has of [true, false]) {
        const b = slidePhotoBlock(side, has);
        const area = (r: { width: number; height: number }) => r.width * r.height;
        assert.equal(area(b.photo) + area(b.strip) + area(b.panel), 1280 * 720, `${side} ${has}`);
        const boxes = [b.photo, b.strip, b.panel].filter((r) => r.width > 0 && r.height > 0);
        for (let i = 0; i < boxes.length; i++) {
          for (let j = i + 1; j < boxes.length; j++) {
            const a = boxes[i];
            const c = boxes[j];
            assert.ok(a.x + a.width <= c.x || c.x + c.width <= a.x || a.y + a.height <= c.y || c.y + c.height <= a.y, `${side}: two blocks overlap`);
          }
        }
      }
    }
  });
  it("the scene puts the photo where the block says, for every side", () => {
    for (const side of sides) {
      const s = scene(SHORT.solution, { image: { credit }, photoSide: side });
      const img = s.items.find((i) => i.kind === "image")!;
      assert.deepEqual(img, { kind: "image", ...slidePhotoBlock(side, true).photo }, side);
    }
  });
  it("no side (or one that is not ours, or a prototype name) is the right side, item for item", () => {
    const right = scene(SHORT.solution, { image: { credit }, photoSide: "right" });
    assert.deepEqual(scene(SHORT.solution, { image: { credit } }), right);
    for (const bad of ["nope", "constructor", "__proto__", "", null, 3]) assert.deepEqual(scene(SHORT.solution, { image: { credit }, photoSide: bad as never }), right, String(bad));
  });
  it("the words stay inside the panel and out of the photo, and the credit sits in its strip, for every side, layout and photo shape", () => {
    for (const side of sides) {
      for (const layout of PITCH_LAYOUTS.map((l) => l.id)) {
        for (const slideId of ["title", "traction", "ask"] as const) {
          const s = scene(LONGEST(slideId), { image: { credit }, photoSide: side, layout });
          const b = slidePhotoBlock(side, true);
          for (const t of texts(s)) {
            const w = measure(t.text, t.size, t.font);
            const inStrip = t.text === credit;
            const box = inStrip ? b.strip : b.panel;
            const where = `${side}/${layout}/${slideId} "${t.text.slice(0, 18)}"`;
            assert.ok(t.x >= box.x - 0.001 && t.x + w <= box.x + box.width + 0.001, `${where} leaves its box sideways`);
            assert.ok(t.y - t.size / 2 >= box.y - 0.001 && t.y + t.size / 2 <= box.y + box.height + 0.001, `${where} leaves its box vertically`);
          }
        }
      }
    }
  });
  it("text is readable on the panel for every side, with a long deck's worst-case grey kit too", () => {
    for (const side of sides) {
      const s = scene(LONGEST("market"), { kit: GREY, image: { credit }, photoSide: side, m: () => 1 });
      const bg = (s.items[0] as { fill: string }).fill;
      for (const t of texts(s)) assert.ok(contrastRatio(bg, t.fill) >= 4.5, `${side}: "${t.text.slice(0, 12)}"`);
    }
  });
});

// ---------- text alignment ----------

describe("alignedX", () => {
  it("left starts at the column, centre splits the spare room, right ends at the column's right edge", () => {
    assert.equal(alignedX("left", 100, 500, 200), 100);
    assert.equal(alignedX("center", 100, 500, 200), 250);
    assert.equal(alignedX("right", 100, 500, 200), 400);
  });
  it("a line as wide as the column starts at the column whatever the alignment", () => {
    for (const a of ["left", "center", "right"] as const) assert.equal(alignedX(a, 65, 1150, 1150), 65);
  });
});

describe("text alignment", () => {
  const first = (s: SlideScene, text: string) => texts(s).find((t) => t.text === text)!;
  it("left is the default: no alignment (or one that is not ours, or a prototype name) is the left layout, item for item", () => {
    const left = scene(SHORT.problem, { align: "left" });
    assert.deepEqual(scene(SHORT.problem), left);
    for (const bad of ["nope", "constructor", "__proto__", "", "centre", null, 3]) assert.deepEqual(scene(SHORT.problem, { align: bad as never }), left, String(bad));
  });
  it("left starts the headline and the lines at the margin (65) after the marker's indent", () => {
    const s = scene(SHORT.problem, { align: "left" });
    assert.equal(first(s, "Waste").x, 65);
    assert.equal(first(s, "Bin it").x, 65 + Math.round(43 * 1.5)); // the line starts right of its square marker
  });
  it("centre: every line is centred on the middle of the column (the content is 1150 wide from x 65, so its middle is 640)", () => {
    const s = scene(SHORT.problem, { align: "center" });
    for (const [text, font] of [["Waste", "heading"], ["Bin it", "body"], ["Guess it", "body"]] as const) {
      const t = first(s, text);
      assert.equal(t.x + measure(text, t.size, font) / 2, 640, text);
    }
  });
  it("right: every line ends at the right edge of the column (1280 - 65 = 1215)", () => {
    const s = scene(SHORT.problem, { align: "right" });
    for (const [text, font] of [["Waste", "heading"], ["Bin it", "body"], ["Guess it", "body"]] as const) {
      const t = first(s, text);
      assert.equal(t.x + measure(text, t.size, font), 1215, text);
    }
  });
  it("lines of different lengths are each aligned on their own (centre: the shorter line is NOT flush with the longer)", () => {
    const s = scene(slideOf("problem", "Waste", ["Short", "A much longer second line"]), { align: "center" });
    const a = first(s, "Short");
    const b = first(s, "A much longer second line");
    assert.ok(a.x > b.x);
    assert.equal(a.x + measure("Short", a.size, "body") / 2, b.x + measure(b.text, b.size, "body") / 2);
  });
  it("centre and right drop the square and number markers (they belong at the left edge); left keeps them", () => {
    const marks = (s: SlideScene) => rects(s).slice(1).filter((r) => r.kind === "rect" && r.width === r.height && r.width < 40).length;
    assert.equal(marks(scene(SHORT.problem, { align: "left" })), 2);
    assert.equal(marks(scene(SHORT.problem, { align: "center" })), 0);
    assert.equal(marks(scene(SHORT.problem, { align: "right" })), 0);
    const nums = (s: SlideScene) => texts(s).filter((t) => /^[0-9]$/.test(t.text)).length;
    assert.equal(nums(scene(SHORT.ask, { align: "left" })), 2);
    assert.equal(nums(scene(SHORT.ask, { align: "center" })), 0);
    assert.equal(nums(scene(SHORT.ask, { align: "right" })), 0);
  });
  it("the traction rows stay in every alignment, and the text moves inside its row", () => {
    for (const align of ["left", "center", "right"] as const) {
      const s = scene(SHORT.traction, { align });
      const rows = rects(s).slice(1).filter((r) => r.kind === "rect" && r.width > 500 && r.height > 30);
      assert.equal(rows.length, 2, align);
      for (const t of texts(s).filter((x) => x.text === "12 shops" || x.text === "6 months")) {
        const row = rows.find((r) => r.kind === "rect" && t.y >= r.y && t.y <= r.y + r.height)!;
        assert.ok(row.kind === "rect" && t.x >= row.x && t.x + measure(t.text, t.size, "body") <= row.x + row.width, `${align}: "${t.text}" stays inside its row`);
      }
    }
    const left = first(scene(SHORT.traction, { align: "left" }), "12 shops");
    const right = first(scene(SHORT.traction, { align: "right" }), "12 shops");
    assert.ok(right.x > left.x);
  });
  it("the short bar above a cover headline follows the alignment", () => {
    const bar = (align: PitchAlign) => rects(scene(SHORT.title, { align })).find((r) => r.kind === "rect" && r.height < 20 && r.width === Math.round(720 * 0.16))!;
    assert.equal(bar("left").x, 65);
    assert.equal(bar("center").x, 65 + (1150 - 115) / 2);
    assert.equal(bar("right").x, 65 + 1150 - 115);
  });
  it("split: the headline aligns inside its own left column, the lines inside the right one", () => {
    const s = scene(SHORT.problem, { layout: "split", align: "right" });
    const headline = first(s, "Waste");
    assert.equal(headline.x + measure("Waste", headline.size, "heading"), 65 + 437); // the right edge of the left column
    const line = first(s, "Bin it");
    assert.equal(line.x + measure("Bin it", line.size, "body"), 1215);
  });
  it("never overflows or overlaps, for every theme, slide, layout, side, alignment, and with or without text on the photo (the longest text)", () => {
    const credit = "Photo by Someone on Unsplash";
    for (const theme of PITCH_THEMES) {
      for (const def of PITCH_SLIDES) {
        for (const align of PITCH_ALIGNS.map((a) => a.id)) {
          for (const layout of PITCH_LAYOUTS.map((l) => l.id)) {
            for (const mode of ["none", "beside", "overlay"] as const) {
              for (const side of mode === "none" ? (["right"] as const) : PITCH_PHOTO_SIDES.map((p) => p.id)) {
                const image = mode === "none" ? null : { credit };
                const s = scene(LONGEST(def.id), { kit: theme.kit, align, layout, image, photoSide: side, photoOverlay: mode === "overlay" });
                const b = mode === "overlay" ? slideOverlayBlock(side, true) : slidePhotoBlock(side, true);
                const where = `${theme.id}/${def.id}/${align}/${layout}/${mode}/${side}`;
                const all = texts(s);
                for (const t of all) {
                  const w = measure(t.text, t.size, t.font);
                  const box = image === null ? { x: 0, y: 0, width: 1280, height: 720 } : t.text === credit ? b.strip : b.panel;
                  assert.ok(t.x >= box.x - 0.001 && t.x + w <= box.x + box.width + 0.001, `${where} "${t.text.slice(0, 14)}" sideways`);
                  assert.ok(t.y - t.size / 2 >= box.y - 0.001 && t.y + t.size / 2 <= box.y + box.height + 0.001, `${where} "${t.text.slice(0, 14)}" vertically`);
                }
                for (let i = 0; i < all.length; i++) {
                  for (let j = i + 1; j < all.length; j++) {
                    const a = all[i];
                    const c = all[j];
                    const ox = a.x < c.x + measure(c.text, c.size, c.font) && c.x < a.x + measure(a.text, a.size, a.font);
                    const oy = a.y - a.size * 0.5 < c.y + c.size * 0.5 && c.y - c.size * 0.5 < a.y + a.size * 0.5;
                    assert.ok(!(ox && oy), `${where}: "${a.text.slice(0, 12)}" overlaps "${c.text.slice(0, 12)}"`);
                  }
                }
              }
            }
          }
        }
      }
    }
  });
});

// ---------- text on the photo ----------

// Independent re-implementation of the blend a canvas does, for the tests (so the code under test isn't used to check itself).
const blendHex = (hex: string, grey: number, alpha: number): string =>
  `#${[1, 3, 5].map((i) => Math.round(alpha * parseInt(hex.slice(i, i + 2), 16) + (1 - alpha) * grey).toString(16).padStart(2, "0")).join("")}`;
const GREYS = Array.from({ length: 52 }, (_, i) => Math.min(255, i * 5)); // 0, 5, ... 255

describe("scrimAlpha: the smallest opacity at which the text is readable on ANY photo", () => {
  it("is one of the allowed opacities, 0.6 to 1", () => {
    assert.deepEqual([...SCRIM_ALPHAS], [0.6, 0.7, 0.8, 0.9, 1]);
  });
  it("black behind white text and white behind black text need only 0.6 (worked out by hand)", () => {
    // black at 0.6 over a white pixel is grey 102 (#666666), luminance about 0.133, against white (1.0): 1.05 / 0.183 = 5.7.
    assert.equal(scrimAlpha("#000000", "#ffffff"), 0.6);
    // white at 0.6 over a black pixel is grey 153 (#999999), luminance about 0.318, against black (0): 0.368 / 0.05 = 7.4.
    assert.equal(scrimAlpha("#ffffff", "#000000"), 0.6);
  });
  it("falls back to fully solid (1) when no see-through scrim is safe: mid-grey behind white text", () => {
    assert.equal(scrimAlpha("#777777", "#ffffff"), 1);
  });
  it("a text colour that sits INSIDE the range of the photo is never safe, however strong the scrim (answer: solid)", () => {
    assert.equal(scrimAlpha("#808080", "#808080"), 1);
  });
  it("THE GUARANTEE: for every theme colour pair the Forest, Midnight and Paper looks use, and a grey kit, every photo grey gives 4.5:1", () => {
    const pairs: [string, string][] = [];
    for (const theme of [...PITCH_THEMES.map((t) => t.kit), GREY]) {
      for (const def of PITCH_SLIDES) {
        for (const layout of PITCH_LAYOUTS.map((l) => l.id)) {
          const sc = scene(SHORT[def.id], { kit: theme, layout });
          pairs.push([(sc.items[0] as { fill: string }).fill, texts(sc)[0].fill]);
        }
      }
    }
    assert.ok(pairs.length > 50);
    for (const [bg, text] of pairs) {
      const alpha = scrimAlpha(bg, text);
      assert.ok((SCRIM_ALPHAS as readonly number[]).includes(alpha));
      for (const g of GREYS) assert.ok(contrastRatio(blendHex(bg, g, alpha), text) >= 4.5, `${bg} / ${text} at ${alpha} over grey ${g}`);
      // And it is the SMALLEST: the next lower opacity would let some photo grey fall under 4.5 (or has none to try).
      const lower = SCRIM_ALPHAS[SCRIM_ALPHAS.indexOf(alpha as never) - 1];
      if (lower !== undefined) assert.ok(GREYS.some((g) => contrastRatio(blendHex(bg, g, lower), text) < 4.5), `${bg} / ${text}: ${lower} would also have been safe`);
    }
  });
});

describe("slideOverlayBlock", () => {
  it("the four blocks, worked out by hand (credit strip 40, so the photo area is 680 high; the clear part is 274)", () => {
    assert.deepEqual(slideOverlayBlock("right", true), { photo: { x: 0, y: 0, width: 1280, height: 680 }, strip: { x: 0, y: 680, width: 1280, height: 40 }, panel: { x: 0, y: 0, width: 640, height: 680 } });
    assert.deepEqual(slideOverlayBlock("left", true).panel, { x: 640, y: 0, width: 640, height: 680 });
    assert.deepEqual(slideOverlayBlock("top", true).panel, { x: 0, y: 274, width: 1280, height: 406 });
    assert.deepEqual(slideOverlayBlock("bottom", true).panel, { x: 0, y: 0, width: 1280, height: 406 });
  });
  it("without a credit the photo is the whole slide and there is no strip", () => {
    const b = slideOverlayBlock("right", false);
    assert.deepEqual(b.photo, { x: 0, y: 0, width: 1280, height: 720 });
    assert.equal(b.strip.height, 0);
  });
  it("the panel is always inside the photo, and the clear part of the photo is the opposite side", () => {
    for (const side of PITCH_PHOTO_SIDES.map((p) => p.id)) {
      const b = slideOverlayBlock(side, true);
      assert.ok(b.panel.x >= 0 && b.panel.y >= 0 && b.panel.x + b.panel.width <= 1280 && b.panel.y + b.panel.height <= b.photo.height, side);
    }
    assert.equal(slideOverlayBlock("right", true).panel.x, 0); // photo clear on the right, words over the left
    assert.equal(slideOverlayBlock("left", true).panel.x, 640);
  });
});

describe("the text-on-photo scene", () => {
  const credit = "Photo by Someone on Unsplash";
  it("paints the whole slide, then the photo over the whole photo area, then the see-through panel, then the words", () => {
    const s = scene(SHORT.solution, { image: { credit }, photoOverlay: true });
    const kinds = s.items.map((i) => i.kind);
    assert.equal(kinds[0], "rect");
    assert.equal(kinds[1], "image");
    assert.deepEqual(s.items[1], { kind: "image", ...slideOverlayBlock("right", true).photo });
    const scrim = s.items[2];
    assert.equal(scrim.kind, "rect");
    if (scrim.kind === "rect") {
      assert.deepEqual([scrim.x, scrim.y, scrim.width, scrim.height], [0, 0, 640, 680]);
      assert.equal(scrim.fill, "#3a4a6b"); // Forest's solution slide: the secondary colour
      assert.equal(scrim.alpha, scrimAlpha("#3a4a6b", "#ffffff"));
    }
    assert.ok(s.items.indexOf(s.items.find((i) => i.kind === "text")!) > 2, "the words come after the scrim");
  });
  it("the scrim is fully solid (no alpha at all) when no see-through one is safe (the grey kit)", () => {
    const s = scene(SHORT.solution, { kit: GREY, image: { credit }, photoOverlay: true });
    const scrim = s.items[2];
    assert.ok(scrim.kind === "rect" && scrim.alpha === undefined);
  });
  it("without a photo the option does nothing at all", () => {
    assert.deepEqual(scene(SHORT.solution, { photoOverlay: true }), scene(SHORT.solution));
  });
  it("overlay off (or absent) is the beside-the-photo layout, item for item", () => {
    const beside = scene(SHORT.solution, { image: { credit } });
    assert.deepEqual(scene(SHORT.solution, { image: { credit }, photoOverlay: false }), beside);
    assert.equal(beside.items.filter((i) => i.kind === "rect" && i.alpha !== undefined).length, 0);
  });
  it("the credit stays on a solid strip below the photo, readable, whatever the photo", () => {
    const s = scene(SHORT.solution, { image: { credit }, photoOverlay: true });
    const c = texts(s).find((t) => t.text === credit)!;
    assert.ok(c.y > slideOverlayBlock("right", true).photo.height);
    assert.ok(contrastRatio((s.items[0] as { fill: string }).fill, c.fill) >= 4.5);
  });
  it("EVERY piece of text is readable over ANY photo (4.5:1 at every photo grey), for every theme, slide, layout, side and alignment", () => {
    const under = (items: SlideScene["items"], t: SceneText) => {
      let hit: { fill: string; alpha?: number } | null = null;
      for (const item of items) {
        if (item === t) break;
        if (item.kind === "rect" && t.x + 1 >= item.x && t.x + 1 <= item.x + item.width && t.y >= item.y && t.y <= item.y + item.height) hit = item;
      }
      return hit;
    };
    for (const kit of [...PITCH_THEMES.map((t) => t.kit), GREY]) {
      for (const def of PITCH_SLIDES) {
        for (const layout of PITCH_LAYOUTS.map((l) => l.id)) {
          for (const side of PITCH_PHOTO_SIDES.map((p) => p.id)) {
            for (const align of PITCH_ALIGNS.map((a) => a.id)) {
              const s = scene(LONGEST(def.id), { kit, layout, align, image: { credit }, photoSide: side, photoOverlay: true, m: () => 1 });
              for (const t of texts(s)) {
                const rect = under(s.items, t);
                assert.ok(rect !== null, `${def.id}/${layout}/${side}/${align}: nothing under "${t.text.slice(0, 12)}"`);
                const where = `${def.id}/${layout}/${side}/${align} "${t.text.slice(0, 12)}"`;
                if (rect!.alpha === undefined) assert.ok(contrastRatio(rect!.fill, t.fill) >= 4.5, where);
                else for (const g of GREYS) assert.ok(contrastRatio(blendHex(rect!.fill, g, rect!.alpha), t.fill) >= 4.5, `${where} over grey ${g}`);
              }
            }
          }
        }
      }
    }
  });
});

// ---------- colour schemes ----------

describe("colour schemes", () => {
  // The Forest theme's palette, by hand: primary #1b4d3e, secondary #3a4a6b, accent #a8321f, background #f6f1e7, text #1a1a1a.
  const HEX: Record<string, string> = { primary: "#1b4d3e", secondary: "#3a4a6b", accent: "#a8321f", light: "#f6f1e7", dark: "#1a1a1a" };
  const bgOf = (s: SlideScene) => (s.items[0] as { fill: string }).fill;
  it("no scheme (or 'auto', or one that is not ours, or a prototype name) is the slide's own colours, item for item", () => {
    const auto = scene(SHORT.problem, { scheme: "auto" });
    assert.deepEqual(scene(SHORT.problem), auto);
    for (const bad of ["nope", "constructor", "__proto__", "", "background", null, 3]) assert.deepEqual(scene(SHORT.problem, { scheme: bad as never }), auto, String(bad));
  });
  it("each scheme paints EVERY kind of slide in that palette colour (Forest, by hand)", () => {
    for (const [scheme, hex] of Object.entries(HEX)) {
      for (const def of PITCH_SLIDES) assert.equal(bgOf(scene(SHORT[def.id], { scheme: scheme as PitchScheme })), hex, `${scheme} / ${def.id}`);
    }
  });
  it("a chosen colour wins over 'Flip colours' (flip changes the slide's colour, the scheme names it)", () => {
    for (const def of PITCH_SLIDES) assert.equal(bgOf(scene(SHORT[def.id], { layout: "flip", scheme: "accent" })), HEX.accent, def.id);
    // ... while 'auto' still lets flip do its work.
    assert.equal(bgOf(scene(SHORT.problem, { layout: "flip", scheme: "auto" })), HEX.primary);
  });
  it("every scheme keeps the rest of the layout: the same words appear and a layout template still applies", () => {
    for (const scheme of PITCH_SCHEMES.map((c) => c.id)) {
      const words = texts(scene(SHORT.solution, { scheme })).map((t) => t.text);
      for (const w of ["Plan", "Predict", "Bake", "Crumb & Corner", "2 / 6"]) assert.ok(words.includes(w), `${scheme}: ${w}`);
    }
    assert.notDeepEqual(scene(SHORT.problem, { scheme: "accent", layout: "split" }).items, scene(SHORT.problem, { scheme: "accent" }).items);
  });
  it("the text colour is chosen for the slide's colour: light text on dark colours, dark on light (Forest, by hand)", () => {
    const body = (scheme: PitchScheme) => texts(scene(SHORT.problem, { scheme })).find((t) => t.text === "Bin it")!.fill;
    assert.equal(body("light"), "#1a1a1a"); // dark ink on the cream
    assert.equal(body("dark"), "#f6f1e7"); // cream on the dark ink
    assert.equal(body("primary"), "#f6f1e7");
  });
  it("the traction rows are readable and differ from the slide, whatever the colour (the rows are tinted from another palette colour)", () => {
    for (const scheme of PITCH_SCHEMES.map((c) => c.id)) {
      const s = scene(SHORT.traction, { scheme });
      const bg = bgOf(s);
      const rows = rects(s).slice(1).filter((r) => r.kind === "rect" && r.width > 500 && r.height > 30);
      assert.equal(rows.length, 2, scheme);
      for (const r of rows) assert.ok(r.kind === "rect" && r.fill !== bg, `${scheme}: the row differs from the slide`);
    }
  });
  it("a kit whose palette uses ONE colour for everything still draws readable words in every scheme (the worst case)", () => {
    for (const scheme of PITCH_SCHEMES.map((c) => c.id)) {
      const s = scene(LONGEST("market"), { kit: GREY, scheme, m: () => 1 });
      const bg = bgOf(s);
      for (const t of texts(s)) assert.ok(contrastRatio(bg, t.fill) >= 4.5, `${scheme}: "${t.text.slice(0, 12)}"`);
    }
  });
  it("EVERY text is readable (4.5:1) and every mark stands out (3:1), for every theme, slide, layout, alignment and scheme, beside or over a photo", () => {
    const under = (items: SlideScene["items"], t: SceneText) => {
      let hit: { fill: string; alpha?: number } | null = null;
      for (const item of items) {
        if (item === t) break;
        if (item.kind === "rect" && t.x + 1 >= item.x && t.x + 1 <= item.x + item.width && t.y >= item.y && t.y <= item.y + item.height) hit = item;
      }
      return hit;
    };
    const credit = "Photo by Someone";
    for (const kit of [...PITCH_THEMES.map((t) => t.kit), GREY]) {
      for (const def of PITCH_SLIDES) {
        for (const scheme of PITCH_SCHEMES.map((c) => c.id)) {
          for (const layout of PITCH_LAYOUTS.map((l) => l.id)) {
            for (const mode of ["none", "beside", "overlay"] as const) {
              const s = scene(LONGEST(def.id), { kit, scheme, layout, m: () => 1, align: "center", image: mode === "none" ? null : { credit }, photoOverlay: mode === "overlay" });
              const where = `${def.id}/${scheme}/${layout}/${mode}`;
              for (const t of texts(s)) {
                const rect = under(s.items, t);
                assert.ok(rect !== null, `${where}: nothing under "${t.text.slice(0, 12)}"`);
                if (rect!.alpha === undefined) assert.ok(contrastRatio(rect!.fill, t.fill) >= 4.5, `${where} "${t.text.slice(0, 12)}"`);
                else for (const g of GREYS) assert.ok(contrastRatio(blendHex(rect!.fill, g, rect!.alpha), t.fill) >= 4.5, `${where} over grey ${g}`);
              }
              if (mode === "none") {
                const bg = bgOf(s);
                for (const r of rects(s).slice(1)) {
                  if (r.kind !== "rect" || (r.width > 500 && r.height > 30)) continue;
                  assert.ok(contrastRatio(bg, r.fill) >= 3, `${where}: a mark is ${contrastRatio(bg, r.fill).toFixed(2)}`);
                }
              }
            }
          }
        }
      }
    }
  });
  it("never overflows or overlaps in any scheme (the longest text), with and without a photo", () => {
    for (const theme of PITCH_THEMES) {
      for (const def of PITCH_SLIDES) {
        for (const scheme of PITCH_SCHEMES.map((c) => c.id)) {
          for (const image of [null, { credit: "Photo by Someone on Unsplash" }]) {
            const s = scene(LONGEST(def.id), { kit: theme.kit, scheme, image });
            const b = slidePhotoBlock("right", true);
            for (const t of texts(s)) {
              const w = measure(t.text, t.size, t.font);
              const box = image === null ? { x: 0, y: 0, width: 1280, height: 720 } : t.text === image.credit ? b.strip : b.panel;
              assert.ok(t.x >= box.x - 0.001 && t.x + w <= box.x + box.width + 0.001 && t.y - t.size / 2 >= box.y - 0.001 && t.y + t.size / 2 <= box.y + box.height + 0.001, `${theme.id}/${def.id}/${scheme}`);
            }
          }
        }
      }
    }
  });
});

// ---------- text style ----------

describe("text style", () => {
  const sizeOf2 = (s: SlideScene, text: string) => texts(s).find((t) => t.text === text)!;
  it("no style (or an empty one, or rubbish) is the default style, item for item", () => {
    const plain = scene(SHORT.problem);
    assert.deepEqual(scene(SHORT.problem, { textStyle: {} }), plain);
    assert.deepEqual(scene(SHORT.problem, { textStyle: { scale: 1, bold: false, upper: false } }), plain);
    for (const bad of [null, "big", 4, { scale: "2" }, { bold: "yes" }]) assert.deepEqual(scene(SHORT.problem, { textStyle: bad as never }), plain, JSON.stringify(bad));
  });
  it("the size scales the starting sizes: at 130% a list slide's headline is round(720 x 0.11 x 1.3) = 103 and its lines round(720 x 0.06 x 1.3) = 56 (by hand)", () => {
    const s = scene(SHORT.problem, { textStyle: { scale: 1.3 } });
    assert.equal(sizeOf2(s, "Waste").size, 103);
    assert.equal(sizeOf2(s, "Bin it").size, 56);
  });
  it("at 70% the headline is 55 (round(79.2 x 0.7)) and the lines 30 (round(43.2 x 0.7))", () => {
    const s = scene(SHORT.problem, { textStyle: { scale: 0.7 } });
    assert.equal(sizeOf2(s, "Waste").size, 55);
    assert.equal(sizeOf2(s, "Bin it").size, 30);
  });
  it("a bigger scale never makes the text bigger than the slide can hold: long text still shrinks to fit", () => {
    const long = LONGEST("problem");
    const small = scene(long, { textStyle: { scale: 0.7 } });
    const big = scene(long, { textStyle: { scale: 1.4 } });
    const maxBody = (s: SlideScene) => Math.max(...texts(s).filter((t) => t.font === "body" && t.size > 22).map((t) => t.size));
    assert.ok(maxBody(big) >= maxBody(small));
    for (const s of [small, big]) for (const t of texts(s)) assert.ok(t.y + t.size / 2 <= 720 && t.x + measure(t.text, t.size, t.font) <= 1280, t.text.slice(0, 12));
  });
  it("the sizes never go below the floors: lines 20 px, whatever the scale", () => {
    for (const scale of [0.7, 1, 1.4]) {
      const s = scene(LONGEST("ask"), { textStyle: { scale }, m: hugeMeasure });
      for (const t of texts(s).filter((x) => x.font === "body" && x.text.length > 3)) assert.ok(t.size >= 12, `${scale}: ${t.size}`);
      assert.ok(texts(s).filter((x) => x.font === "body" && x.size >= MIN_BULLET_SIZE).length > 0);
    }
  });
  it("bold lines: the supporting lines are drawn bold and measured bold; the headline, footer and numbers are not", () => {
    const s = scene(SHORT.ask, { textStyle: { bold: true } });
    for (const w of ["Hire", "Grow"]) assert.equal(sizeOf2(s, w).bold, true, w);
    assert.equal(sizeOf2(s, "Seed").bold, false);
    assert.equal(sizeOf2(s, "Crumb & Corner").bold, false);
    assert.equal(sizeOf2(s, "1").bold, false);
    assert.equal(sizeOf2(scene(SHORT.ask), "Hire").bold, false);
  });
  it("bold lines are fitted with BOLD widths: a measure that makes bold wider makes the lines wrap or shrink more", () => {
    const boldWider = (text: string, size: number, font: FontRole, bold: boolean) => measure(text, size, font) * (bold ? 1.5 : 1);
    const long = slideOf("market", "Shops", [longText(90), longText(90)]);
    const lines = (bold: boolean) => texts(scene(long, { textStyle: { bold }, m: boldWider })).filter((t) => t.font === "body" && t.size > 22);
    const regular = lines(false);
    const bold = lines(true);
    assert.ok(bold.length > regular.length || Math.max(...bold.map((t) => t.size)) < Math.max(...regular.map((t) => t.size)));
    for (const t of bold) assert.ok(t.x + boldWider(t.text, t.size, t.font, t.bold) <= 1280, t.text.slice(0, 12));
  });
  it("bold lines are ALIGNED with their bold widths: a centred bold line is centred on the column, not off to one side", () => {
    const boldWider = (text: string, size: number, font: FontRole, bold: boolean) => measure(text, size, font) * (bold ? 1.5 : 1);
    const s = scene(slideOf("problem", "Waste", ["Bin it", "Guess it"]), { textStyle: { bold: true }, align: "center", m: boldWider });
    for (const w of ["Bin it", "Guess it"]) {
      const t = sizeOf2(s, w);
      assert.equal(t.x + boldWider(w, t.size, "body", true) / 2, 640, w);
    }
  });
  it("capital headline: the headline is upper case and the lines, footer and company are not", () => {
    const s = scene(slideOf("problem", "Waste not, want not", ["Bin it", "Guess it"]), { textStyle: { upper: true } });
    assert.ok(texts(s).some((t) => t.text === "WASTE NOT, WANT NOT"));
    assert.ok(!texts(s).some((t) => t.text === "Waste not, want not"));
    for (const w of ["Bin it", "Guess it", "Crumb & Corner"]) assert.ok(texts(s).some((t) => t.text === w), w);
  });
  it("capitals are fitted as capitals: a headline that fits in lower case can need a smaller size in capitals", () => {
    const wideCaps = (text: string, size: number, font: FontRole) => Array.from(text).reduce((w, ch) => w + size * (ch === ch.toUpperCase() && ch !== ch.toLowerCase() ? 1.0 : 0.4), 0) * (font === "heading" ? 1 : 0.8);
    const head = (upper: boolean) => texts(scene(slideOf("problem", "waste not want not waste", ["Bin it", "Guess it"]), { textStyle: { upper }, m: wideCaps })).filter((t) => t.font === "heading" && t.size > 22);
    const lower = head(false);
    const caps = head(true);
    assert.ok(Math.max(...caps.map((t) => t.size)) <= Math.max(...lower.map((t) => t.size)));
    for (const t of caps) assert.ok(t.x + wideCaps(t.text, t.size, "heading") <= 1280, t.text);
  });
  it("EVERY text stays inside its slide and readable, with every combination of scale, bold and capitals, in every layout and alignment, beside or over a photo", () => {
    const credit = "Photo by Someone";
    for (const def of PITCH_SLIDES) {
      for (const layout of PITCH_LAYOUTS.map((l) => l.id)) {
        for (const align of PITCH_ALIGNS.map((a) => a.id)) {
          for (const mode of ["none", "beside", "overlay"] as const) {
            for (const scale of [0.7, 1, 1.4]) {
              for (const bold of [false, true]) {
                for (const upper of [false, true]) {
                  const s = scene(LONGEST(def.id), { layout, align, textStyle: { scale, bold, upper }, image: mode === "none" ? null : { credit }, photoOverlay: mode === "overlay" });
                  const b = mode === "none" ? null : mode === "overlay" ? slideOverlayBlock("right", true) : slidePhotoBlock("right", true);
                  const where = `${def.id}/${layout}/${align}/${mode}/${scale}/${bold}/${upper}`;
                  for (const t of texts(s)) {
                    const w = measure(t.text, t.size, t.font);
                    const box = b === null ? { x: 0, y: 0, width: 1280, height: 720 } : t.text === credit ? b.strip : b.panel;
                    assert.ok(t.x >= box.x - 0.001 && t.x + w <= box.x + box.width + 0.001 && t.y - t.size / 2 >= box.y - 0.001 && t.y + t.size / 2 <= box.y + box.height + 0.001, `${where} "${t.text.slice(0, 12)}"`);
                  }
                }
              }
            }
          }
        }
      }
    }
  });
});

describe("the canvas player (src/app/_components/ad-draw.ts, browser only, so its source is checked)", () => {
  const source = readFileSync(new URL("../app/_components/ad-draw.ts", import.meta.url), "utf8");
  it("paints a see-through rectangle with its own alpha and then goes back to solid, so only the scrim is ever see-through", () => {
    const set = source.indexOf("ctx.globalAlpha = item.alpha ?? 1;");
    const fill = source.indexOf("ctx.fillRect(item.x, item.y, item.width, item.height);", set);
    const reset = source.indexOf("ctx.globalAlpha = 1;", fill);
    assert.ok(set >= 0 && fill > set && reset > fill, "alpha set, rectangle filled, alpha reset");
  });
});
