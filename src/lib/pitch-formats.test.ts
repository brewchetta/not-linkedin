// Tests for src/lib/pitch-formats.ts: the six slides, the limits and the built-in themes. Policy numbers are pinned as literals
// (changing a limit should be a deliberate act).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_PITCH_ASK,
  MAX_PITCH_COMPANY,
  MAX_PITCH_MARKET,
  MAX_PITCH_PROBLEM,
  MAX_PITCH_SOLUTION,
  MAX_PITCH_TONE,
  MAX_PITCH_TRACTION,
  MAX_PITCH_WHAT,
  MAX_SLIDE_BULLET,
  MAX_SLIDE_HEADLINE,
  MIN_SLIDE_BULLET,
  MIN_SLIDE_HEADLINE,
  PITCH_FIELDS,
  PITCH_LAYOUTS,
  DEFAULT_PITCH_LAYOUT,
  pitchLayoutById,
  PITCH_PHOTO_SIDES,
  DEFAULT_PHOTO_SIDE,
  pitchPhotoSideById,
  PITCH_ALIGNS,
  DEFAULT_ALIGN,
  pitchAlignById,
  PITCH_SCHEMES,
  DEFAULT_SCHEME,
  pitchSchemeById,
  MIN_TEXT_SCALE,
  MAX_TEXT_SCALE,
  TEXT_SCALE_STEP,
  DEFAULT_TEXT_STYLE,
  cleanTextStyle,
  KIT_FONTS_ID,
  kitWithFonts,
  PITCH_SLIDES,
  PITCH_SLIDE_COUNT,
  PITCH_SLIDE_IDS,
  PITCH_TEMPORARY_NOTE,
  PITCH_THEMES,
  SLIDE_HEIGHT,
  SLIDE_WIDTH,
  pitchSlideById,
  pitchThemeById,
} from "./pitch-formats.ts";
import { FONT_PAIRINGS, PALETTE_ROLES, parseBrandKit } from "./creative-brief.ts";

describe("the slides", () => {
  it("are the six slides of a pitch, in this order", () => {
    assert.deepEqual([...PITCH_SLIDE_IDS], ["title", "problem", "solution", "market", "traction", "ask"]);
    assert.equal(PITCH_SLIDE_COUNT, 6);
  });
  it("have the line counts the layouts are built for", () => {
    assert.deepEqual(
      PITCH_SLIDES.map((s) => [s.id, s.minBullets, s.maxBullets]),
      [["title", 1, 1], ["problem", 2, 4], ["solution", 2, 4], ["market", 2, 4], ["traction", 2, 4], ["ask", 2, 4]],
    );
  });
  it("look up by id, and a made-up id (or a prototype name) finds nothing", () => {
    assert.equal(pitchSlideById("market")?.label, "Market");
    for (const bad of ["nope", "constructor", "__proto__", "", 3, null, undefined]) assert.equal(pitchSlideById(bad), undefined);
  });
  it("are drawn at 1280 x 720 (16:9)", () => {
    assert.equal(SLIDE_WIDTH, 1280);
    assert.equal(SLIDE_HEIGHT, 720);
  });
});

describe("the limits", () => {
  it("are pinned", () => {
    assert.deepEqual(
      [MAX_PITCH_COMPANY, MAX_PITCH_WHAT, MAX_PITCH_PROBLEM, MAX_PITCH_SOLUTION, MAX_PITCH_MARKET, MAX_PITCH_TRACTION, MAX_PITCH_ASK, MAX_PITCH_TONE],
      [40, 200, 200, 200, 150, 200, 150, 100],
    );
    assert.deepEqual([MIN_SLIDE_HEADLINE, MAX_SLIDE_HEADLINE, MIN_SLIDE_BULLET, MAX_SLIDE_BULLET], [3, 60, 3, 90]);
  });
  it("the brief's company limit is a brand kit's name limit (a kit's name always fits)", () => {
    assert.equal(MAX_PITCH_COMPANY, 40);
  });
  it("the form field names are fixed", () => {
    assert.deepEqual(Object.values(PITCH_FIELDS), ["company", "what", "problem", "solution", "market", "traction", "ask", "tone"]);
  });
  it("the temporary note says decks are temporary, not saved, and points at the PDF", () => {
    assert.match(PITCH_TEMPORARY_NOTE, /temporary/);
    assert.match(PITCH_TEMPORARY_NOTE, /PDF/);
    assert.match(PITCH_TEMPORARY_NOTE, /don't save/);
  });
});

describe("the built-in themes", () => {
  it("are three, with distinct ids", () => {
    assert.deepEqual(PITCH_THEMES.map((t) => t.id), ["forest", "midnight", "paper"]);
  });
  it("each is a brand kit that passes the same validator as a person's own kit (so the drawing code can trust it)", () => {
    for (const t of PITCH_THEMES) {
      const result = parseBrandKit({
        name: t.kit.name,
        tagline: t.kit.tagline,
        voice_notes: t.kit.voice,
        palette: t.kit.palette,
        font_pairing: t.kit.fonts.id,
      });
      assert.ok(result.ok, `${t.id}: ${result.ok ? "" : result.error}`);
      if (result.ok) assert.deepEqual(result.kit, t.kit, `${t.id}: the validator returns the same kit`);
      assert.deepEqual(t.kit.palette.map((c) => c.role), [...PALETTE_ROLES], t.id);
      assert.ok(FONT_PAIRINGS.some((f) => f.id === t.kit.fonts.id && f.heading === t.kit.fonts.heading && f.body === t.kit.fonts.body), `${t.id} font pairing`);
    }
  });
  it("look up by id, and a made-up id finds nothing", () => {
    assert.equal(pitchThemeById("midnight")?.label.startsWith("Midnight"), true);
    for (const bad of ["nope", "constructor", "", null, undefined, 1]) assert.equal(pitchThemeById(bad), undefined);
  });
});

describe("the layout templates", () => {
  it("are four, classic first and the default", () => {
    assert.deepEqual(PITCH_LAYOUTS.map((l) => l.id), ["classic", "bold", "split", "flip"]);
    assert.equal(DEFAULT_PITCH_LAYOUT, "classic");
    for (const l of PITCH_LAYOUTS) assert.ok(l.label.length > 0 && l.words.length > 0, l.id);
  });
  it("look up by id, and a made-up id (or a prototype name) finds nothing", () => {
    assert.equal(pitchLayoutById("split")?.label, "Split");
    for (const bad of ["nope", "constructor", "__proto__", "", 2, null, undefined]) assert.equal(pitchLayoutById(bad), undefined);
  });
});

describe("the photo sides", () => {
  it("are four, right first and the default", () => {
    assert.deepEqual(PITCH_PHOTO_SIDES.map((p) => p.id), ["right", "left", "top", "bottom"]);
    assert.equal(DEFAULT_PHOTO_SIDE, "right");
    for (const p of PITCH_PHOTO_SIDES) assert.ok(p.label.length > 0 && p.words.length > 0, p.id);
  });
  it("look up by id, and a made-up id (or a prototype name) finds nothing", () => {
    assert.equal(pitchPhotoSideById("top")?.label, "Top");
    for (const bad of ["nope", "constructor", "__proto__", "", 2, null, undefined]) assert.equal(pitchPhotoSideById(bad), undefined);
  });
});

describe("the text alignments", () => {
  it("are three, left first and the default", () => {
    assert.deepEqual(PITCH_ALIGNS.map((a) => a.id), ["left", "center", "right"]);
    assert.equal(DEFAULT_ALIGN, "left");
    for (const a of PITCH_ALIGNS) assert.ok(a.label.length > 0 && a.words.length > 0, a.id);
  });
  it("look up by id, and a made-up id (or a prototype name) finds nothing", () => {
    assert.equal(pitchAlignById("center")?.label, "Centre");
    for (const bad of ["nope", "constructor", "__proto__", "", "centre", 2, null, undefined]) assert.equal(pitchAlignById(bad), undefined);
  });
});

describe("the colour schemes", () => {
  it("are six: the slide default first, then one per palette role (primary, secondary, accent, background as 'light', text as 'dark')", () => {
    assert.deepEqual(PITCH_SCHEMES.map((c) => [c.id, c.role]), [["auto", null], ["primary", "primary"], ["secondary", "secondary"], ["accent", "accent"], ["light", "background"], ["dark", "text"]]);
    assert.equal(DEFAULT_SCHEME, "auto");
    for (const c of PITCH_SCHEMES) assert.ok(c.label.length > 0 && c.words.length > 0, c.id);
  });
  it("every role named is a role a brand kit's palette really has", () => {
    for (const c of PITCH_SCHEMES) if (c.role !== null) assert.ok((PALETTE_ROLES as readonly string[]).includes(c.role), c.role);
  });
  it("look up by id, and a made-up id (or a prototype name) finds nothing", () => {
    assert.equal(pitchSchemeById("dark")?.label, "Dark");
    for (const bad of ["nope", "constructor", "__proto__", "", "background", 2, null, undefined]) assert.equal(pitchSchemeById(bad), undefined);
  });
});

describe("the text style", () => {
  it("the limits are pinned: 70% to 140% in steps of 5%, and the default is 100%, not bold, not capitals", () => {
    assert.deepEqual([MIN_TEXT_SCALE, MAX_TEXT_SCALE, TEXT_SCALE_STEP], [0.7, 1.4, 0.05]);
    assert.deepEqual(DEFAULT_TEXT_STYLE, { scale: 1, bold: false, upper: false });
  });
  it("cleanTextStyle: no value, a non-object or an empty object gives the default", () => {
    for (const raw of [undefined, null, "big", 5, true]) assert.deepEqual(cleanTextStyle(raw), DEFAULT_TEXT_STYLE, String(raw));
    assert.deepEqual(cleanTextStyle({}), DEFAULT_TEXT_STYLE);
    assert.notEqual(cleanTextStyle(undefined), DEFAULT_TEXT_STYLE, "a fresh object, so nobody can change the shared default");
  });
  it("the scale is kept between the limits (the limits themselves are fine, one step beyond is cut back)", () => {
    assert.equal(cleanTextStyle({ scale: 0.7 }).scale, 0.7);
    assert.equal(cleanTextStyle({ scale: 1.4 }).scale, 1.4);
    assert.equal(cleanTextStyle({ scale: 0.65 }).scale, 0.7);
    assert.equal(cleanTextStyle({ scale: 1.45 }).scale, 1.4);
    assert.equal(cleanTextStyle({ scale: 0 }).scale, 0.7);
    assert.equal(cleanTextStyle({ scale: -3 }).scale, 0.7);
    assert.equal(cleanTextStyle({ scale: 1000 }).scale, 1.4);
  });
  it("the scale is rounded to the nearest 5% and shows no floating-point dust", () => {
    assert.equal(cleanTextStyle({ scale: 1.12 }).scale, 1.1);
    assert.equal(cleanTextStyle({ scale: 1.13 }).scale, 1.15);
    assert.equal(cleanTextStyle({ scale: 0.7 + 0.05 * 3 }).scale, 0.85);
    for (let pct = 70; pct <= 140; pct += 5) assert.equal(cleanTextStyle({ scale: pct / 100 }).scale, pct / 100, String(pct));
  });
  it("a scale that is not a finite number (text, NaN, Infinity, null) is 1", () => {
    for (const scale of ["1.2", Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, null, undefined, {}, []]) assert.equal(cleanTextStyle({ scale }).scale, 1, String(scale));
  });
  it("bold and capitals are on only for exactly true (not 'true', 1 or an object)", () => {
    assert.deepEqual(cleanTextStyle({ bold: true, upper: true }), { scale: 1, bold: true, upper: true });
    for (const v of ["true", 1, "yes", {}, [], null, false, undefined]) assert.deepEqual(cleanTextStyle({ bold: v, upper: v }), DEFAULT_TEXT_STYLE, String(v));
  });
});

describe("kitWithFonts", () => {
  const kit = PITCH_THEMES[0].kit; // Forest: Poppins + Nunito Sans
  it("replaces only the fonts with the chosen pairing (Anton + Archivo, by hand) and keeps everything else", () => {
    const out = kitWithFonts(kit, "poster");
    assert.equal(out.fonts.id, "poster");
    assert.equal(out.fonts.heading, "Anton");
    assert.equal(out.fonts.body, "Archivo");
    assert.deepEqual(out.palette, kit.palette);
    assert.equal(out.name, kit.name);
    assert.equal(kit.fonts.heading, "Poppins", "the original kit is not changed");
  });
  it("every one of the six pairings works", () => {
    for (const id of ["poster", "editorial", "friendly", "technical", "classic", "handmade"]) assert.equal(kitWithFonts(kit, id).fonts.id, id);
  });
  it("'kit' (the kit's own fonts), an unknown id or a prototype name leaves the kit exactly as it is", () => {
    assert.equal(KIT_FONTS_ID, "kit");
    for (const bad of [KIT_FONTS_ID, "nope", "constructor", "__proto__", "", null, undefined, 3]) assert.equal(kitWithFonts(kit, bad), kit, String(bad));
  });
});
