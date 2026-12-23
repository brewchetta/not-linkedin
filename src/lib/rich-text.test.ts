// Tests for src/lib/rich-text.ts (the safe markdown subset used for job descriptions).
// Run with `npm test`. Expected values are written out by hand; every limit is tested on both sides.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DESCRIPTION_ERRORS,
  MAX_DESCRIPTION_CHARS,
  MAX_LINKS,
  MAX_LINK_LABEL_CHARS,
  MAX_LINK_URL_CHARS,
  charCount,
  descriptionErrorMessage,
  isMisleadingLabel,
  markupError,
  normalizeDescription,
  parseBlocks,
  safeLinkUrl,
  toMatchingText,
  validateDescription,
  type Block,
  type Inline,
} from "./rich-text.ts";
import { analyzeJob, matchSkills } from "./match.ts";

// Small builders so the expected trees below stay readable.
const text = (s: string): Inline => ({ t: "text", text: s });
// The inline pieces of the FIRST line of a one-paragraph description.
function inl(markdown: string): Inline[] {
  const block = parseBlocks(markdown).blocks[0];
  assert.equal(block?.t, "paragraph", `"${markdown}" should be one paragraph`);
  return (block as Extract<Block, { t: "paragraph" }>).lines[0];
}

describe("policy numbers (pinned with literals)", () => {
  it("10,000 characters, 20 links, 500-character addresses, 120-character link labels", () => {
    assert.equal(MAX_DESCRIPTION_CHARS, 10000);
    assert.equal(MAX_LINKS, 20);
    assert.equal(MAX_LINK_URL_CHARS, 500);
    assert.equal(MAX_LINK_LABEL_CHARS, 120);
  });
});

describe("safeLinkUrl", () => {
  it("accepts an ordinary https address and returns it cleaned", () => {
    assert.equal(safeLinkUrl("https://example.com/jobs"), "https://example.com/jobs");
    // The URL class lower-cases the host and adds the "/" path: the stored/rendered form.
    assert.equal(safeLinkUrl("HTTPS://EXAMPLE.COM"), "https://example.com/");
    assert.equal(safeLinkUrl("https://jobs.example.co.uk/a?b=1#c"), "https://jobs.example.co.uk/a?b=1#c");
  });

  it("refuses every other scheme or shape, naming the case", () => {
    const refused = [
      "http://example.com",
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "data:text/html,<b>x</b>",
      "mailto:a@example.com",
      "//example.com",
      "https:example.com", // not literally "https://"
      "example.com",
      "https://user:pw@example.com", // credentials hide the real host
      "https://paypal.com@evil.example",
      "https://localhost", // no dot in the host
      "https://exa mple.com", // space
      "https://example.com/a b",
      "https://example.com/a\\b", // backslash
      'https://example.com/"x',
      "https://example.com/<x>",
      "https://example.com/`x",
      "https://example.com/\u0000",
      "https://example.com/\n",
      "",
    ];
    for (const raw of refused) assert.equal(safeLinkUrl(raw), null, `"${raw}" must be refused`);
  });

  it("allows exactly 500 characters and refuses 501", () => {
    const base = "https://example.com/"; // 20 characters
    assert.equal(base.length, 20);
    assert.notEqual(safeLinkUrl(base + "a".repeat(480)), null, "500 characters");
    assert.equal(safeLinkUrl(base + "a".repeat(481)), null, "501 characters");
  });
});

describe("isMisleadingLabel", () => {
  it("is false for ordinary words and product names", () => {
    assert.equal(isMisleadingLabel("Apply here", "https://acme.com/x"), false);
    assert.equal(isMisleadingLabel("Node.js", "https://nodejs.org/"), false);
    assert.equal(isMisleadingLabel("Next.js docs", "https://nextjs.org/docs"), false);
    // A sentence that merely MENTIONS an address is not the address itself.
    assert.equal(isMisleadingLabel("see acme.com today", "https://evil.example/"), false);
  });

  it("is false when the label's address is the same site", () => {
    assert.equal(isMisleadingLabel("acme.com", "https://acme.com/jobs"), false);
    assert.equal(isMisleadingLabel("www.acme.com", "https://acme.com/"), false);
    assert.equal(isMisleadingLabel("acme.com", "https://www.acme.com/"), false);
    assert.equal(isMisleadingLabel("https://acme.com/jobs", "https://acme.com/other"), false);
  });

  it("allows a sub-domain relationship in either direction", () => {
    assert.equal(isMisleadingLabel("careers.acme.com", "https://acme.com/careers"), false);
    assert.equal(isMisleadingLabel("acme.com", "https://careers.acme.com/"), false);
  });

  it("is true when the label is an address for a DIFFERENT site", () => {
    assert.equal(isMisleadingLabel("paypal.com", "https://evil.example/"), true);
    assert.equal(isMisleadingLabel("https://acme.com/jobs", "https://evil.example/"), true);
    assert.equal(isMisleadingLabel("www.acme.org", "https://evil.example/"), true);
    // "evil-acme.com" ends with "acme.com" but not with ".acme.com": NOT a sub-domain.
    assert.equal(isMisleadingLabel("evil-acme.com", "https://acme.com/"), true);
    assert.equal(isMisleadingLabel("acme.com", "https://evil-acme.com/"), true);
  });
});

describe("isMisleadingLabel: what counts as 'looks like an address'", () => {
  it("any label with :// counts, even for a top-level domain we don't list", () => {
    assert.equal(isMisleadingLabel("ftp://acme.com/x", "https://evil.example/"), true);
    assert.equal(isMisleadingLabel("https://acme.lol/x", "https://evil.example/"), true);
  });

  it("a label starting with www. counts, even for a top-level domain we don't list", () => {
    assert.equal(isMisleadingLabel("www.acme.lol", "https://evil.example/"), true);
    assert.equal(isMisleadingLabel("WWW.acme.lol", "https://evil.example/"), true);
  });

  it("each listed top-level domain counts as an address", () => {
    for (const tld of ["com", "org", "net", "io", "co", "dev", "app", "edu", "gov", "ai"]) {
      assert.equal(isMisleadingLabel(`paypal.${tld}`, "https://evil.example/"), true, tld);
    }
  });
});

describe("normalizeDescription", () => {
  it("turns anything that isn't a string into an empty string", () => {
    for (const v of [null, undefined, 5, {}, ["a"], true]) assert.equal(normalizeDescription(v), "", String(v));
  });

  it("unifies line endings (CRLF, lone CR, line and paragraph separators)", () => {
    assert.equal(normalizeDescription("a\r\nb\rc\u2028d\u2029e"), "a\nb\nc\nd\ne");
  });

  it("turns each tab into two spaces", () => {
    assert.equal(normalizeDescription("a\tb"), "a  b");
  });

  it("removes control characters and direction overrides but keeps line breaks", () => {
    assert.equal(normalizeDescription("a\u0000b\u0007c\u000bd\u000ce\u007ff\u202eg\u2066h"), "abcdefgh");
    assert.equal(normalizeDescription("a\nb"), "a\nb");
  });

  it("drops trailing spaces on every line (including non-breaking ones)", () => {
    assert.equal(normalizeDescription("a  \nb \u00a0\nc"), "a\nb\nc");
  });

  it("squeezes three or more blank lines to one blank line but keeps two newlines", () => {
    assert.equal(normalizeDescription("a\n\n\n\nb"), "a\n\nb");
    assert.equal(normalizeDescription("a\n\n\nb"), "a\n\nb"); // exactly three newlines
    assert.equal(normalizeDescription("a\n\nb"), "a\n\nb"); // exactly two: unchanged
  });

  it("trims the ends", () => {
    assert.equal(normalizeDescription("  \n a \n  "), "a");
  });
});

describe("inline formatting", () => {
  it("plain text stays one text piece", () => {
    assert.deepEqual(inl("plain words"), [text("plain words")]);
  });

  it("bold, italic (both spellings) and highlight", () => {
    assert.deepEqual(inl("**b**"), [{ t: "strong", children: [text("b")] }]);
    assert.deepEqual(inl("_i_"), [{ t: "em", children: [text("i")] }]);
    assert.deepEqual(inl("*i*"), [{ t: "em", children: [text("i")] }]);
    assert.deepEqual(inl("==h=="), [{ t: "mark", children: [text("h")] }]);
  });

  it("keeps the text around a marked piece", () => {
    assert.deepEqual(inl("a **b** c"), [text("a "), { t: "strong", children: [text("b")] }, text(" c")]);
  });

  it("nests formats: bold with italic inside", () => {
    assert.deepEqual(inl("**_both_**"), [{ t: "strong", children: [{ t: "em", children: [text("both")] }] }]);
  });

  it("allows three levels of nesting and keeps the content of a fourth as plain text", () => {
    // strong (level 1) > em (level 2) > mark (level 3): allowed.
    assert.deepEqual(inl("**a *b ==c== d* e**"), [
      {
        t: "strong",
        children: [
          text("a "),
          { t: "em", children: [text("b "), { t: "mark", children: [text("c")] }, text(" d")] },
          text(" e"),
        ],
      },
    ]);
    // A fourth level (_d_ inside the highlight) is left as typed.
    assert.deepEqual(inl("**a *b ==c _d_ c== b* a**"), [
      {
        t: "strong",
        children: [
          text("a "),
          { t: "em", children: [text("b "), { t: "mark", children: [text("c _d_ c")] }, text(" b")] },
          text(" a"),
        ],
      },
    ]);
  });

  it("leaves markers that don't pair up as plain text", () => {
    assert.deepEqual(inl("**a"), [text("**a")]);
    assert.deepEqual(inl("a ** b ** c"), [text("a ** b ** c")]); // spaces inside: not bold
    assert.deepEqual(inl("a == b"), [text("a == b")]);
    assert.deepEqual(inl("x **** y"), [text("x **** y")]); // nothing between (alone on a line, **** is a divider)
    assert.deepEqual(inl("Python *"), [text("Python *")]);
    assert.deepEqual(inl("**a **"), [text("**a **")]); // closing marker has a space before it
  });

  it("a space right after the opening marker means it is not a marker", () => {
    assert.deepEqual(inl("** a**"), [text("** a**")]);
    assert.deepEqual(inl("== a=="), [text("== a==")]);
  });

  it("an italic * closes at the first lone *, skipping a ** pair inside it", () => {
    assert.deepEqual(inl("*a **b** c*"), [
      { t: "em", children: [text("a "), { t: "strong", children: [text("b")] }, text(" c")] },
    ]);
  });

  it("an _ after a letter never opens italic (only after a space, a symbol or the line start)", () => {
    assert.deepEqual(inl("a_b_ c"), [text("a_b_ c")]);
    assert.deepEqual(inl("a (_b_) c"), [text("a ("), { t: "em", children: [text("b")] }, text(") c")]);
  });

  it("does not turn snake_case or an underscore inside a word into italic", () => {
    assert.deepEqual(inl("use snake_case_names"), [text("use snake_case_names")]);
    assert.deepEqual(inl("_a_b"), [text("_a_b")]); // closer touches a letter
  });

  it("a backslash makes a marker plain text; other backslashes stay", () => {
    assert.deepEqual(inl("\\*not italic\\*"), [text("*not italic*")]);
    assert.deepEqual(inl("\\[a](https://acme.com)"), [text("[a](https://acme.com)")]);
    assert.deepEqual(inl("a\\qb"), [text("a\\qb")]);
    assert.deepEqual(inl("end\\"), [text("end\\")]);
  });

  it("ordinary skill names with symbols are untouched", () => {
    assert.deepEqual(inl("C++, C# and Node.js"), [text("C++, C# and Node.js")]);
  });
});

describe("links", () => {
  it("makes a link from [label](https://address)", () => {
    assert.deepEqual(inl("Apply: [our form](https://acme.com/jobs) today"), [
      text("Apply: "),
      { t: "link", href: "https://acme.com/jobs", label: "our form" },
      text(" today"),
    ]);
  });

  it("a link can sit inside bold", () => {
    assert.deepEqual(inl("**[a](https://acme.com)**"), [
      { t: "strong", children: [{ t: "link", href: "https://acme.com/", label: "a" }] },
    ]);
  });

  it("an unsafe address is NOT a link: it stays as visible text and is reported", () => {
    for (const bad of ["javascript:alert(1)", "http://acme.com", "data:text/html;base64,AAAA", "https://a b.com"]) {
      const md = `[x](${bad})`;
      const { blocks, issues } = parseBlocks(md);
      assert.deepEqual(issues, ["bad_link"], md);
      const flat = JSON.stringify(blocks);
      assert.ok(!flat.includes('"link"'), `${md} must not produce a link node`);
    }
    // For javascript:alert(1) the first ")" ends the address early; the whole thing is plain text.
    assert.deepEqual(inl("[x](javascript:alert(1))"), [text("[x](javascript:alert(1))")]);
  });

  it("a label that looks like a different address is not a link", () => {
    const r = parseBlocks("[paypal.com](https://evil.example)");
    assert.deepEqual(r.issues, ["misleading_link"]);
    assert.ok(!JSON.stringify(r.blocks).includes('"link"'));
  });

  it("brackets that are not a link are plain text and not reported", () => {
    assert.deepEqual(parseBlocks("[note] and (x)").issues, []);
    assert.deepEqual(inl("[note] and (x)"), [text("[note] and (x)")]);
    assert.deepEqual(inl("[](https://acme.com)"), [text("[](https://acme.com)")]); // empty label
    assert.deepEqual(inl("[a](https://acme.com"), [text("[a](https://acme.com")]); // never closed
    assert.deepEqual(parseBlocks("[a](https://acme.com").issues, []);
  });

  it("allows a 120-character label and refuses (as plain text) a 121-character one", () => {
    const ok = "a".repeat(120);
    assert.deepEqual(inl(`[${ok}](https://acme.com)`), [{ t: "link", href: "https://acme.com/", label: ok }]);
    const tooLong = "a".repeat(121);
    assert.deepEqual(inl(`[${tooLong}](https://acme.com)`), [text(`[${tooLong}](https://acme.com)`)]);
  });

  it("allows 20 links; the 21st is plain text and reported", () => {
    const one = "[a](https://acme.com) ";
    const twenty = parseBlocks(one.repeat(20));
    assert.deepEqual(twenty.issues, []);
    assert.equal(JSON.stringify(twenty.blocks).split('"link"').length - 1, 20);
    const twentyOne = parseBlocks(one.repeat(21));
    assert.deepEqual(twentyOne.issues, ["too_many_links"]);
    assert.equal(JSON.stringify(twentyOne.blocks).split('"link"').length - 1, 20);
  });
});

describe("block structure", () => {
  it("headings: # and ## are level 2, ### and deeper are level 3", () => {
    const levels = (md: string) => parseBlocks(md).blocks.map((b) => (b.t === "heading" ? b.level : b.t));
    assert.deepEqual(levels("# a"), [2]);
    assert.deepEqual(levels("## a"), [2]);
    assert.deepEqual(levels("### a"), [3]);
    assert.deepEqual(levels("###### a"), [3]);
    // Not headings: seven hashes, no space after the hashes, nothing after them.
    assert.deepEqual(levels("####### a"), ["paragraph"]);
    assert.deepEqual(levels("##a"), ["paragraph"]);
    assert.deepEqual(levels("#"), ["paragraph"]);
  });

  it("a heading keeps its text, a closing ## is dropped but C# keeps its #", () => {
    assert.deepEqual(parseBlocks("## Requirements").blocks, [{ t: "heading", level: 2, children: [text("Requirements")] }]);
    assert.deepEqual(parseBlocks("## Title ##").blocks, [{ t: "heading", level: 2, children: [text("Title")] }]);
    assert.deepEqual(parseBlocks("## C#").blocks, [{ t: "heading", level: 2, children: [text("C#")] }]);
  });

  it("a bold-only line is an ordinary paragraph (the matcher still reads it as a heading)", () => {
    assert.deepEqual(parseBlocks("**Nice to have**").blocks, [
      { t: "paragraph", lines: [[{ t: "strong", children: [text("Nice to have")] }]] },
    ]);
  });

  it("bullet lists with -, * and the bullet character", () => {
    const expected: Block[] = [{ t: "list", ordered: false, items: [[text("a")], [text("b")]] }];
    assert.deepEqual(parseBlocks("- a\n- b").blocks, expected);
    assert.deepEqual(parseBlocks("* a\n* b").blocks, expected);
    assert.deepEqual(parseBlocks("• a\n• b").blocks, expected);
  });

  it("numbered lists with 1. and 1)", () => {
    assert.deepEqual(parseBlocks("1. a\n2) b").blocks, [{ t: "list", ordered: true, items: [[text("a")], [text("b")]] }]);
  });

  it("a bullet needs a space after it, and **bold** at the start of a line is not a bullet", () => {
    assert.equal(parseBlocks("-a").blocks[0].t, "paragraph");
    assert.equal(parseBlocks("**bold** start").blocks[0].t, "paragraph");
    assert.equal(parseBlocks("-").blocks[0].t, "paragraph");
  });

  it("switching between bullets and numbers starts a new list", () => {
    assert.deepEqual(
      parseBlocks("- a\n1. b").blocks.map((b) => (b.t === "list" ? b.ordered : b.t)),
      [false, true],
    );
  });

  it("an indented line continues the list item above (joined with a space)", () => {
    assert.deepEqual(parseBlocks("- a\n  more\n- b").blocks, [
      { t: "list", ordered: false, items: [[text("a more")], [text("b")]] },
    ]);
    assert.deepEqual(parseBlocks("- a\n\tmore").blocks, [{ t: "list", ordered: false, items: [[text("a more")]] }]);
  });

  it("a non-indented line after a list is a new paragraph; a bullet after a paragraph starts a list", () => {
    assert.deepEqual(
      parseBlocks("- a\ntext").blocks.map((b) => b.t),
      ["list", "paragraph"],
    );
    assert.deepEqual(
      parseBlocks("intro\n- a").blocks.map((b) => b.t),
      ["paragraph", "list"],
    );
  });

  it("a paragraph keeps its single line breaks (old plain-text postings look the same)", () => {
    assert.deepEqual(parseBlocks("a\nb").blocks, [{ t: "paragraph", lines: [[text("a")], [text("b")]] }]);
    assert.equal(parseBlocks("a\n\nb").blocks.length, 2);
    assert.equal(parseBlocks("a\r\nb").blocks.length, 1);
  });

  it("callouts: consecutive > lines are one box; a bare > is a spacer", () => {
    assert.deepEqual(parseBlocks("> one\n> two").blocks, [{ t: "callout", lines: [[text("one")], [text("two")]] }]);
    assert.deepEqual(parseBlocks(">tight").blocks, [{ t: "callout", lines: [[text("tight")]] }]);
    assert.deepEqual(parseBlocks("> one\n>\n> two").blocks, [{ t: "callout", lines: [[text("one")], [text("two")]] }]);
    assert.deepEqual(parseBlocks(">").blocks, []);
    assert.deepEqual(parseBlocks("a\n> b").blocks.map((b) => b.t), ["paragraph", "callout"]);
    assert.deepEqual(parseBlocks("> b\nc").blocks.map((b) => b.t), ["callout", "paragraph"]);
  });

  it("keeps the order of the blocks when a list follows a callout", () => {
    assert.deepEqual(parseBlocks("> q\n- a").blocks.map((b) => b.t), ["callout", "list"]);
    assert.deepEqual(parseBlocks("> q\n1. a").blocks.map((b) => b.t), ["callout", "list"]);
  });

  it("dividers: three or more of -, * or _ alone on a line (spaces allowed)", () => {
    for (const rule of ["---", "***", "___", "- - -", "-----", "  ---"]) {
      assert.deepEqual(parseBlocks(rule).blocks, [{ t: "rule" }], rule);
    }
    assert.equal(parseBlocks("--").blocks[0].t, "paragraph");
    assert.equal(parseBlocks("- a").blocks[0].t, "list");
    // No "underline a heading" behaviour: the line above stays a paragraph.
    assert.deepEqual(parseBlocks("a\n---").blocks.map((b) => b.t), ["paragraph", "rule"]);
  });

  it("empty or blank text has no blocks", () => {
    assert.deepEqual(parseBlocks("").blocks, []);
    assert.deepEqual(parseBlocks("\n  \n\n").blocks, []);
  });

  it("the layout the seed data uses: summary, ## Requirements list, ## Nice to have list", () => {
    const md = "Join our team.\n\n## Requirements\n- Python\n- SQL\n\n## Nice to have\n- Go";
    assert.deepEqual(parseBlocks(md).blocks, [
      { t: "paragraph", lines: [[text("Join our team.")]] },
      { t: "heading", level: 2, children: [text("Requirements")] },
      { t: "list", ordered: false, items: [[text("Python")], [text("SQL")]] },
      { t: "heading", level: 2, children: [text("Nice to have")] },
      { t: "list", ordered: false, items: [[text("Go")]] },
    ]);
  });
});

describe("validateDescription", () => {
  it("returns the cleaned text on success", () => {
    assert.deepEqual(validateDescription("  a\r\n\r\n\r\n\r\nb  "), { ok: true, value: "a\n\nb" });
  });

  it("refuses empty input, whitespace and non-strings", () => {
    for (const v of ["", "   \n ", null, undefined, 3]) assert.deepEqual(validateDescription(v), { ok: false, error: "empty" }, String(v));
  });

  it("allows exactly 10,000 characters and refuses 10,001", () => {
    assert.equal(validateDescription("a".repeat(10000)).ok, true);
    assert.deepEqual(validateDescription("a".repeat(10001)), { ok: false, error: "too_long" });
  });

  it("measures after cleaning (trailing spaces don't count)", () => {
    assert.equal(validateDescription("a".repeat(10000) + "   ").ok, true);
  });

  it("counts whole characters, so 10,000 emoji fit (the database counts characters, not bytes)", () => {
    assert.equal(validateDescription("😀".repeat(10000)).ok, true);
    assert.deepEqual(validateDescription("😀".repeat(10001)), { ok: false, error: "too_long" });
  });

  it("refuses text that starts an HTML tag, comment or instruction", () => {
    for (const bad of ["<script>alert(1)</script>", "x <b>y</b>", "<!-- c -->", "</div>", "<?php echo 1", "a<b", "<img src=x onerror=alert(1)>"]) {
      assert.deepEqual(validateDescription(bad), { ok: false, error: "html" }, bad);
    }
  });

  it("allows a lone < or > that does not start a tag", () => {
    assert.equal(validateDescription("salary < 100k and we <3 you, 5 > 3").ok, true);
    assert.equal(validateDescription("a <").ok, true);
  });

  it("refuses image syntax", () => {
    assert.deepEqual(validateDescription("![logo](https://acme.com/logo.png)"), { ok: false, error: "image" });
  });

  it("reports link problems with the right reason", () => {
    assert.deepEqual(validateDescription("[x](http://acme.com)"), { ok: false, error: "bad_link" });
    assert.deepEqual(validateDescription("[x](javascript:alert(1))"), { ok: false, error: "bad_link" });
    assert.deepEqual(validateDescription("[paypal.com](https://evil.example)"), { ok: false, error: "misleading_link" });
    assert.equal(validateDescription("[Apply](https://acme.com/jobs)").ok, true);
  });

  it("allows 20 links and refuses 21", () => {
    const one = "- [a](https://acme.com)\n";
    assert.equal(validateDescription(one.repeat(20)).ok, true);
    assert.deepEqual(validateDescription(one.repeat(21)), { ok: false, error: "too_many_links" });
  });

  it("reports the FIRST problem in a fixed order: empty, too long, html, image, link", () => {
    assert.deepEqual(validateDescription("<b> ![x](http://a.co)"), { ok: false, error: "html" });
    assert.deepEqual(validateDescription("![x](http://a.co)"), { ok: false, error: "image" });
    assert.deepEqual(validateDescription("<b> " + "a".repeat(10000)), { ok: false, error: "too_long" });
  });
});

describe("error messages", () => {
  it("there is a message for exactly these seven codes", () => {
    assert.deepEqual(Object.keys(DESCRIPTION_ERRORS).sort(), [
      "bad_link",
      "empty",
      "html",
      "image",
      "misleading_link",
      "too_long",
      "too_many_links",
    ]);
  });

  it("messages name the right thing", () => {
    assert.match(descriptionErrorMessage("too_long"), /10,000 characters/);
    assert.match(descriptionErrorMessage("empty"), /title and a description/);
    assert.match(descriptionErrorMessage("html"), /HTML/);
    assert.match(descriptionErrorMessage("image"), /Images/);
    assert.match(descriptionErrorMessage("bad_link"), /https:\/\//);
    assert.match(descriptionErrorMessage("bad_link"), /500 characters/);
    assert.match(descriptionErrorMessage("too_many_links"), /at most 20 links/);
    assert.match(descriptionErrorMessage("misleading_link"), /different web address/);
  });

  it("an unknown code, including names on Object.prototype, gets the generic message", () => {
    for (const code of ["nope", "constructor", "__proto__", "toString", ""]) {
      assert.equal(descriptionErrorMessage(code), "That description couldn't be saved.", code);
    }
  });
});

describe("toMatchingText (what the job matcher reads)", () => {
  it("replaces a link by its label so the ADDRESS can't count as a skill mention", () => {
    assert.equal(toMatchingText("See [the docs](https://x.example/python)."), "See the docs.");
    assert.equal(toMatchingText("[a](https://a.co) and [b](https://b.co)"), "a and b");
  });

  it("leaves headings, list marks and bold exactly as typed", () => {
    const md = "## Requirements\n- **Python** and [SQL guide](https://a.co/sql)\n\n**Nice to have**\n> note";
    assert.equal(toMatchingText(md), "## Requirements\n- **Python** and SQL guide\n\n**Nice to have**\n> note");
  });

  it("leaves text that isn't a link alone (plain text is returned unchanged)", () => {
    for (const s of ["[note] (x)", "plain text\nwith lines", "- a\n- b", "[a](has space)"]) assert.equal(toMatchingText(s), s, s);
  });

  it("replaces a 120-character label but not a 121-character one", () => {
    const l120 = "a".repeat(120);
    assert.equal(toMatchingText(`[${l120}](https://a.co)`), l120);
    const l121 = `[${"a".repeat(121)}](https://a.co)`;
    assert.equal(toMatchingText(l121), l121);
  });
});

describe("the job matcher still works on rich postings", () => {
  // Hand-computed (see match.ts): Welding and Fabrication are under "Requirements" (weight 3 each),
  // Forklift under "Nice to have" (weight 0.5), plus 1 for requirements we can't see:
  //   total = 3 + 3 + 0.5 + 1 = 7.5
  //   covers Welding only        -> 3 / 7.5 = 40%
  //   covers Welding+Fabrication -> 6 / 7.5 = 80%
  //   covers Forklift only       -> 0.5 / 7.5 = 6.67 -> 7%
  const vocabulary = ["Welding", "Fabrication", "Forklift"];
  const plain = "Join our shop floor crew.\n\n## Requirements\n- Welding\n- Fabrication\n\n## Nice to have\n- Forklift";
  const rich =
    "Join our **shop floor** crew.\n\n## Requirements\n- **Welding**\n- ==Fabrication==\n\n**Nice to have**\n- _Forklift_ ([guide](https://example.com/forklift))";

  const score = (md: string, mySkills: string[]) =>
    matchSkills({ mySkills, vocabulary, jobTitle: "Fabricator", description: toMatchingText(md) }).score;

  it("the plain '## Requirements' / '## Nice to have' layout scores as hand-computed", () => {
    assert.equal(score(plain, ["Welding"]), 40);
    assert.equal(score(plain, ["Welding", "Fabrication"]), 80);
    assert.equal(score(plain, ["Forklift"]), 7);
  });

  it("bold, highlight, italic, a bold-only 'Nice to have' heading and a link change nothing", () => {
    assert.equal(score(rich, ["Welding"]), 40);
    assert.equal(score(rich, ["Welding", "Fabrication"]), 80);
    assert.equal(score(rich, ["Forklift"]), 7);
  });

  it("requirements keep weight 3 and nice-to-haves 0.5 in the analysis itself", () => {
    const skills = analyzeJob({ vocabulary, jobTitle: "x", description: toMatchingText(rich) });
    const by = Object.fromEntries(skills.map((s) => [s.name, s]));
    assert.deepEqual(by.Welding, { name: "Welding", tier: "required", weight: 3 });
    assert.deepEqual(by.Fabrication, { name: "Fabrication", tier: "required", weight: 3 });
    assert.deepEqual(by.Forklift, { name: "Forklift", tier: "preferred", weight: 0.5 });
  });

  it("a link address would inflate a skill, which is why toMatchingText exists", () => {
    const md = "## Requirements\n- Welding ([guide](https://example.com/welding))";
    // Raw text: "Welding" appears twice (the word and the address): 3 + min(1, 0.25) = 3.25.
    const raw = analyzeJob({ vocabulary, jobTitle: "x", description: md }).find((s) => s.name === "Welding");
    assert.equal(raw?.weight, 3.25);
    // Cleaned text: once: 3.
    const clean = analyzeJob({ vocabulary, jobTitle: "x", description: toMatchingText(md) }).find((s) => s.name === "Welding");
    assert.equal(clean?.weight, 3);
  });

  it("an old plain-text posting reads exactly as before (cleaning leaves it unchanged)", () => {
    const old = "We need a welder.\nRequirements:\nWelding\nNice to have:\nForklift";
    assert.equal(toMatchingText(old), old);
  });

  it("the seed data's text layout is valid, renders as heading + list blocks, and keeps every skill", () => {
    // Section 8 of supabase/seed-more.sql builds exactly this shape.
    const seed = "Summary of the job.\n\n## Requirements\n- Welding\n- Fabrication\n\n## Nice to have\n- Forklift";
    assert.deepEqual(validateDescription(seed), { ok: true, value: seed });
    const kinds = parseBlocks(seed).blocks.map((b) => b.t);
    assert.deepEqual(kinds, ["paragraph", "heading", "list", "heading", "list"]);
    const analyzed = (md: string) => analyzeJob({ vocabulary, jobTitle: "x", description: md });
    assert.deepEqual(analyzed(toMatchingText(seed)), analyzed(seed));
  });

  it("the seed file still builds that layout (so the test above stays honest)", () => {
    const sql = readFileSync(new URL("../../supabase/seed-more.sql", import.meta.url), "utf8");
    assert.ok(sql.includes("E'\\n\\n## Requirements\\n'"), "seed-more.sql no longer writes a ## Requirements section");
    assert.ok(sql.includes("E'\\n\\n## Nice to have\\n'"), "seed-more.sql no longer writes a ## Nice to have section");
    assert.ok(sql.includes("'- ' || trim(r.skill)"), "seed-more.sql no longer writes '- skill' bullet lines");
  });
});

// ---------- Safety properties ----------

// Every link node anywhere in a tree.
function linksIn(inlines: Inline[], out: string[] = []): string[] {
  for (const n of inlines) {
    if (n.t === "link") out.push(n.href);
    else if (n.t !== "text") linksIn(n.children, out);
  }
  return out;
}
function allInlines(blocks: Block[]): Inline[] {
  return blocks.flatMap((b) => {
    if (b.t === "heading") return b.children;
    if (b.t === "paragraph" || b.t === "callout") return b.lines.flat();
    if (b.t === "list") return b.items.flat();
    return [];
  });
}

describe("safety: whatever is typed, the tree holds only allowlisted pieces", () => {
  // A deterministic pseudo-random generator (a linear congruential one), so a failure can be repeated.
  let seed = 12345;
  const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
  const alphabet = ["*", "_", "=", "[", "]", "(", ")", "\\", "#", ">", "-", "\n", " ", "1.", "a", "https://", "x.com", "javascript:", "<", "!"];

  it("on 400 random strings: no throw, every link is a safe https link, every node type is known", () => {
    for (let round = 0; round < 400; round++) {
      let s = "";
      const length = next() % 60;
      for (let i = 0; i < length; i++) s += alphabet[next() % alphabet.length];
      const { blocks } = parseBlocks(s); // must not throw
      for (const href of linksIn(allInlines(blocks))) {
        assert.equal(safeLinkUrl(href), href, `unsafe link produced from ${JSON.stringify(s)}`);
      }
      for (const b of blocks) assert.ok(["heading", "paragraph", "list", "callout", "rule"].includes(b.t), b.t);
    }
  });

  it("hostile input is answered quickly (no runaway scanning) for the worst shapes", () => {
    const shapes = ["**a ".repeat(2500), "[".repeat(10000), "*".repeat(10000), "_a".repeat(5000), "[a](".repeat(2500), "==a ".repeat(2500), "\\".repeat(10000)];
    const started = Date.now();
    for (const s of shapes) parseBlocks(s);
    assert.ok(Date.now() - started < 5000, "parsing the worst shapes should take well under five seconds");
  });
});

describe("migration drift", () => {
  it("the 10,000 limit equals the CHECK in migration 0006", () => {
    const sql = readFileSync(new URL("../../supabase/migrations/0006_job_listings_and_candidate_matches.sql", import.meta.url), "utf8");
    assert.ok(
      sql.includes(`char_length(description) between 1 and ${MAX_DESCRIPTION_CHARS}`),
      "job_listings.description CHECK no longer matches MAX_DESCRIPTION_CHARS",
    );
  });
});

describe("the basic flavor (profile texts: bold, italic, lists and links only)", () => {
  const basic = (md: string) => parseBlocks(md, { flavor: "basic" }).blocks;

  it("keeps bold, italic, bullets, numbers and links", () => {
    assert.deepEqual(basic("**b** _i_\n\n1. one\n2. [two](https://example.com)"), [
      { t: "paragraph", lines: [[{ t: "strong", children: [text("b")] }, text(" "), { t: "em", children: [text("i")] }]] },
      { t: "list", ordered: true, items: [[text("one")], [{ t: "link", href: "https://example.com/", label: "two" }]] },
    ]);
  });

  it("shows heading, callout and divider lines as the text typed (and the full flavor still reads them)", () => {
    assert.deepEqual(basic("# Big\n### Small\n> note\n---"), [
      { t: "paragraph", lines: [[text("# Big")], [text("### Small")], [text("> note")], [text("---")]] },
    ]);
    assert.deepEqual(
      parseBlocks("# Big\n> note\n---").blocks.map((b) => b.t),
      ["heading", "callout", "rule"],
    );
  });

  it("does not highlight ==text== (the = signs stay), while the full flavor does", () => {
    assert.deepEqual(basic("==wow=="), [{ t: "paragraph", lines: [[text("==wow==")]] }]);
    assert.equal(inl("==wow==")[0].t, "mark");
  });

  it("omitting the options is the full flavor (old callers unchanged)", () => {
    assert.deepEqual(parseBlocks("## Hi").blocks, parseBlocks("## Hi", { flavor: "full" }).blocks);
  });
});

describe("parseBlocks maxLinks", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => `[l${i}](https://example.com/${i})`).join(" ");

  it("a lower cap is honoured on both sides: 2 links fine, the 3rd reported", () => {
    assert.deepEqual(parseBlocks(many(2), { maxLinks: 2 }).issues, []);
    assert.deepEqual(parseBlocks(many(3), { maxLinks: 2 }).issues, ["too_many_links"]);
  });

  it("a cap above 20 is clamped to 20 (a caller can only ask for fewer)", () => {
    assert.deepEqual(parseBlocks(many(20), { maxLinks: 50 }).issues, []);
    assert.deepEqual(parseBlocks(many(21), { maxLinks: 50 }).issues, ["too_many_links"]);
  });
});

describe("markupError and charCount", () => {
  it("returns null for clean text and the first problem otherwise", () => {
    assert.equal(markupError("plain **text**"), null);
    assert.equal(markupError("<p>x</p>"), "html");
    assert.equal(markupError("![a](https://example.com/a.png)"), "image");
    assert.equal(markupError("[a](http://example.com)"), "bad_link");
    // HTML is checked before links.
    assert.equal(markupError("<p>[a](http://example.com)"), "html");
  });

  it("passes its options to the parser (the link cap)", () => {
    const three = "[a](https://example.com/1) [b](https://example.com/2) [c](https://example.com/3)";
    assert.equal(markupError(three), null);
    assert.equal(markupError(three, { maxLinks: 2 }), "too_many_links");
  });

  it("counts whole characters, so an emoji is one", () => {
    assert.equal(charCount("abc"), 3);
    assert.equal(charCount("😀😀"), 2);
    assert.equal(charCount(""), 0);
  });
});
