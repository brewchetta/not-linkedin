// Tests for src/lib/rich-text-edit.ts (the job-description editor's toolbar logic). Run with `npm test`.
// Every expected value is worked out by hand in a comment; positions are UTF-16 indexes.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DESCRIPTION_TEMPLATE,
  LINK_PLACEHOLDER,
  PLACEHOLDERS,
  applyFormat,
  lineStarts,
  type EditState,
} from "./rich-text-edit.ts";
import { analyzeJob } from "./match.ts";
import { MAX_DESCRIPTION_CHARS, parseBlocks, validateDescription } from "./rich-text.ts";

const at = (value: string, start: number, end = start): EditState => ({ value, start, end });

describe("placeholders", () => {
  it("are pinned (the lengths below depend on them)", () => {
    assert.equal(PLACEHOLDERS.bold, "bold text"); // 9 characters
    assert.equal(PLACEHOLDERS.italic, "italic text"); // 11
    assert.equal(PLACEHOLDERS.mark, "highlighted text"); // 16
    assert.equal(PLACEHOLDERS.heading, "Heading"); // 7
    assert.equal(PLACEHOLDERS.item, "List item"); // 9
    assert.equal(PLACEHOLDERS.quote, "Callout text"); // 12
    assert.equal(PLACEHOLDERS.link, "link text"); // 9
    assert.equal(LINK_PLACEHOLDER, "https://");
  });
});

describe("bold, italic and highlight with nothing selected", () => {
  it("inserts a marked placeholder and selects it", () => {
    // "ab", caret between: "a" + "**bold text**" + "b". The placeholder starts after "a**" (index 3), 9 long.
    assert.deepEqual(applyFormat(at("ab", 1), "bold"), { value: "a**bold text**b", start: 3, end: 12 });
    // "_italic text_": starts at 1 + 1 = 2, 11 long.
    assert.deepEqual(applyFormat(at("ab", 1), "italic"), { value: "a_italic text_b", start: 2, end: 13 });
    // "==highlighted text==": starts at 1 + 2 = 3, 16 long.
    assert.deepEqual(applyFormat(at("ab", 1), "mark"), { value: "a==highlighted text==b", start: 3, end: 19 });
  });
});

describe("bold, italic and highlight with a selection", () => {
  it("wraps the selected words", () => {
    // "hello world", "world" is 6..11 -> "hello **world**", selection moves in by the marker length (2).
    assert.deepEqual(applyFormat(at("hello world", 6, 11), "bold"), { value: "hello **world**", start: 8, end: 13 });
    assert.deepEqual(applyFormat(at("hello world", 6, 11), "italic"), { value: "hello _world_", start: 7, end: 12 });
    assert.deepEqual(applyFormat(at("hello world", 6, 11), "mark"), { value: "hello ==world==", start: 8, end: 13 });
  });

  it("leaves spaces at the edges of the selection outside the markers", () => {
    // " world" (5..11) -> same as "world".
    assert.deepEqual(applyFormat(at("hello world", 5, 11), "bold"), { value: "hello **world**", start: 8, end: 13 });
    // "hello " (0..6) -> "hello" (0..5) -> "**hello** world", selection 2..7.
    assert.deepEqual(applyFormat(at("hello world", 0, 6), "bold"), { value: "**hello** world", start: 2, end: 7 });
  });

  it("does nothing when only spaces are selected", () => {
    const state = at("a  b", 1, 3);
    assert.deepEqual(applyFormat(state, "bold"), state);
  });

  it("takes the markers off when they are INSIDE the selection", () => {
    // "x **word** y": the selection 2..10 is "**word**" -> "x word y", selection 2..6.
    assert.deepEqual(applyFormat(at("x **word** y", 2, 10), "bold"), { value: "x word y", start: 2, end: 6 });
    // "_a_" fully selected (length 3 > 2 * 1).
    assert.deepEqual(applyFormat(at("_a_", 0, 3), "italic"), { value: "a", start: 0, end: 1 });
  });

  it("takes the markers off when they are just OUTSIDE the selection", () => {
    // "x **word** y": the selection 4..8 is "word" -> "x word y", selection 2..6.
    assert.deepEqual(applyFormat(at("x **word** y", 4, 8), "bold"), { value: "x word y", start: 2, end: 6 });
    assert.deepEqual(applyFormat(at("_a_", 1, 2), "italic"), { value: "a", start: 0, end: 1 });
  });

  it("a marker on only ONE side is not a toggle: it wraps", () => {
    // before = "x **" ends with "**" but " y" doesn't start with it.
    assert.equal(applyFormat(at("x **word y", 4, 8), "bold").value, "x ****word** y");
  });

  it("a selection of exactly the markers (no text) is wrapped, not unwrapped", () => {
    // "****" is 4 long = 2 * m, not MORE than 2 * m.
    assert.equal(applyFormat(at("****", 0, 4), "bold").value, "******" + "**");
  });

  it("keeps bold-italic readable: the italic marker is _ so it nests inside bold", () => {
    const result = applyFormat(at("**word**", 2, 6), "italic");
    assert.equal(result.value, "**_word_**");
    assert.deepEqual(parseBlocks(result.value).blocks, [
      {
        t: "paragraph",
        lines: [[{ t: "strong", children: [{ t: "em", children: [{ t: "text", text: "word" }] }] }]],
      },
    ]);
  });
});

describe("headings, lists and callouts", () => {
  it("a caret in a line turns that whole line into a heading, caret at the line's end", () => {
    // "Hello\nWorld", caret 2 -> line "Hello" -> "## Hello" (8 characters).
    assert.deepEqual(applyFormat(at("Hello\nWorld", 2), "h2"), { value: "## Hello\nWorld", start: 8, end: 8 });
    assert.deepEqual(applyFormat(at("Hello\nWorld", 2), "h3"), { value: "### Hello\nWorld", start: 9, end: 9 });
  });

  it("pressing the same button again takes the prefix off", () => {
    assert.deepEqual(applyFormat(at("## Hello", 3), "h2"), { value: "Hello", start: 5, end: 5 });
    assert.deepEqual(applyFormat(at("### Hello", 3), "h3"), { value: "Hello", start: 5, end: 5 });
    assert.equal(applyFormat(at("- a", 0), "bullet").value, "a");
    assert.equal(applyFormat(at("1. a", 0), "number").value, "a");
    assert.equal(applyFormat(at("> a", 0), "quote").value, "a");
    assert.equal(applyFormat(at(">a", 0), "quote").value, "a");
  });

  it("a different block button replaces the old prefix", () => {
    assert.equal(applyFormat(at("- Hello", 2), "h2").value, "## Hello");
    assert.equal(applyFormat(at("## Hello", 2), "bullet").value, "- Hello");
    assert.equal(applyFormat(at("### Hello", 2), "h2").value, "## Hello"); // "### " is not a "## "
    assert.equal(applyFormat(at("* item", 2), "h2").value, "## item");
    assert.equal(applyFormat(at("2) item", 2), "quote").value, "> item");
  });

  it("a line starting with ** is not mistaken for a bullet", () => {
    assert.equal(applyFormat(at("**x**", 0), "bullet").value, "- **x**");
  });

  it("a selection over several lines formats every line and stays selected", () => {
    // "a\nb\nc", selection 0..3 is "a\nb" -> "- a\n- b", then "\nc" follows. New selection 0..7.
    assert.deepEqual(applyFormat(at("a\nb\nc", 0, 3), "bullet"), { value: "- a\n- b\nc", start: 0, end: 7 });
  });

  it("numbers count only the non-blank lines and skip blank ones", () => {
    // "a\n\nb" all selected -> "1. a\n\n2. b".
    assert.deepEqual(applyFormat(at("a\n\nb", 0, 4), "number"), { value: "1. a\n\n2. b", start: 0, end: 10 });
  });

  it("a selection ending right after a line break does not include the next line", () => {
    // "a\nb", selection 0..2 is "a\n" -> only line "a": "- a" (3), then "\nb".
    assert.deepEqual(applyFormat(at("a\nb", 0, 2), "bullet"), { value: "- a\nb", start: 0, end: 3 });
  });

  it("works on a middle line and on the last line", () => {
    // "x\ny\nz", caret 2 (start of "y") -> "x\n> y\nz", caret at the end of the new line: 2 + 3 = 5.
    assert.deepEqual(applyFormat(at("x\ny\nz", 2), "quote"), { value: "x\n> y\nz", start: 5, end: 5 });
    // "abc", caret at the very end.
    assert.deepEqual(applyFormat(at("abc", 3), "h2"), { value: "## abc", start: 6, end: 6 });
  });

  it("switching off works across lines when EVERY line has the prefix, blank lines untouched", () => {
    // "- a\n\n- b" -> "a\n\nb" (length 4).
    assert.deepEqual(applyFormat(at("- a\n\n- b", 0, 8), "bullet"), { value: "a\n\nb", start: 0, end: 4 });
  });

  it("if only SOME lines have the prefix, every line gets it (no switching off)", () => {
    assert.equal(applyFormat(at("- a\nb", 0, 5), "bullet").value, "- a\n- b");
  });

  it("an empty line gets the prefix and a selected placeholder", () => {
    // "": caret 0. "## " is 3 long, "Heading" 7.
    assert.deepEqual(applyFormat(at("", 0), "h2"), { value: "## Heading", start: 3, end: 10 });
    assert.deepEqual(applyFormat(at("", 0), "h3"), { value: "### Heading", start: 4, end: 11 });
    assert.deepEqual(applyFormat(at("", 0), "bullet"), { value: "- List item", start: 2, end: 11 });
    assert.deepEqual(applyFormat(at("", 0), "number"), { value: "1. List item", start: 3, end: 12 });
    assert.deepEqual(applyFormat(at("", 0), "quote"), { value: "> Callout text", start: 2, end: 14 });
  });

  it("an empty line in the middle, and an empty FIRST line (caret at 0), are found correctly", () => {
    // "a\n\nb", caret 2 = the blank line.
    assert.deepEqual(applyFormat(at("a\n\nb", 2), "bullet"), { value: "a\n- List item\nb", start: 4, end: 13 });
    // "\nabc", caret 0 = the blank first line (not the line "abc").
    assert.deepEqual(applyFormat(at("\nabc", 0), "bullet"), { value: "- List item\nabc", start: 2, end: 11 });
  });
});

describe("divider", () => {
  it("puts a blank line before and after, whatever surrounds the caret", () => {
    // "abc", caret at the end: "\n\n---\n\n" is 7 long.
    assert.deepEqual(applyFormat(at("abc", 3), "rule"), { value: "abc\n\n---\n\n", start: 10, end: 10 });
    // Empty text: no lead, "---\n\n" is 5 long.
    assert.deepEqual(applyFormat(at("", 0), "rule"), { value: "---\n\n", start: 5, end: 5 });
    // Already a blank line before: no lead.
    assert.deepEqual(applyFormat(at("a\n\nb", 3), "rule"), { value: "a\n\n---\n\nb", start: 8, end: 8 });
    // One newline before ("a\n"): lead "\n" (6 long with "---\n\n").
    assert.deepEqual(applyFormat(at("a\n" + "b", 2), "rule"), { value: "a\n\n---\n\nb", start: 8, end: 8 });
    // One newline after: trail "\n".
    assert.deepEqual(applyFormat(at("a\nb", 1), "rule"), { value: "a\n\n---\n\nb", start: 7, end: 7 });
    // A blank line after: no trail.
    assert.deepEqual(applyFormat(at("a\n\nb", 1), "rule"), { value: "a\n\n---\n\nb", start: 6, end: 6 });
  });

  it("inserts after a selection instead of replacing it", () => {
    assert.equal(applyFormat(at("ab", 0, 1), "rule").value, "a\n\n---\n\nb");
  });
});

describe("link", () => {
  it("with nothing selected: a placeholder label, selected", () => {
    // "[link text](https://)": the label starts at 1 and is 9 long.
    assert.deepEqual(applyFormat(at("", 0), "link"), { value: "[link text](https://)", start: 1, end: 10 });
  });

  it("selected words become the label and the address placeholder is selected", () => {
    // "[see jobs](https://)": "[" 0, label 1-8, "]" 9, "(" 10, address 11-18.
    assert.deepEqual(applyFormat(at("see jobs", 0, 8), "link"), { value: "[see jobs](https://)", start: 11, end: 19 });
  });

  it("a selected https address becomes the target", () => {
    assert.deepEqual(applyFormat(at("https://acme.com/x", 0, 18), "link"), {
      value: "[link text](https://acme.com/x)",
      start: 1,
      end: 10,
    });
  });

  it("a selected http address is only words (we never link http)", () => {
    assert.equal(applyFormat(at("http://x.co", 0, 11), "link").value, "[http://x.co](https://)");
  });
});

describe("the length limit", () => {
  it("returns the text unchanged when the result would be too long (boundary: exactly the limit is fine)", () => {
    // "x" bold -> "**x**" is 5 characters.
    assert.equal(applyFormat(at("x", 0, 1), "bold", 5).value, "**x**");
    const same = at("x", 0, 1);
    assert.deepEqual(applyFormat(same, "bold", 4), same);
  });

  it("defaults to the 10,000-character description limit", () => {
    const full = "a".repeat(MAX_DESCRIPTION_CHARS);
    const state = at(full, 0, MAX_DESCRIPTION_CHARS);
    assert.deepEqual(applyFormat(state, "bold"), state); // would be 10,004
    const room = at("a".repeat(MAX_DESCRIPTION_CHARS - 4), 0, MAX_DESCRIPTION_CHARS - 4);
    assert.equal(applyFormat(room, "bold").value.length, MAX_DESCRIPTION_CHARS); // exactly 10,000
  });
});

describe("what the toolbar writes is what the reader understands", () => {
  it("every format on an empty box gives a description that validates (except the link, which needs its address)", () => {
    for (const action of ["bold", "italic", "mark", "h2", "h3", "bullet", "number", "quote", "rule"] as const) {
      const out = applyFormat(at("", 0), action).value;
      assert.equal(validateDescription(out).ok, true, `${action}: ${JSON.stringify(out)}`);
    }
    // The link button leaves "https://" to be completed: it is refused until a real address is typed.
    assert.deepEqual(validateDescription(applyFormat(at("", 0), "link").value), { ok: false, error: "bad_link" });
    assert.equal(validateDescription("[link text](https://acme.com)").ok, true);
  });

  it("bold, italic and highlight are read back as strong, em and mark", () => {
    const kinds = (action: "bold" | "italic" | "mark") => {
      const block = parseBlocks(applyFormat(at("", 0), action).value).blocks[0];
      return block.t === "paragraph" ? block.lines[0][0].t : block.t;
    };
    assert.equal(kinds("bold"), "strong");
    assert.equal(kinds("italic"), "em");
    assert.equal(kinds("mark"), "mark");
  });
});

describe("the starter template", () => {
  it("is valid, has the two headings the matcher weighs, and is drawn as headings and lists", () => {
    assert.equal(validateDescription(DESCRIPTION_TEMPLATE).ok, true);
    assert.ok(DESCRIPTION_TEMPLATE.includes("## Requirements\n"));
    assert.ok(DESCRIPTION_TEMPLATE.includes("## Nice to have\n"));
    const kinds = parseBlocks(DESCRIPTION_TEMPLATE).blocks.map((b) => b.t);
    assert.deepEqual(kinds, ["heading", "paragraph", "heading", "list", "heading", "list", "heading", "list"]);
  });

  it("names no skill, so leaving a placeholder in place can't count as a skill mention", () => {
    assert.deepEqual(analyzeJob({ vocabulary: [], jobTitle: "", description: DESCRIPTION_TEMPLATE }), []);
  });
});

describe("lineStarts (which toolbar segments begin a wrapped row)", () => {
  it("one row: only the first segment starts a line", () => {
    assert.deepEqual(lineStarts([10, 10, 10]), [true, false, false]);
  });

  it("a segment lower than the one before it starts a new row", () => {
    assert.deepEqual(lineStarts([10, 10, 54, 54, 98]), [true, false, true, false, true]);
  });

  it("a difference of 1px or less is the same row (rounding); more than 1px is a new row", () => {
    assert.deepEqual(lineStarts([10, 11]), [true, false]);
    assert.deepEqual(lineStarts([10, 11.5]), [true, true]);
  });

  it("nothing to measure gives nothing back", () => {
    assert.deepEqual(lineStarts([]), []);
  });
});
