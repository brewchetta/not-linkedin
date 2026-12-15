// Tests for the brand preview layout rules (brand-preview.ts). Expected numbers are worked out by hand in comments.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CARD_CONTACT,
  CARD_PERSON,
  CHAR_WIDTH,
  HERO_BUTTON_LABEL,
  HERO_LINKS,
  blockLines,
  cardLayout,
  charsPerLine,
  fitFontSize,
  fontStacks,
  headlineSize,
  heroLayout,
  initials,
  lockupLayout,
  previewColors,
  readableOn,
  wrapText,
} from "./brand-preview.ts";
import { FONT_PAIRINGS, contrastRatio, type BrandKit } from "./creative-brief.ts";

// A kit with the simplest possible colours, so the readable-text answers are obvious:
// black primary, white secondary, yellow accent, white background, black text.
function bwKit(overrides: Partial<BrandKit> = {}): BrandKit {
  return {
    name: "Crumb & Corner",
    tagline: "Bread worth waking up for",
    voice: ["Warm"],
    palette: [
      { role: "primary", name: "Black", hex: "#000000" },
      { role: "secondary", name: "White", hex: "#ffffff" },
      { role: "accent", name: "Yellow", hex: "#ffff00" },
      { role: "background", name: "Paper", hex: "#ffffff" },
      { role: "text", name: "Ink", hex: "#000000" },
    ],
    fonts: FONT_PAIRINGS[0],
    ...overrides,
  };
}

describe("initials", () => {
  it("takes the first letter or digit of each of the first two words that have one", () => {
    assert.equal(initials("Crumb & Corner"), "CC", "the & has no letter and is skipped");
    assert.equal(initials("Seamline"), "S");
    assert.equal(initials("7-Eleven Bakery"), "7B");
    assert.equal(initials("A B C D"), "AB", "only two");
    assert.equal(initials("éclair noir"), "ÉN", "accents kept, upper-cased");
    assert.equal(initials("& Co"), "C");
  });
  it("gives ? when nothing usable is there", () => {
    assert.equal(initials(""), "?");
    assert.equal(initials("  "), "?");
    assert.equal(initials("& - !"), "?");
  });
  it("counts an astral letter once (not as two halves)", () => {
    // U+1D49C (a script capital A) is one character made of two UTF-16 halves.
    assert.equal(initials("\u{1D49C}lpha Beta"), "\u{1D49C}B");
  });
});

describe("fitFontSize", () => {
  const room = { maxWidth: 324, base: 44, min: 12 };
  it("is floor(maxWidth / (characters * 0.62)) kept between min and base", () => {
    assert.equal(CHAR_WIDTH, 0.62);
    assert.equal(fitFontSize("short", room), 44, "5 chars: 324 / 3.1 = 104 -> capped at base 44");
    assert.equal(fitFontSize("x".repeat(20), room), 26, "20 chars: 324 / 12.4 = 26.13 -> 26");
    assert.equal(fitFontSize("x".repeat(40), room), 13, "40 chars: 324 / 24.8 = 13.06 -> 13");
    assert.equal(fitFontSize("x".repeat(100), room), 12, "100 chars: 5.2 -> raised to min 12");
  });
  it("both edges: exactly base and exactly min", () => {
    // 324 / (n * 0.62) = 44 needs n = 11.88; 11 chars: 47.5 -> 44 (capped), 12 chars: 43.5 -> 43.
    assert.equal(fitFontSize("x".repeat(11), room), 44);
    assert.equal(fitFontSize("x".repeat(12), room), 43);
  });
  it("an empty text counts as one character", () => {
    assert.equal(fitFontSize("", room), 44);
  });
  it("the estimated width never exceeds the room for any name length 1-40 (lockup, card, hero brand)", () => {
    for (const [maxWidth, base, min] of [
      [324, 44, 12],
      [294, 28, 11],
      [280, 20, 10],
    ]) {
      for (let n = 1; n <= 40; n++) {
        const size = fitFontSize("x".repeat(n), { maxWidth, base, min });
        assert.ok(size * n * CHAR_WIDTH <= maxWidth + 1e-9, `${maxWidth}px room, ${n} chars, size ${size}`);
      }
    }
  });
});

describe("charsPerLine", () => {
  it("is floor(width / (size * 0.62)), at least 1 (hand-computed)", () => {
    assert.equal(charsPerLine(324, 14), 37); // 324 / 8.68 = 37.3
    assert.equal(charsPerLine(294, 11), 43); // 294 / 6.82 = 43.1
    assert.equal(charsPerLine(560, 40), 22); // 560 / 24.8 = 22.6
    assert.equal(charsPerLine(560, 32), 28); // 560 / 19.84 = 28.2
    assert.equal(charsPerLine(560, 26), 34); // 560 / 16.12 = 34.7
    assert.equal(charsPerLine(560, 15), 60); // 560 / 9.3 = 60.2
    assert.equal(charsPerLine(1, 100), 1);
  });
});

describe("wrapText", () => {
  it("breaks at spaces without going over the line length", () => {
    assert.deepEqual(wrapText("Bread worth waking up for", 10, 10), ["Bread", "worth", "waking up", "for"]);
  });
  it("a line may be exactly as long as the limit, and one more breaks it", () => {
    assert.deepEqual(wrapText("ab cd", 5, 3), ["ab cd"]);
    assert.deepEqual(wrapText("ab cd", 4, 3), ["ab", "cd"]);
  });
  it("cuts a word that is longer than a whole line", () => {
    assert.deepEqual(wrapText("abcdefghij", 4, 5), ["abcd", "efgh", "ij"]);
    assert.deepEqual(wrapText("ab abcdefghij", 4, 5), ["ab", "abcd", "efgh", "ij"]);
  });
  it("too many lines: the last allowed line ends with … and still fits", () => {
    assert.deepEqual(wrapText("Bread worth waking up for", 10, 3), ["Bread", "worth", "waking up…"]);
    const lines = wrapText("one two three four five six seven eight", 8, 2);
    assert.equal(lines.length, 2);
    assert.ok(lines.every((l) => Array.from(l).length <= 8), JSON.stringify(lines));
    assert.ok(lines[1].endsWith("…"));
  });
  it("the … replaces the end of a FULL-width last line so the line still fits (never limit + 1)", () => {
    // Three lines of 4 characters, only two allowed: the second line "efgh" becomes "efg…" (4 characters).
    assert.deepEqual(wrapText("abcd efgh ijkl", 4, 2), ["abcd", "efg…"]);
  });
  it("exactly maxLines lines is not shortened", () => {
    assert.deepEqual(wrapText("Bread worth waking up for", 10, 4), ["Bread", "worth", "waking up", "for"]);
  });
  it("empty or blank text gives no lines; extra spaces and newlines are collapsed", () => {
    assert.deepEqual(wrapText("", 10, 3), []);
    assert.deepEqual(wrapText("   ", 10, 3), []);
    assert.deepEqual(wrapText("a   b\nc", 10, 3), ["a b c"]);
  });
  it("a limit below 1 is treated as 1 and fractions are floored", () => {
    assert.deepEqual(wrapText("ab", 0, 5), ["a", "b"]);
    assert.deepEqual(wrapText("abcd", 2.9, 5), ["ab", "cd"]);
  });
});

describe("readableOn", () => {
  it("picks the candidate with the best contrast", () => {
    assert.equal(readableOn("#000000", ["#111111", "#ffffff"]), "#ffffff");
    assert.equal(readableOn("#ffffff", ["#eeeeee", "#222222"]), "#222222");
  });
  it("the first wins a tie (two different spellings of the same colour have the same ratio)", () => {
    assert.equal(readableOn("#000000", ["#FFFFFF", "#ffffff"]), "#FFFFFF");
    assert.equal(readableOn("#000000", ["#ffffff", "#FFFFFF"]), "#ffffff");
  });
  it("the choice really has the highest ratio of all candidates", () => {
    const candidates = ["#b5612a", "#faf5ea", "#0b0b0b", "#f1ebdd"];
    for (const bg of ["#b5612a", "#4a3b2a", "#c8403a", "#ffff00"]) {
      const chosen = readableOn(bg, candidates);
      for (const other of candidates) assert.ok(contrastRatio(bg, chosen) >= contrastRatio(bg, other), `${bg}: ${chosen} vs ${other}`);
    }
  });
});

describe("previewColors", () => {
  it("returns the kit's colours by role and a readable text colour for each coloured block", () => {
    const c = previewColors(bwKit());
    assert.deepEqual(
      { background: c.background, text: c.text, primary: c.primary, secondary: c.secondary, accent: c.accent },
      { background: "#ffffff", text: "#000000", primary: "#000000", secondary: "#ffffff", accent: "#ffff00" },
    );
    assert.equal(c.onPrimary, "#ffffff", "white on black (21:1)");
    assert.equal(c.onSecondary, "#000000", "black on white (21:1)");
    assert.equal(c.onAccent, "#000000", "black on yellow (19.6:1) beats white (1.1:1)");
  });
});

describe("fontStacks", () => {
  it("joins the pairing's real names with the fallbacks", () => {
    assert.deepEqual(fontStacks(bwKit()), { heading: '"Anton", Impact, sans-serif', body: '"Archivo", sans-serif' });
    assert.deepEqual(fontStacks({ fonts: FONT_PAIRINGS[1] }), { heading: '"Playfair Display", Georgia, serif', body: '"Source Sans 3", sans-serif' });
  });
});

describe("blockLines", () => {
  it("positions one entry per line, lineHeight apart", () => {
    assert.deepEqual(blockLines({ lines: ["a", "b", "c"], x: 5, y: 10, size: 14, lineHeight: 20, fill: "#000000" }), [
      { text: "a", x: 5, y: 10, size: 14, fill: "#000000" },
      { text: "b", x: 5, y: 30, size: 14, fill: "#000000" },
      { text: "c", x: 5, y: 50, size: 14, fill: "#000000" },
    ]);
  });
});

describe("lockupLayout", () => {
  it("light: kit background, primary mark with readable letters, kit text colour (hand-computed)", () => {
    const l = lockupLayout(bwKit(), "light");
    assert.equal(l.background.fill, "#ffffff");
    assert.equal(l.mark.fill, "#000000");
    assert.equal(l.monogram.fill, "#ffffff");
    assert.equal(l.name.fill, "#000000");
    assert.equal(l.monogram.text, "CC");
    assert.equal(l.monogram.size, 34); // two letters
    assert.equal(l.monogram.y, 101); // 90 + round(34 / 3 = 11.33) = 101
    assert.equal(l.name.size, 37); // 14 chars in 324: 324 / 8.68 = 37.3
    assert.deepEqual(l.tagline.lines, ["Bread worth waking up for"]); // 25 chars <= 37 per line
    assert.equal(l.tagline.y, 116);
    assert.equal(l.tagline.fill, "#000000");
  });
  it("reversed: primary background, the readable colour for the mark and text, primary letters", () => {
    const l = lockupLayout(bwKit(), "reversed");
    assert.equal(l.background.fill, "#000000");
    assert.equal(l.mark.fill, "#ffffff");
    assert.equal(l.monogram.fill, "#000000");
    assert.equal(l.name.fill, "#ffffff");
    assert.equal(l.tagline.fill, "#ffffff");
  });
  it("a one-word name gets one big letter", () => {
    const l = lockupLayout(bwKit({ name: "Seamline" }), "light");
    assert.equal(l.monogram.text, "S");
    assert.equal(l.monogram.size, 44);
    assert.equal(l.monogram.y, 105); // 90 + round(44 / 3 = 14.67) = 105
  });
  it("an 80-character tagline stays within three lines of the allowed width", () => {
    const l = lockupLayout(bwKit({ tagline: "w".repeat(10) + (" " + "w".repeat(10)).repeat(6) + " ww" }), "light");
    assert.ok(l.tagline.lines.length <= 3);
    assert.ok(l.tagline.lines.every((line) => Array.from(line).length <= 37));
  });
  it("everything stays inside the drawing", () => {
    const l = lockupLayout(bwKit({ tagline: "t".repeat(80) }), "light");
    assert.ok(l.mark.cx + l.mark.r <= l.width && l.mark.cy + l.mark.r <= l.height);
    const lastY = l.tagline.y + (l.tagline.lines.length - 1) * l.tagline.lineHeight;
    assert.ok(lastY <= l.height - 10, `last tagline line at ${lastY} of ${l.height}`);
  });
});

describe("cardLayout", () => {
  it("lays out the name, tagline and fake contact lines (hand-computed)", () => {
    const c = cardLayout(bwKit());
    assert.equal(c.name.size, 28); // 14 chars in 294: 33.9 -> capped at base 28
    assert.equal(c.name.fill, "#000000");
    assert.deepEqual(c.tagline.lines, ["Bread worth waking up for"]);
    assert.equal(c.stripe.fill, "#000000");
    assert.equal(c.accentBar.fill, "#ffff00");
    assert.equal(c.person.text, CARD_PERSON);
    assert.equal(c.contact.text, CARD_CONTACT);
    assert.equal(CARD_PERSON, "Your Name");
    assert.equal(CARD_CONTACT, "Job title · you@yourbrand.example");
  });
  it("a 40-character name shrinks to 11 so it still fits 294px (297.6 would not)", () => {
    const c = cardLayout(bwKit({ name: "x".repeat(40) }));
    assert.equal(c.name.size, 11); // 294 / 24.8 = 11.85 -> 11
    assert.ok(c.name.size * 40 * CHAR_WIDTH <= 294);
  });
  it("an 80-character tagline fits on at most two lines of 43 characters", () => {
    const c = cardLayout(bwKit({ tagline: ("word ".repeat(16)).trim() }));
    assert.ok(c.tagline.lines.length <= 2);
    assert.ok(c.tagline.lines.every((l) => Array.from(l).length <= 43));
  });
  it("the name, tagline and contact do not overlap (each block starts below the previous one)", () => {
    const c = cardLayout(bwKit({ tagline: "word ".repeat(16).trim() }));
    const taglineBottom = c.tagline.y + (c.tagline.lines.length - 1) * c.tagline.lineHeight;
    // The accent bar sits ABOVE the name (the biggest name, 28px, starts about 50px down) so it can't touch the tagline.
    assert.ok(c.accentBar.y + c.accentBar.height < c.name.y - 28 && c.name.y < c.tagline.y);
    assert.ok(taglineBottom < c.person.y - 12 && c.person.y < c.contact.y && c.contact.y < c.height);
  });
});

describe("headlineSize", () => {
  it("steps down at 30 / 60 characters (both sides of each edge)", () => {
    assert.equal(headlineSize("x".repeat(1)), 40);
    assert.equal(headlineSize("x".repeat(30)), 40);
    assert.equal(headlineSize("x".repeat(31)), 32);
    assert.equal(headlineSize("x".repeat(60)), 32);
    assert.equal(headlineSize("x".repeat(61)), 26);
    assert.equal(headlineSize("x".repeat(80)), 26);
  });
});

describe("heroLayout", () => {
  it("lays out a short tagline (hand-computed)", () => {
    const h = heroLayout(bwKit());
    // 25 chars -> size 40, line height round(48) = 48, 22 chars per line:
    // "Bread worth waking up" (21) then "for".
    assert.equal(h.headline.size, 40);
    assert.equal(h.headline.lineHeight, 48);
    assert.deepEqual(h.headline.lines, ["Bread worth waking up", "for"]);
    // Sub-line starts at 130 + (2 - 1) * 48 + 34 = 212; one line; the button at 212 + 0 * 22 + 22 = 234.
    assert.equal(h.subline.y, 212);
    assert.deepEqual(h.subline.lines, ["Warm"]);
    assert.equal(h.button.y, 234);
    assert.equal(h.buttonLabel.y, 262); // 234 + 28
    assert.equal(h.buttonLabel.text, HERO_BUTTON_LABEL);
    assert.equal(h.buttonLabel.fill, "#000000", "black on the yellow button");
    assert.equal(h.button.fill, "#ffff00");
    assert.equal(h.band.y, 372); // 420 - 48
    assert.equal(h.bandText.y, 401); // 372 + 29
    assert.equal(h.bandText.fill, "#000000", "black on the white band");
    assert.equal(h.monogram.fill, "#ffffff", "white letters on the black mark");
  });
  it("puts the nav links at the right edge, 76px apart", () => {
    const h = heroLayout(bwKit());
    assert.deepEqual(HERO_LINKS, ["About", "Contact"]);
    assert.deepEqual(h.links.map((l) => [l.text, l.x]), [["About", 524], ["Contact", 600]]); // 640 - 40 - 76 and 640 - 40
  });
  it("a two-line sub-line pushes the button down by one line height (hand-computed)", () => {
    // 60 a's fill the first line (60 per line at size 15), the b's wrap to a second line.
    const h = heroLayout(bwKit({ voice: ["a".repeat(60) + " " + "b".repeat(10)] }));
    assert.equal(h.subline.lines.length, 2);
    assert.equal(h.subline.y, 212);
    assert.equal(h.button.y, 256); // 212 + (2 - 1) * 22 + 22
  });
  it("the sub-line never takes a third line: a voice note needing three lines ends in …", () => {
    const h = heroLayout(bwKit({ voice: ["x".repeat(31) + " " + "y".repeat(31) + " " + "z".repeat(31)] }));
    assert.equal(h.subline.lines.length, 2);
    assert.ok(h.subline.lines[1].endsWith("…"));
  });
  it("the button label is readable on the accent colour, not just the kit's text colour", () => {
    // Navy accent: black text on navy is hard to read, so the label switches to the white background colour.
    const navy = bwKit();
    navy.palette[2] = { role: "accent", name: "Navy", hex: "#000080" };
    assert.equal(heroLayout(navy).buttonLabel.fill, "#ffffff");
  });
  it("with no voice note the sub-line is simply empty", () => {
    const h = heroLayout(bwKit({ voice: [] }));
    assert.deepEqual(h.subline.lines, []);
  });
  it("the button always sits above the footer band, whatever the lengths (tagline 1-80, voice note 100)", () => {
    for (let n = 1; n <= 80; n++) {
      const h = heroLayout(bwKit({ tagline: ("word ".repeat(30)).slice(0, n).trim() || "w", voice: ["v ".repeat(50).trim()] }));
      assert.ok(h.button.y + h.button.height <= h.band.y - 16, `tagline ${n}: button bottom ${h.button.y + h.button.height} vs band ${h.band.y}`);
      assert.ok(h.headline.lines.length <= 3 && h.subline.lines.length <= 2, `tagline ${n}`);
    }
  });
  it("the headline never gets more than three lines and each line fits", () => {
    const h = heroLayout(bwKit({ tagline: "t".repeat(80) }));
    assert.ok(h.headline.lines.length <= 3);
    const perLine = charsPerLine(560, h.headline.size);
    assert.ok(h.headline.lines.every((l) => Array.from(l).length <= perLine));
  });
});
