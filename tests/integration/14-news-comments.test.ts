// Integration tests for migration 0022: comments on the news stories of a company's profile.
// Run with `npm run test:integration` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. Users can touch none of the six tables or the moderation view directly: there is NO grant, so the proof is
//      "permission denied" (not an RLS refusal). That is what keeps the author of an anonymous comment hidden.
//   2. A story that drops off the headline list is ARCHIVED, never deleted: it and its comments vanish from the
//      site but stay in the table, and come back if the story is listed again.
//   3. Anonymous comments: an alias is generated, is stable for one person on one story, is unique on a story,
//      and the readable result never contains the author. Companies can NOT use an alias.
//   4. "Delete" hides (the row is kept for admins) and only the author's own comment can be deleted.
//   5. Likes: one per person, idempotent, not on your own comment, counted, `liked_by_me` is the caller's own.
//   6. Reports: one per person per comment, not on your own, only the two reasons; the moderation view shows who
//      REALLY wrote an anonymous comment, to the service role only.
//   7. Bans block commenting, liking and reporting; an expired ban does not.
//   8. The caps (100 comments per story, 50 stories per call) and the limits the database enforces itself.
//   9. Deleting an account that has liked / reported / been liked or reported works (no foreign-key trap).
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertNoRows, assertOk } from "./helpers/expect.ts";

// Clean up users FIRST (their comments, aliases, likes and reports cascade away), THEN the stories and tickers they
// pointed at (stories are protected from deletion while a comment points at them).
const tickers: string[] = [];
after(async () => {
  await cleanupUsers();
  const admin = adminClient();
  for (const ticker of tickers) {
    await admin.from("news_stories").delete().eq("ticker", ticker);
    await admin.from("company_stock_snapshots").delete().eq("ticker", ticker);
  }
});

// A throw-away ticker with the stock snapshot row the stories point at.
async function newTicker(): Promise<string> {
  const ticker = `IT${randomBytes(4).toString("hex").toUpperCase()}`;
  tickers.push(ticker);
  assertOk(await adminClient().from("company_stock_snapshots").insert({ ticker }), "create the snapshot row");
  return ticker;
}

// Stories are made the way the app makes them: through sync_news_stories (service role).
async function syncStories(ticker: string, urls: string[]) {
  const items = urls.map((url, i) => ({ title: `Story ${i} ${url}`, url, source: "CNBC", premium: false, publishedAt: null }));
  assertOk(await adminClient().rpc("sync_news_stories", { p_ticker: ticker, p_items: items }), "sync stories");
}

async function storyId(ticker: string, url: string): Promise<string> {
  const { data } = await adminClient().from("news_stories").select("id").eq("ticker", ticker).eq("url", url).single();
  assert.ok(data, `story ${url} exists`);
  return data.id as string;
}

// One ticker with one listed story: what most tests need.
async function oneStory(): Promise<{ ticker: string; url: string; id: string }> {
  const ticker = await newTicker();
  const url = `https://news.example/${ticker}/1`;
  await syncStories(ticker, [url]);
  return { ticker, url, id: await storyId(ticker, url) };
}

type CommentRow = {
  story_id: string; total_count: number; id: string; body: string; created_at: string; is_anonymous: boolean;
  alias: string | null; author_handle: string | null; author_name: string | null; author_avatar_url: string | null;
  author_type: string | null; like_count: number; liked_by_me: boolean; is_mine: boolean;
};

const post = (who: TestUser, story: string, body: string, anonymous = false) =>
  who.client.rpc("create_news_comment", { p_story_id: story, p_body: body, p_anonymous: anonymous });

async function postOk(who: TestUser, story: string, body: string, anonymous = false): Promise<string> {
  return assertOk<string>(await post(who, story, body, anonymous), `${who.handle} comments`);
}

async function read(client: SupabaseClient, stories: string[]): Promise<CommentRow[]> {
  return assertOk<CommentRow[]>(await client.rpc("get_news_comments", { p_story_ids: stories }), "read comments");
}

describe("who can touch the tables", () => {
  it("a signed-in user has NO privilege on any of the six tables, or on the moderation view", async () => {
    const ana = await createPerson();
    const tables = ["news_stories", "news_comments", "news_comment_aliases", "news_comment_likes", "news_comment_reports", "news_comment_bans", "news_comment_report_queue"];
    for (const table of tables) {
      assertNoPrivilege(await ana.client.from(table).select("*").limit(1), `ana reads ${table}`);
    }
    // Not even the author column, and not a write.
    assertNoPrivilege(await ana.client.from("news_comments").select("author_id").limit(1), "ana reads news_comments.author_id");
    assertNoPrivilege(await ana.client.from("news_comments").insert({ story_id: crypto.randomUUID(), author_id: ana.id, body: "x" }), "ana inserts directly");
    assertNoPrivilege(await ana.client.from("news_comment_bans").insert({ account_id: ana.id }), "ana bans herself (or anyone)");
  });

  it("a stranger (not signed in) can call none of the functions", async () => {
    const anon = anonClient();
    const id = crypto.randomUUID();
    assertNoPrivilege(await anon.rpc("get_news_comments", { p_story_ids: [id] }), "anon reads comments");
    assertNoPrivilege(await anon.rpc("create_news_comment", { p_story_id: id, p_body: "x", p_anonymous: false }), "anon comments");
    assertNoPrivilege(await anon.rpc("set_my_comment_like", { p_comment_id: id, p_liked: true }), "anon likes");
    assertNoPrivilege(await anon.rpc("report_news_comment", { p_comment_id: id, p_reason: "spam", p_details: null }), "anon reports");
    assertNoPrivilege(await anon.rpc("delete_my_news_comment", { p_comment_id: id }), "anon deletes");
  });

  it("users can't run the server-only or internal functions", async () => {
    const ana = await createPerson();
    const { id } = await oneStory();
    assertNoPrivilege(await ana.client.rpc("sync_news_stories", { p_ticker: "X", p_items: [] }), "user syncs stories");
    assertNoPrivilege(await ana.client.rpc("get_or_create_news_alias", { p_story_id: id, p_account_id: ana.id }), "user makes an alias for anyone");
    assertNoPrivilege(await ana.client.rpc("assert_can_take_part", { p_account: ana.id }), "user calls the ban check");
  });
});

describe("sync_news_stories: archive, never delete", () => {
  it("creates a story for each listed headline, once (calling twice does not duplicate)", async () => {
    const ticker = await newTicker();
    await syncStories(ticker, ["https://news.example/a", "https://news.example/b"]);
    await syncStories(ticker, ["https://news.example/a", "https://news.example/b"]);
    const { data } = await adminClient().from("news_stories").select("id, url, archived_at").eq("ticker", ticker).order("url");
    assert.deepEqual(data?.map((r) => r.url), ["https://news.example/a", "https://news.example/b"]);
    assert.ok(data?.every((r) => r.archived_at === null), "both are listed");
  });

  it("returns the stories that are listed afterwards (id + link), and not the archived ones", async () => {
    const ticker = await newTicker();
    const item = (url: string) => ({ title: `Title ${url}`, url, source: "CNBC" });
    const first = assertOk<{ story_id: string; story_url: string }[]>(
      await adminClient().rpc("sync_news_stories", { p_ticker: ticker, p_items: [item("https://news.example/a"), item("https://news.example/b")] }),
      "first sync",
    );
    assert.deepEqual(first.map((r) => r.story_url).sort(), ["https://news.example/a", "https://news.example/b"]);
    const second = assertOk<{ story_id: string; story_url: string }[]>(
      await adminClient().rpc("sync_news_stories", { p_ticker: ticker, p_items: [item("https://news.example/b")] }),
      "second sync",
    );
    assert.deepEqual(second.map((r) => r.story_url), ["https://news.example/b"], "story a was archived, so it is not returned");
    // The id returned is the stored id, the same one comments hang on.
    const { data } = await adminClient().from("news_stories").select("id").eq("ticker", ticker).eq("url", "https://news.example/b").single();
    assert.equal(second[0].story_id, data?.id);
  });

  it("archives a story that drops off the list, keeps its row and its comments, and un-archives it if it returns", async () => {
    const ana = await createPerson();
    const ticker = await newTicker();
    const [a, b] = ["https://news.example/a", "https://news.example/b"];
    await syncStories(ticker, [a, b]);
    const idB = await storyId(ticker, b);
    const commentId = await postOk(ana, idB, "about story b");

    // The next refresh lists only story a.
    await syncStories(ticker, [a]);
    const { data: row } = await adminClient().from("news_stories").select("archived_at").eq("id", idB).single();
    assert.ok(row?.archived_at, "story b is archived, not deleted");
    const { data: kept } = await adminClient().from("news_comments").select("id, hidden_at").eq("id", commentId).single();
    assert.equal(kept?.id, commentId, "the comment row is kept");
    assert.equal(kept?.hidden_at, null, "the comment itself was not touched, the STORY is archived");
    assertNoRows({ data: await read(ana.client, [idB]), error: null }, "an archived story's comments are not shown");

    // Story b comes back.
    await syncStories(ticker, [a, b]);
    const { data: back } = await adminClient().from("news_stories").select("archived_at").eq("id", idB).single();
    assert.equal(back?.archived_at, null, "listed again = un-archived");
    assert.equal((await read(ana.client, [idB])).length, 1, "and the comment is shown again");
  });

  it("only touches the ticker it was given", async () => {
    const [t1, t2] = [await newTicker(), await newTicker()];
    await syncStories(t1, ["https://news.example/one"]);
    await syncStories(t2, ["https://news.example/two"]);
    await syncStories(t1, []); // t1's list is now empty: archive its story
    const { data: s2 } = await adminClient().from("news_stories").select("archived_at").eq("ticker", t2).single();
    assert.equal(s2?.archived_at, null, "the other ticker's story is untouched");
    const { data: s1 } = await adminClient().from("news_stories").select("archived_at").eq("ticker", t1).single();
    assert.ok(s1?.archived_at, "the emptied ticker's story is archived");
  });

  it("skips items without an https link or a title, and rejects a non-array", async () => {
    const ticker = await newTicker();
    assertOk(
      await adminClient().rpc("sync_news_stories", {
        p_ticker: ticker,
        p_items: [
          { title: "Fine", url: "https://news.example/ok", source: "CNBC" },
          { title: "Plain http", url: "http://news.example/http", source: "CNBC" },
          { title: "javascript", url: "javascript:alert(1)", source: "CNBC" },
          { title: "   ", url: "https://news.example/blank-title", source: "CNBC" },
          { url: "https://news.example/no-title" },
        ],
      }),
      "sync with bad items",
    );
    const { data } = await adminClient().from("news_stories").select("url").eq("ticker", ticker);
    assert.deepEqual(data?.map((r) => r.url), ["https://news.example/ok"]);
    assertDbError(await adminClient().rpc("sync_news_stories", { p_ticker: ticker, p_items: { not: "an array" } }), "22023", "non-array");
  });
});

describe("story picture and summary (migration 0023)", () => {
  const IMG = "https://image.cnbcfm.com/api/v1/image/1-test.jpg?v=1";
  const sync = async (ticker: string, items: object[]) =>
    assertOk(await adminClient().rpc("sync_news_stories", { p_ticker: ticker, p_items: items }), "sync");
  const stored = async (ticker: string, url: string) => {
    const { data } = await adminClient().from("news_stories").select("image_url, summary").eq("ticker", ticker).eq("url", url).single();
    return data as { image_url: string | null; summary: string | null };
  };

  it("stores the picture link and the summary, and a story without them gets nulls", async () => {
    const ticker = await newTicker();
    await sync(ticker, [
      { title: "With both", url: "https://news.example/both", source: "CNBC", image: IMG, summary: "  A short summary.  " },
      { title: "Partner", url: "https://news.example/partner", source: "x.example", image: null },
    ]);
    assert.deepEqual(await stored(ticker, "https://news.example/both"), { image_url: IMG, summary: "A short summary." });
    assert.deepEqual(await stored(ticker, "https://news.example/partner"), { image_url: null, summary: null });
  });

  it("cleans what it is given instead of failing: a picture on another host or over 1000 characters becomes null", async () => {
    const ticker = await newTicker();
    const longImage = "https://image.cnbcfm.com/" + "a".repeat(1000);
    await sync(ticker, [
      { title: "Other host", url: "https://news.example/1", image: "https://evil.example/a.jpg" },
      { title: "Look-alike", url: "https://news.example/2", image: "https://image.cnbcfm.com.evil.example/a.jpg" },
      { title: "http", url: "https://news.example/3", image: "http://image.cnbcfm.com/a.jpg" },
      { title: "Too long", url: "https://news.example/4", image: longImage },
      { title: "Not text", url: "https://news.example/5", image: 5 },
    ]);
    for (const n of [1, 2, 3, 4, 5]) assert.equal((await stored(ticker, `https://news.example/${n}`)).image_url, null, `story ${n}`);
    const { data } = await adminClient().from("news_stories").select("id").eq("ticker", ticker);
    assert.equal(data?.length, 5, "every story was still stored: a bad picture never fails the whole sync");
  });

  it("cuts a summary at exactly 300 characters, and a blank one is null", async () => {
    const ticker = await newTicker();
    await sync(ticker, [
      { title: "300", url: "https://news.example/300", summary: "a".repeat(300) },
      { title: "301", url: "https://news.example/301", summary: "a".repeat(301) },
      { title: "Blank", url: "https://news.example/blank", summary: "   " },
    ]);
    assert.equal((await stored(ticker, "https://news.example/300")).summary?.length, 300);
    assert.equal((await stored(ticker, "https://news.example/301")).summary?.length, 300);
    assert.equal((await stored(ticker, "https://news.example/blank")).summary, null);
  });

  it("a later refresh updates the picture and summary of a known story (and can clear them)", async () => {
    const ticker = await newTicker();
    const url = "https://news.example/refresh";
    await sync(ticker, [{ title: "T", url, summary: "old", image: IMG }]);
    await sync(ticker, [{ title: "T", url, summary: "new" }]);
    assert.deepEqual(await stored(ticker, url), { image_url: null, summary: "new" });
  });

  it("the table's own CHECKs refuse a bad value written directly", async () => {
    const ticker = await newTicker();
    const base = { ticker, title: "T", url: "https://news.example/direct" };
    assertDbError(await adminClient().from("news_stories").insert({ ...base, image_url: "https://evil.example/a.jpg" }), "23514", "image on another host");
    assertDbError(await adminClient().from("news_stories").insert({ ...base, summary: "a".repeat(301) }), "23514", "301-character summary");
    assertDbError(await adminClient().from("news_stories").insert({ ...base, summary: "" }), "23514", "empty summary");
  });

  it("the two new columns are as closed to users as the rest of the table", async () => {
    const ana = await createPerson();
    assertNoPrivilege(await ana.client.from("news_stories").select("image_url, summary").limit(1), "ana reads the new columns");
  });
});

describe("writing and reading comments", () => {
  it("an attributed comment shows the author's public details", async () => {
    const ana = await createPerson("Ana Attributed");
    const bob = await createPerson();
    const { id } = await oneStory();
    const commentId = await postOk(ana, id, "  Looks promising  ");
    const [row] = await read(bob.client, [id]);
    assert.equal(row.id, commentId);
    assert.equal(row.body, "Looks promising", "the text is trimmed");
    assert.equal(row.is_anonymous, false);
    assert.equal(row.alias, null);
    assert.equal(row.author_handle, ana.handle);
    assert.equal(row.author_name, "Ana Attributed");
    assert.equal(row.author_type, "person");
    assert.equal(row.is_mine, false, "bob did not write it");
    assert.equal(row.total_count, 1);
  });

  it("an anonymous comment shows an alias and NOTHING that points at the author", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const { id } = await oneStory();
    await postOk(ana, id, "psst", true);
    const [row] = await read(bob.client, [id]);
    assert.equal(row.is_anonymous, true);
    assert.match(row.alias ?? "", /^[A-Z][a-z]+ [A-Z][a-z]+ \d\d$/, "an 'Adjective Animal NN' alias");
    assert.equal(row.author_handle, null);
    assert.equal(row.author_name, null);
    assert.equal(row.author_avatar_url, null);
    assert.equal(row.author_type, null);
    // The whole response, not just the fields we know about: no author id, no handle, no email anywhere.
    const everything = JSON.stringify(row);
    for (const secret of [ana.id, ana.handle, ana.email, ana.displayName]) {
      assert.ok(!everything.includes(secret), `the response must not contain ${secret}`);
    }
    assert.equal(Object.keys(row).includes("author_id"), false, "there is no author_id column in the result");
  });

  it("the same person keeps the same alias on a story, two people get different ones, and each story has its own", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const ticker = await newTicker();
    await syncStories(ticker, ["https://news.example/1", "https://news.example/2"]);
    const [s1, s2] = [await storyId(ticker, "https://news.example/1"), await storyId(ticker, "https://news.example/2")];

    await postOk(ana, s1, "first", true);
    await postOk(ana, s1, "second", true);
    await postOk(bob, s1, "bob here", true);
    await postOk(ana, s2, "other story", true);

    const rows1 = await read(ana.client, [s1]);
    const [a1, a2, b1] = rows1.map((r) => r.alias);
    assert.equal(a1, a2, "ana keeps her alias on story 1");
    assert.notEqual(a1, b1, "bob's alias differs from ana's on the same story (unique per story)");
    const [onS2] = await read(ana.client, [s2]);
    assert.ok(onS2.alias, "ana has an alias on story 2 too");
    // (Different stories can in theory hand out the same random alias by chance, so that is not asserted; what matters
    // is that the stored aliases are per story, which the next lines prove.)
    const { data: stored } = await adminClient().from("news_comment_aliases").select("story_id, account_id, alias").eq("account_id", ana.id);
    assert.equal(stored?.length, 2, "ana has exactly one stored alias per story");
  });

  it("is_mine is true only for the reader's own comments, even anonymous ones", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const { id } = await oneStory();
    await postOk(ana, id, "mine, anonymously", true);
    assert.equal((await read(ana.client, [id]))[0].is_mine, true);
    assert.equal((await read(bob.client, [id]))[0].is_mine, false);
  });

  it("a company can comment under its own name, but NOT under an alias", async () => {
    const acme = await createCompany("Acme Corp");
    const { id } = await oneStory();
    await postOk(acme, id, "Our statement");
    const [row] = await read(acme.client, [id]);
    assert.equal(row.author_type, "company");
    assert.equal(row.author_name, "Acme Corp");
    assert.equal(row.is_anonymous, false);
    assertDbError(await post(acme, id, "sneaky", true), "42501", "a company asks for an alias");
    assert.equal((await read(acme.client, [id])).length, 1, "nothing was created by the refused attempt");
    const { data: aliases } = await adminClient().from("news_comment_aliases").select("account_id").eq("account_id", acme.id);
    assert.equal(aliases?.length, 0, "and no alias was made for the company");
  });

  it("refuses an unknown story and an archived story (P0002)", async () => {
    const ana = await createPerson();
    assertDbError(await post(ana, crypto.randomUUID(), "x"), "P0002", "unknown story");
    const ticker = await newTicker();
    await syncStories(ticker, ["https://news.example/a"]);
    const id = await storyId(ticker, "https://news.example/a");
    await syncStories(ticker, []);
    assertDbError(await post(ana, id, "too late"), "P0002", "archived story");
  });

  it("enforces the text rules in the database: 1 to 2000 characters, not only spaces", async () => {
    const ana = await createPerson();
    const { id } = await oneStory();
    assertOk(await post(ana, id, "a".repeat(2000)), "exactly 2000 characters");
    assertDbError(await post(ana, id, "a".repeat(2001)), "23514", "2001 characters");
    assertDbError(await post(ana, id, ""), "23514", "empty");
    assertDbError(await post(ana, id, "   \n  "), "23514", "only whitespace");
    assertDbError(await post(ana, id, "\t\r\n"), "23514", "only tabs and newlines");
    // Newlines and tabs around real text are trimmed too, not just spaces.
    const trimmed = await postOk(ana, id, "\n\t  hello there \r\n ");
    const { data } = await adminClient().from("news_comments").select("body").eq("id", trimmed).single();
    assert.equal(data?.body, "hello there");
  });

  it("returns comments oldest first, and nothing for a story id nobody commented on", async () => {
    const ana = await createPerson();
    const { id } = await oneStory();
    const empty = await oneStory();
    await postOk(ana, id, "one");
    await postOk(ana, id, "two");
    await postOk(ana, id, "three");
    assert.deepEqual((await read(ana.client, [id, empty.id])).map((r) => r.body), ["one", "two", "three"]);
    assert.ok((await read(ana.client, [id, empty.id])).every((r) => r.total_count === 3));
  });
});

describe("deleting your own comment hides it", () => {
  it("hides it from readers but keeps the row, and a second delete fails", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const { id } = await oneStory();
    const commentId = await postOk(ana, id, "regret");
    assertOk(await ana.client.rpc("delete_my_news_comment", { p_comment_id: commentId }), "ana deletes hers");
    assert.equal((await read(bob.client, [id])).length, 0, "gone from the site");
    const { data } = await adminClient().from("news_comments").select("hidden_reason, hidden_at, body").eq("id", commentId).single();
    assert.equal(data?.hidden_reason, "deleted_by_author");
    assert.ok(data?.hidden_at);
    assert.equal(data?.body, "regret", "the text is kept for admins");
    assertDbError(await ana.client.rpc("delete_my_news_comment", { p_comment_id: commentId }), "P0002", "deleting twice");
  });

  it("someone else's comment can't be deleted (P0002), and it stays visible", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const { id } = await oneStory();
    const commentId = await postOk(ana, id, "ana's");
    assertDbError(await bob.client.rpc("delete_my_news_comment", { p_comment_id: commentId }), "P0002", "bob deletes ana's");
    assert.equal((await read(ana.client, [id])).length, 1);
  });

  it("the total shrinks when a comment is deleted", async () => {
    const ana = await createPerson();
    const { id } = await oneStory();
    const first = await postOk(ana, id, "one");
    await postOk(ana, id, "two");
    assertOk(await ana.client.rpc("delete_my_news_comment", { p_comment_id: first }), "delete one");
    const rows = await read(ana.client, [id]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].total_count, 1);
  });
});

describe("likes", () => {
  it("count one per person, show the reader's own like, and are idempotent", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const cyd = await createCompany();
    const { id } = await oneStory();
    const commentId = await postOk(ana, id, "like me");

    const like = (who: TestUser, liked: boolean) => who.client.rpc("set_my_comment_like", { p_comment_id: commentId, p_liked: liked });
    assert.equal(assertOk(await like(bob, true), "bob likes"), 1);
    assert.equal(assertOk(await like(bob, true), "bob likes again"), 1, "liking twice is still one like");
    assert.equal(assertOk(await like(cyd, true), "a company likes"), 2, "companies may like");

    const asBob = (await read(bob.client, [id]))[0];
    assert.equal(asBob.like_count, 2);
    assert.equal(asBob.liked_by_me, true);
    const asAna = (await read(ana.client, [id]))[0];
    assert.equal(asAna.liked_by_me, false, "ana did not like her own comment");
    assert.equal(asAna.like_count, 2);

    assert.equal(assertOk(await like(bob, false), "bob unlikes"), 1);
    assert.equal(assertOk(await like(bob, false), "bob unlikes again"), 1, "unliking twice is fine");
    assert.equal((await read(bob.client, [id]))[0].liked_by_me, false);
  });

  it("you can't like your own comment, even an anonymous one (42501)", async () => {
    const ana = await createPerson();
    const { id } = await oneStory();
    const own = await postOk(ana, id, "mine", true);
    assertDbError(await ana.client.rpc("set_my_comment_like", { p_comment_id: own, p_liked: true }), "42501", "self-like");
    const { data } = await adminClient().from("news_comment_likes").select("comment_id").eq("comment_id", own);
    assert.equal(data?.length, 0, "no like was stored");
  });

  it("a hidden comment, or an unknown one, can't be liked (P0002)", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const { id } = await oneStory();
    const commentId = await postOk(ana, id, "gone soon");
    assertOk(await ana.client.rpc("delete_my_news_comment", { p_comment_id: commentId }), "delete");
    assertDbError(await bob.client.rpc("set_my_comment_like", { p_comment_id: commentId, p_liked: true }), "P0002", "like a hidden comment");
    assertDbError(await bob.client.rpc("set_my_comment_like", { p_comment_id: crypto.randomUUID(), p_liked: true }), "P0002", "like an unknown comment");
  });

  it("nobody can see WHO liked a comment (the likes table is closed)", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const { id } = await oneStory();
    const commentId = await postOk(ana, id, "x");
    assertOk(await bob.client.rpc("set_my_comment_like", { p_comment_id: commentId, p_liked: true }), "like");
    assertNoPrivilege(await ana.client.from("news_comment_likes").select("account_id"), "ana lists likers");
  });
});

describe("reports", () => {
  it("are stored with the reporter, once per person per comment", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const { id } = await oneStory();
    const commentId = await postOk(ana, id, "buy my shoes");
    assertOk(await bob.client.rpc("report_news_comment", { p_comment_id: commentId, p_reason: "spam", p_details: "  an ad  " }), "bob reports");
    const { data } = await adminClient().from("news_comment_reports").select("reporter_id, reason, details, status").eq("comment_id", commentId);
    assert.deepEqual(data, [{ reporter_id: bob.id, reason: "spam", details: "an ad", status: "open" }]);
    assertDbError(await bob.client.rpc("report_news_comment", { p_comment_id: commentId, p_reason: "offensive", p_details: null }), "23505", "second report by bob");
  });

  it("can't be about your own comment, an unknown or hidden comment, or use another reason", async () => {
    const ana = await createPerson();
    const bob = await createPerson();
    const { id } = await oneStory();
    const commentId = await postOk(ana, id, "x");
    const report = (who: TestUser, comment: string, reason: string, details: string | null = null) =>
      who.client.rpc("report_news_comment", { p_comment_id: comment, p_reason: reason, p_details: details });
    assertDbError(await report(ana, commentId, "spam"), "42501", "report your own comment");
    assertDbError(await report(bob, crypto.randomUUID(), "spam"), "P0002", "report an unknown comment");
    assertDbError(await report(bob, commentId, "harassment"), "23514", "a reason that isn't spam or offensive");
    assertDbError(await report(bob, commentId, "spam", "d".repeat(501)), "23514", "501 characters of details");
    assertOk(await report(bob, commentId, "spam", "d".repeat(500)), "500 characters of details");
    assertOk(await ana.client.rpc("delete_my_news_comment", { p_comment_id: commentId }), "delete");
    assertDbError(await report(await createPerson(), commentId, "spam"), "P0002", "report a hidden comment");
  });

  it("the moderation view shows who REALLY wrote an anonymous comment, and only the service role can read it", async () => {
    const ana = await createPerson("Ana Real Name");
    const bob = await createPerson();
    const { id } = await oneStory();
    const commentId = await postOk(ana, id, "rude words", true);
    assertOk(await bob.client.rpc("report_news_comment", { p_comment_id: commentId, p_reason: "offensive", p_details: null }), "report");

    const { data } = await adminClient().from("news_comment_report_queue").select("*").eq("comment_id", commentId);
    assert.equal(data?.length, 1);
    const row = data![0];
    assert.equal(row.author_id, ana.id, "an admin sees the real author");
    assert.equal(row.author_handle, ana.handle);
    assert.equal(row.author_name, "Ana Real Name");
    assert.equal(row.is_anonymous, true);
    assert.match(row.alias, /^[A-Z][a-z]+ [A-Z][a-z]+ \d\d$/);
    assert.equal(row.reporter_id, bob.id);
    assert.equal(row.reason, "offensive");
    assert.equal(row.reports_on_comment, 1);
    assertNoPrivilege(await bob.client.from("news_comment_report_queue").select("*"), "bob reads the queue");
  });
});

describe("bans", () => {
  it("a banned account can't comment, like or report (NL001), and an expired ban does nothing", async () => {
    const spammer = await createPerson();
    const ana = await createPerson();
    const { id } = await oneStory();
    const anaComment = await postOk(ana, id, "a normal comment");

    assertOk(await adminClient().from("news_comment_bans").insert({ account_id: spammer.id, reason: "spam" }), "ban");
    assertDbError(await post(spammer, id, "more spam"), "NL001", "comment while banned");
    assertDbError(await post(spammer, id, "anonymous spam", true), "NL001", "anonymous comment while banned");
    assertDbError(await spammer.client.rpc("set_my_comment_like", { p_comment_id: anaComment, p_liked: true }), "NL001", "like while banned");
    assertDbError(await spammer.client.rpc("report_news_comment", { p_comment_id: anaComment, p_reason: "spam", p_details: null }), "NL001", "report while banned");
    assert.equal((await read(ana.client, [id])).length, 1, "nothing was posted");

    // A ban with a date in the past no longer applies; one in the future still does.
    const past = new Date(Date.now() - 60_000).toISOString();
    assertOk(await adminClient().from("news_comment_bans").update({ expires_at: past }).eq("account_id", spammer.id), "expire the ban");
    assertOk(await post(spammer, id, "allowed again"), "an expired ban lets them back in");
    const future = new Date(Date.now() + 3_600_000).toISOString();
    assertOk(await adminClient().from("news_comment_bans").update({ expires_at: future }).eq("account_id", spammer.id), "ban until later");
    assertDbError(await post(spammer, id, "still banned"), "NL001", "comment during a timed ban");
  });

  it("a banned account can still READ comments (a ban stops taking part, not looking)", async () => {
    const spammer = await createPerson();
    const ana = await createPerson();
    const { id } = await oneStory();
    await postOk(ana, id, "visible");
    assertOk(await adminClient().from("news_comment_bans").insert({ account_id: spammer.id }), "ban");
    assert.equal((await read(spammer.client, [id])).length, 1);
  });
});

describe("caps and limits", () => {
  it("returns only the newest 100 comments of a story, oldest first, with the true total", async () => {
    const ana = await createPerson();
    const { id } = await oneStory();
    // 105 comments, one second apart, written with the service role (the fixture the app can't make quickly).
    const base = Date.now() - 200_000;
    const rows = Array.from({ length: 105 }, (_, i) => ({
      story_id: id, author_id: ana.id, body: `c${i}`, created_at: new Date(base + i * 1000).toISOString(),
    }));
    assertOk(await adminClient().from("news_comments").insert(rows), "insert 105 comments");
    const got = await read(ana.client, [id]);
    assert.equal(got.length, 100, "100 returned");
    assert.ok(got.every((r) => r.total_count === 105), "the total is the real 105");
    assert.equal(got[0].body, "c5", "the 5 oldest are the ones left out");
    assert.equal(got[99].body, "c104");
  });

  it("looks at no more than 50 stories per call", async () => {
    const ana = await createPerson();
    const ticker = await newTicker();
    const urls = Array.from({ length: 51 }, (_, i) => `https://news.example/${ticker}/${i}`);
    await syncStories(ticker, urls);
    const { data: stories } = await adminClient().from("news_stories").select("id, url").eq("ticker", ticker);
    const ordered = urls.map((u) => stories!.find((s) => s.url === u)!.id as string);
    assertOk(await adminClient().from("news_comments").insert(ordered.map((story_id) => ({ story_id, author_id: ana.id, body: "x" }))), "one comment per story");
    assert.equal((await read(ana.client, ordered.slice(0, 50))).length, 50, "50 stories are read");
    assert.equal((await read(ana.client, ordered)).length, 50, "the 51st is ignored");
  });

  it("the table's own rules: an alias goes with is_anonymous, and hidden_at goes with hidden_reason", async () => {
    const ana = await createPerson();
    const { id } = await oneStory();
    const base = { story_id: id, author_id: ana.id, body: "x" };
    assertDbError(await adminClient().from("news_comments").insert({ ...base, is_anonymous: true }), "23514", "anonymous without alias");
    assertDbError(await adminClient().from("news_comments").insert({ ...base, alias: "Quiet Fox 11" }), "23514", "alias without anonymous");
    assertDbError(await adminClient().from("news_comments").insert({ ...base, hidden_at: new Date().toISOString() }), "23514", "hidden without reason");
    assertDbError(await adminClient().from("news_comments").insert({ ...base, hidden_reason: "deleted_by_author" }), "23514", "reason without hidden_at");
  });
});

describe("account deletion", () => {
  it("works for someone whose comments were liked and reported, and for someone who liked and reported", async () => {
    const author = await createPerson();
    const fan = await createPerson();
    const { id } = await oneStory();
    const commentId = await postOk(author, id, "popular");
    assertOk(await fan.client.rpc("set_my_comment_like", { p_comment_id: commentId, p_liked: true }), "like");
    assertOk(await fan.client.rpc("report_news_comment", { p_comment_id: commentId, p_reason: "spam", p_details: null }), "report");
    const admin = adminClient();
    // The author goes first: their comment, with its like and report, must go with them without a foreign-key error.
    assertOk(await admin.auth.admin.deleteUser(author.id), "delete the author's account");
    const { data: left } = await admin.from("news_comments").select("id").eq("id", commentId);
    assert.equal(left?.length, 0, "the comment is gone with its author");
    const { data: likes } = await admin.from("news_comment_likes").select("comment_id").eq("comment_id", commentId);
    assert.equal(likes?.length, 0, "and so is its like");
    // The fan can be deleted too (cleanup does it, and fails the run if it can't).
  });
});
