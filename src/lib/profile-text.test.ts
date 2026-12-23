// Tests for src/lib/profile-text.ts (the rules for "About me" and "What I'm working toward").
// Run with `npm test`. Expected values are written out by hand; every limit is tested on both sides.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_PROFILE_LINKS,
  PROFILE_PARSE,
  PROFILE_TEXT_ERRORS,
  PROFILE_TEXT_LIMITS,
  profileTextErrorMessage,
  validateProfileText,
  validateProfileTexts,
} from "./profile-text.ts";
import { parseBlocks } from "./rich-text.ts";

// `n` copies of one https link, separated by spaces.
const links = (n: number) => Array.from({ length: n }, (_, i) => `[site ${i}](https://example.com/${i})`).join(" ");

describe("policy numbers (pinned with literals)", () => {
  it("2,000 characters for a bio, 1,000 for working toward, 5 links each", () => {
    assert.deepEqual(PROFILE_TEXT_LIMITS, { bio: 2000, looking_for: 1000 });
    assert.equal(MAX_PROFILE_LINKS, 5);
  });

  it("profile texts are parsed in the basic flavor with the profile link cap", () => {
    assert.deepEqual(PROFILE_PARSE, { flavor: "basic", maxLinks: 5 });
  });
});

describe("validateProfileText", () => {
  it("an empty or blank box is allowed and stored as null (both fields are optional)", () => {
    assert.deepEqual(validateProfileText("bio", ""), { ok: true, value: null });
    assert.deepEqual(validateProfileText("bio", "  \n\n \t "), { ok: true, value: null });
    // Not a string at all (a hand-made request): treated as an empty box, never stored.
    assert.deepEqual(validateProfileText("looking_for", null), { ok: true, value: null });
    assert.deepEqual(validateProfileText("looking_for", 42), { ok: true, value: null });
  });

  it("returns the cleaned text (trimmed, Windows line endings unified, direction overrides removed)", () => {
    assert.deepEqual(validateProfileText("bio", "  Hi **there**\r\n- one‮\r\n- two  "), {
      ok: true,
      value: "Hi **there**\n- one\n- two",
    });
  });

  it("a bio of exactly 2,000 characters is allowed; 2,001 is refused as too long", () => {
    assert.deepEqual(validateProfileText("bio", "a".repeat(2000)), { ok: true, value: "a".repeat(2000) });
    assert.deepEqual(validateProfileText("bio", "a".repeat(2001)), { ok: false, error: "bio_too_long" });
  });

  it("working toward has its own, smaller limit: 1,000 allowed, 1,001 refused", () => {
    assert.equal(validateProfileText("looking_for", "b".repeat(1000)).ok, true);
    assert.deepEqual(validateProfileText("looking_for", "b".repeat(1001)), { ok: false, error: "looking_for_too_long" });
    // The same 1,001 characters are fine as a bio: the limit belongs to the field.
    assert.equal(validateProfileText("bio", "b".repeat(1001)).ok, true);
  });

  it("counts an emoji as one character, like the database's char_length", () => {
    // "😀" is two UTF-16 units, so .length would say 4,000 here.
    assert.equal(validateProfileText("bio", "😀".repeat(2000)).ok, true);
    assert.deepEqual(validateProfileText("bio", "😀".repeat(2001)), { ok: false, error: "bio_too_long" });
  });

  it("refuses HTML tags and images, naming the field", () => {
    assert.deepEqual(validateProfileText("bio", "Hi <b>there</b>"), { ok: false, error: "bio_html" });
    assert.deepEqual(validateProfileText("looking_for", "![me](https://example.com/me.png)"), { ok: false, error: "looking_for_image" });
    // A lone "<" is not a tag ("I <3 code" is fine).
    assert.equal(validateProfileText("bio", "I <3 code").ok, true);
  });

  it("refuses an unsafe link and a misleading link", () => {
    assert.deepEqual(validateProfileText("bio", "[me](javascript:alert(1))"), { ok: false, error: "bio_bad_link" });
    assert.deepEqual(validateProfileText("bio", "[paypal.com](https://evil.example)"), { ok: false, error: "bio_misleading_link" });
    assert.equal(validateProfileText("bio", "[My portfolio](https://example.com)").ok, true);
  });

  it("allows 5 links and refuses the 6th (a job posting would allow 20)", () => {
    assert.equal(validateProfileText("bio", links(5)).ok, true);
    assert.deepEqual(validateProfileText("bio", links(6)), { ok: false, error: "bio_too_many_links" });
  });

  it("does NOT refuse heading, callout, divider or highlight marks: they are just text in a bio", () => {
    const old = "## Hello\n> quoted\n---\n==wow==";
    assert.deepEqual(validateProfileText("bio", old), { ok: true, value: old });
  });

  it("checks the length before the markup (a long text with HTML reports too_long)", () => {
    assert.deepEqual(validateProfileText("bio", `<b>${"a".repeat(2000)}`), { ok: false, error: "bio_too_long" });
  });
});

describe("validateProfileTexts (the whole form)", () => {
  const form = (values: Record<string, unknown>) => (key: string) => values[key];

  it("returns both cleaned texts, null for an empty one", () => {
    assert.deepEqual(validateProfileTexts(form({ bio: " Hi ", looking_for: "" })), { ok: true, bio: "Hi", looking_for: null });
  });

  it("reports the bio's problem first when both are wrong (the order on the page)", () => {
    assert.deepEqual(validateProfileTexts(form({ bio: "<i>x</i>", looking_for: "c".repeat(1001) })), { ok: false, error: "bio_html" });
  });

  it("reports a working-toward problem when the bio is fine", () => {
    assert.deepEqual(validateProfileTexts(form({ bio: "ok", looking_for: "c".repeat(1001) })), { ok: false, error: "looking_for_too_long" });
  });
});

describe("error messages", () => {
  it("has exactly one message for each field and problem (2 x 6 = 12)", () => {
    assert.deepEqual(Object.keys(PROFILE_TEXT_ERRORS).sort(), [
      "bio_bad_link",
      "bio_html",
      "bio_image",
      "bio_misleading_link",
      "bio_too_long",
      "bio_too_many_links",
      "looking_for_bad_link",
      "looking_for_html",
      "looking_for_image",
      "looking_for_misleading_link",
      "looking_for_too_long",
      "looking_for_too_many_links",
    ]);
  });

  it("names the field and the number in the message", () => {
    assert.equal(PROFILE_TEXT_ERRORS.bio_too_long, "“About me” can be at most 2,000 characters.");
    assert.equal(PROFILE_TEXT_ERRORS.looking_for_too_long, "“What I’m working toward” can be at most 1,000 characters.");
    assert.equal(PROFILE_TEXT_ERRORS.bio_too_many_links, "“About me” can have at most 5 links.");
  });

  it("profileTextErrorMessage looks up only known codes, never echoing the URL", () => {
    assert.equal(profileTextErrorMessage("bio_html"), PROFILE_TEXT_ERRORS.bio_html);
    assert.equal(profileTextErrorMessage(undefined), null);
    assert.equal(profileTextErrorMessage("<script>alert(1)</script>"), null);
    // An inherited property name is not one of ours (Object.hasOwn, not `in`).
    assert.equal(profileTextErrorMessage("toString"), null);
    assert.equal(profileTextErrorMessage("too_long"), null); // a problem without its field
  });
});

describe("how a profile text is drawn (the basic flavor through PROFILE_PARSE)", () => {
  it("bold, a list and a link are formatting; a heading line stays a plain paragraph", () => {
    assert.deepEqual(parseBlocks("## Me\n**Hi**\n\n- [site](https://example.com)", PROFILE_PARSE).blocks, [
      { t: "paragraph", lines: [[{ t: "text", text: "## Me" }], [{ t: "strong", children: [{ t: "text", text: "Hi" }] }]] },
      { t: "list", ordered: false, items: [[{ t: "link", href: "https://example.com/", label: "site" }]] },
    ]);
  });
});
