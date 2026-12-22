// Integration tests for migration 0029: the language screen on Happy Hour posts, the record of
// blocked attempts and the automatic report (language flag). Run with
// `npm run test:integration -- language` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. Users can touch none of the four new tables and call none of the matcher's helpers (so they
//      can't read the blocked list or probe it); only staff can use the two admin functions.
//   2. A blocked thread, reply or story comment is NOT saved (no post, no thread), and the function
//      returns NULL rather than an error (so the record of the attempt survives).
//   3. Ordinary text, including words that merely CONTAIN a blocked word (Scunthorpe problem) and
//      mild profanity the policy allows, is saved. The evasions the matcher claims to read are blocked.
//   4. Every blocked attempt is recorded with the real account (even when it asked for an alias);
//      the third attempt inside 24 hours opens ONE flag, more attempts update it; attempts older than
//      a day don't count; after an admin closes a flag, counting starts again from that moment.
//   5. The admin functions list open flags with the attempts, close them once, and refuse bad input.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createPerson, type TestUser, shared } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

// Plain users SHARED by the tests that only need "a person" (see `shared` in helpers/users.ts): making a user is
// the slowest fixture an integration test has. Every test still makes its own threads, stories or events, so one
// test's rows never land in another's assertions. Tests that ban, delete, rename or make staff of a user, or count
// rows across all of a user's activity, keep their own.
const sharedOwner = shared(() => createPerson());

const threadIds: string[] = [];
const tickers: string[] = [];
after(async () => {
  // Users first (their posts, attempts and flags cascade away), then the threads and stories left behind.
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

// ---------- Helpers ----------
async function makeStaff(who: TestUser) {
  assertOk(await adminClient().from("site_admins").insert({ account_id: who.id }), "make staff");
}

// ONE staff account shared by the tests that only need "a staff member" (see `shared` in helpers/users.ts): a new
// user per test is the slowest fixture there is, and these tests check what staff can do, not who the staff member
// is. A test that deletes, disables or compares staff accounts makes its own.
const sharedStaff = shared(async () => {
  const who = await createPerson();
  await makeStaff(who);
  return who;
});

// A thread to reply to (clean text, so it is saved).
async function aThread(owner: TestUser): Promise<string> {
  const id = assertOk<string>(
    await owner.client.rpc("create_board_thread", { p_category_slug: "collabs", p_title: "A clean thread", p_body: "Hello everyone.", p_anonymous: false }),
    "start a thread",
  );
  threadIds.push(id);
  return id;
}

const reply = (who: TestUser, thread: string, body: string, anonymous = false) =>
  who.client.rpc("create_board_post", { p_thread_id: thread, p_body: body, p_anonymous: anonymous });

const postCount = async (thread: string) => {
  const { count } = await adminClient().from("board_posts").select("id", { count: "exact", head: true }).eq("thread_id", thread);
  return count ?? 0;
};

const attemptsOf = async (who: TestUser) => {
  const { data } = await adminClient().from("board_blocked_attempts").select("kind, category, body, account_id").eq("account_id", who.id).order("id");
  return (data ?? []) as { kind: string; category: string; body: string; account_id: string }[];
};

const flagsOf = async (who: TestUser) => {
  const { data } = await adminClient().from("language_flags").select("id, status, attempt_count, resolved_by, resolution_note").eq("account_id", who.id).order("id");
  return (data ?? []) as { id: number; status: string; attempt_count: number; resolved_by: string | null; resolution_note: string | null }[];
};

// One blocked reply: asserts it returned NULL with no error.
async function blockedReply(who: TestUser, thread: string, body = "what the fuck is this") {
  const res = await reply(who, thread, body);
  assert.equal(res.error, null, `a blocked post is not an error: ${res.error?.message}`);
  assert.equal(res.data, null, "a blocked post returns NULL, not an id");
}

// A throw-away ticker with a listed story, made the way the app makes them.
async function newStory(): Promise<string> {
  const ticker = `LS${randomBytes(4).toString("hex").toUpperCase()}`;
  tickers.push(ticker);
  assertOk(await adminClient().from("company_stock_snapshots").insert({ ticker }), "create the snapshot row");
  const url = `https://news.example/${ticker}/1`;
  assertOk(await adminClient().rpc("sync_news_stories", { p_ticker: ticker, p_items: [{ title: `Headline ${ticker}`, url, source: "CNBC", premium: false, publishedAt: null }] }), "sync");
  const { data } = await adminClient().from("news_stories").select("id").eq("ticker", ticker).eq("url", url).single();
  assert.ok(data, "story exists");
  return data.id as string;
}

// ---------- 1. Closed doors ----------
describe("who can touch the screen's tables and functions", () => {
  it("a signed-in user has NO privilege on the four new tables (the blocked list can't be read)", async () => {
    const ana = await createPerson();
    for (const table of ["blocked_terms", "board_blocked_attempts", "language_flags"]) {
      assertNoPrivilege(await ana.client.from(table).select("*").limit(1), `ana reads ${table}`);
      assertNoPrivilege(await ana.client.from(table).insert({}), `ana inserts into ${table}`);
    }
    assertNoPrivilege(await ana.client.from("blocked_terms").delete().eq("term", "fuck"), "ana deletes a blocked term");
  });

  it("the matcher and recorder can't be called by users or strangers", async () => {
    const ana = await createPerson();
    for (const client of [ana.client, anonClient()]) {
      assertNoPrivilege(await client.rpc("screen_text", { p_text: "hello" }), "screen_text");
      assertNoPrivilege(await client.rpc("screen_normalize", { p_text: "hello" }), "screen_normalize");
      assertNoPrivilege(await client.rpc("screen_term_pattern", { p_term: "hello" }), "screen_term_pattern");
      assertNoPrivilege(
        await client.rpc("record_blocked_attempt", { p_account: ana.id, p_kind: "post", p_category: "slur", p_text: "x" }),
        "record_blocked_attempt",
      );
    }
  });

  it("a stranger can't call the admin functions; a normal account gets nothing / 42501", async () => {
    const anon = anonClient();
    assertNoPrivilege(await anon.rpc("admin_get_language_flags", { p_limit: 5, p_offset: 0 }), "anon lists flags");
    assertNoPrivilege(await anon.rpc("admin_resolve_language_flag", { p_flag_id: 1, p_action: "dismiss", p_note: null }), "anon resolves");

    const ana = await createPerson();
    assert.deepEqual(assertOk(await ana.client.rpc("admin_get_language_flags", { p_limit: 5, p_offset: 0 }), "ana lists flags"), []);
    assertDbError(await ana.client.rpc("admin_resolve_language_flag", { p_flag_id: 1, p_action: "dismiss", p_note: null }), "42501", "ana resolves");
  });
});

// ---------- 2. Blocked posts are not saved ----------
describe("a blocked post is not saved", () => {
  it("a blocked reply returns NULL, saves nothing, and is recorded with its category", async () => {
    const owner = await sharedOwner();
    const ana = await createPerson();
    const thread = await aThread(owner);
    const before = await postCount(thread);
    await blockedReply(ana, thread, "You are a fucking idiot");
    assert.equal(await postCount(thread), before, "no post was saved");
    const attempts = await attemptsOf(ana);
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].kind, "post");
    assert.equal(attempts[0].category, "profanity");
    assert.equal(attempts[0].body, "You are a fucking idiot");
  });

  it("a blocked thread (bad title OR bad text) creates no thread and no post", async () => {
    const ana = await createPerson();
    const { count: before } = await adminClient().from("board_threads").select("id", { count: "exact", head: true });
    for (const [title, body] of [["Fine title", "go kill yourself"], ["You fucking idiots", "Fine text."]]) {
      const res = await ana.client.rpc("create_board_thread", { p_category_slug: "collabs", p_title: title, p_body: body, p_anonymous: false });
      assert.equal(res.error, null);
      assert.equal(res.data, null, `blocked: ${title} / ${body}`);
    }
    const { count: after } = await adminClient().from("board_threads").select("id", { count: "exact", head: true });
    assert.equal(after, before, "no thread was created");
    const attempts = await attemptsOf(ana);
    assert.deepEqual(attempts.map((a) => [a.kind, a.category]), [["thread", "threat"], ["thread", "profanity"]]);
    assert.ok(attempts[0].body.includes("Fine title") && attempts[0].body.includes("go kill yourself"), "title and text are kept together");
  });

  it("a blocked first comment on a news story creates no thread", async () => {
    const ana = await createPerson();
    const story = await newStory();
    const res = await ana.client.rpc("create_board_story_post", { p_story_id: story, p_body: "cunt", p_anonymous: false });
    assert.equal(res.error, null);
    assert.equal(res.data, null);
    const { data } = await adminClient().from("board_threads").select("id").eq("story_id", story);
    assert.equal(data?.length, 0, "no thread for the story");
    assert.equal((await attemptsOf(ana))[0].kind, "story_post");

    // A clean comment right after works and creates the thread.
    const ok = assertOk<string>(await ana.client.rpc("create_board_story_post", { p_story_id: story, p_body: "Interesting news.", p_anonymous: false }), "clean comment");
    threadIds.push(ok);
  });

  it("an alias doesn't hide the account: the attempt is recorded against the real account", async () => {
    const owner = await sharedOwner();
    const ana = await createPerson();
    const thread = await aThread(owner);
    const res = await reply(ana, thread, "kys", true);
    assert.equal(res.data, null);
    assert.equal((await attemptsOf(ana)).length, 1);
  });

  it("other refusals still come first and are not counted as blocked attempts", async () => {
    const ana = await createPerson();
    // A non-staff account in the staff-only category gets 42501, even with bad text.
    assertDbError(
      await ana.client.rpc("create_board_thread", { p_category_slug: "announcements", p_title: "fuck", p_body: "fuck", p_anonymous: false }),
      "42501",
      "staff-only category",
    );
    // An unknown thread is P0002.
    assertDbError(await reply(ana, crypto.randomUUID(), "fuck"), "P0002", "unknown thread");
    assert.equal((await attemptsOf(ana)).length, 0, "neither was recorded as a blocked attempt");
  });
});

// ---------- 3. What is allowed and what is caught ----------
describe("what the matcher allows and blocks", () => {
  it("allows ordinary text, words that merely CONTAIN a blocked word, mild profanity and CV language", async () => {
    const owner = await sharedOwner();
    const ana = await createPerson();
    const thread = await aThread(owner);
    const fine = [
      "I will assess the class in Scunthorpe, a classic assist.",
      "Honestly this job is bullshit and my boss is an asshole. Damn, what the hell.",
      "Graduated magna cum laude. Visited Coon Rapids. There is a chink in the armor of this plan.",
      "I will kill the process and the server, it might kill you with boredom.",
      "As in ass: the pussycat and Dick Cheney walked into a cockpit.",
      "I'll be there at 5pm! $100 for 3 hours, 24/7 support.",
      "Pakistan and Fagin and the kyser skyscraper, a fagot-free zone for tots and tit-for-tat? Titan, titles.",
      "Use the f-word sparingly.",
      "fuhk", // known limit: a changed letter isn't caught (documented in the migration; "fvck" itself is listed since 0042)
    ];
    for (const text of fine) {
      const res = await reply(ana, thread, text);
      assert.equal(res.error, null, text);
      assert.ok(typeof res.data === "string", `saved: ${text}`);
    }
    assert.equal((await attemptsOf(ana)).length, 0, "nothing was recorded");
  });

  it("blocks plain, shouted, stretched, accented, leet, dotted and spaced-out versions, and phrases", async () => {
    const owner = await sharedOwner();
    const thread = await aThread(owner);
    const cases: [string, string][] = [
      ["what the fuck", "profanity"], ["WHAT THE FUCK", "profanity"], ["fuuuuuuck", "profanity"],
      ["FÜCK", "profanity"], ["f u c k this", "profanity"], ["f.u.c.k", "profanity"], ["f-u-c-k", "profanity"],
      ["motherfucker", "profanity"], ["she is a cunt", "profanity"],
      ["n1gg3r", "slur"], ["what a faggot", "slur"], ["that is retarded", "slur"],
      ["Ill kill you", "threat"], ["I'll kill you", "threat"], ["i am going to kill you", "threat"], ["go die!", "threat"],
      ["K I L L   Y O U R S E L F", "threat"], ["kys", "threat"],
      ["Heil Hitler", "hate"], ["go back to your country", "hate"],
      ["what a slut", "sexual"], ["blowjob", "sexual"],
    ];
    // ONE writer for all 22 cases (a new user per case was most of this block's run time). Each case must add
    // exactly one attempt, and the newest one (attempts are read in id order) must be THIS text with ITS category,
    // so a case can't pass on an earlier case's row. The writer's repeated attempts also open a language flag,
    // which only records them and blocks nothing, so it doesn't change what the later cases see.
    const who = await createPerson();
    for (const [i, [text, category]] of cases.entries()) {
      const res = await reply(who, thread, text);
      assert.equal(res.error, null, text);
      assert.equal(res.data, null, `blocked: ${text}`);
      const attempts = await attemptsOf(who);
      assert.equal(attempts.length, i + 1, `one attempt recorded for: ${text}`);
      assert.equal(attempts.at(-1)?.body, text, `the newest attempt is: ${text}`);
      assert.equal(attempts.at(-1)?.category, category, `category of: ${text}`);
    }
  });

  it("the most serious category wins when a text has several", async () => {
    const owner = await sharedOwner();
    const ana = await createPerson();
    const thread = await aThread(owner);
    await blockedReply(ana, thread, "fuck you and kill yourself and nigger");
    assert.equal((await attemptsOf(ana))[0].category, "slur", "slur outranks threat and profanity");
  });

  it("a very long blocked text is kept cut to 3200 characters", async () => {
    const owner = await sharedOwner();
    const ana = await createPerson();
    const thread = await aThread(owner);
    await blockedReply(ana, thread, `fuck ${"x".repeat(5000)}`);
    assert.equal((await attemptsOf(ana))[0].body.length, 3200);
  });
});

// ---------- 4. The automatic report ----------
describe("the automatic language flag", () => {
  it("opens on the THIRD blocked attempt, and later attempts update the same flag", async () => {
    const owner = await sharedOwner();
    const ana = await createPerson();
    const thread = await aThread(owner);
    await blockedReply(ana, thread);
    await blockedReply(ana, thread);
    assert.deepEqual(await flagsOf(ana), [], "two attempts: no flag yet");
    await blockedReply(ana, thread);
    let flags = await flagsOf(ana);
    assert.equal(flags.length, 1, "three attempts: a flag");
    assert.equal(flags[0].status, "open");
    assert.equal(flags[0].attempt_count, 3);
    await blockedReply(ana, thread);
    flags = await flagsOf(ana);
    assert.equal(flags.length, 1, "still ONE flag");
    assert.equal(flags[0].attempt_count, 4);
  });

  it("attempts older than 24 hours don't count (and 23 hours do)", async () => {
    const owner = await sharedOwner();
    const old = await createPerson();
    const recent = await createPerson();
    const thread = await aThread(owner);
    for (const [who, hours] of [[old, 25], [recent, 23]] as const) {
      await blockedReply(who, thread);
      await blockedReply(who, thread);
      // Backdate both attempts, then make the third one now.
      const { error } = await adminClient()
        .from("board_blocked_attempts")
        .update({ created_at: new Date(Date.now() - hours * 3600_000).toISOString() })
        .eq("account_id", who.id);
      assert.equal(error, null);
      await blockedReply(who, thread);
    }
    assert.equal((await flagsOf(old)).length, 0, "two attempts 25 hours ago + one now: no flag");
    assert.equal((await flagsOf(recent)).length, 1, "two attempts 23 hours ago + one now: flag");
  });

  it("different accounts don't add up", async () => {
    const owner = await sharedOwner();
    const a = await createPerson();
    const b = await createPerson();
    const c = await createPerson();
    const thread = await aThread(owner);
    for (const who of [a, b, c]) await blockedReply(who, thread);
    for (const who of [a, b, c]) assert.deepEqual(await flagsOf(who), []);
  });

  it("after an admin closes a flag, counting starts again: two more attempts don't reopen it, a third does", async () => {
    const staff = await sharedStaff();
    const owner = await sharedOwner();
    const ana = await createPerson();
    const thread = await aThread(owner);
    for (let i = 0; i < 3; i++) await blockedReply(ana, thread);
    const [flag] = await flagsOf(ana);
    assertOk(await staff.client.rpc("admin_resolve_language_flag", { p_flag_id: flag.id, p_action: "dismiss", p_note: "  first warning  " }), "dismiss");

    await blockedReply(ana, thread);
    await blockedReply(ana, thread);
    let flags = await flagsOf(ana);
    assert.equal(flags.length, 1, "no new flag after only two more attempts");
    assert.equal(flags[0].status, "dismissed");
    assert.equal(flags[0].resolution_note, "first warning", "the note is trimmed");
    assert.equal(flags[0].resolved_by, staff.id);

    await blockedReply(ana, thread);
    flags = await flagsOf(ana);
    assert.equal(flags.length, 2, "the third new attempt opens a new flag");
    assert.deepEqual(flags.map((f) => f.status), ["dismissed", "open"]);
    assert.equal(flags[1].attempt_count, 3, "counted only from after the dismissal");
  });
});

// ---------- 5. Admin ----------
describe("admins and the language flags", () => {
  it("lists open flags with the account and the latest attempts, newest first; closes each once", async () => {
    const staff = await sharedStaff();
    const owner = await sharedOwner();
    const ana = await createPerson();
    const thread = await aThread(owner);
    await blockedReply(ana, thread, "first fuck attempt");
    await blockedReply(ana, thread, "second fuck attempt");
    await blockedReply(ana, thread, "third kys attempt");

    type Row = { flag_id: number; total_count: number; account_id: string; handle: string; attempt_count: number; account_disabled: boolean;
      attempts: { kind: string; category: string; body: string }[] };
    const rows = assertOk<Row[]>(await staff.client.rpc("admin_get_language_flags", { p_limit: 50, p_offset: 0 }), "list flags");
    const mine = rows.find((r) => r.account_id === ana.id);
    assert.ok(mine, "the flag is listed");
    assert.equal(mine.handle, ana.handle);
    assert.equal(Number(mine.attempt_count), 3);
    assert.equal(mine.account_disabled, false);
    assert.deepEqual(mine.attempts.map((a) => a.body), ["third kys attempt", "second fuck attempt", "first fuck attempt"], "newest first");
    assert.equal(mine.attempts[0].category, "threat");

    assertOk(await staff.client.rpc("admin_resolve_language_flag", { p_flag_id: mine.flag_id, p_action: "handled", p_note: null }), "handled");
    const after = assertOk<Row[]>(await staff.client.rpc("admin_get_language_flags", { p_limit: 50, p_offset: 0 }), "list again");
    assert.equal(after.some((r) => r.account_id === ana.id), false, "a closed flag leaves the list");
    assertDbError(
      await staff.client.rpc("admin_resolve_language_flag", { p_flag_id: mine.flag_id, p_action: "dismiss", p_note: null }),
      "P0002",
      "closing it twice",
    );
    assert.equal((await flagsOf(ana))[0].status, "handled");
  });

  it("refuses an unknown action (22023), a note over 1000 characters (23514) and an unknown flag (P0002)", async () => {
    const staff = await sharedStaff();
    const owner = await sharedOwner();
    const ana = await createPerson();
    const thread = await aThread(owner);
    for (let i = 0; i < 3; i++) await blockedReply(ana, thread);
    const [flag] = await flagsOf(ana);
    assertDbError(await staff.client.rpc("admin_resolve_language_flag", { p_flag_id: flag.id, p_action: "delete", p_note: null }), "22023", "unknown action");
    assertDbError(await staff.client.rpc("admin_resolve_language_flag", { p_flag_id: flag.id, p_action: "dismiss", p_note: "n".repeat(1001) }), "23514", "note 1001");
    assertDbError(await staff.client.rpc("admin_resolve_language_flag", { p_flag_id: 999999999, p_action: "dismiss", p_note: null }), "P0002", "unknown flag");
    assertOk(await staff.client.rpc("admin_resolve_language_flag", { p_flag_id: flag.id, p_action: "dismiss", p_note: "n".repeat(1000) }), "note of exactly 1000");
  });

  it("page size is clamped to 1-50", async () => {
    const staff = await sharedStaff();
    assert.ok(assertOk<unknown[]>(await staff.client.rpc("admin_get_language_flags", { p_limit: 0, p_offset: 0 }), "limit 0").length <= 1);
    assert.ok(assertOk<unknown[]>(await staff.client.rpc("admin_get_language_flags", { p_limit: 9999, p_offset: 0 }), "limit 9999").length <= 50);
  });

  it("deleting an account removes its attempts and flags", async () => {
    const owner = await sharedOwner();
    const doomed = await createPerson();
    const thread = await aThread(owner);
    for (let i = 0; i < 3; i++) await blockedReply(doomed, thread);
    assert.equal((await flagsOf(doomed)).length, 1);
    const { error } = await adminClient().auth.admin.deleteUser(doomed.id);
    assert.equal(error, null, "the account can be deleted");
    const { data: a } = await adminClient().from("board_blocked_attempts").select("id").eq("account_id", doomed.id);
    const { data: f } = await adminClient().from("language_flags").select("id").eq("account_id", doomed.id);
    assert.equal(a?.length, 0);
    assert.equal(f?.length, 0);
  });
});
