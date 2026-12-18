// Tests for src/lib/blocked-words.ts (the rules of the admin page that manages the blocked list).
// Run with `npm test`. Limits are written as literals on purpose; the drift tests at the bottom read
// migrations 0029, 0042 and 0050 so a change on only one side fails.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MAX_CHECK_LENGTH,
  MAX_TERM_INPUT_LENGTH,
  MAX_TERM_LENGTH,
  WORDS_PER_PAGE,
  WORD_CATEGORIES,
  WORD_ERRORS,
  WORD_NOTICES,
  isWordCategory,
  parseAddTermForm,
  parseCheckText,
  parseDeleteForm,
  parseTermId,
  parseWordSearch,
  wordErrorFromDb,
  wordErrorMessage,
  wordNoticeMessage,
  wordsHref,
} from "./blocked-words.ts";

const form = (values: Record<string, unknown>) => (name: string) => values[name] as FormDataEntryValue | null;

describe("the limits (pinned with literals)", () => {
  it("a term is 60 characters, the form accepts 120 before cleaning, the check box 300, pages are 50", () => {
    assert.equal(MAX_TERM_LENGTH, 60);
    assert.equal(MAX_TERM_INPUT_LENGTH, 120);
    assert.equal(MAX_CHECK_LENGTH, 300);
    assert.equal(WORDS_PER_PAGE, 50);
  });

  it("the categories are the five of the matcher, most serious first", () => {
    assert.deepEqual(Object.keys(WORD_CATEGORIES), ["slur", "hate", "threat", "profanity", "sexual"]);
  });
});

describe("isWordCategory", () => {
  it("accepts the five words and nothing else (no inherited object keys)", () => {
    for (const c of ["slur", "hate", "threat", "profanity", "sexual"]) assert.equal(isWordCategory(c), true, c);
    for (const c of ["", "Slur", "constructor", "__proto__", "toString", null, undefined, 5]) assert.equal(isWordCategory(c), false, String(c));
  });
});

describe("parseAddTermForm", () => {
  it("accepts a term and a category, trimming the term", () => {
    assert.deepEqual(parseAddTermForm(form({ term: "  kill all dogs ", category: "hate" })), { ok: true, value: { term: "kill all dogs", category: "hate" } });
  });

  it("refuses a missing or blank term with 'term_required' (checked before the category)", () => {
    assert.deepEqual(parseAddTermForm(form({ category: "hate" })), { ok: false, error: "term_required" });
    assert.deepEqual(parseAddTermForm(form({ term: "   ", category: "bogus" })), { ok: false, error: "term_required" });
  });

  it("accepts 120 characters and refuses 121 with 'term_too_long' (before the category is looked at)", () => {
    assert.equal(parseAddTermForm(form({ term: "a".repeat(120), category: "slur" })).ok, true);
    assert.deepEqual(parseAddTermForm(form({ term: "a".repeat(121), category: "slur" })), { ok: false, error: "term_too_long" });
    assert.deepEqual(parseAddTermForm(form({ term: "a".repeat(121), category: "bogus" })), { ok: false, error: "term_too_long" });
  });

  it("refuses an unknown or missing category with 'bad_category'", () => {
    for (const category of ["", "bogus", "constructor", undefined]) {
      assert.deepEqual(parseAddTermForm(form({ term: "word", category })), { ok: false, error: "bad_category" }, String(category));
    }
  });
});

describe("parseTermId and parseDeleteForm", () => {
  it("a term id is 1 to 9 digits with no leading zero", () => {
    assert.equal(parseTermId("1"), 1);
    assert.equal(parseTermId("123456789"), 123456789);
    for (const bad of ["0", "01", "1234567890", "-1", "1.5", "1e3", " 1", "", "abc", null, undefined, 7]) assert.equal(parseTermId(bad), null, String(bad));
  });

  it("the delete form carries only the term id; a missing or bad id answers 'gone'", () => {
    assert.deepEqual(parseDeleteForm(form({ term_id: "42" })), { ok: true, value: { id: 42 } });
    assert.deepEqual(parseDeleteForm(form({ term_id: " 42 " })), { ok: true, value: { id: 42 } }, "surrounding spaces are trimmed");
    for (const term_id of ["x", "0", "042", "-1", "", undefined]) {
      assert.deepEqual(parseDeleteForm(form({ term_id })), { ok: false, error: "gone" }, String(term_id));
    }
  });
});

describe("parseCheckText and parseWordSearch", () => {
  it("the check text is squeezed, trimmed and cut at exactly 300 characters", () => {
    assert.equal(parseCheckText("  hi \n\t  there  "), "hi there");
    assert.equal(parseCheckText("a".repeat(300)).length, 300);
    assert.equal(parseCheckText("a".repeat(301)).length, 300);
    assert.equal(parseCheckText(undefined), "");
    assert.equal(parseCheckText(["x"]), "");
  });

  it("the list search is squeezed and cut at 80 characters, trimming a space left at the cut", () => {
    assert.equal(parseWordSearch("  kill   all "), "kill all");
    assert.equal(parseWordSearch("a".repeat(81)).length, 80);
    // 79 letters, a space, then more: the cut at 80 leaves a trailing space, which is trimmed.
    assert.equal(parseWordSearch(`${"a".repeat(79)} bbb`), "a".repeat(79));
    assert.equal(parseWordSearch(null), "");
  });
});

describe("messages", () => {
  it("look up only known codes; a crafted code shows nothing", () => {
    for (const code of Object.keys(WORD_ERRORS)) assert.equal(wordErrorMessage(code), WORD_ERRORS[code as keyof typeof WORD_ERRORS], code);
    for (const code of Object.keys(WORD_NOTICES)) assert.equal(wordNoticeMessage(code), WORD_NOTICES[code as keyof typeof WORD_NOTICES], code);
    for (const bad of ["constructor", "__proto__", "toString", "", null, undefined, 3]) {
      assert.equal(wordErrorMessage(bad), null, String(bad));
      assert.equal(wordNoticeMessage(bad), null, String(bad));
    }
  });

  it("the invalid-term message states the limit and the rules, and the delete notice says the term is deleted", () => {
    assert.match(WORD_ERRORS.bad_term, /60 characters/);
    assert.match(WORD_ERRORS.term_too_long, /60 characters/);
    assert.equal(WORD_NOTICES.deleted, "Term deleted. The screen no longer uses it.");
    assert.deepEqual(Object.keys(WORD_NOTICES), ["added", "deleted"], "the switch notices are gone");
  });

  it("database codes map as the migration raises them", () => {
    assert.equal(wordErrorFromDb("23514"), "bad_term");
    assert.equal(wordErrorFromDb("23502"), "bad_term");
    assert.equal(wordErrorFromDb("23505"), "duplicate");
    assert.equal(wordErrorFromDb("P0002"), "gone");
    assert.equal(wordErrorFromDb("42501"), "not_allowed");
    assert.equal(wordErrorFromDb("XX000"), "failed");
    assert.equal(wordErrorFromDb(undefined), "failed");
  });
});

describe("wordsHref", () => {
  it("is the plain page with nothing set, and only writes the parts that are set", () => {
    assert.equal(wordsHref(), "/admin/words");
    assert.equal(wordsHref({ q: "kill" }), "/admin/words?q=kill");
    assert.equal(wordsHref({ page: 1 }), "/admin/words", "page 1 has no page parameter");
    assert.equal(wordsHref({ page: 2 }), "/admin/words?page=2");
    assert.equal(wordsHref({ q: "a b", page: 3, check: "x y", error: "duplicate", notice: "added" }), "/admin/words?q=a+b&page=3&check=x+y&error=duplicate&notice=added");
  });

  it("encodes an emoji or an ampersand so it can't add a parameter", () => {
    assert.equal(wordsHref({ q: "a&error=failed" }), "/admin/words?q=a%26error%3Dfailed");
    assert.equal(wordsHref({ q: "🔪" }), "/admin/words?q=%F0%9F%94%AA");
  });
});

describe("drift against the migrations", () => {
  const m29 = readFileSync(new URL("../../supabase/migrations/0029_language_screen.sql", import.meta.url), "utf8");
  const m42 = readFileSync(new URL("../../supabase/migrations/0042_language_screen_emoji.sql", import.meta.url), "utf8");
  const m50 = readFileSync(new URL("../../supabase/migrations/0050_delete_blocked_term.sql", import.meta.url), "utf8");

  it("the term length is the table's CHECK", () => {
    assert.match(m42, new RegExp(`char_length\\(term\\) <= ${MAX_TERM_LENGTH}`));
  });

  it("the categories are the table's CHECK, in the matcher's priority order", () => {
    const list = Object.keys(WORD_CATEGORIES).map((c) => `'${c}'`).join(", ");
    assert.ok(m29.includes(`category in (${list})`), "the CHECK lists the same categories");
    assert.ok(m42.includes(`array[${list}]`), "the admin list sorts by the same order");
  });

  it("the delete function checks the caller is staff, raises P0002 for a missing term, and is closed to anon", () => {
    assert.match(m50, /create function admin_delete_blocked_term\(p_id int\)/);
    assert.match(m50, /perform assert_site_admin\(\)/);
    assert.match(m50, /delete from blocked_terms where id = p_id/);
    assert.match(m50, /errcode = 'P0002'/);
    assert.match(m50, /revoke execute on function admin_delete_blocked_term\(int\) from public, anon/);
    assert.match(m50, /grant execute on function admin_delete_blocked_term\(int\) to authenticated/);
    assert.equal(wordErrorFromDb("P0002"), "gone", "the code the function raises is the one the page maps to 'gone'");
  });

  it("the page size is inside what the database clamps to (1-100)", () => {
    assert.match(m42, /least\(coalesce\(p_limit, 50\), 100\)/);
    assert.ok(WORDS_PER_PAGE >= 1 && WORDS_PER_PAGE <= 100);
  });
});
