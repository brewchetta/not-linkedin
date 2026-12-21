// Integration tests for migration 0043: Happy Hour threads that go INACTIVE ("Archived") after 90
// days without a post, the thread SEARCH, and REVIVAL by a new post.
// Run with `npm run test:integration -- inactive` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. "Archived for inactivity" is computed from `last_post_at` (90 days, strictly older) and is NOT
//      the same as an author archiving a post (`hidden_at`): inactive threads leave the live list and
//      the live count, stay READABLE and repliable, and show up in the archived list; author-archived
//      or moderator-removed threads stay hidden everywhere, inactive or not.
//   2. A reply revives an archived thread inside the existing write functions (create_board_post,
//      create_board_story_post), so it can't be bypassed through the API; a post the language screen
//      blocks revives nothing.
//   3. A calendar event's thread never goes inactive while the event is upcoming or running; the
//      clock starts at the later of the last post and the event's end. The calendar and signups
//      keep working on archived event threads.
//   4. Search finds threads by title, story title and visible post text, archived ones included, with
//      prefix matching, wildcard/operator safety, paging, a category filter; never matches names or
//      aliases, never returns an author id, never finds hidden threads or hidden posts.
//   5. Closed doors: strangers can't call the new functions, users can't call the helpers.
//
// Time-dependent rules are tested by BACKDATING `last_post_at` with the service role, never by sleeping.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertNoPrivilege, assertOk } from "./helpers/expect.ts";

const RUN = randomBytes(4).toString("hex");
const DAY = 24 * 60 * 60 * 1000;
const MIN = 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();
// Letters+digits only, unique to this run, so no other data in the database can match our searches.
const word = (name: string) => `zq${RUN}${name}`;

const threadIds: string[] = [];
const tickers: string[] = [];
after(async () => {
  // Users first (their posts and aliases cascade away; so do events they organize), then the threads.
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

// ---------- Small helpers ----------
type ThreadRow = {
  thread_id: string; title: string; story_id: string | null; last_post_at: string; reply_count: number;
  total_count: number; opener_is_anonymous: boolean | null; opener_alias: string | null; opener_handle: string | null;
  opener_name: string | null; opener_type: string | null; is_archived: boolean;
};
type SearchRow = ThreadRow & { category_slug: string; category_name: string; title_match: boolean; snippet: string | null };
type HeaderRow = { thread_id: string; category_slug: string; is_archived: boolean; last_post_at: string };
type CategoryRow = { slug: string; thread_count: number; archived_count: number; last_post_at: string | null };

async function start(who: TestUser, category: string, title: string, body = "The first post.", anonymous = false): Promise<string> {
  const id = assertOk<string>(
    await who.client.rpc("create_board_thread", { p_category_slug: category, p_title: title, p_body: body, p_anonymous: anonymous }),
    `${who.handle} starts a thread`,
  );
  threadIds.push(id);
  return id;
}
const reply = (who: TestUser, thread: string, body: string, anonymous = false) =>
  who.client.rpc("create_board_post", { p_thread_id: thread, p_body: body, p_anonymous: anonymous });
const replyOk = async (who: TestUser, thread: string, body: string, anonymous = false) =>
  assertOk<string>(await reply(who, thread, body, anonymous), `${who.handle} replies`);

// Moves a thread's last activity into the past (or the future) with the service role.
async function setLastPost(thread: string, iso: string) {
  assertOk(await adminClient().from("board_threads").update({ last_post_at: iso }).eq("id", thread), "backdate the thread");
}

const live = async (c: SupabaseClient, category: string, limit = 50, offset = 0) =>
  assertOk<ThreadRow[]>(await c.rpc("get_board_threads", { p_category_slug: category, p_limit: limit, p_offset: offset }), "live list");
const archivedList = async (c: SupabaseClient, category: string, limit = 50, offset = 0) =>
  assertOk<ThreadRow[]>(
    await c.rpc("get_board_threads", { p_category_slug: category, p_limit: limit, p_offset: offset, p_archived: true }),
    "archived list",
  );
const header = async (c: SupabaseClient, thread: string) =>
  assertOk<HeaderRow[]>(await c.rpc("get_board_thread", { p_thread_id: thread }), "thread header");
const categoryRow = async (c: SupabaseClient, slug: string) => {
  const rows = assertOk<CategoryRow[]>(await c.rpc("get_board_categories"), "categories");
  const row = rows.find((r) => r.slug === slug);
  assert.ok(row, `category ${slug}`);
  return row;
};
const search = async (c: SupabaseClient, q: string, category: string | null = null, limit = 50, offset = 0) =>
  assertOk<SearchRow[]>(
    await c.rpc("search_board_threads", { p_query: q, p_category_slug: category, p_limit: limit, p_offset: offset }),
    `search "${q}"`,
  );
const ids = (rows: { thread_id: string }[]) => rows.map((r) => r.thread_id);

// A throw-away news story made the way the app makes them (see 18-board.test.ts).
async function newStory(tag = "stitle"): Promise<{ ticker: string; id: string; title: string }> {
  const ticker = `IA${randomBytes(4).toString("hex").toUpperCase()}`;
  tickers.push(ticker);
  assertOk(await adminClient().from("company_stock_snapshots").insert({ ticker }), "create the snapshot row");
  const url = `https://news.example/${ticker}/1`;
  const title = `Headline ${word(tag)}`;
  const items = [{ title, url, source: "CNBC", premium: false, publishedAt: null }];
  assertOk(await adminClient().rpc("sync_news_stories", { p_ticker: ticker, p_items: items }), "sync stories");
  const { data } = await adminClient().from("news_stories").select("id").eq("ticker", ticker).eq("url", url).single();
  assert.ok(data, "story exists");
  return { ticker, id: data.id as string, title };
}

// A calendar event made with the service-role helper (no date rules), returning event and thread ids.
async function makeEvent(organizer: TestUser, type: string, title: string, startsAt: string, endsAt: string | null) {
  const eventId = assertOk<string>(
    await adminClient().rpc("add_event", {
      p_organizer: organizer.id, p_event_type: type, p_title: title, p_description: `About ${title}`,
      p_starts_at: startsAt, p_ends_at: endsAt, p_location: null, p_is_online: true, p_industry: null,
      p_skill_names: [], p_capacity: null,
    }),
    "make an event",
  );
  const { data } = await adminClient().from("events").select("thread_id").eq("id", eventId).single();
  assert.ok(data, "event row");
  threadIds.push(data.thread_id as string);
  return { eventId, threadId: data.thread_id as string };
}

// ---------- 5. Closed doors ----------
describe("who can call the new functions", () => {
  it("a stranger can call none of them; users can't call the helpers", async () => {
    const anon = anonClient();
    assertNoPrivilege(await anon.rpc("search_board_threads", { p_query: "hello", p_category_slug: null, p_limit: 5, p_offset: 0 }), "anon searches");
    assertNoPrivilege(await anon.rpc("get_board_threads", { p_category_slug: "collabs", p_limit: 5, p_offset: 0, p_archived: true }), "anon lists archived");
    assertNoPrivilege(await anon.rpc("get_board_categories"), "anon lists categories");
    assertNoPrivilege(await anon.rpc("get_board_thread", { p_thread_id: crypto.randomUUID() }), "anon reads a header");
    const ana = await createPerson();
    assertNoPrivilege(await ana.client.rpc("board_inactive_after"), "user reads the inactivity interval");
    assertNoPrivilege(await ana.client.rpc("board_search_query", { p_query: "hello" }), "user builds a tsquery");
  });

  it("the old 3-argument call still works (the new argument has a default)", async () => {
    const ana = await createPerson();
    const t = await start(ana, "collabs", `Compat ${word("compat")}`);
    assert.ok(ids(await live(ana.client, "collabs")).includes(t));
  });
});

// ---------- 1. Inactive = computed from last_post_at ----------
describe("inactive (Archived) threads", () => {
  it("89 days 23 hours is still live; 90 days and a minute is archived; the lists, header and counts agree", async () => {
    const ana = await createPerson();
    const fresh = await start(ana, "collabs", `Fresh ${word("a1")}`);
    const almost = await start(ana, "collabs", `Almost ${word("a2")}`);
    const old = await start(ana, "collabs", `Old ${word("a3")}`);
    const beforeCat = await categoryRow(ana.client, "collabs");
    await setLastPost(almost, ago(89 * DAY + 23 * 60 * MIN));
    await setLastPost(old, ago(90 * DAY + MIN));

    const liveIds = ids(await live(ana.client, "collabs"));
    assert.ok(liveIds.includes(fresh) && liveIds.includes(almost), "fresh and 89-day threads are live");
    assert.ok(!liveIds.includes(old), "the 90-day-and-a-minute thread is not in the live list");
    const archivedRows = await archivedList(ana.client, "collabs");
    assert.ok(ids(archivedRows).includes(old), "it is in the archived list");
    assert.ok(!ids(archivedRows).includes(fresh) && !ids(archivedRows).includes(almost), "the live ones are not");
    assert.ok(archivedRows.every((r) => r.is_archived === true), "archived rows say so");
    assert.ok((await live(ana.client, "collabs")).every((r) => r.is_archived === false), "live rows say so");

    assert.equal((await header(ana.client, fresh))[0].is_archived, false);
    assert.equal((await header(ana.client, almost))[0].is_archived, false);
    assert.equal((await header(ana.client, old))[0].is_archived, true, "an archived thread is still readable, and says it is archived");

    // Counts: three threads were added, one of them (old) is inactive. (Other tests may run in
    // other files against the same database, so compare with what we saw before the backdating.)
    const afterCat = await categoryRow(ana.client, "collabs");
    assert.equal(Number(afterCat.thread_count), Number(beforeCat.thread_count) - 1, "the live count dropped by the one that went inactive");
    assert.equal(Number(afterCat.archived_count), Number(beforeCat.archived_count) + 1, "the archived count went up");
  });

  it("an archived thread is still fully readable and its posts are all there", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const t = await start(ana, "office-hours", `Readable ${word("r1")}`, `Opening ${word("r1")}`);
    await replyOk(bob, t, "A reply that must survive archiving");
    await setLastPost(t, ago(200 * DAY));
    const { data } = await bob.client.rpc("get_board_posts", { p_thread_id: t, p_limit: 100, p_offset: 0 });
    assert.equal((data as unknown[]).length, 2);
  });

  it("an AUTHOR-archived thread stays hidden everywhere, inactive or not (the two archives are different things)", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const t = await start(ana, "collabs", `Hidden ${word("h1")}`, `Hidden body ${word("h1")}`);
    const { data: posts } = await ana.client.rpc("get_board_posts", { p_thread_id: t, p_limit: 5, p_offset: 0 });
    assertOk(await ana.client.rpc("archive_my_board_post", { p_post_id: (posts as { post_id: string }[])[0].post_id }), "archive the opening post");
    await setLastPost(t, ago(300 * DAY));
    assert.ok(!ids(await live(bob.client, "collabs")).includes(t));
    assert.ok(!ids(await archivedList(bob.client, "collabs")).includes(t), "not in the archived list either");
    assert.deepEqual(await header(bob.client, t), [], "no header: it is hidden, not archived");
    assert.deepEqual(await search(bob.client, word("h1")), [], "and not searchable");
  });

  it("a moderator-removed thread stays hidden everywhere too", async () => {
    const ana = await createPerson();
    const t = await start(ana, "collabs", `Removed ${word("m1")}`);
    assertOk(await adminClient().from("board_threads").update({ hidden_at: new Date().toISOString(), hidden_reason: "removed_by_moderator" }).eq("id", t), "remove");
    await setLastPost(t, ago(500 * DAY));
    assert.ok(!ids(await archivedList(ana.client, "collabs")).includes(t));
    assert.deepEqual(await search(ana.client, word("m1")), []);
  });

  it("the archived list is paged and its total counts only archived threads", async () => {
    const ana = await createPerson();
    const a = await start(ana, "volunteering", `P1 ${word("p1")}`);
    const b = await start(ana, "volunteering", `P2 ${word("p2")}`);
    const c = await start(ana, "volunteering", `P3 ${word("p3")}`);
    await setLastPost(a, ago(100 * DAY));
    await setLastPost(b, ago(101 * DAY));
    await setLastPost(c, ago(102 * DAY));
    const page1 = await archivedList(ana.client, "volunteering", 2, 0);
    const page2 = await archivedList(ana.client, "volunteering", 2, 2);
    assert.equal(page1.length, 2);
    assert.ok(Number(page1[0].total_count) >= 3, "total counts every archived thread");
    // Most recently active first, so the 100-day one leads our three.
    const mine = [...page1, ...page2].filter((r) => [a, b, c].includes(r.thread_id));
    assert.deepEqual(ids(mine), [a, b, c]);
  });
});

// ---------- 2. Revival ----------
describe("posting in an archived thread revives it", () => {
  it("a reply brings it back to the live list, with a fresh last_post_at", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const t = await start(ana, "collabs", `Revive ${word("v1")}`);
    await setLastPost(t, ago(120 * DAY));
    assert.ok(ids(await archivedList(bob.client, "collabs")).includes(t));

    await replyOk(bob, t, "Anyone still here?");
    assert.ok(ids(await live(bob.client, "collabs")).includes(t), "back in the live list");
    assert.ok(!ids(await archivedList(bob.client, "collabs")).includes(t));
    const h = (await header(bob.client, t))[0];
    assert.equal(h.is_archived, false);
    assert.ok(Date.now() - Date.parse(h.last_post_at) < 5 * MIN, "last_post_at is now");
  });

  it("works for an alias reply and a company reply too, and the thread sits at the top of the live list", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const acme = await createCompany();
    const t1 = await start(ana, "collabs", `Alias revive ${word("v2")}`);
    const t2 = await start(ana, "collabs", `Company revive ${word("v3")}`);
    await setLastPost(t1, ago(95 * DAY));
    await setLastPost(t2, ago(95 * DAY));
    await replyOk(bob, t1, "an alias reply", true);
    await replyOk(acme, t2, "a company reply");
    const liveIds = ids(await live(ana.client, "collabs"));
    assert.ok(liveIds.includes(t1) && liveIds.includes(t2));
    assert.ok(liveIds.indexOf(t2) < liveIds.indexOf(t1), "the newer revival is listed first");
  });

  it("a reply the language screen blocks does NOT revive it (the screen runs first)", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const t = await start(ana, "collabs", `Screened ${word("v4")}`);
    await setLastPost(t, ago(100 * DAY));
    const result = await reply(bob, t, "kill yourself");
    assert.equal(result.error, null);
    assert.equal(result.data, null, "blocked: no post id");
    assert.ok(ids(await archivedList(bob.client, "collabs")).includes(t), "still archived");
    assert.equal((await header(bob.client, t))[0].is_archived, true);
  });

  it("a news-story thread revives through create_board_story_post", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const story = await newStory("rvstory");
    const thread = assertOk<string>(
      await ana.client.rpc("create_board_story_post", { p_story_id: story.id, p_body: "First comment", p_anonymous: false }),
      "first story comment",
    );
    threadIds.push(thread);
    await setLastPost(thread, ago(91 * DAY));
    assert.ok(ids(await archivedList(ana.client, "current-events")).includes(thread), "archived story thread");
    assert.equal((await header(bob.client, thread))[0].is_archived, true);

    const again = assertOk<string>(
      await bob.client.rpc("create_board_story_post", { p_story_id: story.id, p_body: "Second comment", p_anonymous: false }),
      "second story comment",
    );
    assert.equal(again, thread, "the same thread");
    assert.ok(ids(await live(ana.client, "current-events")).includes(thread), "live again");
    // The company page's "Discuss (N)" lookup keeps working on archived and revived threads alike.
    const { data } = await bob.client.rpc("get_board_story_threads", { p_story_ids: [story.id] });
    assert.equal((data as { thread_id: string }[])[0].thread_id, thread);
  });

  it("a story thread that is archived still shows up in the Discuss lookup before anyone revives it", async () => {
    const ana = await createPerson();
    const story = await newStory("lkstory");
    const thread = assertOk<string>(
      await ana.client.rpc("create_board_story_post", { p_story_id: story.id, p_body: "Early comment", p_anonymous: false }),
      "story comment",
    );
    threadIds.push(thread);
    await setLastPost(thread, ago(400 * DAY));
    const { data } = await ana.client.rpc("get_board_story_threads", { p_story_ids: [story.id] });
    assert.equal((data as unknown[]).length, 1);
  });
});

// ---------- 3. Events ----------
describe("calendar events and the inactive archive", () => {
  it("an upcoming event's thread is never inactive, however old its last post", async () => {
    const org = await createPerson();
    const { threadId } = await makeEvent(org, "workshop", `Future ${word("e1")}`, ahead(30 * DAY), ahead(30 * DAY + 60 * MIN));
    await setLastPost(threadId, ago(400 * DAY));
    assert.equal((await header(org.client, threadId))[0].is_archived, false);
    assert.ok(ids(await live(org.client, "workshops")).includes(threadId));
    assert.ok(!ids(await archivedList(org.client, "workshops")).includes(threadId));
  });

  it("an event with no end time counts from its start; one running right now is active", async () => {
    const org = await createPerson();
    const soon = await makeEvent(org, "workshop", `Soon ${word("e2")}`, ahead(2 * DAY), null);
    await setLastPost(soon.threadId, ago(300 * DAY));
    assert.equal((await header(org.client, soon.threadId))[0].is_archived, false);
    const running = await makeEvent(org, "workshop", `Running ${word("e3")}`, ago(60 * MIN), ahead(60 * MIN));
    await setLastPost(running.threadId, ago(300 * DAY));
    assert.equal((await header(org.client, running.threadId))[0].is_archived, false, "ends in the future: active");
  });

  it("a finished event archives 90 days after it ENDED (89d23h: live, 90d+1min: archived), even if its last post is older", async () => {
    const org = await createPerson();
    const almost = await makeEvent(org, "workshop", `Almost ${word("e4")}`, ago(89 * DAY + 24 * 60 * MIN), ago(89 * DAY + 23 * 60 * MIN));
    const over = await makeEvent(org, "workshop", `Over ${word("e5")}`, ago(91 * DAY), ago(90 * DAY + MIN));
    await setLastPost(almost.threadId, ago(300 * DAY));
    await setLastPost(over.threadId, ago(300 * DAY));
    assert.equal((await header(org.client, almost.threadId))[0].is_archived, false, "ended 89d23h ago");
    assert.equal((await header(org.client, over.threadId))[0].is_archived, true, "ended 90d+1min ago");
  });

  it("an archived event thread still shows in the calendar, and a reply revives it", async () => {
    const org = await createPerson();
    const bob = await createPerson();
    const past = await makeEvent(org, "workshop", `Past ${word("e6")}`, ago(200 * DAY), ago(200 * DAY - 60 * MIN));
    await setLastPost(past.threadId, ago(190 * DAY));
    assert.equal((await header(bob.client, past.threadId))[0].is_archived, true);
    // The calendar reads event dates, not thread activity.
    const { data: events } = await bob.client.rpc("get_calendar_events", {
      p_from: null, p_to: null, p_types: null, p_industry: null, p_skill: null, p_thread_id: past.threadId,
    });
    assert.equal((events as unknown[]).length, 1, "the calendar still lists it");
    await replyOk(bob, past.threadId, "Thanks for running this");
    assert.equal((await header(bob.client, past.threadId))[0].is_archived, false);
  });

  it("signups and reminders work on an upcoming event whose thread has been quiet for a year", async () => {
    const org = await createCompany();
    const ana = await createPerson();
    const { eventId, threadId } = await makeEvent(org, "workshop", `Signup ${word("e7")}`, ahead(10 * DAY), ahead(10 * DAY + 60 * MIN));
    await setLastPost(threadId, ago(365 * DAY));
    assertOk(await ana.client.rpc("signup_for_event", { p_event_id: eventId }), "sign up");
    assertOk(await ana.client.rpc("set_event_reminder", { p_event_id: eventId, p_subscribe: true }), "set a reminder");
  });
});

// ---------- 4. Search ----------
describe("searching threads", () => {
  // ONE ana and ONE bob for the whole block, made on first use. Making a user is the slowest fixture an integration
  // test has (an auth call, a sign-in and the signup trigger), and this block used to make about 19. Sharing them is
  // safe because every search looks for a word unique to its test (`word(...)`), so one test's threads can never
  // turn up in another's results, and the board has no posting rate limit to run into. The "does not search people"
  // test keeps its OWN bob: it needs a person with a searchable display name of its own.
  let anaP: Promise<TestUser> | null = null;
  let bobP: Promise<TestUser> | null = null;
  const shared = { ana: () => (anaP ??= createPerson()), bob: () => (bobP ??= createPerson()) };

  it("finds a thread by a word in its title or in any visible post, archived threads included", async () => {
    const ana = await shared.ana();
    const bob = await shared.bob();
    const byTitle = await start(ana, "collabs", `Title ${word("s1")} here`, "nothing special");
    const byPost = await start(ana, "workshops", "Plain title", `Opening mentions ${word("s2")} somewhere`);
    const byReply = await start(ana, "volunteering", "Another plain title", "opening");
    await replyOk(bob, byReply, `a reply about ${word("s3")} stuff`);
    const old = await start(ana, "collabs", `Ancient ${word("s4")}`);
    await setLastPost(old, ago(365 * DAY));

    assert.deepEqual(ids(await search(bob.client, word("s1"))), [byTitle]);
    assert.deepEqual(ids(await search(bob.client, word("s2"))), [byPost]);
    assert.deepEqual(ids(await search(bob.client, word("s3"))), [byReply]);
    const hit = (await search(bob.client, word("s4")))[0];
    assert.equal(hit.thread_id, old);
    assert.equal(hit.is_archived, true, "an archived result says so");
    assert.equal(hit.title_match, true);
    assert.equal(hit.category_slug, "collabs");
    assert.equal(typeof hit.category_name, "string");
  });

  it("matches the start of a word (prefix) but not the middle, and ignores case", async () => {
    const ana = await shared.ana();
    const t = await start(ana, "collabs", `Friendship ${word("pf")}ing`);
    assert.deepEqual(ids(await search(ana.client, `${word("pf")}`)), [t], "a prefix of the word");
    assert.deepEqual(ids(await search(ana.client, word("pf").toUpperCase())), [t], "upper case");
    assert.deepEqual(ids(await search(ana.client, "ship zq")), [], "the middle of a word is not a match");
    assert.deepEqual(ids(await search(ana.client, "friend")).includes(t), true, "start of 'friendship' matches");
  });

  it("needs every word, within one title or one post", async () => {
    const ana = await shared.ana();
    const both = await start(ana, "collabs", `${word("w1")} ${word("w2")}`);
    const split = await start(ana, "collabs", `${word("w1")} only`, `second word ${word("w2")} is in the post`);
    assert.deepEqual(ids(await search(ana.client, `${word("w1")} ${word("w2")}`)), [both], "both in one title");
    // Pinned on purpose: words in DIFFERENT fields don't combine (documented in the migration).
    assert.ok(!ids(await search(ana.client, `${word("w1")} ${word("w2")}`)).includes(split));
    assert.deepEqual(ids(await search(ana.client, word("w1"))).sort(), [both, split].sort());
  });

  it("is limited by category when asked, and an unknown category finds nothing", async () => {
    const ana = await shared.ana();
    const a = await start(ana, "collabs", `Cat ${word("c1")}`);
    const b = await start(ana, "workshops", `Cat ${word("c1")}`);
    assert.deepEqual(ids(await search(ana.client, word("c1"))).sort(), [a, b].sort());
    assert.deepEqual(ids(await search(ana.client, word("c1"), "collabs")), [a]);
    assert.deepEqual(ids(await search(ana.client, word("c1"), "workshops")), [b]);
    assert.deepEqual(await search(ana.client, word("c1"), "no-such-category"), []);
    assert.deepEqual(ids(await search(ana.client, word("c1"), "")).sort(), [a, b].sort(), "empty slug = everywhere");
  });

  it("finds a news-story thread by the story's title", async () => {
    const ana = await shared.ana();
    const story = await newStory();
    const thread = assertOk<string>(
      await ana.client.rpc("create_board_story_post", { p_story_id: story.id, p_body: "a comment", p_anonymous: false }),
      "story comment",
    );
    threadIds.push(thread);
    const rows = await search(ana.client, word("stitle"));
    assert.deepEqual(ids(rows), [thread]);
    assert.equal(rows[0].story_id, story.id);
    assert.equal(rows[0].title_match, true);
  });

  it("never finds text from an archived (hidden) post, and a thread with only hidden matches is not a result", async () => {
    const ana = await shared.ana();
    const bob = await shared.bob();
    const t = await start(ana, "collabs", "Quiet title", "ordinary opener");
    const secretId = await replyOk(bob, t, `regrettable ${word("x1")} text`);
    assert.deepEqual(ids(await search(ana.client, word("x1"))), [t], "found while visible");
    assertOk(await bob.client.rpc("archive_my_board_post", { p_post_id: secretId }), "bob archives his post");
    assert.deepEqual(await search(ana.client, word("x1")), [], "gone once hidden");
  });

  it("gives a snippet of the first matching post (no markup), and none when only the title matched", async () => {
    const ana = await shared.ana();
    const t = await start(ana, "collabs", `Snippets ${word("n1")}`, `Long opener about something else entirely. Then ${word("n2")} appears here in the middle of the sentence.`);
    const viaPost = (await search(ana.client, word("n2")))[0];
    assert.equal(viaPost.thread_id, t);
    assert.equal(viaPost.title_match, false);
    assert.ok(viaPost.snippet?.toLowerCase().includes(word("n2")), `snippet mentions the word: ${viaPost.snippet}`);
    assert.doesNotMatch(viaPost.snippet ?? "", /[<>]/);
    const viaTitle = (await search(ana.client, word("n1")))[0];
    assert.equal(viaTitle.title_match, true);
    assert.equal(viaTitle.snippet, null);
  });

  it("lists title matches before post-only matches, then the most recently active", async () => {
    const ana = await shared.ana();
    const postOnly = await start(ana, "collabs", "Boring", `mentions ${word("o1")}`);
    const titleOld = await start(ana, "collabs", `Title ${word("o1")} old`);
    const titleNew = await start(ana, "collabs", `Title ${word("o1")} new`);
    await setLastPost(titleOld, ago(10 * DAY));
    await setLastPost(postOnly, ago(1 * DAY));
    assert.deepEqual(ids(await search(ana.client, word("o1"))), [titleNew, titleOld, postOnly]);
  });

  it("pages: total_count on every row, the size clamped to 1-50, a negative offset treated as 0", async () => {
    const ana = await shared.ana();
    const [a, b, c] = [await start(ana, "collabs", `Pg ${word("g1")} a`), await start(ana, "collabs", `Pg ${word("g1")} b`), await start(ana, "collabs", `Pg ${word("g1")} c`)];
    await setLastPost(a, ago(3 * DAY));
    await setLastPost(b, ago(2 * DAY));
    await setLastPost(c, ago(1 * DAY));
    const p1 = await search(ana.client, word("g1"), null, 2, 0);
    const p2 = await search(ana.client, word("g1"), null, 2, 2);
    assert.deepEqual(ids(p1), [c, b]);
    assert.deepEqual(ids(p2), [a]);
    assert.ok([...p1, ...p2].every((r) => Number(r.total_count) === 3));
    assert.equal((await search(ana.client, word("g1"), null, 0, 0)).length, 1, "a size of 0 becomes 1");
    assert.equal((await search(ana.client, word("g1"), null, -5, 0)).length, 1, "a negative size becomes 1");
    assert.equal((await search(ana.client, word("g1"), null, 5000, 0)).length, 3, "a huge size is clamped, not an error");
    assert.deepEqual(ids(await search(ana.client, word("g1"), null, 2, -10)), [c, b], "a negative offset is 0");
  });

  it("typed symbols are plain separators: no wildcard, no operator, no error", async () => {
    const ana = await shared.ana();
    const t = await start(ana, "collabs", `Safe ${word("y1")} ${word("y2")}`);
    for (const q of ["%", "_", "%%", "& | !", "'", '"', "\\", "(", ")", "a:*", "!!", ":*", "<->", "x' or '1'='1", "; drop table board_posts; --"]) {
      const { error } = await ana.client.rpc("search_board_threads", { p_query: q, p_category_slug: null, p_limit: 5, p_offset: 0 });
      assert.equal(error, null, `"${q}" must not raise an error`);
    }
    // Words made only of symbols, or of one letter, give nothing at all.
    for (const q of ["%", "_ _", "& | !", "a", "a b c", "", "   ", "'"]) assert.deepEqual(await search(ana.client, q), [], `"${q}" finds nothing`);
    // `%` and `_` are separators, not wildcards: they neither match everything nor join letters.
    assert.deepEqual(ids(await search(ana.client, `${word("y1")}%`)), [t]);
    assert.deepEqual(ids(await search(ana.client, `${word("y1")}_${word("y2")}`)), [t], "two words, split by _");
    assert.deepEqual(ids(await search(ana.client, `zq%`)).includes(t), true, "zq is a 2-letter prefix, nothing more");
    assert.deepEqual(ids(await search(ana.client, `!${word("y1")} | ${word("y2")} & (x)`)), [t], "operators are ignored, 'x' is one letter and dropped");
    // The prefix rule can't be widened with a wildcard: a prefix that matches nothing stays empty.
    assert.deepEqual(await search(ana.client, `${word("y1")}nomatch%`), []);
  });

  it("uses at most 8 words (the 9th is ignored) and at most 40 characters of each", async () => {
    const ana = await shared.ana();
    const t = await start(ana, "collabs", "aa bb cc dd ee ff gg hh", "opener");
    assert.deepEqual(ids(await search(ana.client, "aa bb cc dd ee ff gg hh zzzz")).includes(t), true, "the 9th word is dropped");
    assert.deepEqual(ids(await search(ana.client, "aa bb cc dd ee ff gg zzzz hh")).includes(t), false, "the 8th word counts");
    const long = await start(ana, "collabs", `${"q".repeat(50)}${RUN}`);
    // A 50-letter word is cut to its first 40 letters, so it still finds the thread (prefix).
    assert.deepEqual(ids(await search(ana.client, `${"q".repeat(50)}${RUN}`)).includes(long), true);
  });

  it("does not search people: a name, handle or alias finds nothing, and results never reveal who is behind an alias", async () => {
    const ana = await shared.ana();
    const bob = await createPerson(`Zq${RUN}person`);
    const named = await start(bob, "collabs", "Posted under my name", `Plain text ${word("u1")}`);
    const aliased = await start(bob, "collabs", "Posted under an alias", `Plain text ${word("u1")}`, true);
    // Searching the person's display name or handle must find neither thread.
    for (const q of [`Zq${RUN}person`, bob.handle, bob.displayName, bob.email]) {
      assert.deepEqual(await search(ana.client, q), [], `"${q}" must not match a person`);
    }
    // The alias is shown, the real name is not; the whole answer never contains the author.
    const rows = await search(ana.client, word("u1"));
    assert.deepEqual(ids(rows).sort(), [named, aliased].sort());
    const aliasRow = rows.find((r) => r.thread_id === aliased);
    const namedRow = rows.find((r) => r.thread_id === named);
    assert.ok(aliasRow && namedRow);
    assert.equal(aliasRow.opener_is_anonymous, true);
    assert.match(aliasRow.opener_alias ?? "", /^[A-Z][a-z]+ [A-Z][a-z]+ \d\d$/);
    assert.equal(aliasRow.opener_handle, null);
    assert.equal(aliasRow.opener_name, null);
    assert.equal(namedRow.opener_handle, bob.handle, "a named opener is shown by name");
    const aliasJson = JSON.stringify(aliasRow);
    for (const secret of [bob.id, bob.handle, bob.email, bob.displayName]) {
      assert.ok(!aliasJson.includes(secret), `the alias result must not contain ${secret}`);
    }
    for (const row of rows) assert.ok(!("author_id" in row) && !("account_id" in row), "no author id column");
  });

  it("a company's thread is found and labelled as a company", async () => {
    const acme = await createCompany();
    const bob = await shared.bob();
    const t = await start(acme, "career-opportunities", `We are hiring ${word("k1")}`);
    const row = (await search(bob.client, word("k1")))[0];
    assert.equal(row.thread_id, t);
    assert.equal(row.opener_type, "company");
  });

  it("reply_count in results counts visible replies only", async () => {
    const ana = await shared.ana();
    const bob = await shared.bob();
    const t = await start(ana, "collabs", `Counts ${word("z1")}`);
    await replyOk(bob, t, "one");
    const two = await replyOk(bob, t, "two");
    await replyOk(ana, t, "three");
    assertOk(await bob.client.rpc("archive_my_board_post", { p_post_id: two }), "archive one reply");
    assert.equal(Number((await search(ana.client, word("z1")))[0].reply_count), 2);
  });
});
