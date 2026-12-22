// Integration tests for migration 0027: the Happy Hour posting board (categories, threads, posts).
// Run with `npm run test:integration -- board` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. Users can touch none of the five tables directly: there is NO grant, so the proof is
//      "permission denied" (not an RLS refusal). That is what keeps the author of an anonymous
//      post hidden, and what stops anyone making themselves staff.
//   2. Strangers (not signed in) can call none of the functions; users can't call the internal ones.
//   3. Staff-only categories: only `site_admins` can START a thread there, everyone can reply.
//   4. Anonymous posts: an alias is generated, stable for one person in one thread, unique in a
//      thread, and the readable result never contains the author. Companies can NOT use an alias.
//   5. "Archive" hides a post from every reader but KEEPS the row; only the author's own post can be
//      archived; archiving the opening post archives the whole thread.
//   6. A news-story thread is created by the first post on a story, once even when two people race,
//      has no author of its own, and survives its story being archived (but a NEW thread for an
//      archived story is refused).
//   7. Bans (the ban list from migration 0022) block posting; the limits the database enforces itself.
//   8. Deleting an account does not leave a half-visible thread behind.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser, shared } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

// Plain users SHARED by the tests that only need "a person" (see `shared` in helpers/users.ts): making a user is
// the slowest fixture an integration test has. Every test still makes its own threads, stories or events, so one
// test's rows never land in another's assertions. Tests that ban, delete, rename or make staff of a user, or count
// rows across all of a user's activity, keep their own.
const sharedAna = shared(() => createPerson());
const sharedBen = shared(() => createPerson());

// Everything the tests create, so `after` can remove it.
const threadIds: string[] = [];
const tickers: string[] = [];
after(async () => {
  // Users first (their posts, aliases and staff rows cascade away), then the threads (which no
  // longer have posts), then the stories and snapshot rows the story threads pointed at.
  await cleanupUsers();
  const admin = adminClient();
  if (threadIds.length > 0) {
    await admin.from("board_posts").delete().in("thread_id", threadIds);
    await admin.from("board_aliases").delete().in("thread_id", threadIds);
    await admin.from("board_threads").delete().in("id", threadIds);
  }
  for (const ticker of tickers) {
    await admin.from("news_stories").delete().eq("ticker", ticker);
    await admin.from("company_stock_snapshots").delete().eq("ticker", ticker);
  }
});

// ---------- Fixtures and small helpers ----------
type PostRow = {
  post_id: string; total_count: number; body: string; created_at: string; is_opening: boolean; is_anonymous: boolean;
  alias: string | null; author_handle: string | null; author_name: string | null; author_avatar_url: string | null;
  author_type: string | null; is_mine: boolean;
};
type ThreadRow = {
  thread_id: string; title: string; story_id: string | null; story_source: string | null; created_at: string;
  last_post_at: string; reply_count: number; total_count: number; opener_is_anonymous: boolean | null;
  opener_alias: string | null; opener_handle: string | null; opener_name: string | null;
  opener_avatar_url: string | null; opener_type: string | null;
};
type HeaderRow = {
  thread_id: string; title: string; category_slug: string; category_name: string; story_id: string | null;
  story_url: string | null; story_source: string | null; story_summary: string | null; story_ticker: string | null;
  story_archived: boolean | null;
};

const newThread = (who: TestUser, category: string, title: string, body: string, anonymous = false) =>
  who.client.rpc("create_board_thread", { p_category_slug: category, p_title: title, p_body: body, p_anonymous: anonymous });

async function startOk(who: TestUser, category: string, title = "A thread", body = "The first post.", anonymous = false): Promise<string> {
  const id = assertOk<string>(await newThread(who, category, title, body, anonymous), `${who.handle} starts a thread`);
  threadIds.push(id);
  return id;
}

const reply = (who: TestUser, thread: string, body: string, anonymous = false) =>
  who.client.rpc("create_board_post", { p_thread_id: thread, p_body: body, p_anonymous: anonymous });

async function replyOk(who: TestUser, thread: string, body: string, anonymous = false): Promise<string> {
  return assertOk<string>(await reply(who, thread, body, anonymous), `${who.handle} replies`);
}

const posts = async (client: SupabaseClient, thread: string, limit = 100, offset = 0) =>
  assertOk<PostRow[]>(await client.rpc("get_board_posts", { p_thread_id: thread, p_limit: limit, p_offset: offset }), "read posts");

const threads = async (client: SupabaseClient, category: string, limit = 50, offset = 0) =>
  assertOk<ThreadRow[]>(await client.rpc("get_board_threads", { p_category_slug: category, p_limit: limit, p_offset: offset }), "read threads");

const header = async (client: SupabaseClient, thread: string) =>
  assertOk<HeaderRow[]>(await client.rpc("get_board_thread", { p_thread_id: thread }), "read thread header");

// Makes an account staff (service role: there is no admin panel yet).
async function makeStaff(who: TestUser) {
  assertOk(await adminClient().from("site_admins").insert({ account_id: who.id }), "make staff");
}

// A throw-away ticker with a snapshot row and listed stories, made the way the app makes them.
async function newStory(): Promise<{ ticker: string; url: string; id: string }> {
  const ticker = `IB${randomBytes(4).toString("hex").toUpperCase()}`;
  tickers.push(ticker);
  assertOk(await adminClient().from("company_stock_snapshots").insert({ ticker }), "create the snapshot row");
  const url = `https://news.example/${ticker}/1`;
  const items = [{ title: `Headline ${ticker}`, url, source: "CNBC", premium: false, publishedAt: null }];
  assertOk(await adminClient().rpc("sync_news_stories", { p_ticker: ticker, p_items: items }), "sync stories");
  const { data } = await adminClient().from("news_stories").select("id").eq("ticker", ticker).eq("url", url).single();
  assert.ok(data, "story exists");
  return { ticker, url, id: data.id as string };
}

const storyPost = (who: TestUser, story: string, body: string, anonymous = false) =>
  who.client.rpc("create_board_story_post", { p_story_id: story, p_body: body, p_anonymous: anonymous });

async function storyPostOk(who: TestUser, story: string, body: string, anonymous = false): Promise<string> {
  const id = assertOk<string>(await storyPost(who, story, body, anonymous), `${who.handle} comments on a story`);
  threadIds.push(id);
  return id;
}

// ---------- 1 + 2. Closed doors ----------
describe("who can touch the tables and functions", () => {
  it("a signed-in user has NO privilege on any board table, and can't make themselves staff", async () => {
    const ana = await sharedAna();
    for (const table of ["site_admins", "board_categories", "board_threads", "board_posts", "board_aliases"]) {
      assertNoPrivilege(await ana.client.from(table).select("*").limit(1), `ana reads ${table}`);
    }
    assertNoPrivilege(await ana.client.from("board_posts").select("author_id").limit(1), "ana reads board_posts.author_id");
    assertNoPrivilege(await ana.client.from("site_admins").insert({ account_id: ana.id }), "ana makes herself staff");
    assertNoPrivilege(
      await ana.client.from("board_posts").insert({ thread_id: crypto.randomUUID(), author_id: ana.id, body: "x" }),
      "ana inserts a post directly",
    );
    assertNoPrivilege(await ana.client.from("board_categories").update({ who_can_start: "members" }).eq("slug", "announcements"), "ana opens up announcements");
  });

  it("a stranger (not signed in) can call none of the functions", async () => {
    const anon = anonClient();
    const id = crypto.randomUUID();
    assertNoPrivilege(await anon.rpc("get_board_categories"), "anon lists categories");
    assertNoPrivilege(await anon.rpc("get_board_threads", { p_category_slug: "collabs", p_limit: 5, p_offset: 0 }), "anon lists threads");
    assertNoPrivilege(await anon.rpc("get_board_thread", { p_thread_id: id }), "anon reads a thread");
    assertNoPrivilege(await anon.rpc("get_board_posts", { p_thread_id: id, p_limit: 5, p_offset: 0 }), "anon reads posts");
    assertNoPrivilege(await anon.rpc("get_board_story_threads", { p_story_ids: [id] }), "anon looks up story threads");
    assertNoPrivilege(await anon.rpc("get_board_story", { p_story_id: id }), "anon reads a story");
    assertNoPrivilege(await anon.rpc("create_board_thread", { p_category_slug: "collabs", p_title: "t", p_body: "b", p_anonymous: false }), "anon starts a thread");
    assertNoPrivilege(await anon.rpc("create_board_post", { p_thread_id: id, p_body: "b", p_anonymous: false }), "anon replies");
    assertNoPrivilege(await anon.rpc("create_board_story_post", { p_story_id: id, p_body: "b", p_anonymous: false }), "anon comments on a story");
    assertNoPrivilege(await anon.rpc("archive_my_board_post", { p_post_id: id }), "anon archives");
  });

  it("users can't run the internal helper functions", async () => {
    const ana = await sharedAna();
    const thread = await startOk(ana, "collabs");
    assertNoPrivilege(await ana.client.rpc("is_site_admin"), "user asks the staff check");
    assertNoPrivilege(await ana.client.rpc("board_check_writer", { p_anonymous: false }), "user calls the writer check");
    assertNoPrivilege(await ana.client.rpc("get_or_create_board_alias", { p_thread_id: thread, p_account_id: ana.id }), "user makes an alias for anyone");
    assertNoPrivilege(
      await ana.client.rpc("add_board_post", { p_thread_id: thread, p_uid: ana.id, p_body: "x", p_anonymous: false, p_opening: true }),
      "user adds a post as anyone",
    );
  });
});

// ---------- Categories ----------
describe("categories", () => {
  it("lists the ten categories in order, with can_start false for announcements unless staff", async () => {
    const ana = await createPerson();
    const rows = assertOk<{ slug: string; sort_order: number; who_can_start: string; can_start: boolean }[]>(
      await ana.client.rpc("get_board_categories"),
      "list categories",
    );
    assert.deepEqual(rows.map((r) => r.slug), [
      "announcements", "career-opportunities", "current-events", "office-hours", "volunteering", "workshops", "collabs", "venting", "coworking", "barter-swap",
    ]);
    assert.deepEqual(rows.map((r) => r.sort_order), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.equal(rows[0].who_can_start, "staff");
    assert.equal(rows[0].can_start, false, "an ordinary person can't start there");
    assert.ok(rows.slice(1).every((r) => r.can_start), "everywhere else they can");

    await makeStaff(ana);
    const asStaff = assertOk<{ slug: string; can_start: boolean }[]>(await ana.client.rpc("get_board_categories"), "list as staff");
    assert.equal(asStaff[0].can_start, true, "staff can start in announcements");
  });

  it("counts visible threads and reports the latest activity", async () => {
    const ana = await sharedAna();
    type Cat = { slug: string; thread_count: number; last_post_at: string | null };
    const find = async () =>
      assertOk<Cat[]>(await ana.client.rpc("get_board_categories"), "list").find((c) => c.slug === "volunteering")!;
    const before = Number((await find()).thread_count);
    const t = await startOk(ana, "volunteering");
    const after1 = await find();
    assert.equal(Number(after1.thread_count), before + 1);
    assert.ok(after1.last_post_at, "has a latest activity time");
    const [opening] = await posts(ana.client, t);
    // Archiving the opening post archives the thread, which then stops counting.
    assertOk(await ana.client.rpc("archive_my_board_post", { p_post_id: opening.post_id }), "archive opening post");
    assert.equal(Number((await find()).thread_count), before);
  });
});

// ---------- Starting threads and replying ----------
describe("threads and replies", () => {
  it("a person starts a thread, it appears in the category list and its header, and replies follow in order", async () => {
    const ana = await createPerson("Ana Author");
    const ben = await createPerson("Ben Reader");
    const t = await startOk(ana, "office-hours", "  Questions about  resumes ", "  First post body \n");

    const list = (await threads(ben.client, "office-hours")).find((r) => r.thread_id === t);
    assert.ok(list, "ben sees the thread in the category list");
    assert.equal(list.title, "Questions about  resumes", "the title is trimmed");
    assert.equal(list.opener_name, "Ana Author");
    assert.equal(list.opener_handle, ana.handle);
    assert.equal(list.opener_is_anonymous, false);
    assert.equal(Number(list.reply_count), 0, "the opening post is not a reply");
    assert.equal(list.story_id, null);

    const h = (await header(ben.client, t))[0];
    assert.equal(h.title, "Questions about  resumes");
    assert.equal(h.category_slug, "office-hours");
    assert.equal(h.story_id, null);

    const r1 = await replyOk(ben, t, "ben here");
    const r2 = await replyOk(ana, t, "ana again");
    const read = await posts(ben.client, t);
    assert.deepEqual(read.map((p) => p.body), ["First post body", "ben here", "ana again"], "oldest first, trimmed");
    assert.deepEqual(read.map((p) => p.is_opening), [true, false, false]);
    assert.deepEqual(read.map((p) => p.post_id).slice(1), [r1, r2]);
    assert.ok(read.every((p) => Number(p.total_count) === 3), "total on every row");
    assert.deepEqual(read.map((p) => p.is_mine), [false, true, false], "is_mine is relative to the reader");
    assert.equal(read[0].author_handle, ana.handle);
    assert.equal(read[0].author_type, "person");

    const after2 = (await threads(ben.client, "office-hours")).find((r) => r.thread_id === t);
    assert.equal(Number(after2?.reply_count), 2);
  });

  it("the most recently active thread comes first", async () => {
    const ana = await sharedAna();
    const a = await startOk(ana, "workshops", "Thread A");
    const b = await startOk(ana, "workshops", "Thread B");
    let order = (await threads(ana.client, "workshops")).map((r) => r.thread_id);
    assert.ok(order.indexOf(b) < order.indexOf(a), "newer thread first");
    await replyOk(ana, a, "bump");
    order = (await threads(ana.client, "workshops")).map((r) => r.thread_id);
    assert.ok(order.indexOf(a) < order.indexOf(b), "a reply moves thread A back to the top");
  });

  it("a company can start threads and reply, under its own name", async () => {
    const acme = await createCompany("Acme Corp");
    const t = await startOk(acme, "career-opportunities", "We are hiring", "Come work with us");
    const [opening] = await posts(acme.client, t);
    assert.equal(opening.author_type, "company");
    assert.equal(opening.author_name, "Acme Corp");
  });

  it("an unknown category, thread or malformed id is refused", async () => {
    const ana = await sharedAna();
    assertDbError(await newThread(ana, "no-such-category", "t", "b"), "P0002", "unknown category");
    assertDbError(await reply(ana, crypto.randomUUID(), "b"), "P0002", "unknown thread");
    assertDbError(await ana.client.rpc("create_board_post", { p_thread_id: "not-a-uuid", p_body: "b", p_anonymous: false }), "22P02", "bad id");
    assert.deepEqual(await header(ana.client, crypto.randomUUID()), [], "no header for an unknown thread");
    assert.deepEqual(await posts(ana.client, crypto.randomUUID()), [], "no posts for an unknown thread");
    assert.deepEqual(await threads(ana.client, "no-such-category"), [], "no threads for an unknown category");
  });
});

// ---------- 3. Staff-only ----------
describe("staff-only categories", () => {
  it("a non-staff person can't start a thread in announcements (42501); staff can; everyone can reply", async () => {
    const ana = await sharedAna();
    const staff = await createPerson();
    const acme = await createCompany();
    await makeStaff(staff);

    assertDbError(await newThread(ana, "announcements", "Fake notice", "Trust me"), "42501", "person starts an announcement");
    assertDbError(await newThread(acme, "announcements", "Fake notice", "Trust me"), "42501", "company starts an announcement");

    const t = await startOk(staff, "announcements", "Real notice", "Maintenance tonight");
    await replyOk(ana, t, "thanks!");
    await replyOk(acme, t, "noted");
    const read = await posts(ana.client, t);
    assert.equal(read.length, 3, "opening post and two replies");
  });

  it("the rule is the staff list, nothing the caller sends", async () => {
    const ana = await sharedAna();
    // Nothing in the request can make it work: there is no parameter for it, and the table is closed.
    assertDbError(await newThread(ana, "announcements", "t", "b", true), "42501", "even anonymous");
  });
});

// ---------- 4. Anonymous posts ----------
describe("posting under an alias", () => {
  it("generates an alias, keeps it stable in a thread, and never reveals the author", async () => {
    const ana = await createPerson("Ana Secret");
    const ben = await sharedBen();
    const t = await startOk(ana, "collabs", "Anon thread", "I am hiding", true);
    await replyOk(ana, t, "still me", true);
    await replyOk(ben, t, "I am Ben");

    const read = await posts(ben.client, t);
    const [first, second, third] = read;
    assert.equal(first.is_anonymous, true);
    assert.match(first.alias ?? "", /^[A-Z][a-z]+ [A-Z][a-z]+ \d\d$/, "Adjective Animal NN");
    assert.equal(second.alias, first.alias, "the same alias for the same person in the same thread");
    assert.equal(third.is_anonymous, false);
    assert.equal(third.alias, null);
    for (const p of [first, second]) {
      assert.equal(p.author_handle, null);
      assert.equal(p.author_name, null);
      assert.equal(p.author_avatar_url, null);
      assert.equal(p.author_type, null);
    }

    // The WHOLE readable result (thread list, header, posts) must not hold anything that points at ana.
    const everything = JSON.stringify([read, await threads(ben.client, "collabs"), await header(ben.client, t)]);
    for (const secret of [ana.id, ana.handle, ana.email, ana.displayName]) {
      assert.ok(!everything.includes(secret), `the response must not contain ${secret}`);
    }

    // Her own view still marks the post as hers.
    const own = await posts(ana.client, t);
    assert.deepEqual(own.map((p) => p.is_mine), [true, true, false]);
  });

  it("the thread list shows the alias (and no profile) for an anonymous opener", async () => {
    const ana = await createPerson("Ana Hidden");
    const t = await startOk(ana, "collabs", "Anon opener", "x", true);
    const row = (await threads(ana.client, "collabs")).find((r) => r.thread_id === t);
    assert.ok(row);
    assert.equal(row.opener_is_anonymous, true);
    assert.match(row.opener_alias ?? "", /^\w+ \w+ \d\d$/);
    assert.equal(row.opener_handle, null);
    assert.equal(row.opener_name, null);
    assert.equal(row.opener_avatar_url, null);
    assert.equal(row.opener_type, null);
  });

  it("two people anonymous in one thread never share an alias", async () => {
    const people = await Promise.all([createPerson(), createPerson(), createPerson(), createPerson()]);
    const t = await startOk(people[0], "collabs", "Many aliases", "x", true);
    for (const p of people.slice(1)) await replyOk(p, t, "me too", true);
    const aliases = (await posts(people[0].client, t)).map((p) => p.alias);
    assert.equal(new Set(aliases).size, aliases.length, `aliases are unique within a thread: ${aliases.join(", ")}`);
  });

  it("stores exactly one alias row per person per thread", async () => {
    const ana = await sharedAna();
    const t = await startOk(ana, "collabs", "t", "x", true);
    await replyOk(ana, t, "y", true);
    await replyOk(ana, t, "z", true);
    const { data } = await adminClient().from("board_aliases").select("alias").eq("thread_id", t).eq("account_id", ana.id);
    assert.equal(data?.length, 1);
  });

  it("a company can't use an alias, anywhere", async () => {
    const acme = await createCompany();
    const ana = await sharedAna();
    const t = await startOk(ana, "collabs");
    const { id: story } = await newStory();
    assertDbError(await newThread(acme, "collabs", "t", "b", true), "42501", "company thread with alias");
    assertDbError(await reply(acme, t, "b", true), "42501", "company reply with alias");
    assertDbError(await storyPost(acme, story, "b", true), "42501", "company story comment with alias");
  });
});

// ---------- 5. Archive ----------
describe("archiving your own post", () => {
  it("hides it from every reader but keeps the row, with the archive reason", async () => {
    const ana = await sharedAna();
    const ben = await sharedBen();
    const t = await startOk(ana, "collabs", "Archive me", "opening");
    const keep = await replyOk(ben, t, "keep me");
    const gone = await replyOk(ana, t, "archive me");

    assertOk(await ana.client.rpc("archive_my_board_post", { p_post_id: gone }), "ana archives her reply");
    assert.deepEqual((await posts(ben.client, t)).map((p) => p.post_id).slice(1), [keep], "ben no longer sees it");
    assert.deepEqual((await posts(ana.client, t)).map((p) => p.post_id).slice(1), [keep], "neither does ana");

    const { data } = await adminClient().from("board_posts").select("body, hidden_at, hidden_reason").eq("id", gone).single();
    assert.equal(data?.body, "archive me", "the text is still in the database");
    assert.ok(data?.hidden_at, "hidden_at is set");
    assert.equal(data?.hidden_reason, "archived_by_author");

    const row = (await threads(ben.client, "collabs")).find((r) => r.thread_id === t);
    assert.equal(Number(row?.reply_count), 1, "the reply count drops");
  });

  it("only the author can archive a post, and only once", async () => {
    const ana = await sharedAna();
    const ben = await sharedBen();
    const t = await startOk(ana, "collabs");
    const mine = await replyOk(ana, t, "mine");
    assertDbError(await ben.client.rpc("archive_my_board_post", { p_post_id: mine }), "P0002", "ben archives ana's post");
    assert.equal((await posts(ben.client, t)).length, 2, "nothing changed");
    assertOk(await ana.client.rpc("archive_my_board_post", { p_post_id: mine }), "ana archives");
    assertDbError(await ana.client.rpc("archive_my_board_post", { p_post_id: mine }), "P0002", "archiving twice");
    assertDbError(await ana.client.rpc("archive_my_board_post", { p_post_id: crypto.randomUUID() }), "P0002", "unknown post");
  });

  it("archiving the opening post archives the whole thread (replies stay in the table, hidden with it)", async () => {
    const ana = await sharedAna();
    const ben = await sharedBen();
    const t = await startOk(ana, "collabs", "Whole thread goes", "opening");
    await replyOk(ben, t, "a reply");
    const [opening] = await posts(ana.client, t);
    assertOk(await ana.client.rpc("archive_my_board_post", { p_post_id: opening.post_id }), "archive opening");

    assert.deepEqual(await header(ben.client, t), [], "no header");
    assert.deepEqual(await posts(ben.client, t), [], "no posts");
    assert.ok(!(await threads(ben.client, "collabs")).some((r) => r.thread_id === t), "not in the list");
    assertDbError(await reply(ben, t, "too late"), "P0002", "can't reply to an archived thread");

    const admin = adminClient();
    const { data: thread } = await admin.from("board_threads").select("hidden_at, hidden_reason").eq("id", t).single();
    assert.ok(thread?.hidden_at);
    assert.equal(thread?.hidden_reason, "archived_by_author");
    const { data: all } = await admin.from("board_posts").select("body, hidden_at").eq("thread_id", t);
    assert.equal(all?.length, 2, "both posts are still stored");
    assert.equal(all?.find((p) => p.body === "a reply")?.hidden_at, null, "the reply itself was not archived by anyone");
  });
});

// ---------- 6. News-story threads ----------
describe("news-story threads", () => {
  it("the first comment creates the thread in current-events; later comments reuse it", async () => {
    const ana = await sharedAna();
    const ben = await sharedBen();
    const { id: story, ticker, url } = await newStory();

    assert.deepEqual(
      assertOk<unknown[]>(await ana.client.rpc("get_board_story_threads", { p_story_ids: [story] }), "lookup before"),
      [],
      "no thread before the first comment",
    );

    const t1 = await storyPostOk(ana, story, "first!");
    const t2 = await storyPostOk(ben, story, "second");
    assert.equal(t1, t2, "same thread");

    const { data: rows } = await adminClient().from("board_threads").select("title, story_id, category_id").eq("story_id", story);
    assert.equal(rows?.length, 1, "exactly one thread for the story");
    assert.equal(rows?.[0].title, null, "a story thread has no title of its own");

    const h = (await header(ben.client, t1))[0];
    assert.equal(h.category_slug, "current-events");
    assert.equal(h.story_id, story);
    assert.equal(h.story_url, url);
    assert.equal(h.story_ticker, ticker);
    assert.equal(h.story_archived, false);
    assert.equal(h.title, `Headline ${ticker}`, "the title comes from the story");

    const lookup = assertOk<{ story_id: string; thread_id: string; reply_count: number }[]>(
      await ben.client.rpc("get_board_story_threads", { p_story_ids: [story] }),
      "lookup after",
    );
    assert.equal(lookup.length, 1);
    assert.equal(lookup[0].thread_id, t1);
    assert.equal(Number(lookup[0].reply_count), 2);

    const row = (await threads(ben.client, "current-events")).find((r) => r.thread_id === t1);
    assert.ok(row, "listed in current-events");
    assert.equal(row.title, `Headline ${ticker}`);
    assert.equal(row.story_id, story);
    assert.equal(row.story_source, "CNBC");
    assert.equal(row.opener_name, null, "a story thread has no opener");
    assert.equal(row.opener_handle, null);
    assert.equal(Number(row.reply_count), 2, "every post on a story thread is a reply");

    const read = await posts(ben.client, t1);
    assert.deepEqual(read.map((p) => p.body), ["first!", "second"]);
    assert.ok(read.every((p) => !p.is_opening), "no opening post");
  });

  it("two people commenting first at the same moment end up in one thread", async () => {
    const ana = await sharedAna();
    const ben = await sharedBen();
    const { id: story } = await newStory();
    const [a, b] = await Promise.all([storyPost(ana, story, "me first"), storyPost(ben, story, "no, me")]);
    const ida = assertOk<string>(a, "ana");
    const idb = assertOk<string>(b, "ben");
    threadIds.push(ida);
    assert.equal(ida, idb);
    const { data } = await adminClient().from("board_threads").select("id").eq("story_id", story);
    assert.equal(data?.length, 1);
    assert.equal((await posts(ana.client, ida)).length, 2, "both comments landed");
  });

  it("an anonymous story comment gets an alias and shows no author", async () => {
    const ana = await createPerson("Ana Story");
    const ben = await sharedBen();
    const { id: story } = await newStory();
    const t = await storyPostOk(ana, story, "psst", true);
    const read = await posts(ben.client, t);
    assert.equal(read[0].is_anonymous, true);
    assert.ok(read[0].alias);
    const everything = JSON.stringify([read, await threads(ben.client, "current-events"), await header(ben.client, t)]);
    for (const secret of [ana.id, ana.handle, ana.email, ana.displayName]) {
      assert.ok(!everything.includes(secret), `the response must not contain ${secret}`);
    }
  });

  it("an unknown story is refused (P0002)", async () => {
    const ana = await sharedAna();
    assertDbError(await storyPost(ana, crypto.randomUUID(), "x"), "P0002", "unknown story");
  });

  it("an archived story with no thread can't get a new thread, but an existing thread stays open", async () => {
    const ana = await sharedAna();
    const ben = await sharedBen();
    const withThread = await newStory();
    const without = await newStory();
    const t = await storyPostOk(ana, withThread.id, "before it drops off");

    // Both stories drop off CNBC's list (a refresh with an empty headline list archives them).
    for (const s of [withThread, without]) {
      assertOk(await adminClient().rpc("sync_news_stories", { p_ticker: s.ticker, p_items: [] }), "archive stories");
    }
    assertDbError(await storyPost(ben, without.id, "too late"), "P0002", "new thread for an archived story");
    assert.deepEqual(assertOk<unknown[]>(await ben.client.rpc("get_board_story_threads", { p_story_ids: [without.id] }), "lookup"), []);

    // The existing thread is still readable and repliable, and says the story is archived.
    const h = (await header(ben.client, t))[0];
    assert.equal(h.story_archived, true);
    await storyPostOk(ben, withThread.id, "still talking");
    assert.equal((await posts(ben.client, t)).length, 2);

    // The story page can still show an archived story (and say it is archived).
    const story = assertOk<{ story_id: string; archived: boolean; title: string }[]>(
      await ben.client.rpc("get_board_story", { p_story_id: without.id }),
      "read archived story",
    );
    assert.equal(story[0].archived, true);
  });

  it("get_board_story returns the story fields for a listed story and nothing for an unknown id", async () => {
    const ana = await sharedAna();
    const { id, ticker, url } = await newStory();
    const rows = assertOk<{ story_id: string; title: string; url: string; ticker: string; archived: boolean; source: string }[]>(
      await ana.client.rpc("get_board_story", { p_story_id: id }),
      "read story",
    );
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].story_id, rows[0].title, rows[0].url, rows[0].ticker, rows[0].archived, rows[0].source], [id, `Headline ${ticker}`, url, ticker, false, "CNBC"]);
    assert.deepEqual(assertOk<unknown[]>(await ana.client.rpc("get_board_story", { p_story_id: crypto.randomUUID() }), "unknown"), []);
  });

  it("get_board_story_threads looks at no more than 50 ids and ignores unknown ones", async () => {
    const ana = await sharedAna();
    const { id } = await newStory();
    const t = await storyPostOk(ana, id, "x");
    const padding = Array.from({ length: 49 }, () => crypto.randomUUID());
    const within = assertOk<{ thread_id: string }[]>(await ana.client.rpc("get_board_story_threads", { p_story_ids: [...padding, id] }), "50th id");
    assert.equal(within[0]?.thread_id, t, "the 50th id is looked at");
    const beyond = assertOk<unknown[]>(await ana.client.rpc("get_board_story_threads", { p_story_ids: [...padding, crypto.randomUUID(), id] }), "51st id");
    assert.deepEqual(beyond, [], "the 51st id is not");
  });
});

// ---------- 7. Bans and limits ----------
describe("bans (the list from migration 0022)", () => {
  it("a banned account can't start, reply or comment, but can still read; an expired ban does nothing", async () => {
    const ana = await createPerson();
    const ben = await createPerson();
    const t = await startOk(ben, "collabs");
    const { id: story } = await newStory();
    const admin = adminClient();

    assertOk(await admin.from("news_comment_bans").insert({ account_id: ana.id, reason: "test" }), "ban ana");
    assertDbError(await newThread(ana, "collabs", "t", "b"), "NL001", "banned thread");
    assertDbError(await reply(ana, t, "b"), "NL001", "banned reply");
    assertDbError(await storyPost(ana, story, "b"), "NL001", "banned story comment");
    assert.equal((await posts(ana.client, t)).length, 1, "reading still works");

    // An expired ban no longer applies.
    assertOk(await admin.from("news_comment_bans").update({ expires_at: new Date(Date.now() - 60_000).toISOString() }).eq("account_id", ana.id), "expire the ban");
    await replyOk(ana, t, "back again");
  });
});

describe("limits the database enforces itself", () => {
  it("titles: 120 characters are fine, 121 are refused; whitespace-only is refused", async () => {
    const ana = await sharedAna();
    await startOk(ana, "collabs", "t".repeat(120), "b");
    assertDbError(await newThread(ana, "collabs", "t".repeat(121), "b"), "23514", "121-character title");
    assertDbError(await newThread(ana, "collabs", "   \n ", "b"), "23514", "blank title");
    assertDbError(await newThread(ana, "collabs", "", "b"), "23514", "empty title");
  });

  it("posts: 3000 characters are fine, 3001 are refused; whitespace-only is refused (newlines too)", async () => {
    const ana = await sharedAna();
    const t = await startOk(ana, "collabs", "t", "b".repeat(3000));
    await replyOk(ana, t, "r".repeat(3000));
    assertDbError(await reply(ana, t, "r".repeat(3001)), "23514", "3001-character reply");
    assertDbError(await reply(ana, t, " \n\t  \n"), "23514", "whitespace-only reply");
    assertDbError(await reply(ana, t, ""), "23514", "empty reply");
    assertDbError(await newThread(ana, "collabs", "t", "b".repeat(3001)), "23514", "3001-character opening post");
    assertDbError(await newThread(ana, "collabs", "t", "\n\n"), "23514", "blank opening post");
  });

  it("a refused thread leaves nothing behind (the thread and its first post are one transaction)", async () => {
    const ana = await sharedAna();
    const title = `Orphan check ${randomBytes(4).toString("hex")}`;
    assertDbError(await newThread(ana, "collabs", title, "b".repeat(3001)), "23514", "refused thread");
    const { data } = await adminClient().from("board_threads").select("id").eq("title", title);
    assert.equal(data?.length, 0, "no thread row without its opening post");
  });

  it("table CHECKs back the rules up: an alias goes with anonymity, hidden columns go together", async () => {
    const ana = await sharedAna();
    const t = await startOk(ana, "collabs");
    const admin = adminClient();
    assertDbError(
      await admin.from("board_posts").insert({ thread_id: t, author_id: ana.id, body: "x", is_anonymous: true }),
      "23514",
      "anonymous without an alias",
    );
    assertDbError(
      await admin.from("board_posts").insert({ thread_id: t, author_id: ana.id, body: "x", alias: "Quiet Falcon 41" }),
      "23514",
      "alias without anonymity",
    );
    assertDbError(await admin.from("board_threads").update({ hidden_at: new Date().toISOString() }).eq("id", t), "23514", "hidden_at without a reason");
    assertDbError(
      await admin.from("board_threads").insert({ category_id: 1, title: "x", story_id: crypto.randomUUID() }),
      "23514",
      "a story thread with a title",
    );
    assertDbError(await admin.from("board_threads").insert({ category_id: 1 }), "23514", "a thread with neither a title nor a story");
  });

  it("only one opening post per thread", async () => {
    const ana = await sharedAna();
    const t = await startOk(ana, "collabs");
    assertDbError(
      await adminClient().from("board_posts").insert({ thread_id: t, author_id: ana.id, body: "second opening", is_opening: true }),
      "23505",
      "second opening post",
    );
  });
});

// ---------- Paging ----------
describe("paging", () => {
  it("get_board_posts pages through a thread, with the total on every row", async () => {
    const ana = await sharedAna();
    const t = await startOk(ana, "collabs", "Long thread", "post 0");
    for (let i = 1; i <= 5; i++) await replyOk(ana, t, `post ${i}`);
    const page2 = await posts(ana.client, t, 2, 2);
    assert.deepEqual(page2.map((p) => p.body), ["post 2", "post 3"]);
    assert.ok(page2.every((p) => Number(p.total_count) === 6));
    const last = await posts(ana.client, t, 2, 4);
    assert.deepEqual(last.map((p) => p.body), ["post 4", "post 5"]);
    assert.deepEqual(await posts(ana.client, t, 2, 6), [], "past the end");
  });

  it("page sizes are clamped (0 gives one row, a huge number gives at most 100)", async () => {
    const ana = await sharedAna();
    const t = await startOk(ana, "collabs", "Clamp", "post 0");
    await replyOk(ana, t, "post 1");
    assert.equal((await posts(ana.client, t, 0, 0)).length, 1, "limit 0 -> 1");
    assert.equal((await posts(ana.client, t, -5, 0)).length, 1, "negative limit -> 1");
    assert.equal((await posts(ana.client, t, 100000, 0)).length, 2, "huge limit is accepted but capped");
    assert.equal((await posts(ana.client, t, 5, -3)).length, 2, "negative offset -> 0");
    assert.ok((await threads(ana.client, "collabs", 100000, 0)).length <= 50, "threads capped at 50");
    assert.equal((await threads(ana.client, "collabs", 0, 0)).length, 1, "thread limit 0 -> 1");
  });

  it("get_board_threads returns the category total on every row", async () => {
    const ana = await sharedAna();
    for (let i = 0; i < 3; i++) await startOk(ana, "volunteering", `Paging ${i}`);
    const page = await threads(ana.client, "volunteering", 2, 0);
    assert.equal(page.length, 2);
    assert.ok(page.every((r) => Number(r.total_count) >= 3));
    assert.equal(new Set(page.map((r) => r.total_count)).size, 1, "the same total on every row");
  });
});

// ---------- 8. Accounts that go away ----------
describe("deleting an account", () => {
  it("removes the author's posts and aliases without a foreign-key error; a thread left without its opening post disappears", async () => {
    const ana = await createPerson();
    const ben = await createPerson();
    const t = await startOk(ana, "collabs", "Ana's thread", "opening", true);
    await replyOk(ben, t, "ben's reply");
    const { id: story } = await newStory();
    const st = await storyPostOk(ana, story, "ana on a story", true);
    await replyOk(ben, st, "ben on a story");

    const { error } = await adminClient().auth.admin.deleteUser(ana.id);
    assert.equal(error, null, `deleting ana: ${error?.message}`);

    assert.deepEqual(await header(ben.client, t), [], "ana's own thread is no longer shown");
    assert.ok(!(await threads(ben.client, "collabs")).some((r) => r.thread_id === t));
    // A story thread has no opener, so it stays, with ben's comment.
    assert.deepEqual((await posts(ben.client, st)).map((p) => p.body), ["ben on a story"]);
    const { data } = await adminClient().from("board_aliases").select("thread_id").eq("account_id", ana.id);
    assert.equal(data?.length, 0, "her aliases are gone with her");
  });
});
