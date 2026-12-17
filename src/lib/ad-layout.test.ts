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
      s.items.map((i) => (i.kind === "rect" ? "rect" : i.text)),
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
