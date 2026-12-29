// Tests for trending-topics.ts (Happy Hour "Trending topics", migration 0069), including drift tests that
// read the migration so the list size and the window here can't slip away from the database's own, and so
// the privacy rules (no author fields, hidden posts and threads left out, closed to signed-out callers)
// stay in the SQL.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { TRENDING_TOPICS_COUNT, TRENDING_TOPICS_WINDOW_DAYS, parseTrendingTopics, recentPostsLabel } from "./trending-topics.ts";

// The SQL without its comments, so a rule mentioned only in a comment can't make a test pass.
const sql = readFileSync(new URL("../../supabase/migrations/0069_board_trending_topics.sql", import.meta.url), "utf8").replace(
  /--[^\n]*/g,
  "",
);
// Just the function's body, for the rules that must live inside it.
const fn = sql.slice(sql.indexOf("create function get_trending_threads"), sql.indexOf("revoke execute"));

// A well-formed row as the RPC sends it (snake_case columns).
const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const row = (over: Record<string, unknown> = {}) => ({
  thread_id: ID,
  title: "Remote work Fridays",
  category_slug: "venting",
  category_name: "Venting",
  recent_post_count: 4,
  reply_count: 9,
  last_post_at: "2026-12-28T15:00:00+00:00",
  ...over,
});
// The n-th distinct uuid (n = 0..255), so lists of rows don't collide.
const idN = (n: number) => `0f8fad5b-d9cb-469f-a165-7086772895${n.toString(16).padStart(2, "0")}`;

describe("policy numbers", () => {
  it("are 10 threads and 7 days (the owner's choice, Dec 29 2026)", () => {
    assert.equal(TRENDING_TOPICS_COUNT, 10);
    assert.equal(TRENDING_TOPICS_WINDOW_DAYS, 7);
  });

  it("match migration 0069: the window (inclusive) and the limit", () => {
    assert.match(fn, new RegExp(`p\\.created_at >= now\\(\\) - interval '${TRENDING_TOPICS_WINDOW_DAYS} days'`));
    assert.match(fn, new RegExp(`limit ${TRENDING_TOPICS_COUNT}\\n`));
  });
});

describe("the migration keeps its rules", () => {
  it("ranks by posts this week, then latest activity, then id (a stable order)", () => {
    assert.match(fn, /order by r\.n desc, t\.last_post_at desc, t\.id desc/);
  });

  it("counts only visible posts and shows only visible threads, to signed-in callers", () => {
    assert.match(fn, /where p\.hidden_at is null and p\.created_at >=/);
    assert.match(fn, /where auth\.uid\(\) is not null and board_thread_visible\(t\)/);
  });

  it("returns no author fields at all (the board's anonymity promise)", () => {
    const columns = /returns table \(([^)]*)\)/.exec(fn);
    assert.ok(columns, "a returns table clause");
    assert.deepEqual(
      columns[1].split(",").map((c) => c.trim().split(/\s+/)[0]),
      ["thread_id", "title", "category_slug", "category_name", "recent_post_count", "reply_count", "last_post_at"],
    );
    assert.doesNotMatch(fn, /author_id|alias|handle|display_name/);
  });

  it("is security definer with a fixed search_path, closed to anon and open to signed-in accounts", () => {
    assert.match(fn, /language sql stable security definer set search_path = public as/);
    assert.match(sql, /revoke execute on function get_trending_threads\(\) from public, anon;/);
    assert.match(sql, /grant execute on function get_trending_threads\(\) to authenticated;/);
  });

  it("indexes recent visible posts with the same filter the function uses", () => {
    assert.match(sql, /create index board_posts_recent on board_posts \(created_at\) where hidden_at is null;/);
  });
});

describe("parseTrendingTopics", () => {
  it("turns a good row into a topic (camelCase, counts as numbers, id lower-cased)", () => {
    assert.deepEqual(parseTrendingTopics([row({ thread_id: ID.toUpperCase(), title: "  Padded  " })]), [
      {
        threadId: ID,
        title: "Padded",
        categorySlug: "venting",
        categoryName: "Venting",
        recentPosts: 4,
        replies: 9,
        lastPostAt: "2026-12-28T15:00:00+00:00",
      },
    ]);
  });

  it("accepts counts sent as strings, and zero replies", () => {
    const [t] = parseTrendingTopics([row({ recent_post_count: "12", reply_count: "0" })]);
    assert.equal(t.recentPosts, 12);
    assert.equal(t.replies, 0);
  });

  it("gives nothing for anything that isn't an array", () => {
    for (const bad of [null, undefined, "rows", 3, { 0: row() }]) assert.deepEqual(parseTrendingTopics(bad), []);
  });

  it("skips rows that aren't objects", () => {
    assert.equal(parseTrendingTopics([null, "x", 7, row()]).length, 1);
  });

  it("skips a row whose id isn't a uuid (it would build a broken link)", () => {
    for (const thread_id of ["not-a-uuid", "", 42, null, `${ID}x`]) assert.deepEqual(parseTrendingTopics([row({ thread_id })]), [], String(thread_id));
  });

  it("skips a row with a missing or blank title, category slug or category name", () => {
    for (const field of ["title", "category_slug", "category_name"]) {
      assert.deepEqual(parseTrendingTopics([row({ [field]: "   " })]), [], `${field} blank`);
      assert.deepEqual(parseTrendingTopics([row({ [field]: null })]), [], `${field} null`);
    }
  });

  it("skips a row whose counts aren't whole, non-negative numbers", () => {
    for (const bad of [-1, 1.5, "abc", "", null, Number.NaN, Infinity]) {
      assert.deepEqual(parseTrendingTopics([row({ reply_count: bad })]), [], `reply_count ${String(bad)}`);
      assert.deepEqual(parseTrendingTopics([row({ recent_post_count: bad })]), [], `recent_post_count ${String(bad)}`);
    }
  });

  it("needs at least 1 post this week: 0 is skipped, 1 is kept", () => {
    assert.deepEqual(parseTrendingTopics([row({ recent_post_count: 0 })]), []);
    assert.equal(parseTrendingTopics([row({ recent_post_count: 1 })]).length, 1);
  });

  it("skips a row with a missing or unreadable date", () => {
    for (const last_post_at of ["yesterday-ish", "", null, 1735430400000]) {
      assert.deepEqual(parseTrendingTopics([row({ last_post_at })]), [], String(last_post_at));
    }
  });

  it("keeps the database's order and shows a repeated thread once", () => {
    const rows = [row({ thread_id: idN(2), title: "B" }), row({ thread_id: idN(1), title: "A" }), row({ thread_id: idN(2), title: "B again" })];
    assert.deepEqual(parseTrendingTopics(rows).map((t) => t.title), ["B", "A"]);
  });

  it("never shows more than 10, even if the database sent more (10 kept, the 11th dropped)", () => {
    const eleven = Array.from({ length: 11 }, (_, i) => row({ thread_id: idN(i), title: `T${i}` }));
    const out = parseTrendingTopics(eleven);
    assert.equal(out.length, 10);
    assert.equal(out[9].title, "T9");
  });

  it("ignores extra columns, so nothing else can reach the page", () => {
    const [t] = parseTrendingTopics([row({ author_id: "someone", opener_alias: "Quiet Otter 12" })]);
    assert.deepEqual(Object.keys(t).sort(), ["categoryName", "categorySlug", "lastPostAt", "recentPosts", "replies", "threadId", "title"]);
  });
});

describe("recentPostsLabel", () => {
  it("says 1 post, or n posts, this week", () => {
    assert.equal(recentPostsLabel(1), "1 post this week");
    assert.equal(recentPostsLabel(2), "2 posts this week");
    assert.equal(recentPostsLabel(37), "37 posts this week");
  });
});
