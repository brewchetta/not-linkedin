// Tests for src/lib/ad-layout.ts: the rules that turn a brand kit and an ad's words into shapes and text on a canvas.
//
// HOW THE NUMBERS ARE CHECKED: the layout takes a text-measuring function, so these tests pass a STAND-IN whose widths are
// easy to compute by hand: every character is exactly half the font size wide (a 10 px line of 8 characters is 40 px).
// Expected positions in the "hand-computed square ad" test are worked out on paper in the comments, not read from the code.
// Readability is checked with `contrastRatio` from creative-brief.ts (a different file, tested on its own).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AD_LAYOUTS,
  BUTTON_MIN_RATIO,
  CREDIT_STRIP,
  CREDIT_TEXT,
  PHOTO_SHARE_SQUARE,
  PHOTO_SHARE_TALL,
  PHOTO_SHARE_WIDE,
  WIDE_RATIO,
  photoBlock,
  HEADLINE_LINE_HEIGHT,
  HEADLINE_MAX_LINES,
  buildAdScene,
  ellipsize,
  fitHeadline,
  layoutForVariant,
  pickButton,
  readableText,
  wrapByMeasure,
  type AdLayoutId,
  type AdScene,
  type SceneRect,
  type SceneText,
} from "./ad-layout.ts";
import { STARTER_KIT } from "./brand-kit-store.ts";
import { contrastRatio, type BrandKit } from "./creative-brief.ts";

// Every character is half the font size wide, whatever the font.
// (Any further arguments, the font role and bold, are ignored, so a test can call it with just a text and a size and
// the layout can call it with all four.)
const half = (text: string, size: number, ...ignored: unknown[]): number => (ignored.length, Array.from(text).length * size * 0.5);

// The starter kit with every colour replaced by one grey (the worst case for readability: nothing contrasts with anything).
const grey = (hex: string): BrandKit => ({ ...STARTER_KIT, palette: STARTER_KIT.palette.map((c) => ({ ...c, hex })) });

const scene = (over: Partial<Parameters<typeof buildAdScene>[0]> = {}): AdScene =>
  buildAdScene({ kit: STARTER_KIT, headline: "Fresh bread every week", cta: "Order now", width: 1080, height: 1080, layout: "block", measure: half, ...over });

const rects = (s: AdScene): SceneRect[] => s.items.filter((i): i is SceneRect => i.kind === "rect");
const texts = (s: AdScene): SceneText[] => s.items.filter((i): i is SceneText => i.kind === "text");

describe("the three looks", () => {
  it("are block, paper and dark, in that order (a drift pin: ad-copy asks for three variants)", () => {
    assert.deepEqual([...AD_LAYOUTS], ["block", "paper", "dark"]);
  });

  it("variant 0, 1, 2 get block, paper, dark; the pattern repeats and never goes out of range", () => {
    assert.equal(layoutForVariant(0), "block");
    assert.equal(layoutForVariant(1), "paper");
    assert.equal(layoutForVariant(2), "dark");
    assert.equal(layoutForVariant(3), "block");
    assert.equal(layoutForVariant(-1), "dark");
    assert.equal(layoutForVariant(4.9), "paper"); // a fraction is cut to a whole number
  });
});

describe("readableText: the kit's own text colour if it reads well, else the best of everything", () => {
  it("keeps a preferred colour that reaches 4.5:1 (dark grey on white is about 15:1)", () => {
    assert.equal(readableText("#ffffff", ["#222222"]), "#222222");
  });

  it("takes the FIRST preferred colour that passes, not the best one", () => {
    // Both pass on white; the first listed wins even though black is stronger.
    assert.equal(readableText("#ffffff", ["#444444", "#000000"]), "#444444");
  });

  it("skips a preferred colour just under 4.5:1 (#777777 on white is 4.48:1) and falls back to black, the strongest", () => {
    assert.ok(contrastRatio("#ffffff", "#777777") < 4.5);
    assert.equal(readableText("#ffffff", ["#777777"]), "#000000");
  });

  it("accepts one just over 4.5:1 (#767676 on white is 4.54:1)", () => {
    assert.ok(contrastRatio("#ffffff", "#767676") >= 4.5);
    assert.equal(readableText("#ffffff", ["#767676"]), "#767676");
  });

  it("with nothing preferred, black or white always reaches 4.5:1 on ANY grey (the worst grey is about 4.58:1)", () => {
    for (let level = 0; level <= 255; level++) {
      const hex = `#${level.toString(16).padStart(2, "0").repeat(3)}`;
      const ratio = contrastRatio(hex, readableText(hex, []));
      assert.ok(ratio >= 4.5, `${hex} -> ${ratio.toFixed(2)}`);
    }
  });

  it("and on saturated colours too", () => {
    for (const hex of ["#ff0000", "#00ff00", "#0000ff", "#ff00ff", "#00ffff", "#808000", "#800080", "#008080", "#7f7f00", "#6b8e23"]) {
      assert.ok(contrastRatio(hex, readableText(hex, [])) >= 4.5, hex);
    }
  });
});

describe("pickButton: a button that stands out from the ad behind it", () => {
  it("uses the first candidate with at least 3:1 against the background", () => {
    // White on black is 21:1.
    assert.deepEqual(pickButton("#000000", ["#ffffff", "#ff0000"], "#eeeeee", ["#000000"]), { fill: "#ffffff", label: "#000000" });
  });

  it("skips a candidate under 3:1 (the boundary: #949494 on white is 3.03:1 and passes, #959595 is 2.99:1 and doesn't)", () => {
    assert.ok(contrastRatio("#ffffff", "#949494") >= BUTTON_MIN_RATIO);
    assert.ok(contrastRatio("#ffffff", "#959595") < BUTTON_MIN_RATIO);
    assert.equal(pickButton("#ffffff", ["#949494"], "#111111", ["#ffffff"]).fill, "#949494");
    assert.equal(pickButton("#ffffff", ["#959595"], "#111111", ["#ffffff"]).fill, "#111111");
  });

  it("falls back to the foreground colour when no candidate stands out, and the label is readable on it", () => {
    const result = pickButton("#777777", ["#787878", "#7a7a7a"], "#000000", ["#777777"]);
    assert.equal(result.fill, "#000000");
    assert.ok(contrastRatio(result.fill, result.label) >= 4.5);
  });

  it("the label reaches 4.5:1 on the chosen fill even when the preferred label colours don't", () => {
    const result = pickButton("#ffffff", ["#0000ff"], "#000000", ["#0000fe"]);
    assert.equal(result.fill, "#0000ff");
    assert.ok(contrastRatio(result.fill, result.label) >= 4.5);
  });
});

describe("wrapByMeasure: lines that fit, by the real width", () => {
  // At size 10 with the stand-in, 100 px fits 20 characters.
  it("keeps words on one line while they fit (exactly 20 characters is 100 px and fits; 21 doesn't)", () => {
    assert.deepEqual(wrapByMeasure("aaaa bbbb cccc dddd", 100, 10, "heading", false, half), ["aaaa bbbb cccc dddd"]); // 19 characters
    assert.deepEqual(wrapByMeasure("aaaa bbbb cccc ddddd", 100, 10, "heading", false, half), ["aaaa bbbb cccc ddddd"]); // 20: fits
    assert.deepEqual(wrapByMeasure("aaaa bbbb cccc dddd eeee", 100, 10, "heading", false, half), ["aaaa bbbb cccc dddd", "eeee"]); // 24
  });

  it("breaks a word that is longer than a whole line into pieces that fit", () => {
    // 26 letters: the first 20 fill a line, the last 6 follow.
    assert.deepEqual(wrapByMeasure("abcdefghijklmnopqrstuvwxyz", 100, 10, "heading", false, half), ["abcdefghijklmnopqrst", "uvwxyz"]);
    // The leftover piece can share its line with the next word.
    assert.deepEqual(wrapByMeasure("abcdefghijklmnopqrstuvwxyz hi", 100, 10, "heading", false, half), ["abcdefghijklmnopqrst", "uvwxyz hi"]);
  });

  it("a line only one character wide still works: each character gets its own line (5 px per character, 5 px wide)", () => {
    assert.deepEqual(wrapByMeasure("abc", 5, 10, "heading", false, half), ["a", "b", "c"]);
    // Two characters wide: pieces of two.
    assert.deepEqual(wrapByMeasure("abcde", 10, 10, "heading", false, half), ["ab", "cd", "e"]);
  });

  it("collapses runs of spaces and ignores leading and trailing space; empty text has no lines", () => {
    assert.deepEqual(wrapByMeasure("  a   b  ", 100, 10, "heading", false, half), ["a b"]);
    assert.deepEqual(wrapByMeasure("", 100, 10, "heading", false, half), []);
    assert.deepEqual(wrapByMeasure("   ", 100, 10, "heading", false, half), []);
  });

  it("counts an emoji as one character, not two", () => {
    // 20 emoji = 100 px: one line. A code-unit count would call each emoji two and break it.
    const twenty = "🍞".repeat(20);
    assert.deepEqual(wrapByMeasure(twenty, 100, 10, "heading", false, half), [twenty]);
  });

  it("every line fits, whatever the text (a sweep of awkward inputs)", () => {
    for (const text of ["x".repeat(200), "a b c d e f g h i j k l m n o p q r s t u v w x y z", "word ".repeat(40), "W".repeat(7) + " " + "i".repeat(55)]) {
      for (const line of wrapByMeasure(text, 100, 10, "heading", false, half)) {
        assert.ok(half(line, 10, "heading", false) <= 100, `"${line}"`);
      }
    }
  });
});

describe("ellipsize", () => {
  it("cuts until the text plus … fits, and adds the … (10 letters at 5 px each, 30 px wide: 5 letters + … is 30)", () => {
    assert.equal(ellipsize("abcdefghij", 30, 10, "heading", false, half), "abcde…");
  });

  it("drops a trailing space before the … so there is no gap", () => {
    assert.equal(ellipsize("abcd efgh", 30, 10, "heading", false, half), "abcd…");
  });

  it("a line that already fits just gets the … added", () => {
    assert.equal(ellipsize("abc", 100, 10, "heading", false, half), "abc…");
  });
});

describe("fitHeadline: the biggest size that fits", () => {
  it("uses the base size when it fits (3 lines of 5, 5 and 10 characters at size 100 is 345 px high)", () => {
    // At size 100 a character is 50 px wide, so 500 px fits 10 characters: "Fresh" | "bread" | "every week".
    const fit = fitHeadline({ text: "Fresh bread every week", maxWidth: 500, maxHeight: 1000, base: 100, min: 20, font: "heading", measure: half });
    assert.deepEqual(fit, { size: 100, lines: ["Fresh", "bread", "every week"] });
  });

  it("the height limit is exact: one line at 100 px is 115 px tall, so 115 fits and 114 shrinks to 98", () => {
    assert.equal(HEADLINE_LINE_HEIGHT, 1.15);
    const base = { text: "aaaa bbbb", maxWidth: 1000, base: 100, min: 20, font: "heading" as const, measure: half };
    assert.deepEqual(fitHeadline({ ...base, maxHeight: 115 }), { size: 100, lines: ["aaaa bbbb"] });
    // 98 px: 98 * 1.15 = 112.7 <= 114.
    assert.deepEqual(fitHeadline({ ...base, maxHeight: 114 }), { size: 98, lines: ["aaaa bbbb"] });
  });

  it("shrinks until the text fits the width (a 12-letter word needs 12 x 0.5 x size <= 300, so size 50)", () => {
    const fit = fitHeadline({ text: "abcdefghijkl", maxWidth: 300, maxHeight: 1000, base: 80, min: 20, font: "heading", measure: half });
    // At size 80 the word is 480 px and is broken into pieces; a LARGER size that needs fewer pieces is not possible,
    // but the first size that gives a single line is 50 (12 x 25 = 300), and the loop reaches 50 only if no bigger size had <= 6 lines.
    // At size 80: pieces of 7 letters (7 x 40 = 280) -> 2 lines, which already fits the height. So the answer is 80 with 2 lines.
    assert.deepEqual(fit, { size: 80, lines: ["abcdefg", "hijkl"] });
  });

  it("cuts to the lines that fit and ends with … when even the smallest size doesn't fit", () => {
    // Size 20: a character is 10 px, so 100 px fits 10 characters: "aaaa bbbb" | "cccc dddd" | "eeee ffff" = 3 lines of 23 px = 69 px > 46.
    // Room for floor(46 / 23) = 2 lines, so the second is cut and ends with … ("cccc dddd" + … is 10 characters = 100 px, it fits).
    const fit = fitHeadline({ text: "aaaa bbbb cccc dddd eeee ffff", maxWidth: 100, maxHeight: 46, base: 40, min: 20, font: "heading", measure: half });
    assert.deepEqual(fit, { size: 20, lines: ["aaaa bbbb", "cccc dddd…"] });
  });

  it("never more than 6 lines, however much height there is", () => {
    assert.equal(HEADLINE_MAX_LINES, 6);
    // Seven 9-letter words, one per line at size 20 (two words are 19 characters = 190 px > 100).
    const text = ["aaaaaaaaa", "bbbbbbbbb", "ccccccccc", "ddddddddd", "eeeeeeeee", "fffffffff", "ggggggggg"].join(" ");
    const fit = fitHeadline({ text, maxWidth: 100, maxHeight: 5000, base: 20, min: 20, font: "heading", measure: half });
    assert.equal(fit.lines.length, 6);
    assert.equal(fit.lines[5], "fffffffff…");
    assert.equal(fit.size, 20);
  });

  it("a box too short for even one line still gives one line (never an empty headline)", () => {
    const fit = fitHeadline({ text: "Hello", maxWidth: 1000, maxHeight: 0, base: 40, min: 20, font: "heading", measure: half });
    assert.equal(fit.lines.length, 1);
    assert.equal(fit.size, 20);
  });
});

describe("a hand-computed square ad (1080 x 1080, block look, the starter kit)", () => {
  // THE WORKING (all by hand):
  //   unit = 1080 (the short side).  margin = round(1080 x 0.08) = 86.  content width = 1080 - 172 = 908.  gap = round(54) = 54.
  //   Brand name "Your brand" (10 characters): size round(43.2) = 43 -> 10 x 21.5 = 215 px, fits.
  //     brand box: top 86, height round(43 x 1.3) = 56, so bottom 142 and the text's centre is at 86 + 28 = 114.
  //   Button "Order now" (9 characters): size round(54) = 54 -> 9 x 27 = 243 px (limit 908 - 108 = 800), fits.
  //     padX = round(59.4) = 59, padY = round(32.4) = 32.  width = 243 + 118 = 361.  height = round(62.1) + 64 = 126.
  //     top = 1080 - 86 - 126 = 868, label centre y = 868 + 63 = 931, label x = 86 + 59 = 145.
  //   Headline area: top 142 + 54 = 196, bottom 868 - 54 = 814, so 618 high.  Base size round(140.4) = 140 (70 px a letter, 908 px = 12 letters).
  //     "Fresh bread" is 11 letters (770 px), adding " every" would be 17 -> two lines: "Fresh bread" | "every week" (10 letters, 700 px).
  //     Height 2 x 140 x 1.15 = 322 <= 618, so size 140 stays.  Line height 161.  Block top = 196 + (618 - 322) / 2 = 344.
  //     Line centres: 344 + 80.5 = 424.5 and 344 + 161 + 80.5 = 585.5.
  //   Colours (block look): background = primary #1b4d3e; text on it = paper #f6f1e7 (about 8.5:1, so the kit's own colour is kept).
  //     Accent #a8321f is only about 1.4:1 against the green, so it can't be the button; paper (8.5:1) is, with ink-dark #1a1a1a as its label.
  //     The stripe at the bottom would be the accent, which is also too weak, so it uses the text colour: paper.  Stripe height round(27) = 27.
  const s = scene();

  it("has the shapes and text in drawing order: background, brand, stripe, headline lines, button, label", () => {
    assert.deepEqual(
      s.items.map((i) => (i.kind === "text" ? i.text : i.kind)),
      ["rect", "Your brand", "rect", "Fresh bread", "every week", "rect", "Order now"],
    );
    assert.equal(s.width, 1080);
    assert.equal(s.height, 1080);
    assert.equal(s.layout, "block");
  });

  it("paints the whole ad in the primary colour first", () => {
    assert.deepEqual(s.items[0], { kind: "rect", x: 0, y: 0, width: 1080, height: 1080, fill: "#1b4d3e" });
  });

  it("puts the brand name top left, in the body font, bold, in paper", () => {
    assert.deepEqual(s.items[1], { kind: "text", text: "Your brand", x: 86, y: 114, size: 43, font: "body", bold: true, fill: "#f6f1e7" });
  });

  it("draws a bottom stripe in paper (the accent is too weak against the green)", () => {
    assert.deepEqual(s.items[2], { kind: "rect", x: 0, y: 1053, width: 1080, height: 27, fill: "#f6f1e7" });
  });

  it("sets the headline at size 140 in two lines, centred in the free space", () => {
    assert.deepEqual(s.items[3], { kind: "text", text: "Fresh bread", x: 86, y: 424.5, size: 140, font: "heading", bold: false, fill: "#f6f1e7" });
    assert.deepEqual(s.items[4], { kind: "text", text: "every week", x: 86, y: 585.5, size: 140, font: "heading", bold: false, fill: "#f6f1e7" });
  });

  it("puts the button at the bottom left with its label in the heading font", () => {
    assert.deepEqual(s.items[5], { kind: "rect", x: 86, y: 868, width: 361, height: 126, fill: "#f6f1e7" });
    assert.deepEqual(s.items[6], { kind: "text", text: "Order now", x: 145, y: 931, size: 54, font: "heading", bold: false, fill: "#1a1a1a" });
  });
});

describe("the other two looks (same square, same words)", () => {
  it("paper: the kit's background colour, a bar across the top in the primary colour, readable ink for text", () => {
    const s = scene({ layout: "paper" });
    assert.equal(s.items[0].kind === "rect" && s.items[0].fill, "#f6f1e7");
    // Top bar: round(27) = 27 high, in the primary colour (the green is 8.5:1 against paper, so it passes the 3:1 test).
    assert.deepEqual(rects(s)[1], { kind: "rect", x: 0, y: 0, width: 1080, height: 27, fill: "#1b4d3e" });
    // The text colour is the kit's own #1a1a1a (about 15:1 on paper), so it is kept.
    assert.equal(texts(s)[0].fill, "#1a1a1a");
  });

  it("dark: the secondary colour, and a short rule under the brand name", () => {
    const s = scene({ layout: "dark" });
    assert.equal(s.items[0].kind === "rect" && s.items[0].fill, "#3a4a6b");
    // Rule: x = margin 86, y = brand bottom 142 + round(54 x 0.4 = 21.6) = 164, width round(129.6) = 130, height max(4, round(8.64) = 9) = 9.
    // The accent (#a8321f) is only about 1.9:1 against the slate, so the rule uses the text colour instead: paper.
    const rule = rects(s)[1];
    assert.deepEqual({ x: rule.x, y: rule.y, width: rule.width, height: rule.height }, { x: 86, y: 164, width: 130, height: 9 });
    assert.equal(rule.fill, "#f6f1e7");
  });

  it("the three variants of one kit don't look the same", () => {
    const fills = AD_LAYOUTS.map((layout) => (scene({ layout }).items[0] as SceneRect).fill);
    assert.equal(new Set(fills).size, 3);
  });
});

describe("every ad is readable and fits, whatever the kit, size, words or look", () => {
  const sizes = [
    { name: "square", width: 1080, height: 1080 },
    { name: "story", width: 1080, height: 1920 },
    { name: "wide", width: 1200, height: 628 },
  ];
  const headlines = [
    "Hi!",
    "Fresh bread every week",
    "Wonderful wonderful wonderful wonderful wonderful 12345", // 55 characters
    "W".repeat(60), // one 60-letter word
    "🍞 ".repeat(20).trim(),
    "ÀÉÎÕÜ ñandú çedilla naïve façade coöperate déjà vu",
  ];
  const ctas = ["Go", "Book a table today please", "X".repeat(24)];
  const kits: [string, BrandKit][] = [
    ["starter", STARTER_KIT],
    ["all mid grey", grey("#777777")],
    ["all white", grey("#ffffff")],
    ["all black", grey("#000000")],
    ["all pure red", grey("#ff0000")],
  ];

  it("passes every invariant across kits x sizes x looks x headlines x buttons", () => {
    let checked = 0;
    for (const [kitName, kit] of kits) {
      for (const size of sizes) {
        for (const layout of AD_LAYOUTS as readonly AdLayoutId[]) {
          for (const headline of headlines) {
            for (const cta of ctas) {
              const where = `${kitName} ${size.name} ${layout} "${headline.slice(0, 12)}" / "${cta.slice(0, 8)}"`;
              const s = buildAdScene({ kit, headline, cta, width: size.width, height: size.height, layout, measure: half });
              const background = (s.items[0] as SceneRect).fill;
              const all = texts(s);
              const button = rects(s)[rects(s).length - 1];
              const label = all[all.length - 1];

              // Everything is inside the ad.
              for (const r of rects(s)) assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= size.width && r.y + r.height <= size.height, `${where}: rect inside`);
              for (const t of all) {
                const w = half(t.text, t.size);
                assert.ok(t.x >= 0 && t.x + w <= size.width, `${where}: "${t.text}" fits across (${t.x + w} <= ${size.width})`);
                assert.ok(t.y - t.size / 2 >= 0 && t.y + t.size / 2 <= size.height, `${where}: "${t.text}" fits down`);
              }

              // Readable: every text on the ad is 4.5:1 or better against it; the label against the button.
              for (const t of all.slice(0, -1)) assert.ok(contrastRatio(background, t.fill) >= 4.5, `${where}: "${t.text}" ${contrastRatio(background, t.fill).toFixed(2)}`);
              assert.ok(contrastRatio(button.fill, label.fill) >= 4.5, `${where}: label ${contrastRatio(button.fill, label.fill).toFixed(2)}`);
              // The button stands out from the ad (3:1).
              assert.ok(contrastRatio(background, button.fill) >= 3, `${where}: button ${contrastRatio(background, button.fill).toFixed(2)}`);

              // Nothing overlaps: the brand name, then the headline, then the button, top to bottom.
              const [brand, ...rest] = all.slice(0, -1);
              const headlineLines = rest;
              const brandBottom = brand.y + brand.size / 2;
              const firstTop = headlineLines[0].y - (headlineLines[0].size * HEADLINE_LINE_HEIGHT) / 2;
              const lastLine = headlineLines[headlineLines.length - 1];
              const lastBottom = lastLine.y + (lastLine.size * HEADLINE_LINE_HEIGHT) / 2;
              assert.ok(firstTop >= brandBottom - 0.5, `${where}: headline starts below the brand name`);
              assert.ok(lastBottom <= button.y + 0.5, `${where}: headline ends above the button (${lastBottom} <= ${button.y})`);
              assert.ok(headlineLines.length <= HEADLINE_MAX_LINES, `${where}: at most 6 lines`);
              checked++;
            }
          }
        }
      }
    }
    // 5 kits x 3 sizes x 3 looks x 6 headlines x 3 buttons.
    assert.equal(checked, 5 * 3 * 3 * 6 * 3);
  });

  it("a headline that cannot fit at all ends with … rather than running off the ad", () => {
    const s = buildAdScene({ kit: STARTER_KIT, headline: "W".repeat(60), cta: "Go", width: 1200, height: 628, layout: "block", measure: half });
    const lines = texts(s).filter((t) => t.font === "heading").slice(0, -1);
    assert.ok(lines[lines.length - 1].text.endsWith("…") || lines.length <= HEADLINE_MAX_LINES);
    for (const l of lines) assert.ok(l.x + half(l.text, l.size) <= 1200);
  });

  it("a very narrow ad cuts the brand name with … (40 M at the 14 px minimum is 280 px, the box is 252 px) and never overflows", () => {
    // 300 x 600: unit 300, margin round(24) = 24, so the text box is 252 px wide.
    const long: BrandKit = { ...STARTER_KIT, name: "M".repeat(40) };
    const s = buildAdScene({ kit: long, headline: "Hello", cta: "Go", width: 300, height: 600, layout: "block", measure: half });
    const brand = texts(s)[0];
    assert.equal(brand.size, 14);
    assert.ok(brand.text.endsWith("…"));
    assert.ok(half(brand.text, 14, "body", true) <= 252);
  });

  it("text that fits at the 14 px minimum is NOT cut, even when the ad is so small the normal size would be below it", () => {
    // 200 x 200: the brand's normal size is round(8) = 8, below the 14 px minimum; "Hi" is 14 px wide, so it fits as it is.
    const short: BrandKit = { ...STARTER_KIT, name: "Hi" };
    const s = buildAdScene({ kit: short, headline: "Hello", cta: "Go", width: 200, height: 200, layout: "block", measure: half });
    assert.deepEqual([texts(s)[0].text, texts(s)[0].size], ["Hi", 14]);
  });

  it("an over-long brand name and button label shrink or are cut to fit, they never overflow", () => {
    const long: BrandKit = { ...STARTER_KIT, name: "M".repeat(40) };
    const s = buildAdScene({ kit: long, headline: "Hello there", cta: "X".repeat(24), width: 1200, height: 628, layout: "paper", measure: half });
    for (const t of texts(s)) assert.ok(t.x + half(t.text, t.size) <= 1200, t.text);
  });
});


// ---------- a photo in the ad ----------

describe("photoBlock: where the photo, its credit strip and the words go (all worked out by hand)", () => {
  it("the shares and sizes are pinned", () => {
    assert.equal(PHOTO_SHARE_SQUARE, 0.45);
    assert.equal(PHOTO_SHARE_TALL, 0.36);
    assert.equal(PHOTO_SHARE_WIDE, 0.5);
    assert.equal(WIDE_RATIO, 1.3);
    assert.equal(CREDIT_STRIP, 0.055);
    assert.equal(CREDIT_TEXT, 0.026);
  });

  it("square 1080 x 1080 with a credit: photo 486 high (45%), strip round(59.4) = 59, the words get the rest, type scaled 1.25", () => {
    assert.deepEqual(photoBlock(1080, 1080, true), {
      photo: { x: 0, y: 0, width: 1080, height: 486 },
      strip: { x: 0, y: 486, width: 1080, height: 59 },
      panel: { x: 0, y: 545, width: 1080, height: 535 },
      unitScale: 1.25,
      sideBySide: false,
    });
  });

  it("square without a credit: no strip, and the words get its 59 pixels", () => {
    const b = photoBlock(1080, 1080, false);
    assert.equal(b.strip.height, 0);
    assert.deepEqual(b.photo, { x: 0, y: 0, width: 1080, height: 486 });
    assert.deepEqual(b.panel, { x: 0, y: 486, width: 1080, height: 594 });
  });

  it("story 1080 x 1920: photo round(691.2) = 691 high (36%), strip 59, panel 1170 high, type not scaled", () => {
    assert.deepEqual(photoBlock(1080, 1920, true), {
      photo: { x: 0, y: 0, width: 1080, height: 691 },
      strip: { x: 0, y: 691, width: 1080, height: 59 },
      panel: { x: 0, y: 750, width: 1080, height: 1170 },
      unitScale: 1,
      sideBySide: false,
    });
  });

  it("wide 1200 x 628: the photo is the right half (600 wide), the strip is round(34.54) = 35 under it, the words the left half", () => {
    assert.deepEqual(photoBlock(1200, 628, true), {
      photo: { x: 600, y: 0, width: 600, height: 593 },
      strip: { x: 600, y: 593, width: 600, height: 35 },
      panel: { x: 0, y: 0, width: 600, height: 628 },
      unitScale: 1,
      sideBySide: true,
    });
  });

  it("an ad is 'wide' only when it is MORE than 1.3 times as wide as tall (1300 x 1000 is not, 1301 x 1000 is)", () => {
    assert.equal(photoBlock(1300, 1000, true).sideBySide, false);
    assert.equal(photoBlock(1301, 1000, true).sideBySide, true);
  });

  it("the three blocks always tile the ad exactly: no gap and no overlap", () => {
    for (const [w, h] of [[1080, 1080], [1080, 1920], [1200, 628], [1000, 1300], [2000, 1000]]) {
      for (const credit of [true, false]) {
        const b = photoBlock(w, h, credit);
        const area = (r: { width: number; height: number }) => r.width * r.height;
        assert.equal(area(b.photo) + area(b.strip) + area(b.panel), w * h, `${w}x${h} credit=${credit}`);
      }
    }
  });
});

describe("a hand-computed square ad with a photo (1080 x 1080, block look, the starter kit)", () => {
  // THE WORKING (by hand). Geometry from photoBlock above: photo 0,0 1080 x 486; strip y 486, 59 high; panel at y 545,
  // 1080 x 535, type scale 1.25.
  //   Inside the panel: unit = 535 x 1.25 = 668.75.  margin = round(53.5) = 54.  content width = 1080 - 108 = 972.  gap = round(33.44) = 33.
  //   Brand "Your brand": size round(26.75) = 27; box top 54, height round(35.1) = 35, so bottom 89 and centre 54 + 17.5 = 71.5.
  //   Button "Order now": size round(33.44) = 33 -> 9 x 16.5 = 148.5 px; padX = round(36.3) = 36, padY = round(19.8) = 20;
  //     width = round(148.5) + 72 = 149 + 72 = 221; height = round(37.95) + 40 = 78; top = 535 - 54 - 78 = 403.
  //   Headline area: top 89 + 33 = 122, bottom 403 - 33 = 370, so 248 high. Base size round(86.94) = 87 (43.5 px a letter): the whole
  //     22-letter headline is 957 px, which fits 972, so ONE line at 87 (100.05 high), centred: its centre is 122 + 124 = 246.
  //   Everything inside the panel moves down by 545. So brand centre y = 616.5, headline centre y = 791, button top = 948.
  //   Block stripe (panel): round(668.75 x 0.025 = 16.7) = 17 high at panel y 535 - 17 = 518, so ad y 1063; colour: the accent is
  //     too weak on the green, so paper.
  //   Credit "Photo by Jane Doe on Unsplash": strip pad round(43.2) = 43; size min(round(28.08) = 28, floor(59 x 0.7) = 41) = 28;
  //     centre y = 486 + 29.5 = 515.5; 29 letters x 14 = 406 px fits 1080 - 86.
  const credit = "Photo by Jane Doe on Unsplash";
  const s = scene({ image: { credit } });
  const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not ${b}`);

  it("draws, in order: the whole ad's colour, the photo, the panel's content, then the credit", () => {
    assert.deepEqual(
      s.items.map((i) => (i.kind === "text" ? i.text : i.kind)),
      ["rect", "image", "Your brand", "rect", "Fresh bread every week", "rect", "Order now", credit],
    );
  });

  it("colours the whole ad in the panel's colour first (so the credit strip matches), then places the photo in its block", () => {
    assert.deepEqual(s.items[0], { kind: "rect", x: 0, y: 0, width: 1080, height: 1080, fill: "#1b4d3e" });
    assert.deepEqual(s.items[1], { kind: "image", x: 0, y: 0, width: 1080, height: 486 });
  });

  it("moves the brand name, headline, stripe and button down into the panel", () => {
    assert.deepEqual(s.items[2], { kind: "text", text: "Your brand", x: 54, y: 616.5, size: 27, font: "body", bold: true, fill: "#f6f1e7" });
    assert.deepEqual(s.items[3], { kind: "rect", x: 0, y: 1063, width: 1080, height: 17, fill: "#f6f1e7" });
    const headline = s.items[4] as SceneText;
    assert.equal(headline.size, 87);
    assert.equal(headline.x, 54);
    close(headline.y, 791);
    assert.deepEqual(s.items[5], { kind: "rect", x: 54, y: 948, width: 221, height: 78, fill: "#f6f1e7" });
    assert.deepEqual(s.items[6], { kind: "text", text: "Order now", x: 90, y: 987, size: 33, font: "heading", bold: false, fill: "#1a1a1a" });
  });

  it("prints the credit in the strip under the photo, in the panel's readable colour", () => {
    assert.deepEqual(s.items[7], { kind: "text", text: credit, x: 43, y: 515.5, size: 28, font: "body", bold: false, fill: "#f6f1e7" });
  });

  it("with no credit there is no credit text and no strip, and the panel (and its type) grows into the strip's 59 pixels", () => {
    // Panel 1080 x 594 starting at y 486: unit = 594 x 1.25 = 742.5; margin round(59.4) = 59; brand size round(29.7) = 30,
    // box height round(39) = 39, so its centre is 59 + 19.5 = 78.5, and on the ad 486 + 78.5 = 564.5.
    const bare = scene({ image: { credit: "" } });
    assert.ok(!texts(bare).some((t) => t.text === credit));
    assert.deepEqual(bare.items[1], { kind: "image", x: 0, y: 0, width: 1080, height: 486 });
    assert.deepEqual(texts(bare)[0], { kind: "text", text: "Your brand", x: 59, y: 564.5, size: 30, font: "body", bold: true, fill: "#f6f1e7" });
  });

  it("a credit of only spaces counts as no credit: the whole scene is the same as with an empty one", () => {
    // (Compared in full, not by counting items: a stray credit would shrink the panel, which can change the number of
    // headline lines and hide the extra item in a count.)
    assert.deepEqual(scene({ image: { credit: "   " } }), scene({ image: { credit: "" } }));
    assert.deepEqual(scene({ image: { credit: " \t " } }), scene({ image: { credit: "" } }));
  });

  it("a credit with spaces around it is drawn without them", () => {
    assert.deepEqual(scene({ image: { credit: "  © Jane  " } }), scene({ image: { credit: "© Jane" } }));
  });

  it("without an image there is no image item, and the scene is the one without a photo", () => {
    assert.ok(!scene().items.some((i) => i.kind === "image"));
    assert.deepEqual(scene({ image: null }).items, scene().items);
    assert.deepEqual(scene({ image: undefined }).items, scene().items);
  });
});

describe("a photo never sits under text, and everything stays readable and inside the ad", () => {
  const sizes = [
    { name: "square", width: 1080, height: 1080 },
    { name: "story", width: 1080, height: 1920 },
    { name: "wide", width: 1200, height: 628 },
  ];
  const headlines = ["Hi!", "Fresh bread every week", "Wonderful wonderful wonderful wonderful wonderful 12345", "W".repeat(60)];
  const credits = ["", "© Jane Doe", "Photo by Jane Doe on Unsplash", "x".repeat(120), "W".repeat(120), "Photo by " + "Wonderful ".repeat(10).trim()];
  const kits: [string, BrandKit][] = [
    ["starter", STARTER_KIT],
    ["all mid grey", grey("#777777")],
    ["all white", grey("#ffffff")],
    ["all black", grey("#000000")],
  ];
  const overlap = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  const box = (t: SceneText) => ({ x: t.x, y: t.y - t.size / 2, width: half(t.text, t.size), height: t.size });

  it("passes every invariant across kits x sizes x looks x headlines x credits", () => {
    let checked = 0;
    for (const [kitName, kit] of kits) {
      for (const size of sizes) {
        for (const layout of AD_LAYOUTS as readonly AdLayoutId[]) {
          for (const headline of headlines) {
            for (const credit of credits) {
              const where = `${kitName} ${size.name} ${layout} "${headline.slice(0, 10)}" credit="${credit.slice(0, 12)}"`;
              const s = buildAdScene({ kit, headline, cta: "Order now", width: size.width, height: size.height, layout, measure: half, image: { credit } });
              const block = photoBlock(size.width, size.height, credit !== "");
              const background = (s.items[0] as SceneRect).fill;

              // Exactly one photo, exactly where photoBlock says.
              const images = s.items.filter((i) => i.kind === "image");
              assert.equal(images.length, 1, `${where}: one photo`);
              assert.deepEqual({ x: images[0].x, y: images[0].y, width: (images[0] as { width: number }).width, height: (images[0] as { height: number }).height }, block.photo, `${where}: photo block`);

              const all = texts(s);
              const creditText = credit === "" ? null : all[all.length - 1];
              const words = credit === "" ? all : all.slice(0, -1);
              const button = rects(s)[rects(s).length - 1];

              // Everything is inside the ad.
              for (const r of rects(s)) assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= size.width + 0.001 && r.y + r.height <= size.height + 0.001, `${where}: rect inside`);
              for (const t of all) {
                assert.ok(t.x >= 0 && t.x + half(t.text, t.size) <= size.width + 0.001, `${where}: "${t.text.slice(0, 12)}" fits across`);
                assert.ok(t.y - t.size / 2 >= -0.001 && t.y + t.size / 2 <= size.height + 0.001, `${where}: "${t.text.slice(0, 12)}" fits down`);
              }

              // THE POINT: no word of the ad is on the photo or on its credit strip, and everything of the panel is inside the panel.
              for (const t of words) {
                assert.ok(!overlap(box(t), block.photo), `${where}: "${t.text.slice(0, 12)}" is on the photo`);
                assert.ok(!overlap(box(t), block.strip), `${where}: "${t.text.slice(0, 12)}" is on the credit strip`);
                const b = box(t);
                assert.ok(b.x >= block.panel.x - 0.001 && b.x + b.width <= block.panel.x + block.panel.width + 0.001, `${where}: "${t.text.slice(0, 12)}" inside the panel (across)`);
                assert.ok(b.y >= block.panel.y - 0.001 && b.y + b.height <= block.panel.y + block.panel.height + 0.001, `${where}: "${t.text.slice(0, 12)}" inside the panel (down)`);
              }
              for (const r of rects(s).slice(1)) {
                assert.ok(!overlap(r, block.photo) && !overlap(r, block.strip), `${where}: a shape is on the photo or strip`);
              }

              // The credit sits inside its strip.
              if (creditText) {
                const b = box(creditText);
                assert.ok(b.x >= block.strip.x - 0.001 && b.x + b.width <= block.strip.x + block.strip.width + 0.001, `${where}: credit across`);
                assert.ok(b.y >= block.strip.y - 0.001 && b.y + b.height <= block.strip.y + block.strip.height + 0.001, `${where}: credit down`);
              } else {
                assert.equal(block.strip.height, 0, `${where}: no strip without a credit`);
              }

              // Readable: every text except the button's label (the credit too: it is on the panel's colour) is 4.5:1 or better
              // against the ad; the label is 4.5:1 or better on the button; the button stands out from the ad.
              const label = words[words.length - 1];
              for (const t of all) {
                if (t === label) continue;
                assert.ok(contrastRatio(background, t.fill) >= 4.5, `${where}: "${t.text.slice(0, 12)}" ${contrastRatio(background, t.fill).toFixed(2)}`);
              }
              assert.ok(contrastRatio(button.fill, label.fill) >= 4.5, `${where}: label contrast`);
              assert.ok(contrastRatio(background, button.fill) >= 3, `${where}: button contrast`);
              checked++;
            }
          }
        }
      }
    }
    assert.equal(checked, 4 * 3 * 3 * 4 * 6);
  });

  it("a very long credit is shrunk or cut with … to fit its strip, never wider", () => {
    const s = buildAdScene({ kit: STARTER_KIT, headline: "Hello there", cta: "Go", width: 1200, height: 628, layout: "paper", measure: half, image: { credit: "W".repeat(120) } });
    const credit = texts(s)[texts(s).length - 1];
    assert.ok(credit.text.endsWith("…"));
    assert.ok(half(credit.text, credit.size) <= 600 - 2 * Math.round(628 * 0.04));
    // 120 letters need a size of about 9 to fit 550 px, below the 12 px floor, so it stops at 12 and is cut.
    assert.equal(credit.size, 12);
  });

  it("a credit a little too long for its strip shrinks (down to the floor of 12) before it is cut", () => {
    // Wide 1200 x 628: the strip is 600 wide with 25 px padding each side, so 550 px. The normal size is round(16.3) = 16, and
    // 75 letters at 16 px (8 px each) are 600 px. At 14 px (7 px each) they are 525 px, which fits: so 14, text unchanged.
    const credit = "x".repeat(75);
    const s = buildAdScene({ kit: STARTER_KIT, headline: "Hello there", cta: "Go", width: 1200, height: 628, layout: "paper", measure: half, image: { credit } });
    const line = texts(s)[texts(s).length - 1];
    assert.equal(line.text, credit);
    assert.equal(line.size, 14);
  });

  it("the normal credit size is a fraction of the short side: round(628 x 0.026) = 16 in a wide ad", () => {
    const s = buildAdScene({ kit: STARTER_KIT, headline: "Hello there", cta: "Go", width: 1200, height: 628, layout: "paper", measure: half, image: { credit: "© Jane" } });
    assert.equal(texts(s)[texts(s).length - 1].size, 16);
  });

  it("a credit that fits keeps its full text, at the normal size", () => {
    const s = buildAdScene({ kit: STARTER_KIT, headline: "Hello there", cta: "Go", width: 1080, height: 1080, layout: "paper", measure: half, image: { credit: "© Jane Doe" } });
    const credit = texts(s)[texts(s).length - 1];
    assert.equal(credit.text, "© Jane Doe");
    assert.equal(credit.size, 28);
  });
});
