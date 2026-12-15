// Tests for editing and exporting a brand kit (kit-export.ts).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  EDIT_ERRORS,
  FONT_FALLBACKS,
  draftFromKit,
  editErrorMessage,
  googleFontsUrl,
  kitFromDraft,
  MAX_SAVED_PALETTES,
  restorePalette,
  samePalette,
  savePalette,
  pairingById,
  specimenUrl,
  toCssVariables,
  toJson,
} from "./kit-export.ts";
import {
  FONT_PAIRINGS,
  FONT_PAIRING_IDS,
  MAX_COLOR_NAME_LENGTH,
  MAX_NAME_LENGTH,
  MAX_TAGLINE_LENGTH,
  MAX_VOICE_NOTE_LENGTH,
  parseBrandKit,
  type BrandKit,
  type PaletteColor,
} from "./creative-brief.ts";

const POSTER = FONT_PAIRINGS[0];
const EDITORIAL = FONT_PAIRINGS[1];

function sampleKit(overrides: Partial<BrandKit> = {}): BrandKit {
  return {
    name: "Crumb & Corner",
    tagline: "Bread worth waking up for",
    voice: ["Warm", "Plain-spoken", "Never cute"],
    palette: [
      { role: "primary", name: "Warm crust", hex: "#b5612a" },
      { role: "secondary", name: "Rye", hex: "#4a3b2a" },
      { role: "accent", name: "Poppy", hex: "#c8403a" },
      { role: "background", name: "Flour", hex: "#faf5ea" },
      { role: "text", name: "Char", hex: "#1c1713" },
    ],
    fonts: POSTER,
    ...overrides,
  };
}

describe("draftFromKit / kitFromDraft", () => {
  it("round-trips a kit unchanged", () => {
    const kit = sampleKit();
    const result = kitFromDraft(draftFromKit(kit));
    assert.ok(result.ok);
    assert.deepEqual(result.kit, kit);
  });
  it("the draft holds copies: editing it never changes the original kit", () => {
    const kit = sampleKit();
    const draft = draftFromKit(kit);
    draft.palette[0].hex = "#000000";
    assert.equal(kit.palette[0].hex, "#b5612a");
  });
  it("shows the voice notes one per line", () => {
    assert.equal(draftFromKit(sampleKit()).voiceText, "Warm\nPlain-spoken\nNever cute");
  });
  it("ignores blank lines, spaces around a note and Windows line endings in the voice box", () => {
    const draft = { ...draftFromKit(sampleKit()), voiceText: "  Warm \r\n\r\nPlain-spoken\n   \nNever cute\n" };
    const result = kitFromDraft(draft);
    assert.ok(result.ok);
    assert.deepEqual(result.kit.voice, ["Warm", "Plain-spoken", "Never cute"]);
  });
  it("lower-cases an edited colour like the validator does", () => {
    const draft = draftFromKit(sampleKit());
    draft.palette[0].hex = "#ABCDEF";
    const result = kitFromDraft(draft);
    assert.ok(result.ok);
    assert.equal(result.kit.palette[0].hex, "#abcdef");
  });
  it("looks the new font pairing up from the id", () => {
    const result = kitFromDraft({ ...draftFromKit(sampleKit()), fontId: "editorial" });
    assert.ok(result.ok);
    assert.equal(result.kit.fonts.heading, "Playfair Display");
  });
});

describe("kitFromDraft: every edit is checked like the model's answer, at both sides of each limit", () => {
  const base = () => draftFromKit(sampleKit());
  const code = (d: ReturnType<typeof base>) => {
    const r = kitFromDraft(d);
    return r.ok ? "ok" : r.error;
  };
  it("name: 40 characters pass, 41 and empty fail", () => {
    assert.equal(code({ ...base(), name: "n".repeat(MAX_NAME_LENGTH) }), "ok");
    assert.equal(code({ ...base(), name: "n".repeat(MAX_NAME_LENGTH + 1) }), "bad_name");
    assert.equal(code({ ...base(), name: "   " }), "bad_name");
  });
  it("tagline: 80 pass, 81 and empty fail", () => {
    assert.equal(code({ ...base(), tagline: "t".repeat(MAX_TAGLINE_LENGTH) }), "ok");
    assert.equal(code({ ...base(), tagline: "t".repeat(MAX_TAGLINE_LENGTH + 1) }), "bad_tagline");
    assert.equal(code({ ...base(), tagline: "" }), "bad_tagline");
  });
  it("voice notes: 3 and 5 pass, 2 and 6 fail, a note of 100 passes and 101 fails", () => {
    assert.equal(code({ ...base(), voiceText: "a\nb\nc" }), "ok");
    assert.equal(code({ ...base(), voiceText: "a\nb\nc\nd\ne" }), "ok");
    assert.equal(code({ ...base(), voiceText: "a\nb" }), "bad_voice");
    assert.equal(code({ ...base(), voiceText: "a\nb\nc\nd\ne\nf" }), "bad_voice");
    assert.equal(code({ ...base(), voiceText: `${"v".repeat(MAX_VOICE_NOTE_LENGTH)}\nb\nc` }), "ok");
    assert.equal(code({ ...base(), voiceText: `${"v".repeat(MAX_VOICE_NOTE_LENGTH + 1)}\nb\nc` }), "bad_voice");
  });
  it("colour name: 30 pass, 31 and empty fail", () => {
    const d = base();
    d.palette[1].name = "c".repeat(MAX_COLOR_NAME_LENGTH);
    assert.equal(code(d), "ok");
    d.palette[1].name = "c".repeat(MAX_COLOR_NAME_LENGTH + 1);
    assert.equal(code(d), "bad_palette");
    d.palette[1].name = "";
    assert.equal(code(d), "bad_palette");
  });
  it("colour value: only #rrggbb", () => {
    for (const bad of ["#fff", "b5612a", "#b5612", "#b5612az", "red", "", "#b5612a "]) {
      const d = base();
      d.palette[0].hex = bad;
      assert.equal(code(d), "bad_palette", JSON.stringify(bad));
    }
  });
  it("font: only ids from the list", () => {
    assert.equal(code({ ...base(), fontId: "Comic Sans" }), "bad_fonts");
    assert.equal(code({ ...base(), fontId: "constructor" }), "bad_fonts");
    assert.equal(code({ ...base(), fontId: "" }), "bad_fonts");
  });
  it("a removed or repeated colour role fails", () => {
    const d = base();
    d.palette = d.palette.slice(0, 4);
    assert.equal(code(d), "bad_palette");
    const e = base();
    e.palette[4] = { ...e.palette[4], role: "primary" };
    assert.equal(code(e), "bad_palette");
  });
});

describe("EDIT_ERRORS / editErrorMessage", () => {
  it("names the real limits", () => {
    assert.equal(EDIT_ERRORS.bad_name, "The name must be 1 to 40 characters.");
    assert.equal(EDIT_ERRORS.bad_tagline, "The tagline must be 1 to 80 characters.");
    assert.equal(EDIT_ERRORS.bad_voice, "Write 3 to 5 voice notes, one per line, each up to 100 characters.");
    assert.equal(EDIT_ERRORS.bad_palette, "Every colour needs a name (up to 30 characters) and a colour value like #1a2b3c.");
  });
  it("has a message for every error code the validator can return", () => {
    for (const code of ["not_called", "bad_shape", "bad_name", "bad_tagline", "bad_voice", "bad_palette", "bad_fonts"]) {
      assert.ok(editErrorMessage(code), code);
    }
  });
  it("finds nothing for names that are not our codes, even inherited ones", () => {
    assert.equal(editErrorMessage("constructor"), undefined);
    assert.equal(editErrorMessage("toString"), undefined);
    assert.equal(editErrorMessage("nope"), undefined);
  });
});

describe("googleFontsUrl", () => {
  it("joins both families, turns spaces into +, and asks the body for regular and bold only", () => {
    assert.equal(
      googleFontsUrl(EDITORIAL),
      "https://fonts.googleapis.com/css2?family=Playfair+Display&family=Source+Sans+3:wght@400;700&display=swap",
    );
    assert.equal(googleFontsUrl(POSTER), "https://fonts.googleapis.com/css2?family=Anton&family=Archivo:wght@400;700&display=swap");
  });
  it("is built only from the pairing's own names (https, one host, no stray characters)", () => {
    for (const pairing of FONT_PAIRINGS) {
      const url = googleFontsUrl(pairing);
      assert.match(url, /^https:\/\/fonts\.googleapis\.com\/css2\?family=[A-Za-z0-9+]+&family=[A-Za-z0-9+]+:wght@400;700&display=swap$/, pairing.id);
    }
  });
});

describe("specimenUrl", () => {
  it("builds the Google Fonts page, turning spaces into +", () => {
    assert.equal(specimenUrl("Anton"), "https://fonts.google.com/specimen/Anton");
    assert.equal(specimenUrl("Source Sans 3"), "https://fonts.google.com/specimen/Source+Sans+3");
  });
  it("every font in every pairing gets a plain https link on one host", () => {
    for (const p of FONT_PAIRINGS) {
      for (const name of [p.heading, p.body]) {
        assert.match(specimenUrl(name), /^https:\/\/fonts\.google\.com\/specimen\/[A-Za-z0-9+]+$/, name);
      }
    }
  });
});

describe("FONT_FALLBACKS", () => {
  it("has exactly one entry per font pairing", () => {
    assert.deepEqual(Object.keys(FONT_FALLBACKS).sort(), [...FONT_PAIRING_IDS].sort());
  });
});

describe("pairingById", () => {
  it("finds a pairing, and nothing for an unknown id", () => {
    assert.equal(pairingById("editorial")?.heading, "Playfair Display");
    assert.equal(pairingById("nope"), undefined);
  });
});

describe("toCssVariables", () => {
  it("writes the whole file exactly (hand-written expected text)", () => {
    const expected = [
      "/* Brand kit: Crumb & Corner */",
      '@import url("https://fonts.googleapis.com/css2?family=Anton&family=Archivo:wght@400;700&display=swap");',
      "",
      ":root {",
      "  --brand-primary: #b5612a; /* Warm crust */",
      "  --brand-secondary: #4a3b2a; /* Rye */",
      "  --brand-accent: #c8403a; /* Poppy */",
      "  --brand-background: #faf5ea; /* Flour */",
      "  --brand-text: #1c1713; /* Char */",
      '  --brand-font-heading: "Anton", Impact, sans-serif;',
      '  --brand-font-body: "Archivo", sans-serif;',
      "}",
      "",
    ].join("\n");
    assert.equal(toCssVariables(sampleKit()), expected);
  });
  it("uses the pairing's own fallback fonts", () => {
    const css = toCssVariables(sampleKit({ fonts: EDITORIAL }));
    assert.ok(css.includes('--brand-font-heading: "Playfair Display", Georgia, serif;'));
    assert.ok(css.includes('--brand-font-body: "Source Sans 3", sans-serif;'));
  });
  it("text can't close a comment early: */ in a name or colour name is neutralised", () => {
    const kit = sampleKit({ name: "a */ body { display: none } /* b" });
    kit.palette[0] = { ...kit.palette[0], name: "x */ y" };
    const css = toCssVariables(kit);
    assert.ok(css.includes("/* Brand kit: a * / body { display: none } /* b */"));
    assert.ok(css.includes("#b5612a; /* x * / y */"));
    // Every comment opened is closed exactly once: opens and closes pair up line by line.
    for (const line of css.split("\n")) {
      if (line.includes("/*")) assert.equal(line.split("*/").length - 1, 1, line);
    }
  });
  it("ends with one newline and contains no angle brackets", () => {
    const css = toCssVariables(sampleKit());
    assert.ok(css.endsWith("}\n"));
    assert.ok(!css.endsWith("\n\n"));
    assert.ok(!/[<>]/.test(css));
  });
});

describe("toJson", () => {
  it("round-trips through the validator: parseBrandKit gives the same kit back", () => {
    for (const fonts of FONT_PAIRINGS) {
      const kit = sampleKit({ fonts });
      const back = parseBrandKit(JSON.parse(toJson(kit)));
      assert.ok(back.ok, fonts.id);
      assert.deepEqual(back.kit, kit, fonts.id);
    }
  });
  it("uses the same field names as the model's tool answer, with the font as an id", () => {
    const parsed = JSON.parse(toJson(sampleKit()));
    assert.deepEqual(Object.keys(parsed), ["name", "tagline", "voice_notes", "palette", "font_pairing"]);
    assert.equal(parsed.font_pairing, "poster");
    assert.deepEqual(parsed.voice_notes, ["Warm", "Plain-spoken", "Never cute"]);
  });
  it("keeps the colours in role order even if the kit's list was shuffled", () => {
    const kit = sampleKit();
    kit.palette = [...kit.palette].reverse();
    const roles = JSON.parse(toJson(kit)).palette.map((c: { role: string }) => c.role);
    assert.deepEqual(roles, ["primary", "secondary", "accent", "background", "text"]);
  });
  it("is indented with two spaces and ends with a newline", () => {
    const json = toJson(sampleKit());
    assert.ok(json.startsWith('{\n  "name": "Crumb & Corner",'));
    assert.ok(json.endsWith("}\n"));
  });
  it("escapes quotes and backslashes in text instead of breaking the JSON", () => {
    const kit = sampleKit({ name: 'He said "hi" \\ bye' });
    assert.equal(JSON.parse(toJson(kit)).name, 'He said "hi" \\ bye');
  });
});

// A palette whose colours all start with the given digit, e.g. pal(1) = #111111, #121212... distinct per `n`.
function pal(n: number): PaletteColor[] {
  const roles = ["primary", "secondary", "accent", "background", "text"] as const;
  return roles.map((role, i) => ({ role, name: `c${n}-${i}`, hex: `#${String(n).padStart(2, "0")}${String(i).padStart(2, "0")}00` }));
}

describe("samePalette", () => {
  it("compares the five colour values only", () => {
    assert.equal(samePalette(pal(1), pal(1)), true);
    assert.equal(samePalette(pal(1), pal(1).map((c) => ({ ...c, name: "renamed" }))), true, "names don't count");
    assert.equal(samePalette(pal(1), pal(2)), false);
    const oneOff = pal(1);
    oneOff[4] = { ...oneOff[4], hex: "#ffffff" };
    assert.equal(samePalette(pal(1), oneOff), false, "the last colour differs");
    assert.equal(samePalette(pal(1), pal(1).slice(0, 4)), false, "different lengths");
  });
});

describe("savePalette", () => {
  it("puts the newest first", () => {
    const saved = savePalette(savePalette([], pal(1)), pal(2));
    assert.deepEqual(saved.map((p) => p[0].hex), ["#020000", "#010000"]);
  });
  it("a palette already saved moves to the front instead of appearing twice", () => {
    const saved = savePalette([pal(3), pal(2), pal(1)], pal(1));
    assert.deepEqual(saved.map((p) => p[0].hex), ["#010000", "#030000", "#020000"]);
  });
  it("keeps at most 10: 10 fit, an 11th pushes the OLDEST out", () => {
    assert.equal(MAX_SAVED_PALETTES, 10);
    let saved: PaletteColor[][] = [];
    for (let n = 1; n <= 10; n++) saved = savePalette(saved, pal(n));
    assert.equal(saved.length, 10);
    assert.equal(saved[9][0].hex, "#010000", "the first one saved is still there");
    saved = savePalette(saved, pal(11));
    assert.equal(saved.length, 10);
    assert.equal(saved[0][0].hex, "#110000");
    assert.equal(saved[9][0].hex, "#020000", "palette 1 fell off");
  });
  it("stores a copy: changing the original afterwards does not change the saved one, and the input list is untouched", () => {
    const original = pal(1);
    const before: PaletteColor[][] = [pal(2)];
    const saved = savePalette(before, original);
    original[0].hex = "#abcdef";
    assert.equal(saved[0][0].hex, "#010000");
    assert.equal(before.length, 1);
  });
});

describe("restorePalette", () => {
  it("makes the chosen palette current and saves the one you were on, in place, so you can flip back", () => {
    const result = restorePalette([pal(3), pal(2), pal(1)], pal(9), 1);
    assert.ok(result);
    assert.equal(result.palette[0].hex, "#020000");
    // The chosen one left the list; the old current is now the newest.
    assert.deepEqual(result.saved.map((p) => p[0].hex), ["#090000", "#030000", "#010000"]);
  });
  it("restoring the first and the last entries both work", () => {
    assert.equal(restorePalette([pal(3), pal(2), pal(1)], pal(9), 0)?.palette[0].hex, "#030000");
    assert.equal(restorePalette([pal(3), pal(2), pal(1)], pal(9), 2)?.palette[0].hex, "#010000");
  });
  it("refuses an index that is not in the list (negative, past the end, fractional, NaN)", () => {
    for (const i of [-1, 3, 1.5, Number.NaN, Infinity]) assert.equal(restorePalette([pal(3), pal(2), pal(1)], pal(9), i), null, String(i));
    assert.equal(restorePalette([], pal(9), 0), null);
  });
  it("when the current palette equals another saved one it is not duplicated", () => {
    const result = restorePalette([pal(3), pal(2)], pal(3), 1);
    assert.ok(result);
    assert.deepEqual(result.saved.map((p) => p[0].hex), ["#030000"]);
  });
  it("hands back copies", () => {
    const saved = [pal(2)];
    const result = restorePalette(saved, pal(1), 0);
    assert.ok(result);
    result.palette[0].hex = "#abcdef";
    assert.equal(saved[0][0].hex, "#020000");
  });
});
