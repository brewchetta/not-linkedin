// Tests for src/lib/news-comments.ts. Run with `npm test` (Node's built-in test runner).
//
// The limits (2,000 characters per comment, 500 for report details, 100 comments per story, 50
// stories per lookup) are promises the DATABASE also enforces (migration 0022). The numbers here
// are written out by hand on purpose, and the "matches the database" tests at the bottom read
// the SQL file, so a change on only one side fails.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COMMENT_ERRORS,
  COMMENT_NOTICES,
  MAX_COMMENT_LENGTH,
  MAX_COMMENTS_SHOWN,
  MAX_REPORT_DETAILS_LENGTH,
  MAX_STORIES_PER_LOOKUP,
  NO_COMMENTS,
  REPORT_REASONS,
  commentAuthorLabel,
  commentCountLabel,
  commentErrorFromDb,
  commentErrorMessage,
  commentNoticeMessage,
  groupComments,
  matchStories,
  parseCommentForm,
  parseOpenStory,
  parseReportForm,
  storyHref,
  type CommentRow,
} from "./news-comments.ts";

// Builds a `get` function from a plain object, like a FormData would provide.
const form = (values: Record<string, unknown>) => (name: string) => values[name] as FormDataEntryValue | null;

const STORY = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";

describe("the limits (pinned with literals)", () => {
  it("are 2000 / 500 / 100 / 50", () => {
    assert.equal(MAX_COMMENT_LENGTH, 2000);
    assert.equal(MAX_REPORT_DETAILS_LENGTH, 500);
    assert.equal(MAX_COMMENTS_SHOWN, 100);
    assert.equal(MAX_STORIES_PER_LOOKUP, 50);
  });
});

describe("parseCommentForm", () => {
  it("accepts a comment and trims it", () => {
    const r = parseCommentForm(form({ body: "  Interesting read  " }));
    assert.ok(r.ok);
    assert.deepEqual(r.value, { body: "Interesting read", anonymous: false });
  });

  it("is anonymous only when the checkbox sent 'on' (a browser's value for a ticked box)", () => {
    for (const [sent, expected] of [["on", true], [undefined, false], ["", false], ["true", false], ["1", false], ["ON", false]] as const) {
      const r = parseCommentForm(form({ body: "x", anonymous: sent }));
      assert.ok(r.ok, `sent ${String(sent)}`);
      assert.equal(r.value.anonymous, expected, `anonymous checkbox value ${JSON.stringify(sent)}`);
    }
  });

  it("refuses an empty comment, and one that is only spaces or newlines (reason: empty)", () => {
    for (const body of [undefined, "", "   ", "\n\t  \n"]) {
      const r = parseCommentForm(form({ body }));
      assert.ok(!r.ok, `body ${JSON.stringify(body)}`);
      assert.equal(r.error, "empty");
    }
  });

  it("allows exactly 2000 characters and refuses 2001 (reason: too_long)", () => {
    const ok = parseCommentForm(form({ body: "a".repeat(2000) }));
    assert.ok(ok.ok, "2000 characters");
    const tooLong = parseCommentForm(form({ body: "a".repeat(2001) }));
    assert.ok(!tooLong.ok, "2001 characters");
    assert.equal(tooLong.error, "too_long");
  });

  it("measures the length AFTER trimming (2000 letters with spaces around them are fine)", () => {
    const r = parseCommentForm(form({ body: `  ${"a".repeat(2000)}  ` }));
    assert.ok(r.ok);
    assert.equal(r.value.body.length, 2000);
  });
});

describe("parseReportForm", () => {
  it("accepts each of the two reasons, with no details (details = null)", () => {
    for (const reason of ["spam", "offensive"]) {
      const r = parseReportForm(form({ reason }));
      assert.ok(r.ok, reason);
      assert.deepEqual(r.value, { reason, details: null });
    }
  });

  it("keeps trimmed details, and turns blank details into null", () => {
    const withText = parseReportForm(form({ reason: "spam", details: "  sells shoes  " }));
    assert.ok(withText.ok);
    assert.equal(withText.value.details, "sells shoes");
    const blank = parseReportForm(form({ reason: "spam", details: "   " }));
    assert.ok(blank.ok);
    assert.equal(blank.value.details, null);
  });

  it("refuses a missing, unknown or look-alike reason (reason: bad_reason)", () => {
    // 'constructor' and '__proto__' would pass a plain-object lookup; 'Spam' is the wrong case.
    for (const reason of [undefined, "", "other", "Spam", "constructor", "__proto__", "harassment"]) {
      const r = parseReportForm(form({ reason }));
      assert.ok(!r.ok, `reason ${JSON.stringify(reason)}`);
      assert.equal(r.error, "bad_reason");
    }
  });

  it("trims spaces around a valid reason", () => {
    assert.ok(parseReportForm(form({ reason: " spam " })).ok);
  });

  it("allows exactly 500 characters of details and refuses 501 (reason: details_too_long)", () => {
    assert.ok(parseReportForm(form({ reason: "spam", details: "d".repeat(500) })).ok, "500");
    const r = parseReportForm(form({ reason: "spam", details: "d".repeat(501) }));
    assert.ok(!r.ok, "501");
    assert.equal(r.error, "details_too_long");
  });

  it("offers exactly spam and offensive, each with a label", () => {
    assert.deepEqual(REPORT_REASONS.map((r) => r.value), ["spam", "offensive"]);
    for (const r of REPORT_REASONS) assert.ok(r.label.length > 0, r.value);
  });
});

describe("error and notice messages", () => {
  it("every code has a sentence", () => {
    for (const [code, message] of Object.entries(COMMENT_ERRORS)) assert.ok(message.length > 10, code);
    assert.ok(COMMENT_NOTICES.reported.length > 5);
  });

  it("the length messages state the real limits", () => {
    assert.match(COMMENT_ERRORS.too_long, /2000/);
    assert.match(COMMENT_ERRORS.details_too_long, /500/);
  });

  it("looks a code up, and returns null for anything that is not one of ours", () => {
    assert.equal(commentErrorMessage("banned"), COMMENT_ERRORS.banned);
    assert.equal(commentNoticeMessage("reported"), COMMENT_NOTICES.reported);
    // A crafted link must not be able to show its own text, nor trip over built-in object keys.
    for (const code of ["", "BANNED", "nope", "constructor", "__proto__", "toString", "hasOwnProperty", undefined, null, 5, ["banned"]]) {
      assert.equal(commentErrorMessage(code), null, `error code ${JSON.stringify(code)}`);
      assert.equal(commentNoticeMessage(code), null, `notice code ${JSON.stringify(code)}`);
    }
  });
});

describe("commentErrorFromDb", () => {
  it("maps each database error code the functions raise", () => {
    assert.equal(commentErrorFromDb("NL001"), "banned");
    assert.equal(commentErrorFromDb("P0002"), "gone");
    assert.equal(commentErrorFromDb("22P02"), "gone");
    assert.equal(commentErrorFromDb("23505"), "already_reported");
    assert.equal(commentErrorFromDb("23514"), "too_long");
    assert.equal(commentErrorFromDb("42501"), "own_comment");
  });

  it("anything else is a generic failure", () => {
    assert.equal(commentErrorFromDb(undefined), "failed");
    assert.equal(commentErrorFromDb("XX000"), "failed");
    assert.equal(commentErrorFromDb(""), "failed");
  });
});

describe("commentCountLabel", () => {
  it("says no / 1 / many, in words", () => {
    assert.equal(commentCountLabel(0), "No comments yet");
    assert.equal(commentCountLabel(1), "1 comment");
    assert.equal(commentCountLabel(2), "2 comments");
    assert.equal(commentCountLabel(100), "100 comments");
  });

  it("treats a negative count like none", () => {
    assert.equal(commentCountLabel(-3), "No comments yet");
  });
});

describe("matchStories", () => {
  const news = [{ url: "https://a.example/1" }, { url: "https://b.example/2" }];

  it("maps each known headline link to its story id", () => {
    const r = matchStories(news, [
      { id: "s1", url: "https://a.example/1" },
      { id: "s2", url: "https://b.example/2" },
    ]);
    assert.deepEqual({ ...r.ids }, { "https://a.example/1": "s1", "https://b.example/2": "s2" });
    assert.equal(r.missing, false);
  });

  it("reports a headline with no story yet as missing, and still maps the others", () => {
    const r = matchStories(news, [{ id: "s1", url: "https://a.example/1" }]);
    assert.deepEqual({ ...r.ids }, { "https://a.example/1": "s1" });
    assert.equal(r.missing, true);
  });

  it("ignores stored stories that are no longer in the headline list (they are archived)", () => {
    const r = matchStories(news, [
      { id: "s1", url: "https://a.example/1" },
      { id: "s2", url: "https://b.example/2" },
      { id: "old", url: "https://gone.example/3" },
    ]);
    assert.equal(Object.keys(r.ids).length, 2);
    assert.equal(r.ids["https://gone.example/3"], undefined);
    assert.equal(r.missing, false);
  });

  it("with no headlines there is nothing missing", () => {
    const r = matchStories([], [{ id: "s1", url: "https://a.example/1" }]);
    assert.deepEqual({ ...r.ids }, {});
    assert.equal(r.missing, false);
  });

  it("a headline link like '__proto__' or 'constructor' finds nothing on the result", () => {
    // Headline links are outside text; the result object must not answer for built-in keys.
    const r = matchStories([{ url: "https://a.example/1" }], [{ id: "s1", url: "https://a.example/1" }]);
    assert.equal(r.ids["__proto__"], undefined);
    assert.equal(r.ids["constructor"], undefined);
    assert.equal(Object.getPrototypeOf(r.ids), null);
  });
});

// A comment row with sensible defaults, for the grouping tests.
function row(over: Partial<CommentRow>): CommentRow {
  return {
    story_id: "s1",
    total_count: 1,
    id: "c1",
    body: "hello",
    created_at: "2026-12-10T12:00:00Z",
    is_anonymous: false,
    alias: null,
    author_handle: "ana",
    author_name: "Ana",
    author_avatar_url: null,
    author_type: "person",
    like_count: 0,
    liked_by_me: false,
    is_mine: false,
    ...over,
  };
}

describe("groupComments", () => {
  it("groups rows by story, keeping their order, and takes the total from the rows", () => {
    const grouped = groupComments([
      row({ story_id: "s1", id: "a", total_count: 2 }),
      row({ story_id: "s1", id: "b", total_count: 2 }),
      row({ story_id: "s2", id: "c", total_count: 1 }),
    ]);
    assert.equal(grouped.size, 2);
    assert.deepEqual(grouped.get("s1")!.comments.map((c) => c.id), ["a", "b"]);
    assert.equal(grouped.get("s1")!.total, 2);
    assert.deepEqual(grouped.get("s2")!.comments.map((c) => c.id), ["c"]);
  });

  it("keeps a total BIGGER than the rows (a story with more than 100 comments shows only the newest 100)", () => {
    const grouped = groupComments([row({ total_count: 250 })]);
    assert.equal(grouped.get("s1")!.total, 250);
    assert.equal(grouped.get("s1")!.comments.length, 1);
  });

  it("reads a total that arrives as a string (a bigint)", () => {
    assert.equal(groupComments([row({ total_count: "7" })]).get("s1")!.total, 7);
  });

  it("a story with no rows has no entry, and NO_COMMENTS stands in for it", () => {
    assert.equal(groupComments([]).get("s1"), undefined);
    assert.deepEqual(NO_COMMENTS, { total: 0, comments: [] });
  });
});

describe("commentAuthorLabel", () => {
  it("shows the real name and handle for an attributed comment", () => {
    assert.deepEqual(commentAuthorLabel(row({})), { name: "Ana", handle: "ana" });
  });

  it("shows the alias, and NO handle, for an anonymous comment", () => {
    assert.deepEqual(
      commentAuthorLabel(row({ is_anonymous: true, alias: "Quiet Falcon 41", author_handle: null, author_name: null })),
      { name: "Quiet Falcon 41", handle: null },
    );
  });

  it("an anonymous comment never shows a name or handle even if the data accidentally had them", () => {
    const label = commentAuthorLabel(row({ is_anonymous: true, alias: "Quiet Falcon 41" }));
    assert.equal(label.handle, null);
    assert.equal(label.name, "Quiet Falcon 41");
  });

  it("falls back to the handle, then 'Unknown', when a name is missing", () => {
    assert.deepEqual(commentAuthorLabel(row({ author_name: null })), { name: "ana", handle: "ana" });
    assert.deepEqual(commentAuthorLabel(row({ author_name: null, author_handle: null })), { name: "Unknown", handle: null });
  });
});

describe("parseOpenStory and storyHref", () => {
  it("accepts a well-formed id (any case, returned lower-case)", () => {
    assert.equal(parseOpenStory(STORY), STORY);
    assert.equal(parseOpenStory(STORY.toUpperCase()), STORY);
  });

  it("refuses everything else", () => {
    for (const v of [undefined, null, "", "abc", STORY + "x", "x" + STORY, STORY.replace(/-/g, ""), `${STORY}#x`, `${STORY}&a=1`, 5, [STORY]]) {
      assert.equal(parseOpenStory(v), null, `value ${JSON.stringify(v)}`);
    }
  });

  it("builds the address back to the profile: story open, anchor at the story", () => {
    assert.equal(storyHref("nvidia", STORY), `/p/nvidia?open=${STORY}#story-${STORY}`);
  });

  it("adds an error code or a notice, and they are the codes (not text)", () => {
    assert.equal(storyHref("nvidia", STORY, { error: "rate_limited" }), `/p/nvidia?open=${STORY}&comment_error=rate_limited#story-${STORY}`);
    assert.equal(storyHref("nvidia", STORY, { notice: "reported" }), `/p/nvidia?open=${STORY}&comment_notice=reported#story-${STORY}`);
  });
});

describe("matches the database (migration 0022)", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0022_news_comments.sql", import.meta.url), "utf8");

  it("the comment length limit is the same number", () => {
    assert.match(sql, new RegExp(`char_length\\(body\\) between 1 and ${MAX_COMMENT_LENGTH} and`));
  });

  it("the report details limit is the same number", () => {
    assert.match(sql, new RegExp(`char_length\\(details\\) between 1 and ${MAX_REPORT_DETAILS_LENGTH}\\)`));
  });

  it("the per-story and per-lookup caps are the same numbers", () => {
    assert.match(sql, new RegExp(`where v\\.rn <= ${MAX_COMMENTS_SHOWN}\\b`));
    assert.match(sql, new RegExp(`p_story_ids\\[1:${MAX_STORIES_PER_LOOKUP}\\]`));
  });

  it("the report reasons are exactly the ones the form offers", () => {
    const listed = /reason text not null check \(reason in \(([^)]*)\)\)/.exec(sql);
    assert.ok(listed, "found the reason CHECK");
    const values = [...listed[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual(values, REPORT_REASONS.map((r) => r.value));
  });

  it("the error codes the actions rely on are raised by the functions", () => {
    for (const code of ["NL001", "P0002", "42501"]) assert.ok(sql.includes(`errcode = '${code}'`), code);
  });
});
