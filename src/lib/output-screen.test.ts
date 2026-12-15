// Tests for the language check on model-written text (output-screen.ts).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BLOCKED_WORDS, SCREEN_CATEGORIES, normalizeForScreen, screenAll, screenText } from "./output-screen.ts";

describe("normalizeForScreen", () => {
  it("lower-cases and turns punctuation into single spaces", () => {
    assert.equal(normalizeForScreen("Hello,  WORLD"), "hello world");
    assert.equal(normalizeForScreen("Rye & Co. - Bakers"), "rye co bakers");
  });
  it("folds accents and drops zero-width characters and apostrophes", () => {
    assert.equal(normalizeForScreen("Café"), "cafe");
    assert.equal(normalizeForScreen("f​u‍c⁠k"), "fuck");
    assert.equal(normalizeForScreen("don't"), "dont");
    assert.equal(normalizeForScreen("don’t"), "dont");
  });
  it("reads leetspeak characters as letters", () => {
    // @=a $=s 0=o 1=i 3=e 4=a 5=s 7=t
    assert.equal(normalizeForScreen("@$01345 7"), "asoieas t");
    assert.equal(normalizeForScreen("sh!t"), "shit", "'!' reads as i");
  });
  it("joins a word spelled out with spaces or dots, but only for runs of four or more letters", () => {
    assert.equal(normalizeForScreen("f u c k"), "fuck");
    assert.equal(normalizeForScreen("f.u.c.k"), "fuck");
    assert.equal(normalizeForScreen("a b c"), "a b c", "three single letters are left alone");
    assert.equal(normalizeForScreen("to be or not"), "to be or not");
  });
  it("returns an empty string for text with no letters, and turns digits with no letter meaning into spaces", () => {
    assert.equal(normalizeForScreen("— ... —"), "");
    // 1 -> i, 2 is not a letter or a leetspeak character (a space), 3 -> e.
    assert.equal(normalizeForScreen("  123  "), "i e");
  });
});

describe("screenText: blocked words", () => {
  const cases: [string, string][] = [
    ["You're a Nazi", "hate"],
    ["white power", "hate"],
    ["I will kill you", "threat"],
    ["kill yourself", "threat"],
    ["this is fucking great", "profanity"],
    ["Motherfucker Bakery", "profanity"],
    ["cunt", "profanity"],
    ["porn hub", "sexual"],
    ["Slut Shoes", "sexual"],
  ];
  for (const [text, category] of cases) {
    it(`"${text}" is ${category}`, () => assert.equal(screenText(text), category));
  }
  it("catches repeated letters, leetspeak, spaced-out letters and capitals", () => {
    assert.equal(screenText("fuuuuck"), "profanity");
    assert.equal(screenText("FUCK"), "profanity");
    assert.equal(screenText("f.u.c.k"), "profanity");
    assert.equal(screenText("p0rn"), "sexual");
    assert.equal(screenText("wh0re"), "sexual");
    assert.equal(screenText("fück"), "profanity", "accents are folded");
  });
  it("a doubled letter in the word must still appear doubled (kill needs 'll')", () => {
    assert.equal(screenText("kill you"), "threat");
    assert.equal(screenText("kiilllll you"), "threat");
    assert.equal(screenText("kil you"), null, "one l is a different word");
  });
  it("only matches WHOLE words and phrases", () => {
    for (const fine of ["Scunthorpe", "Cocktail", "Assess", "Class", "Pornography Studies Press".replace("Pornography", "Pornographic"), "Knazi", "Skill you"]) {
      assert.equal(screenText(fine), null, fine);
    }
    assert.equal(screenText("kill yourselves"), null, "not on the list as a word, so only the exact phrases count");
    assert.equal(screenText("Pornography"), "sexual", "but the listed word itself does");
  });
  it("lets ordinary brand text through", () => {
    for (const fine of ["Rye & Co", "Bread worth waking up for", "Warm and plain-spoken", "7-Eleven Bakery", "Crust", "Dr. Smith's Dental", "Hello, world"]) {
      assert.equal(screenText(fine), null, fine);
    }
  });
  it("empty text and text with no letters are fine", () => {
    assert.equal(screenText(""), null);
    assert.equal(screenText("   "), null);
    assert.equal(screenText("—"), null);
  });
  it("the most serious category wins when several match", () => {
    assert.equal(screenText("fuck nazi porn"), "hate");
    assert.equal(screenText("fuck porn"), "profanity");
    assert.equal(screenText("kill you fuck"), "threat");
  });
});

describe("screenText: markup, links and emails", () => {
  for (const bad of ["<script>alert(1)</script>", "a > b", "visit https://x.example", "http://x", "www.example.com", "mail me at a.b@example.com", "HTTPS://X.COM"]) {
    it(`refuses ${JSON.stringify(bad)}`, () => assert.equal(screenText(bad), "markup"));
  }
  for (const fine of ["Rye & Co", "Fresh. Local. Honest.", "Q&A", "50% off", "email-free", "wwwonderful", "a@b"]) {
    it(`allows ${JSON.stringify(fine)}`, () => assert.equal(screenText(fine), null));
  }
  it("markup ranks below real words when both are present", () => {
    assert.equal(screenText("<b>fuck</b>"), "profanity");
  });
});

describe("screenAll", () => {
  it("is null when every text is fine, and for an empty list", () => {
    assert.equal(screenAll(["Rye & Co", "Bread worth waking up for"]), null);
    assert.equal(screenAll([]), null);
  });
  it("reports a problem in ANY of the texts, whatever its position", () => {
    assert.equal(screenAll(["fine", "fine", "fuck"]), "profanity");
    assert.equal(screenAll(["fuck", "fine", "fine"]), "profanity");
  });
  it("reports the most serious category across all the texts, not the first one found", () => {
    assert.equal(screenAll(["fuck", "nazi"]), "hate");
    assert.equal(screenAll(["<b>", "porn"]), "sexual");
  });
});

describe("the word list", () => {
  it("has the agreed categories in severity order, every term clean and lower-case", () => {
    assert.deepEqual([...SCREEN_CATEGORIES], ["hate", "threat", "profanity", "sexual", "markup"]);
    for (const [category, terms] of Object.entries(BLOCKED_WORDS)) {
      assert.ok(terms.length > 0, category);
      for (const term of terms) assert.match(term, /^[a-z]+( [a-z]+)*$/, `${category}: "${term}"`);
    }
  });
  it("every listed term is itself caught", () => {
    for (const [category, terms] of Object.entries(BLOCKED_WORDS)) {
      for (const term of terms) assert.equal(screenText(term), category, `"${term}" should be ${category}`);
    }
  });
});
