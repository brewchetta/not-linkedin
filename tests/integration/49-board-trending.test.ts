// Integration tests for migration 0069: Happy Hour "Trending topics" (get_trending_threads), the 10 threads
// with the most VISIBLE posts written in the last 7 days.
// Run with `npm run test:integration -- trending` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. Ranking is by posts written THIS WEEK (not all-time size), then latest activity, at most 10 rows.
//   2. The window is 7 days: a post just inside counts, one just outside does not, and a busy thread whose
//      posts are all older never appears.
//   3. Hidden posts are not counted, and a hidden thread never appears.
//   4. No author fields leave the database (the board's anonymity promise), even for an anonymous opener.
//   5. Signed-in people and companies may call it; a signed-out caller has no privilege.
//
// The shared database can already hold other threads (the fictional seed-board.sql has up to 15 posts this
// week), so the ranked test threads below use 20+ recent posts to sit above anything else. Posts are added
// and BACKDATED with the service role as fixtures (never by sleeping); every READ is made as a real
// signed-in user.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertNoPrivilege, assertOk } from "./helpers/expect.ts";

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

type TrendingRow = {
  thread_id: string; title: string; category_slug: string; category_name: string;
  recent_post_count: number; reply_count: number; last_post_at: string;
};

const threadIds: string[] = [];
after(async () => {
  // Users first (their posts and aliases cascade away), then the threads they left behind.
  await cleanupUsers();
  const admin = adminClient();
  if (threadIds.length > 0) {
    await admin.from("board_posts").delete().in("thread_id", threadIds);
    await admin.from("board_aliases").delete().in("thread_id", threadIds);
    await admin.from("board_threads").delete().in("id", threadIds);
  }
});

// A thread started the real way (create_board_thread: language screen, alias rules), so its opening post is
// written now and counts as one post this week unless it is backdated.
async function start(who: TestUser, title: string, anonymous = false): Promise<string> {
  const id = assertOk<string>(
    await who.client.rpc("create_board_thread", { p_category_slug: "office-hours", p_title: title, p_body: "The first post.", p_anonymous: anonymous }),
    `${who.handle} starts "${title}"`,
  );
  threadIds.push(id);
  return id;
}

// Fixture: `count` extra replies at the time `at`, written straight into board_posts with the service role
// (the real write path is rate limited and always stamps now()). Returns their ids.
async function addPosts(thread: string, author: string, count: number, at: string): Promise<string[]> {
  if (count === 0) return [];
  const rows = Array.from({ length: count }, (_, i) => ({ thread_id: thread, author_id: author, body: `Fixture reply ${i + 1}.`, created_at: at }));
  const data = assertOk<{ id: string }[]>(await adminClient().from("board_posts").insert(rows).select("id"), "add fixture posts");
  return data.map((r) => r.id);
}

// Fixture: move a thread's opening post (and the thread's own times) into the past.
async function backdateOpening(thread: string, at: string) {
  assertOk(await adminClient().from("board_posts").update({ created_at: at }).eq("thread_id", thread).eq("is_opening", true), "backdate the opener");
  assertOk(await adminClient().from("board_threads").update({ created_at: at, last_post_at: at }).eq("id", thread), "backdate the thread");
}

const setLastPost = async (thread: string, at: string) =>
  assertOk(await adminClient().from("board_threads").update({ last_post_at: at }).eq("id", thread), "set last_post_at");

const trending = async (who: TestUser) => assertOk<TrendingRow[]>(await who.client.rpc("get_trending_threads"), `${who.handle} reads trending`);
const find = (rows: TrendingRow[], id: string) => rows.find((r) => r.thread_id === id);

describe("get_trending_threads (migration 0069)", () => {
  let ada: TestUser;
  let bo: TestUser;
  let acme: TestUser;
  // The threads, named by what they prove. Expected posts-this-week are written as literals in the tests.
  const t: Record<string, string> = {};

  before(async () => {
    [ada, bo, acme] = await Promise.all([createPerson("Ada Trending"), createPerson("Bo Trending"), createCompany("Acme Trending")]);

    // Edge: opener 30 days ago, 45 replies one minute INSIDE the 7-day window, 45 one minute OUTSIDE it.
    t.edge = await start(ada, "Window edge");
    await backdateOpening(t.edge, ago(30 * DAY));
    await addPosts(t.edge, bo.id, 45, ago(7 * DAY - MIN));
    await addPosts(t.edge, bo.id, 45, ago(7 * DAY + MIN));
    await setLastPost(t.edge, ago(7 * DAY - MIN));

    // Big: 40 posts this week (the opener now + 39 replies an hour ago).
    t.big = await start(ada, "Busy this week");
    await addPosts(t.big, bo.id, 39, ago(60 * MIN));

    // Medium, opened under an ALIAS: 38 posts this week.
    t.anon = await start(bo, "Anonymous opener", true);
    await addPosts(t.anon, ada.id, 37, ago(90 * MIN));

    // Hidden posts: 36 posts this week, 6 of them hidden by a moderator -> 30 count.
    t.hiddenPosts = await start(ada, "Some posts hidden");
    const ids = await addPosts(t.hiddenPosts, bo.id, 35, ago(2 * 60 * MIN));
    assertOk(
      await adminClient().from("board_posts").update({ hidden_at: new Date().toISOString(), hidden_reason: "removed_by_moderator" }).in("id", ids.slice(0, 6)),
      "hide six posts",
    );

    // A tie: both 20 posts this week; "newer" was active more recently, so it ranks first.
    t.tieOlder = await start(ada, "Tie, older activity");
    await addPosts(t.tieOlder, bo.id, 19, ago(3 * 60 * MIN));
    await setLastPost(t.tieOlder, ago(3 * 60 * MIN));
    t.tieNewer = await start(ada, "Tie, newer activity");
    await addPosts(t.tieNewer, bo.id, 19, ago(3 * 60 * MIN));
    await setLastPost(t.tieNewer, ago(2 * 60 * MIN));

    // Busy but OLD: 60 posts, all 8 to 30 days ago -> never trends, however big.
    t.old = await start(ada, "Busy last month");
    await backdateOpening(t.old, ago(30 * DAY));
    await addPosts(t.old, bo.id, 60, ago(8 * DAY));
    await setLastPost(t.old, ago(8 * DAY));

    // A HIDDEN thread with 50 posts this week -> never appears.
    t.hiddenThread = await start(ada, "Hidden thread");
    await addPosts(t.hiddenThread, bo.id, 49, ago(60 * MIN));
    assertOk(
      await adminClient().from("board_threads").update({ hidden_at: new Date().toISOString(), hidden_reason: "removed_by_moderator" }).eq("id", t.hiddenThread),
      "hide the thread",
    );

    // Four quiet threads (just the opener), so at least 11 threads qualify even on an empty database,
    // which proves the list stops at 10.
    for (let i = 1; i <= 4; i++) t[`quiet${i}`] = await start(bo, `Quiet thread ${i}`);
  });

  it("ranks by posts this week (edge 45, big 40, anon 38, hidden-posts 30, ties 20) at the top of the list", async () => {
    const rows = await trending(ada);
    assert.deepEqual(
      rows.slice(0, 6).map((r) => [r.thread_id, Number(r.recent_post_count)]),
      [
        [t.edge, 45],
        [t.big, 40],
        [t.anon, 38],
        [t.hiddenPosts, 30],
        [t.tieNewer, 20],
        [t.tieOlder, 20],
      ],
    );
  });

  it("returns at most 10 threads, even when more qualify", async () => {
    assert.equal((await trending(ada)).length, 10);
  });

  it("counts a post one minute inside the 7 days, not one a minute outside; the all-time count is separate", async () => {
    const edge = find(await trending(ada), t.edge);
    assert.ok(edge, "the edge thread trends");
    assert.equal(Number(edge.recent_post_count), 45, "only the 45 inside the window (not the 30-day-old opener, not the 45 outside)");
    assert.equal(Number(edge.reply_count), 90, "reply_count is all visible replies, all time");
  });

  it("leaves out a busy thread whose posts are all older than a week", async () => {
    assert.equal(find(await trending(ada), t.old), undefined);
  });

  it("does not count hidden posts (in either number) and never shows a hidden thread", async () => {
    const rows = await trending(ada);
    const hp = find(rows, t.hiddenPosts);
    assert.ok(hp);
    assert.equal(Number(hp.recent_post_count), 30);
    assert.equal(Number(hp.reply_count), 29);
    assert.equal(find(rows, t.hiddenThread), undefined);
  });

  it("returns exactly the seven public columns: no opener, alias or author id, even for an anonymous opener", async () => {
    const anon = find(await trending(ada), t.anon);
    assert.ok(anon);
    assert.deepEqual(Object.keys(anon).sort(), [
      "category_name", "category_slug", "last_post_at", "recent_post_count", "reply_count", "thread_id", "title",
    ]);
    assert.equal(anon.title, "Anonymous opener");
    assert.equal(anon.category_slug, "office-hours");
    // Nothing anywhere in the row names the real opener.
    assert.doesNotMatch(JSON.stringify(anon), new RegExp(`${bo.id}|${bo.handle}|Bo Trending`));
  });

  it("agrees with the category list's reply count for the same thread", async () => {
    const list = assertOk<{ thread_id: string; reply_count: number }[]>(
      await ada.client.rpc("get_board_threads", { p_category_slug: "office-hours", p_limit: 50, p_offset: 0 }),
      "category list",
    );
    const inList = list.find((r) => r.thread_id === t.big);
    const inTrending = find(await trending(ada), t.big);
    assert.ok(inList && inTrending);
    assert.equal(Number(inTrending.reply_count), Number(inList.reply_count));
    assert.equal(Number(inTrending.reply_count), 39);
  });

  it("is the same list for a company viewer (companies read the board too)", async () => {
    const forCompany = (await trending(acme)).map((r) => r.thread_id);
    const forPerson = (await trending(ada)).map((r) => r.thread_id);
    assert.deepEqual(forCompany, forPerson);
  });

  it("is closed to signed-out callers (no execute privilege)", async () => {
    assertNoPrivilege(await anonClient().rpc("get_trending_threads"), "anon calls get_trending_threads");
  });
});
