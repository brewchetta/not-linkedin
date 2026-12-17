// Tests for src/lib/board.ts. Run with `npm test` (Node's built-in test runner).
//
// The limits (120-character titles, 3000-character posts) are promises the DATABASE also enforces
// (migration 0027). The numbers here are written out by hand on purpose, and the "matches the
// database" tests at the bottom read the SQL file, so a change on only one side fails.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ARCHIVE_NOTE,
  ARCHIVE_THREAD_NOTE,
  ARCHIVED_THREAD_NOTE,
  ARCHIVED_TAG,
  ARCHIVED_VIEW,
  BOARD_ERRORS,
  BOARD_NOTICES,
  categoryHint,
  INACTIVE_AFTER_DAYS,
  LANGUAGE_FLAG_ATTEMPTS,
  LANGUAGE_FLAG_WINDOW_HOURS,
  MAX_POST_LENGTH,
  MAX_REPORT_DETAILS_LENGTH,
  MAX_SEARCH_LENGTH,
  MAX_SEARCH_WORD_LENGTH,
  MAX_SEARCH_WORDS,
  MAX_STORIES_PER_LOOKUP,
  MAX_TITLE_LENGTH,
  MIN_SEARCH_WORD_LENGTH,
  POSTS_PER_PAGE,
  REPORT_REASONS,
  TRENDING_COUNT,
  TRENDING_WINDOW_DAYS,
  splitTrending,
  SEARCH_PATH,
  SEARCH_RESULTS_PER_PAGE,
  THREADS_PER_PAGE,
  archivedCountLabel,
  authorLabel,
  boardErrorFromDb,
  boardErrorMessage,
  boardNoticeMessage,
  categoryHref,
  discussLinkLabel,
  indexStoryThreads,
  isReportReason,
  newThreadHref,
  parseBoardId,
  parseCategorySlug,
  parsePostForm,
  parseReportForm,
  parseSearchInput,
  parseThreadForm,
  replyCountLabel,
  searchHref,
  searchResultCountLabel,
  searchWords,
  storyDiscussHref,
  threadHref,
} from "./board.ts";
import { isChatRoom } from "./board-chat.ts";

// Builds a `get` function from a plain object, like a FormData would provide.
const form = (values: Record<string, unknown>) => (name: string) => values[name] as FormDataEntryValue | null;

const ID = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";

describe("the limits (pinned with literals)", () => {
  it("are 120 / 3000, and the page sizes 20 / 25 / 50", () => {
    assert.equal(MAX_TITLE_LENGTH, 120);
    assert.equal(MAX_POST_LENGTH, 3000);
    assert.equal(THREADS_PER_PAGE, 20);
    assert.equal(POSTS_PER_PAGE, 25);
    assert.equal(MAX_STORIES_PER_LOOKUP, 50);
  });
});

describe("parsePostForm", () => {
  it("accepts a normal post and trims it", () => {
    const r = parsePostForm(form({ body: "  hello there \n" }));
    assert.ok(r.ok);
    assert.deepEqual(r.value, { body: "hello there", anonymous: false });
  });

  it("anonymous is true only for the checkbox value 'on'", () => {
    for (const [value, expected] of [["on", true], ["true", false], ["1", false], [null, false], ["", false]] as const) {
      const r = parsePostForm(form({ body: "x", anonymous: value }));
      assert.ok(r.ok, `value ${String(value)}`);
      assert.equal(r.value.anonymous, expected, `anonymous=${String(value)}`);
    }
  });

  it("refuses an empty or whitespace-only post with the 'empty' reason", () => {
    for (const body of ["", "   ", "\n\t  \n", undefined]) {
      const r = parsePostForm(form({ body }));
      assert.ok(!r.ok && r.error === "empty", `body ${JSON.stringify(body)}`);
    }
  });

  it("allows exactly 3000 characters and refuses 3001 with 'too_long'", () => {
    const at = parsePostForm(form({ body: "a".repeat(3000) }));
    assert.ok(at.ok, "3000 is allowed");
    const over = parsePostForm(form({ body: "a".repeat(3001) }));
    assert.ok(!over.ok && over.error === "too_long", "3001 is refused");
  });

  it("measures the length AFTER trimming (spaces around a 3000-character post don't count)", () => {
    const r = parsePostForm(form({ body: `  ${"a".repeat(3000)}  ` }));
    assert.ok(r.ok);
  });
});

describe("parseThreadForm", () => {
  it("accepts a title and a body and trims both", () => {
    const r = parseThreadForm(form({ title: "  Hiring in Denver ", body: " Anyone? ", anonymous: "on" }));
    assert.ok(r.ok);
    assert.deepEqual(r.value, { title: "Hiring in Denver", body: "Anyone?", anonymous: true });
  });

  it("refuses an empty title with 'empty_title'", () => {
    for (const title of ["", "   ", undefined]) {
      const r = parseThreadForm(form({ title, body: "x" }));
      assert.ok(!r.ok && r.error === "empty_title", `title ${JSON.stringify(title)}`);
    }
  });

  it("allows exactly 120 characters in a title and refuses 121 with 'title_too_long'", () => {
    assert.ok(parseThreadForm(form({ title: "t".repeat(120), body: "x" })).ok, "120 is allowed");
    const over = parseThreadForm(form({ title: "t".repeat(121), body: "x" }));
    assert.ok(!over.ok && over.error === "title_too_long", "121 is refused");
  });

  it("checks the body with the post rules ('empty', 'too_long' at 3001)", () => {
    const empty = parseThreadForm(form({ title: "t", body: " " }));
    assert.ok(!empty.ok && empty.error === "empty");
    assert.ok(parseThreadForm(form({ title: "t", body: "b".repeat(3000) })).ok, "3000 is allowed");
    const over = parseThreadForm(form({ title: "t", body: "b".repeat(3001) }));
    assert.ok(!over.ok && over.error === "too_long");
  });

  it("complains about the title first when both are wrong", () => {
    const r = parseThreadForm(form({ title: "", body: "" }));
    assert.ok(!r.ok && r.error === "empty_title");
  });
});

describe("messages", () => {
  it("every error code has words, and the words mention the limits they enforce", () => {
    for (const [code, words] of Object.entries(BOARD_ERRORS)) {
      assert.ok(words.length > 10, `${code} has a message`);
    }
    assert.match(BOARD_ERRORS.too_long, /3000/);
    assert.match(BOARD_ERRORS.title_too_long, /120/);
  });

  it("boardErrorMessage knows our codes and nothing else (including prototype keys)", () => {
    assert.equal(boardErrorMessage("banned"), BOARD_ERRORS.banned);
    for (const bad of ["constructor", "__proto__", "toString", "hasOwnProperty", "", "nope", 5, null, undefined, ["empty"]]) {
      assert.equal(boardErrorMessage(bad), null, `code ${String(bad)}`);
    }
  });

  it("boardNoticeMessage knows 'archived' and nothing else, and the wording says archive, never delete", () => {
    assert.equal(boardNoticeMessage("archived"), BOARD_NOTICES.archived);
    for (const bad of ["constructor", "__proto__", "deleted", "", 1, null, undefined]) {
      assert.equal(boardNoticeMessage(bad), null, `notice ${String(bad)}`);
    }
    for (const words of [BOARD_NOTICES.archived, ARCHIVE_NOTE, ARCHIVE_THREAD_NOTE]) {
      assert.match(words, /archiv/i);
      assert.match(words, /we keep a copy/i);
      assert.match(words, /everyone else|other people/i);
      assert.doesNotMatch(words, /delet/i);
    }
  });

  it("no message a user can see says 'delete'", () => {
    for (const [code, words] of Object.entries(BOARD_ERRORS)) assert.doesNotMatch(words, /delet/i, code);
  });
});

describe("boardErrorFromDb", () => {
  it("maps each database code to its reason", () => {
    assert.equal(boardErrorFromDb("NL001"), "banned");
    assert.equal(boardErrorFromDb("P0002"), "gone");
    assert.equal(boardErrorFromDb("22P02"), "gone");
    assert.equal(boardErrorFromDb("23514"), "too_long");
    assert.equal(boardErrorFromDb("23505"), "already_reported"); // one report per person per post
    assert.equal(boardErrorFromDb("42501"), "not_allowed");
  });

  it("anything else (or nothing) is 'failed'", () => {
    for (const code of [undefined, "", "XX000", "23503", "42P01"]) {
      assert.equal(boardErrorFromDb(code), "failed", `code ${String(code)}`);
    }
  });
});

describe("reporting a post", () => {
  it("offers exactly four reasons, in this order, and the limit is 500", () => {
    assert.deepEqual(Object.keys(REPORT_REASONS), ["spam", "inappropriate", "harassment", "other"]);
    assert.equal(MAX_REPORT_DETAILS_LENGTH, 500);
  });

  it("isReportReason accepts the four words only (not inherited names)", () => {
    for (const ok of Object.keys(REPORT_REASONS)) assert.equal(isReportReason(ok), true, ok);
    for (const bad of ["", "Spam", "constructor", "toString", "__proto__", null, undefined, 3]) {
      assert.equal(isReportReason(bad), false, `reason ${String(bad)}`);
    }
  });

  it("parseReportForm needs a reason; details are optional and trimmed", () => {
    const ok = parseReportForm(form({ reason: "spam", details: "  buy my thing  " }));
    assert.ok(ok.ok);
    assert.deepEqual(ok.value, { reason: "spam", details: "buy my thing" });
    const noDetails = parseReportForm(form({ reason: "other", details: "   " }));
    assert.ok(noDetails.ok);
    assert.equal(noDetails.value.details, null, "blank details become null");
    const missing = parseReportForm(form({ details: "x" }));
    assert.deepEqual(missing, { ok: false, error: "report_reason" });
    assert.deepEqual(parseReportForm(form({ reason: "constructor" })), { ok: false, error: "report_reason" });
  });

  it("details: exactly 500 characters pass, 501 are refused", () => {
    assert.ok(parseReportForm(form({ reason: "spam", details: "d".repeat(500) })).ok);
    const over = parseReportForm(form({ reason: "spam", details: "d".repeat(501) }));
    assert.deepEqual(over, { ok: false, error: "details_too_long" });
  });

  it("the report messages exist and the notice tells the reporter that admins see the author", () => {
    assert.match(BOARD_ERRORS.already_reported, /already reported/i);
    assert.match(BOARD_ERRORS.report_reason, /reason/i);
    assert.match(BOARD_NOTICES.reported, /admins/i);
    assert.match(BOARD_NOTICES.reported, /who wrote/i);
  });

  it("threadHref carries a report problem as its own parameter and lands on the post", () => {
    assert.equal(threadHref(ID, { reportError: "already_reported", post: "p1" }), `/happy-hour/t/${ID}?report_error=already_reported#post-p1`);
    // The reply form's own error still wins the anchor.
    assert.equal(threadHref(ID, { error: "empty", reportError: "report_reason" }), `/happy-hour/t/${ID}?error=empty&report_error=report_reason#reply`);
  });
});

describe("ids from the address bar", () => {
  it("parseBoardId accepts a uuid in either case and returns it lower-cased", () => {
    assert.equal(parseBoardId(ID), ID);
    assert.equal(parseBoardId(ID.toUpperCase()), ID);
  });

  it("parseBoardId refuses everything else", () => {
    for (const bad of ["", "abc", `${ID}x`, ` ${ID}`, `${ID}\n`, "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4", null, undefined, 5, [ID]]) {
      assert.equal(parseBoardId(bad), null, `id ${JSON.stringify(bad)}`);
    }
  });

  it("parseCategorySlug follows the database rule: a letter, then letters/digits/dashes, 1-40 characters", () => {
    for (const ok of ["a", "announcements", "career-opportunities", "a1", `a${"b".repeat(39)}`]) {
      assert.equal(parseCategorySlug(ok), ok, ok);
    }
    for (const bad of ["", "1a", "-a", "A", "Abc", "a_b", "a b", "a/b", "a.b", `a${"b".repeat(40)}`, "a\n", null, undefined, 3]) {
      assert.equal(parseCategorySlug(bad), null, `slug ${JSON.stringify(bad)}`);
    }
  });
});

describe("addresses", () => {
  it("categoryHref leaves page 1 and empty options out, and adds the rest", () => {
    assert.equal(categoryHref("collabs"), "/happy-hour/collabs");
    assert.equal(categoryHref("collabs", { page: 1 }), "/happy-hour/collabs");
    assert.equal(categoryHref("collabs", { page: 2 }), "/happy-hour/collabs?page=2");
    assert.equal(categoryHref("collabs", { notice: "archived" }), "/happy-hour/collabs?notice=archived");
    assert.equal(categoryHref("collabs", { error: "rate_limited" }), "/happy-hour/collabs?error=rate_limited");
  });

  it("newThreadHref carries only an error code", () => {
    assert.equal(newThreadHref("collabs"), "/happy-hour/collabs/new");
    assert.equal(newThreadHref("collabs", "empty_title"), "/happy-hour/collabs/new?error=empty_title");
  });

  it("threadHref: page, error (with the #reply anchor) and notice", () => {
    assert.equal(threadHref(ID), `/happy-hour/t/${ID}`);
    assert.equal(threadHref(ID, { page: 1 }), `/happy-hour/t/${ID}`);
    assert.equal(threadHref(ID, { page: 3 }), `/happy-hour/t/${ID}?page=3`);
    assert.equal(threadHref(ID, { error: "empty" }), `/happy-hour/t/${ID}?error=empty#reply`);
    assert.equal(threadHref(ID, { notice: "archived" }), `/happy-hour/t/${ID}?notice=archived`);
    assert.equal(threadHref(ID, { page: 2, error: "too_long" }), `/happy-hour/t/${ID}?page=2&error=too_long#reply`);
    assert.equal(threadHref(ID, { page: 2, post: "abc-1" }), `/happy-hour/t/${ID}?page=2#post-abc-1`);
    // An error wins over a post anchor: the person needs to see the form they must fix.
    assert.equal(threadHref(ID, { error: "empty", post: "abc-1" }), `/happy-hour/t/${ID}?error=empty#reply`);
  });

  it("storyDiscussHref", () => {
    assert.equal(storyDiscussHref(ID), `/happy-hour/story/${ID}`);
    assert.equal(storyDiscussHref(ID, "gone"), `/happy-hour/story/${ID}?error=gone#reply`);
  });
});

describe("labels", () => {
  it("authorLabel: the real name for an attributed post, the alias (never linked) for an anonymous one", () => {
    assert.deepEqual(authorLabel({ isAnonymous: false, alias: null, name: "Ada Lovelace", handle: "ada" }), { name: "Ada Lovelace", handle: "ada" });
    assert.deepEqual(authorLabel({ isAnonymous: true, alias: "Quiet Falcon 41", name: null, handle: null }), { name: "Quiet Falcon 41", handle: null });
  });

  it("authorLabel: an anonymous post never shows a name or handle even if some were passed", () => {
    const label = authorLabel({ isAnonymous: true, alias: "Quiet Falcon 41", name: "Ada Lovelace", handle: "ada" });
    assert.deepEqual(label, { name: "Quiet Falcon 41", handle: null });
  });

  it("authorLabel: fallbacks", () => {
    assert.deepEqual(authorLabel({ isAnonymous: false, alias: null, name: null, handle: "ada" }), { name: "ada", handle: "ada" });
    assert.deepEqual(authorLabel({ isAnonymous: false, alias: null, name: null, handle: null }), { name: "Former member", handle: null });
    assert.deepEqual(authorLabel({ isAnonymous: true, alias: null, name: null, handle: null }), { name: "Anonymous", handle: null });
    assert.deepEqual(authorLabel({ isAnonymous: null, alias: null, name: "Ada", handle: "ada" }), { name: "Ada", handle: "ada" });
  });

  it("replyCountLabel", () => {
    assert.equal(replyCountLabel(0), "No replies yet");
    assert.equal(replyCountLabel(-3), "No replies yet");
    assert.equal(replyCountLabel(1), "1 reply");
    assert.equal(replyCountLabel(2), "2 replies");
    assert.equal(replyCountLabel(12), "12 replies");
  });

  it("discussLinkLabel: an invitation until there is a reply, then the count", () => {
    assert.equal(discussLinkLabel(null), "Start the discussion");
    assert.equal(discussLinkLabel(0), "Start the discussion");
    assert.equal(discussLinkLabel(1), "Discuss (1)");
    assert.equal(discussLinkLabel(7), "Discuss (7)");
  });
});

describe("indexStoryThreads", () => {
  it("turns rows into a lookup by story id, with numeric counts", () => {
    const idx = indexStoryThreads([
      { story_id: "s1", thread_id: "t1", reply_count: 3 },
      { story_id: "s2", thread_id: "t2", reply_count: "0" },
    ]);
    assert.deepEqual(idx["s1"], { threadId: "t1", replyCount: 3 });
    assert.deepEqual(idx["s2"], { threadId: "t2", replyCount: 0 });
    assert.equal(idx["s3"], undefined);
  });

  it("is prototype-free, so odd keys find nothing", () => {
    const idx = indexStoryThreads([]);
    assert.equal(idx["constructor"], undefined);
    assert.equal(idx["__proto__"], undefined);
  });
});

describe("matches the database (migration 0027)", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0027_happy_hour_board.sql", import.meta.url), "utf8");

  it("the title limit is the CHECK on board_threads.title", () => {
    assert.match(sql, new RegExp(`char_length\\(title\\) between 1 and ${MAX_TITLE_LENGTH} and`));
  });

  it("the post limit is the CHECK on board_posts.body", () => {
    assert.match(sql, new RegExp(`char_length\\(body\\) between 1 and ${MAX_POST_LENGTH} and`));
  });

  it("the story lookup cap is the array slice in get_board_story_threads", () => {
    assert.match(sql, new RegExp(`p_story_ids\\[1:${MAX_STORIES_PER_LOOKUP}\\]`));
  });

  it("the page sizes fit inside the clamps in get_board_threads (50) and get_board_posts (100)", () => {
    assert.match(sql, /least\(coalesce\(p_limit, 20\), 50\)/);
    assert.match(sql, /least\(coalesce\(p_limit, 25\), 100\)/);
    assert.ok(THREADS_PER_PAGE <= 50);
    assert.ok(POSTS_PER_PAGE <= 100);
  });

  it("the category slug rule in code equals the CHECK on board_categories.slug", () => {
    assert.match(sql, /slug text not null unique check \(slug ~ '\^\[a-z\]\[a-z0-9-\]\{0,39\}\$'\)/);
  });

  it("seeds exactly the seven categories, in order, and only announcements is staff-only", () => {
    const seeded = [...sql.matchAll(/^\s*\('([a-z-]+)', '[^']*',\s*'[^']*', (\d), '(members|staff)'\)/gm)].map((m) => [m[1], Number(m[2]), m[3]]);
    assert.deepEqual(seeded, [
      ["announcements", 1, "staff"],
      ["career-opportunities", 2, "members"],
      ["current-events", 3, "members"],
      ["office-hours", 4, "members"],
      ["volunteering", 5, "members"],
      ["workshops", 6, "members"],
      ["collabs", 7, "members"],
    ]);
  });

  it("migration 0038 adds venting and coworking after the seven, open to every member", () => {
    const next = readFileSync(new URL("../../supabase/migrations/0038_board_venting_coworking.sql", import.meta.url), "utf8");
    const added = [...next.matchAll(/^\s*\('([a-z-]+)', '[^']*',\s*'[^']*', (\d+), '(members|staff)'\)/gm)].map((m) => [m[1], Number(m[2]), m[3]]);
    assert.deepEqual(added, [["venting", 8, "members"], ["coworking", 9, "members"]]);
    // Data only: no new table, function or grant (so RLS and the closed grants stay as in 0027).
    assert.doesNotMatch(next, /create (table|function)|grant /i);
  });

  it("migration 0047 adds barter-swap as the tenth category, open to every member", () => {
    const next = readFileSync(new URL("../../supabase/migrations/0047_board_barter_swap.sql", import.meta.url), "utf8");
    const added = [...next.matchAll(/^\s*\('([a-z-]+)', '[^']*',\s*'[^']*', (\d+), '(members|staff)'\)/gm)].map((m) => [m[1], Number(m[2]), m[3]]);
    assert.deepEqual(added, [["barter-swap", 10, "members"]]);
    // Data only: no new table, function or grant (so RLS and the closed grants stay as in 0027).
    assert.doesNotMatch(next, /create (table|function)|grant /i);
  });

  it("barter-swap is threads only: not a live chat room and not a calendar event category", () => {
    // Threads only (owner, Dec 2026): the chat rooms are a fixed list, and the calendar's event types too.
    assert.equal(isChatRoom("barter-swap"), false);
    const calendar = readFileSync(new URL("./calendar.ts", import.meta.url), "utf8");
    assert.doesNotMatch(calendar, /barter/i);
    // And no later migration quietly adds it to the database's own event-type mapping.
    const events = readFileSync(new URL("../../supabase/migrations/0032_community_calendar.sql", import.meta.url), "utf8");
    assert.doesNotMatch(events, /barter/i);
  });

  it("categoryHint: barter-swap warns that swaps are not checked or guaranteed", () => {
    const hint = categoryHint("barter-swap") ?? "";
    assert.match(hint, /instead of paying/i);
    assert.match(hint, /doesn't check or guarantee/i);
    assert.match(hint, /public place/i);
  });

  it("categoryHint: venting has a hint that encourages the alias without hiding the limit", () => {
    assert.match(categoryHint("venting") ?? "", /alias/i);
    assert.match(categoryHint("venting") ?? "", /admins/i);
    assert.equal(categoryHint("coworking"), null);
    assert.equal(categoryHint("announcements"), null);
    assert.equal(categoryHint("constructor"), null);
  });

  it("every table has RLS on and the user grants are revoked", () => {
    for (const table of ["site_admins", "board_categories", "board_threads", "board_posts", "board_aliases"]) {
      assert.match(sql, new RegExp(`alter table ${table} enable row level security;`), `${table} has RLS`);
    }
    assert.match(sql, /revoke all on site_admins, board_categories, board_threads, board_posts, board_aliases from anon, authenticated;/);
  });

  it("the hidden reasons are the archive wording (and a later moderator action)", () => {
    assert.match(sql, /hidden_reason in \('archived_by_author', 'removed_by_moderator'\)/);
    assert.doesNotMatch(sql, /deleted_by_author/);
  });

  it("the internal helpers are not callable by users", () => {
    for (const fn of [
      "is_site_admin()",
      "board_thread_visible(board_threads)",
      "board_check_writer(boolean)",
      "get_or_create_board_alias(uuid, uuid)",
      "add_board_post(uuid, uuid, text, boolean, boolean)",
    ]) {
      assert.ok(sql.includes(`revoke execute on function ${fn} from public, anon, authenticated;`), `${fn} is closed`);
    }
  });

  it("every user-facing function is granted to authenticated only", () => {
    for (const fn of [
      "create_board_thread(text, text, text, boolean)",
      "create_board_post(uuid, text, boolean)",
      "create_board_story_post(uuid, text, boolean)",
      "archive_my_board_post(uuid)",
      "get_board_categories()",
      "get_board_threads(text, int, int)",
      "get_board_thread(uuid)",
      "get_board_posts(uuid, int, int)",
      "get_board_story_threads(uuid[])",
      "get_board_story(uuid)",
    ]) {
      assert.ok(sql.includes(`revoke execute on function ${fn} from public, anon;`), `${fn} revoked`);
      assert.ok(sql.includes(`grant execute on function ${fn} to authenticated;`), `${fn} granted`);
    }
  });
});

describe("matches the database (migration 0028: reports)", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0028_admin_panel_reports.sql", import.meta.url), "utf8");

  it("the report reasons are the same four words as the CHECK", () => {
    const check = sql.match(/reason text not null check \(reason in \(([^)]*)\)\)/);
    assert.ok(check, "the reason CHECK exists");
    const words = [...check[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
    assert.deepEqual(words, Object.keys(REPORT_REASONS));
  });

  it("the details limit is the same number", () => {
    assert.match(sql, new RegExp(`char_length\\(details\\) between 1 and ${MAX_REPORT_DETAILS_LENGTH}\\)`));
  });
});

describe("the language screen (migration 0029)", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0029_language_screen.sql", import.meta.url), "utf8");

  // The terms from the INSERT, as [term, category] pairs.
  const insertBlock = sql.slice(sql.indexOf("insert into blocked_terms"), sql.indexOf("-- ---------- 3. The matcher"));
  const terms = [...insertBlock.matchAll(/\('([a-z0-9 ]+)', '([a-z]+)'\)/g)].map((m) => ({ term: m[1], category: m[2] }));
  const has = (t: string) => terms.some((x) => x.term === t);

  it("the flag policy is 3 attempts in 24 hours, the same numbers as the database", () => {
    assert.equal(LANGUAGE_FLAG_ATTEMPTS, 3);
    assert.equal(LANGUAGE_FLAG_WINDOW_HOURS, 24);
    assert.match(sql, new RegExp(`v_threshold constant int := ${LANGUAGE_FLAG_ATTEMPTS};`));
    assert.match(sql, new RegExp(`v_window constant interval := interval '${LANGUAGE_FLAG_WINDOW_HOURS} hours';`));
  });

  it("the blocked message explains what happened, that a record is kept, and never says 'delete'", () => {
    assert.match(BOARD_ERRORS.blocked, /isn't allowed|not allowed/i);
    assert.match(BOARD_ERRORS.blocked, /record/i);
    assert.match(BOARD_ERRORS.blocked, /admins/i);
    assert.doesNotMatch(BOARD_ERRORS.blocked, /delet/i);
  });

  it("the list has terms in every category, each written the way the table requires", () => {
    assert.ok(terms.length >= 90, `found ${terms.length} terms`);
    assert.deepEqual([...new Set(terms.map((t) => t.category))].sort(), ["hate", "profanity", "sexual", "slur", "threat"]);
    for (const { term } of terms) {
      assert.match(term, /^[a-z0-9]+( [a-z0-9]+)*$/, term);
      assert.ok(term.length <= 60, term);
    }
    assert.equal(new Set(terms.map((t) => t.term)).size, terms.length, "no duplicate terms");
  });

  it("CALIBRATION: the strongest words are on the list", () => {
    for (const t of ["fuck", "fucking", "motherfucker", "cunt", "nigger", "faggot", "kill yourself", "kys", "heil hitler", "blowjob"]) {
      assert.ok(has(t), `${t} should be blocked`);
    }
  });

  it("CALIBRATION: mild profanity and words with innocent uses are NOT on the list", () => {
    // Venting about a bad job is allowed ("damn", "shit", "asshole"), and these are also ordinary words,
    // names, places or CV language that whole-word matching would hit: "cum" (magna cum laude),
    // "chink" (a chink in the armour), "coon" (Coon Rapids), "dyke", "ass" (as in the animal).
    for (const t of ["damn", "hell", "crap", "shit", "bullshit", "ass", "asshole", "bitch", "piss", "bastard", "cum", "chink", "coon", "dyke", "dick", "porn", "rape"]) {
      assert.equal(has(t), false, `${t} must stay allowed`);
    }
  });

  it("the new tables have RLS on and no grants; the matcher helpers are closed; only the two admin functions are granted", () => {
    for (const table of ["blocked_terms", "board_blocked_attempts", "language_flags"]) {
      assert.match(sql, new RegExp(`alter table ${table} enable row level security`), table);
    }
    assert.match(sql, /revoke all on blocked_terms from anon, authenticated;/);
    assert.match(sql, /revoke all on board_blocked_attempts, language_flags from anon, authenticated;/);
    for (const fn of ["screen_text(text)", "screen_normalize(text)", "screen_term_pattern(text)", "record_blocked_attempt(uuid, text, text, text)"]) {
      assert.ok(sql.includes(`revoke execute on function ${fn} from public, anon, authenticated;`), fn);
    }
    const grant = sql.match(/grant execute on function ([^;]*) to authenticated;/);
    assert.ok(grant);
    assert.equal(grant[1], "admin_get_language_flags(int, int), admin_resolve_language_flag(bigint, text, text)");
  });

  it("the three write functions return NULL (not an error) for blocked text, and screen before writing", () => {
    for (const fn of ["create_board_thread", "create_board_post", "create_board_story_post"]) {
      const start = sql.indexOf(`create or replace function ${fn}(`);
      assert.ok(start > 0, fn);
      const body = sql.slice(start, sql.indexOf("\n$$;", start));
      assert.match(body, /v_blocked := screen_text\(/, fn);
      assert.match(body, /perform record_blocked_attempt\(v_uid,/, fn);
      assert.match(body, /return null;/, fn);
      assert.ok(body.indexOf("screen_text(") < body.search(/insert into board_(threads|posts)|add_board_post\(/), `${fn} screens before it writes`);
    }
  });
});

// ---------- Inactive ("Archived") threads and search (migration 0043) ----------
describe("inactive-archive and search policy numbers (pinned with literals)", () => {
  it("are 90 days, at most 8 words of 2-40 letters, 100 typed characters, 20 results a page", () => {
    assert.equal(INACTIVE_AFTER_DAYS, 90);
    assert.equal(MAX_SEARCH_WORDS, 8);
    assert.equal(MIN_SEARCH_WORD_LENGTH, 2);
    assert.equal(MAX_SEARCH_WORD_LENGTH, 40);
    assert.equal(MAX_SEARCH_LENGTH, 100);
    assert.equal(SEARCH_RESULTS_PER_PAGE, 20);
  });
});

describe("searchWords", () => {
  it("keeps runs of letters and digits, lower-cased, and treats everything else as a separator", () => {
    assert.deepEqual(searchWords("Resume Tips"), ["resume", "tips"]);
    assert.deepEqual(searchWords("c++ & node.js, 50%_off"), ["node", "js", "50", "off"]);
    // Operators and wildcards a person might type are only separators.
    assert.deepEqual(searchWords(`rock'n'roll | "pay" ! (raise) \\ a%b`), ["rock", "roll", "pay", "raise"]);
  });

  it("drops one-character words (the boundary: 1 is dropped, 2 is kept)", () => {
    assert.deepEqual(searchWords("a"), []);
    assert.deepEqual(searchWords("a bc"), ["bc"]);
    assert.deepEqual(searchWords("ab"), ["ab"]);
  });

  it("keeps at most 8 words (the 9th is dropped) and cuts a word to 40 characters", () => {
    const nine = "aa bb cc dd ee ff gg hh ii";
    assert.deepEqual(searchWords(nine), ["aa", "bb", "cc", "dd", "ee", "ff", "gg", "hh"]);
    assert.equal(searchWords("x".repeat(40))[0].length, 40);
    assert.equal(searchWords("x".repeat(41))[0].length, 40);
    assert.equal(searchWords("x".repeat(500))[0].length, 40);
  });

  it("reads letters of other alphabets, accents and digits", () => {
    assert.deepEqual(searchWords("Café ÜBER 日本語"), ["café", "über", "日本語"]);
  });
});

describe("parseSearchInput", () => {
  it("accepts a normal query and folds its whitespace", () => {
    const r = parseSearchInput("  salary \n  negotiation\t");
    assert.ok(r.ok);
    assert.equal(r.value.text, "salary negotiation");
    assert.deepEqual(r.value.words, ["salary", "negotiation"]);
  });

  it("allows exactly 100 characters and refuses 101 (too long, not cut)", () => {
    const ok = parseSearchInput("a".repeat(100));
    assert.ok(ok.ok);
    const bad = parseSearchInput("a".repeat(101));
    assert.equal(bad.ok, false);
    assert.equal(!bad.ok && bad.error, "search_too_long");
  });

  it("refuses a query with no usable word, with the empty message", () => {
    for (const raw of ["", "   ", "a", "% _ & |", "!!!", undefined, null, 42, ["x"]]) {
      const r = parseSearchInput(raw);
      assert.equal(r.ok, false, `${String(raw)} should be refused`);
      assert.equal(!r.ok && r.error, "search_empty", String(raw));
    }
  });

  it("the two search messages exist and name the limits", () => {
    assert.match(BOARD_ERRORS.search_empty, /2 letters/);
    assert.match(BOARD_ERRORS.search_too_long, /100 characters/);
  });
});

describe("addresses and labels for archived threads and search", () => {
  it("categoryHref can ask for the Archived list, with page and view in a fixed order", () => {
    assert.equal(ARCHIVED_VIEW, "archived");
    assert.equal(categoryHref("collabs", { archived: true }), "/happy-hour/collabs?view=archived");
    assert.equal(categoryHref("collabs", { archived: true, page: 2 }), "/happy-hour/collabs?view=archived&page=2");
    assert.equal(categoryHref("collabs", { archived: false }), "/happy-hour/collabs");
  });

  it("searchHref carries the text, the category and the page, and encodes the text", () => {
    assert.equal(SEARCH_PATH, "/happy-hour/search");
    assert.equal(searchHref(""), "/happy-hour/search");
    assert.equal(searchHref("resume tips"), "/happy-hour/search?q=resume+tips");
    assert.equal(searchHref("resume tips", { category: "collabs" }), "/happy-hour/search?q=resume+tips&category=collabs");
    assert.equal(searchHref("a&b=c", { page: 1 }), "/happy-hour/search?q=a%26b%3Dc");
    assert.equal(searchHref("x", { page: 3 }), "/happy-hour/search?q=x&page=3");
    assert.equal(searchHref("x", { category: null }), "/happy-hour/search?q=x");
  });

  it("labels say it in words", () => {
    assert.equal(ARCHIVED_TAG, "Archived");
    assert.match(ARCHIVED_THREAD_NOTE, /90 days/);
    assert.match(ARCHIVED_THREAD_NOTE, /reply/);
    assert.equal(archivedCountLabel(0), "No archived threads");
    assert.equal(archivedCountLabel(-1), "No archived threads");
    assert.equal(archivedCountLabel(1), "1 archived thread");
    assert.equal(archivedCountLabel(2), "2 archived threads");
    assert.equal(searchResultCountLabel(0), "No threads found");
    assert.equal(searchResultCountLabel(1), "1 thread found");
    assert.equal(searchResultCountLabel(12), "12 threads found");
  });
});

describe("matches the database (migration 0043: inactive archive and search)", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0043_board_inactive_archive_search.sql", import.meta.url), "utf8");
  // The text of one function: from its `create function` line to the closing `$$;`.
  const fn = (name: string) => {
    const start = sql.indexOf(`create function ${name}(`);
    assert.ok(start > 0, `${name} exists`);
    return sql.slice(start, sql.indexOf("\n$$;", start));
  };

  it("the 90 days is written once in the SQL, in the one function everything else asks", () => {
    assert.match(fn("board_inactive_after"), new RegExp(`interval '${INACTIVE_AFTER_DAYS} days'`));
    // No other interval literal of days anywhere in the code: only board_inactive_after() knows it.
    const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    assert.equal(code.match(/interval '\d+ /g)?.length, 1);
  });

  it("a thread is inactive only when its last activity is STRICTLY older than that, and an unfinished event keeps it active", () => {
    const body = fn("board_thread_inactive");
    assert.match(body, /< now\(\) - board_inactive_after\(\)/);
    // Last activity = the later of the newest post and the event's end (or start, when no end).
    assert.match(body, /greatest\(/);
    assert.match(body, /coalesce\(e\.ends_at, e\.starts_at\)/);
  });

  it("board_inactive_after, board_thread_inactive, board_search_query are closed to users", () => {
    for (const f of ["board_inactive_after()", "board_thread_inactive(board_threads)", "board_search_query(text)"]) {
      assert.ok(sql.includes(`revoke execute on function ${f} from public, anon, authenticated;`), f);
    }
  });

  it("the search query rule is the same as searchWords: 2+ characters, 8 words, 40 characters, 200 read", () => {
    const body = fn("board_search_query");
    assert.match(body, new RegExp(`char_length\\(m\\[1\\]\\) >= ${MIN_SEARCH_WORD_LENGTH}`));
    assert.match(body, new RegExp(`limit ${MAX_SEARCH_WORDS}\\n`));
    assert.match(body, new RegExp(`left\\(m\\[1\\], ${MAX_SEARCH_WORD_LENGTH}\\)`));
    // The database reads at most twice what the form allows (the form refuses longer text).
    assert.match(body, new RegExp(`left\\(coalesce\\(p_query, ''\\), ${MAX_SEARCH_LENGTH * 2}\\)`));
    // Letters and digits only: nothing a person types can become a tsquery operator.
    assert.match(body, /'\[\[:alnum:\]\]\+'/);
  });

  it("every page size is clamped to 1-50 and the app's page sizes fit", () => {
    assert.ok(SEARCH_RESULTS_PER_PAGE <= 50);
    assert.match(fn("search_board_threads"), /least\(coalesce\(p_limit, 20\), 50\)/);
    assert.match(fn("get_board_threads"), /least\(coalesce\(p_limit, 20\), 50\)/);
  });

  it("search returns no author id, never searches authors, and only matches visible threads and posts", () => {
    const body = fn("search_board_threads");
    const returns = body.slice(body.indexOf("returns table"), body.indexOf("language sql"));
    assert.doesNotMatch(returns, /author_id|account_id|\buser_id\b/);
    // The matching text is the thread title, the story title or a post body; accounts are only
    // joined to show the opener's NAME when they chose to be named (the same CASE as the lists).
    assert.doesNotMatch(body, /@@[^\n]*(display_name|handle)/);
    assert.match(body, /board_thread_visible\(t\)/);
    assert.match(body, /p\.hidden_at is null\s+and to_tsvector\('simple', p\.body\) @@/);
    assert.match(body, /auth\.uid\(\) is not null/);
    assert.match(body, /case when o\.is_anonymous then null else a\.handle end/);
  });

  it("the full-text indexes use the same expressions as the search", () => {
    assert.match(sql, /create index board_posts_body_search on board_posts using gin \(to_tsvector\('simple', body\)\) where hidden_at is null;/);
    assert.match(sql, /create index board_threads_title_search on board_threads using gin \(to_tsvector\('simple', coalesce\(title, ''\)\)\);/);
  });

  it("the live lists leave inactive threads out; the archived list takes the opposite; the header says which", () => {
    assert.match(fn("get_board_threads"), /board_thread_inactive\(t\) = coalesce\(p_archived, false\)/);
    assert.match(fn("get_board_categories"), /and not board_thread_inactive\(t\)/);
    assert.match(fn("get_board_thread"), /board_thread_inactive\(t\)\s*\n\s*from board_threads t/);
  });

  it("the write functions are NOT redefined here (revival comes from add_board_post bumping last_post_at)", () => {
    for (const f of ["create_board_post", "create_board_story_post", "create_board_thread", "add_board_post"]) {
      assert.doesNotMatch(sql, new RegExp(`create (or replace )?function ${f}\\(`), f);
    }
    const addPost = readFileSync(new URL("../../supabase/migrations/0027_happy_hour_board.sql", import.meta.url), "utf8");
    assert.match(addPost, /update board_threads set last_post_at = now\(\) where id = p_thread_id;/);
  });

  it("the user-facing functions are granted to signed-in users only", () => {
    for (const f of ["get_board_categories()", "get_board_threads(text, int, int, boolean)", "get_board_thread(uuid)", "search_board_threads(text, text, int, int)"]) {
      assert.ok(sql.includes(`revoke execute on function ${f} from public, anon;`), f);
      assert.ok(sql.includes(`grant execute on function ${f} to authenticated;`), f);
    }
  });
});

describe("splitTrending (live-chat categories)", () => {
  // Fixed clock: 2026-12-17T12:00:00Z. The window is 7 days, so the cutoff is 2026-12-10T12:00:00Z exactly.
  const NOW = new Date("2026-12-17T12:00:00Z");
  const thread = (id: string, replies: number | string, last: string) => ({ thread_id: id, reply_count: replies, last_post_at: last });
  const ids = (list: { thread_id: string }[]) => list.map((t) => t.thread_id);

  it("pins the policy numbers", () => {
    assert.equal(TRENDING_COUNT, 5);
    assert.equal(TRENDING_WINDOW_DAYS, 7);
  });

  it("ranks by replies, most first, and leaves the others in their incoming order", () => {
    const threads = [
      thread("a", 1, "2026-12-17T11:00:00Z"),
      thread("b", 9, "2026-12-16T11:00:00Z"),
      thread("c", 4, "2026-12-15T11:00:00Z"),
    ];
    const { trending, rest } = splitTrending(threads, NOW);
    assert.deepEqual(ids(trending), ["b", "c", "a"]); // 9, 4, 1 replies
    assert.deepEqual(ids(rest), []);
  });

  it("takes at most 5: exactly 5 eligible all trend, a 6th goes to the rest", () => {
    const five = ["a", "b", "c", "d", "e"].map((id, i) => thread(id, 10 - i, "2026-12-17T10:00:00Z")); // 10,9,8,7,6
    assert.deepEqual(ids(splitTrending(five, NOW).trending), ["a", "b", "c", "d", "e"]);
    assert.deepEqual(ids(splitTrending(five, NOW).rest), []);
    const six = [...five, thread("f", 1, "2026-12-17T10:00:00Z")];
    const result = splitTrending(six, NOW);
    assert.deepEqual(ids(result.trending), ["a", "b", "c", "d", "e"]);
    assert.deepEqual(ids(result.rest), ["f"], "the 6th (fewest replies) is not trending");
  });

  it("needs at least one reply: 0 replies is not trending, 1 is", () => {
    const { trending, rest } = splitTrending([thread("none", 0, "2026-12-17T11:00:00Z"), thread("one", 1, "2026-12-17T11:00:00Z")], NOW);
    assert.deepEqual(ids(trending), ["one"]);
    assert.deepEqual(ids(rest), ["none"]);
  });

  it("window boundary: a latest post exactly 7 days old counts, 1 millisecond older does not", () => {
    const exactly = thread("exactly", 3, "2026-12-10T12:00:00.000Z"); // = cutoff
    const older = thread("older", 3, "2026-12-10T11:59:59.999Z"); // 1 ms before the cutoff
    const { trending, rest } = splitTrending([exactly, older], NOW);
    assert.deepEqual(ids(trending), ["exactly"]);
    assert.deepEqual(ids(rest), ["older"]);
  });

  it("breaks ties by the more recent post, then by id", () => {
    const threads = [
      thread("m", 5, "2026-12-16T10:00:00Z"),
      thread("z", 5, "2026-12-16T12:00:00Z"), // same replies, newer: first
      thread("b", 5, "2026-12-16T10:00:00Z"), // same replies and time as "m": id decides, "b" before "m"
    ];
    assert.deepEqual(ids(splitTrending(threads, NOW).trending), ["z", "b", "m"]);
  });

  it("reads reply counts that arrive as strings (the database sends bigints as text sometimes)", () => {
    const { trending } = splitTrending([thread("a", "2", "2026-12-17T11:00:00Z"), thread("b", "10", "2026-12-17T11:00:00Z")], NOW);
    assert.deepEqual(ids(trending), ["b", "a"], "string counts are read as numbers: 10 replies above 2");
  });

  it("keeps a thread with an unreadable date out of the trending list", () => {
    const { trending, rest } = splitTrending([thread("bad", 50, "not a date"), thread("ok", 1, "2026-12-17T11:00:00Z")], NOW);
    assert.deepEqual(ids(trending), ["ok"]);
    assert.deepEqual(ids(rest), ["bad"]);
  });

  it("returns empty lists for no threads and never changes its input", () => {
    assert.deepEqual(splitTrending([], NOW), { trending: [], rest: [] });
    const input = [thread("a", 1, "2026-12-17T11:00:00Z"), thread("b", 9, "2026-12-17T11:00:00Z")];
    const copy = JSON.parse(JSON.stringify(input));
    splitTrending(input, NOW);
    assert.deepEqual(input, copy);
  });
});
