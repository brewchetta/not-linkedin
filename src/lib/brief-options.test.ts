// Tests for the brand kit's guided choices (brief-options.ts). The lists are pinned with literals once, so a change
// to a list is a deliberate decision (the form, the prompt and the validator all read the same lists).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BRIEF_COLOR_FAMILIES,
  BRIEF_CUSTOMERS,
  BRIEF_INDUSTRIES,
  BRIEF_MOODS,
  BRIEF_SCALES,
  DEFAULT_SEED_COLOR,
  MAX_AVOIDED_COLORS,
  MAX_LIKED_COLORS,
  MAX_MOODS,
  SCALE_DEFAULT,
  SCALE_MAX,
  SCALE_MIN,
  defaultScales,
  isOptionId,
  optionLabel,
  scaleFieldName,
  scaleWords,
} from "./brief-options.ts";

const ids = (list: readonly { id: string }[]) => list.map((o) => o.id);

describe("the option lists", () => {
  it("industries are exactly the agreed ids", () => {
    assert.deepEqual(ids(BRIEF_INDUSTRIES), [
      "food-drink", "retail", "health-wellness", "beauty-fashion", "sports-fitness", "tech", "creative-media", "education",
      "professional-services", "finance", "trades-construction", "real-estate", "travel-hospitality", "manufacturing", "nonprofit",
    ]);
  });
  it("customers are exactly the agreed ids", () => {
    assert.deepEqual(ids(BRIEF_CUSTOMERS), ["consumers", "businesses", "institutions", "mix"]);
  });
  it("moods are exactly the agreed ids (16)", () => {
    assert.deepEqual(ids(BRIEF_MOODS), [
      "warm", "calm", "energetic", "trustworthy", "elegant", "rugged", "minimal", "cozy",
      "techy", "handmade", "youthful", "adventurous", "luxurious", "earthy", "witty", "caring",
    ]);
  });
  it("colour families are exactly the agreed ids (10)", () => {
    assert.deepEqual(ids(BRIEF_COLOR_FAMILIES), ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "brown", "neutral"]);
  });
  it("every id is unique inside its list, lower-case with dashes only, and every label is a non-empty line", () => {
    for (const [name, list] of Object.entries({ BRIEF_INDUSTRIES, BRIEF_CUSTOMERS, BRIEF_MOODS, BRIEF_COLOR_FAMILIES })) {
      assert.equal(new Set(ids(list)).size, list.length, `${name}: ids must be unique`);
      for (const o of list) {
        assert.match(o.id, /^[a-z]+(-[a-z]+)*$/, `${name}: ${o.id}`);
        assert.ok(o.label.trim().length > 0 && !o.label.includes("\n"), `${name}: label of ${o.id}`);
      }
    }
  });
  it("every colour family has a real #rrggbb sample, and so does the picker's starting colour", () => {
    for (const c of BRIEF_COLOR_FAMILIES) assert.match(c.sample, /^#[0-9a-f]{6}$/, c.id);
    assert.match(DEFAULT_SEED_COLOR, /^#[0-9a-f]{6}$/);
  });
});

describe("how many a person may pick (pinned once with literals)", () => {
  it("has the agreed numbers", () => {
    assert.equal(MAX_MOODS, 5);
    assert.equal(MAX_LIKED_COLORS, 3);
    assert.equal(MAX_AVOIDED_COLORS, 3);
  });
});

describe("the personality scales", () => {
  it("are exactly the four agreed dials, in order", () => {
    assert.deepEqual(
      BRIEF_SCALES.map((s) => [s.id, s.low, s.high]),
      [
        ["playful_serious", "Playful", "Serious"],
        ["classic_modern", "Classic", "Modern"],
        ["understated_bold", "Understated", "Bold"],
        ["everyday_premium", "Everyday", "Premium"],
      ],
    );
  });
  it("run 1 to 5 with the middle (3) meaning no preference", () => {
    assert.equal(SCALE_MIN, 1);
    assert.equal(SCALE_MAX, 5);
    assert.equal(SCALE_DEFAULT, 3);
  });
  it("defaultScales puts every dial in the middle and returns a FRESH object each time", () => {
    assert.deepEqual(defaultScales(), { playful_serious: 3, classic_modern: 3, understated_bold: 3, everyday_premium: 3 });
    const a = defaultScales();
    a.classic_modern = 5;
    assert.equal(defaultScales().classic_modern, 3, "changing one copy must not change the next");
  });
  it("scaleFieldName gives the radio group's form name", () => {
    assert.equal(scaleFieldName("playful_serious"), "scale_playful_serious");
    assert.equal(scaleFieldName("everyday_premium"), "scale_everyday_premium");
  });
  it("scaleWords describes all five positions in words", () => {
    const playful = BRIEF_SCALES[0];
    assert.equal(scaleWords(playful, 1), "very playful");
    assert.equal(scaleWords(playful, 2), "leaning playful");
    assert.equal(scaleWords(playful, 3), "balanced (no preference)");
    assert.equal(scaleWords(playful, 4), "leaning serious");
    assert.equal(scaleWords(playful, 5), "very serious");
  });
  it("scaleWords lower-cases whichever end it names", () => {
    const bold = BRIEF_SCALES[2];
    assert.equal(scaleWords(bold, 1), "very understated");
    assert.equal(scaleWords(bold, 5), "very bold");
    assert.equal(scaleWords(bold, 4), "leaning bold");
  });
});

describe("isOptionId and optionLabel", () => {
  it("isOptionId accepts only exact ids, and only strings", () => {
    assert.equal(isOptionId(BRIEF_MOODS, "warm"), true);
    assert.equal(isOptionId(BRIEF_MOODS, "Warm"), false, "ids are lower-case");
    assert.equal(isOptionId(BRIEF_MOODS, " warm"), false);
    assert.equal(isOptionId(BRIEF_MOODS, ""), false);
    assert.equal(isOptionId(BRIEF_MOODS, "constructor"), false, "must not find Object.prototype members");
    assert.equal(isOptionId(BRIEF_MOODS, "__proto__"), false);
    for (const bad of [5, null, undefined, {}, ["warm"], true]) assert.equal(isOptionId(BRIEF_MOODS, bad), false, JSON.stringify(bad));
  });
  it("optionLabel looks an id up and gives null for an unknown one", () => {
    assert.equal(optionLabel(BRIEF_INDUSTRIES, "food-drink"), "Food and drink");
    assert.equal(optionLabel(BRIEF_COLOR_FAMILIES, "neutral"), "Black, white or grey");
    assert.equal(optionLabel(BRIEF_MOODS, "nope"), null);
    assert.equal(optionLabel(BRIEF_MOODS, "constructor"), null);
  });
});
