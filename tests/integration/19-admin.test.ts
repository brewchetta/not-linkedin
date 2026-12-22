// Integration tests for migration 0028: reports on board posts and the admin panel's database side.
// Run with `npm run test:integration -- admin` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. Users can touch neither new table directly (no grant), and only staff can use the admin_*
//      functions: a normal account gets nothing from the reads and 42501 from every write.
//   2. Reporting: any member can report someone ELSE's visible post, once; not their own, not an
//      archived one; a bad reason or over-long details are refused; a disabled account can't report.
//   3. The queue groups reports by post and shows an admin the REAL author behind an alias, while the
//      board still shows other members only the alias.
//   4. Resolving: dismiss keeps the post, hide removes it from every reader but KEEPS the row, hiding an
//      opening post takes the thread, an already-hidden post keeps its original reason.
//   5. Disabling: needs a reason, refuses staff targets, blocks posting AND reporting at once (NL001),
//      keeps its history when the account is enabled again. admin_get_account exposes no email.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser, shared } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

// Plain users SHARED by the tests that only need "a person" (see `shared` in helpers/users.ts): making a user is
// the slowest fixture an integration test has. Every test still makes its own threads, stories or events, so one
// test's rows never land in another's assertions. Tests that ban, delete, rename or make staff of a user, or count
// rows across all of a user's activity, keep their own.
const sharedAuthor = shared(() => createPerson());
const sharedReporter = shared(() => createPerson());
const sharedOther = shared(() => createPerson());

const threadIds: string[] = [];
after(async () => {
  // Users first (their posts, reports, aliases, staff rows and disable history cascade away), then the
  // threads they left behind.
  await cleanupUsers();
  const admin = adminClient();
  if (threadIds.length > 0) {
    await admin.from("board_posts").delete().in("thread_id", threadIds);
    await admin.from("board_aliases").delete().in("thread_id", threadIds);
    await admin.from("board_threads").delete().in("id", threadIds);
  }
});

// ---------- Small helpers ----------
type QueueRow = {
  post_id: string; total_count: number; thread_id: string; thread_title: string; body: string; post_hidden: boolean;
  post_hidden_reason: string | null; is_anonymous: boolean; alias: string | null; author_id: string; author_handle: string;
  author_disabled: boolean; report_count: number; open_count: number;
  reports: { id: number; reason: string; details: string | null; status: string; reporter_handle: string }[];
};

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

async function startThread(who: TestUser, title: string, body: string, anonymous = false): Promise<string> {
  const id = assertOk<string>(
    await who.client.rpc("create_board_thread", { p_category_slug: "collabs", p_title: title, p_body: body, p_anonymous: anonymous }),
    `${who.handle} starts a thread`,
  );
  threadIds.push(id);
  return id;
}

async function replyTo(who: TestUser, thread: string, body: string, anonymous = false): Promise<string> {
  return assertOk<string>(await who.client.rpc("create_board_post", { p_thread_id: thread, p_body: body, p_anonymous: anonymous }), "reply");
}

const report = (who: TestUser, post: string, reason = "spam", details: string | null = null) =>
  who.client.rpc("report_board_post", { p_post_id: post, p_reason: reason, p_details: details });

const queue = async (client: SupabaseClient, status = "open", limit = 50, offset = 0) =>
  assertOk<QueueRow[]>(await client.rpc("admin_get_report_queue", { p_status: status, p_limit: limit, p_offset: offset }), "read the queue");

const visiblePosts = async (client: SupabaseClient, thread: string) =>
  assertOk<{ post_id: string }[]>(await client.rpc("get_board_posts", { p_thread_id: thread, p_limit: 100, p_offset: 0 }), "read posts");

const postRow = async (id: string) => {
  const { data } = await adminClient().from("board_posts").select("hidden_at, hidden_reason").eq("id", id).single();
  assert.ok(data, "post row exists");
  return data as { hidden_at: string | null; hidden_reason: string | null };
};

// ---------- 1. Closed doors ----------
describe("who can touch the tables and the admin functions", () => {
  it("a signed-in user has NO privilege on the two new tables", async () => {
    const ana = await createPerson();
    for (const table of ["board_post_reports", "account_disables"]) {
      assertNoPrivilege(await ana.client.from(table).select("*").limit(1), `ana reads ${table}`);
      assertNoPrivilege(await ana.client.from(table).insert({}), `ana inserts into ${table}`);
    }
    assertNoPrivilege(await ana.client.from("board_post_reports").select("reporter_id").limit(1), "ana reads reporter ids");
  });

  it("a stranger (not signed in) can call none of the new functions", async () => {
    const anon = anonClient();
    const id = crypto.randomUUID();
    assertNoPrivilege(await anon.rpc("report_board_post", { p_post_id: id, p_reason: "spam", p_details: null }), "anon reports");
    assertNoPrivilege(await anon.rpc("am_i_site_admin"), "anon asks if staff");
    assertNoPrivilege(await anon.rpc("admin_get_report_queue", { p_status: "open", p_limit: 5, p_offset: 0 }), "anon reads the queue");
    assertNoPrivilege(await anon.rpc("admin_disable_account", { p_account_id: id, p_reason: "x" }), "anon disables");
  });

  it("the internal helper assert_site_admin can't be called by a user", async () => {
    const ana = await createPerson();
    assertNoPrivilege(await ana.client.rpc("assert_site_admin"), "ana calls the helper");
  });

  it("a normal account is not staff: reads come back empty, every write is refused with 42501", async () => {
    const ana = await createPerson();
    const bo = await createPerson();
    assert.equal(assertOk<boolean>(await ana.client.rpc("am_i_site_admin"), "am i staff"), false);

    const thread = await startThread(bo, "Not staff test", "Opening post.");
    const postId = (await visiblePosts(ana.client, thread))[0].post_id;
    assertOk(await report(ana, postId), "ana reports so there is something in the queue");

    assert.deepEqual(await queue(ana.client), [], "queue is empty for a non-admin");
    assert.deepEqual(await queue(ana.client, "resolved"), []);
    assert.deepEqual(assertOk(await ana.client.rpc("admin_get_account", { p_account_id: bo.id }), "account"), []);
    assert.deepEqual(assertOk(await ana.client.rpc("admin_get_account_posts", { p_account_id: bo.id, p_limit: 10, p_offset: 0 }), "posts"), []);
    assert.deepEqual(assertOk(await ana.client.rpc("admin_search_accounts", { p_query: bo.handle }), "search"), []);
    assert.deepEqual(assertOk(await ana.client.rpc("admin_get_disabled_accounts", { p_limit: 10, p_offset: 0 }), "disabled"), []);

    assertDbError(await ana.client.rpc("admin_resolve_post_reports", { p_post_id: postId, p_action: "hide_post", p_note: null }), "42501", "non-admin resolves");
    assertDbError(await ana.client.rpc("admin_disable_account", { p_account_id: bo.id, p_reason: "because" }), "42501", "non-admin disables");
    assertDbError(await ana.client.rpc("admin_enable_account", { p_account_id: bo.id }), "42501", "non-admin enables");
    assert.equal((await postRow(postId)).hidden_at, null, "the post was not touched");
  });

  it("staff see true from am_i_site_admin", async () => {
    const staff = await sharedStaff();
    assert.equal(assertOk<boolean>(await staff.client.rpc("am_i_site_admin"), "am i staff"), true);
  });
});

// ---------- 2. Reporting ----------
describe("reporting a post", () => {
  it("a member can report someone else's post once; the reporter's identity stays out of the board", async () => {
    const author = await sharedAuthor();
    const reporter = await sharedReporter();
    const thread = await startThread(author, "Report round trip", "A post to report.");
    const post = (await visiblePosts(reporter.client, thread))[0].post_id;

    assertOk(await report(reporter, post, "harassment", "  rude to me  "), "first report");
    const { data } = await adminClient().from("board_post_reports").select("reason, details, status, reporter_id").eq("post_id", post);
    assert.equal(data?.length, 1);
    assert.equal(data?.[0].reason, "harassment");
    assert.equal(data?.[0].details, "rude to me", "details are trimmed");
    assert.equal(data?.[0].status, "open");

    assertDbError(await report(reporter, post, "spam"), "23505", "a second report by the same person");
    // Nothing about reports leaks into what members read.
    const json = JSON.stringify(await visiblePosts(author.client, thread));
    assert.ok(!json.includes(reporter.id) && !json.includes(reporter.handle), "the reporter is not in the thread data");
  });

  it("blank details are stored as null; a company can report too", async () => {
    const author = await sharedAuthor();
    const company = await createCompany();
    const thread = await startThread(author, "Company reports", "Hello.");
    const post = (await visiblePosts(company.client, thread))[0].post_id;
    assertOk(await report(company, post, "other", "   "), "company reports");
    const { data } = await adminClient().from("board_post_reports").select("details").eq("post_id", post).single();
    assert.equal(data?.details, null);
  });

  it("refuses: your own post, a post nobody can see, a made-up reason, 501-character details", async () => {
    const author = await sharedAuthor();
    const other = await sharedOther();
    const thread = await startThread(author, "Refusals", "Mine.");
    const post = (await visiblePosts(author.client, thread))[0].post_id;
    assertDbError(await report(author, post), "42501", "reporting your own post");
    assertDbError(await report(other, crypto.randomUUID()), "P0002", "an unknown post");
    assertDbError(await report(other, post, "rude"), "23514", "a reason that isn't one of the four");
    assertDbError(await report(other, post, "spam", "d".repeat(501)), "23514", "details over 500");
    assertOk(await report(other, post, "spam", "d".repeat(500)), "details of exactly 500 are fine");
  });

  it("an archived post can no longer be reported", async () => {
    const author = await sharedAuthor();
    const other = await sharedOther();
    const thread = await startThread(author, "Archived", "Opening.");
    const reply = await replyTo(author, thread, "Second post.");
    assertOk(await author.client.rpc("archive_my_board_post", { p_post_id: reply }), "author archives");
    assertDbError(await report(other, reply), "P0002", "reporting an archived post");
  });
});

// ---------- 3. The queue ----------
describe("the moderation queue", () => {
  it("groups reports by post and shows the real author of an alias post to staff only", async () => {
    const staff = await sharedStaff();
    const author = await sharedAuthor();
    const r1 = await createPerson();
    const r2 = await createPerson();
    const thread = await startThread(author, "Alias queue", "Opening.");
    const aliased = await replyTo(author, thread, "Spammy text under an alias.", true);
    assertOk(await report(r1, aliased, "spam", "ad"), "r1");
    assertOk(await report(r2, aliased, "inappropriate"), "r2");

    const mine = (await queue(staff.client)).filter((q) => q.post_id === aliased);
    assert.equal(mine.length, 1, "two reports on one post are ONE queue row");
    const row = mine[0];
    assert.equal(Number(row.report_count), 2);
    assert.equal(Number(row.open_count), 2);
    assert.equal(row.is_anonymous, true);
    assert.ok(row.alias, "the alias is shown");
    assert.equal(row.author_id, author.id, "the admin sees the real account behind the alias");
    assert.equal(row.author_handle, author.handle);
    assert.equal(row.thread_title, "Alias queue");
    assert.deepEqual(row.reports.map((r) => r.reporter_handle).sort(), [r1.handle, r2.handle].sort());
    assert.deepEqual(row.reports.map((r) => r.reason).sort(), ["inappropriate", "spam"]);

    // The board itself still hides the author from everyone else.
    // (Only the aliased post: the opening post was written under the author's own name.)
    const seenByOthers = JSON.stringify((await visiblePosts(r1.client, thread)).filter((p) => p.post_id === aliased));
    assert.ok(seenByOthers.includes(row.alias ?? "?"), "the alias is what members see");
    assert.ok(!seenByOthers.includes(author.id) && !seenByOthers.includes(author.handle), "members see only the alias");
  });

  it("pages are clamped to 1-50 and counted", async () => {
    const staff = await sharedStaff();
    const rows = await queue(staff.client, "open", 1, 0);
    assert.ok(rows.length <= 1, "limit 1 returns at most one row");
    assert.ok((await queue(staff.client, "open", 0, 0)).length <= 1, "limit 0 is raised to 1");
    assert.ok((await queue(staff.client, "open", 9999, 0)).length <= 50, "limit 9999 is cut to 50");
  });
});

// ---------- 4. Resolving ----------
describe("resolving reports", () => {
  it("dismiss closes the reports and leaves the post up", async () => {
    const staff = await sharedStaff();
    const author = await sharedAuthor();
    const reporter = await sharedReporter();
    const thread = await startThread(author, "Dismiss me", "Opening.");
    const post = await replyTo(author, thread, "Perfectly fine reply.");
    assertOk(await report(reporter, post, "spam"), "report");

    const closed = assertOk<number>(await staff.client.rpc("admin_resolve_post_reports", { p_post_id: post, p_action: "dismiss", p_note: "  looks fine  " }), "dismiss");
    assert.equal(closed, 1);
    assert.equal((await postRow(post)).hidden_at, null, "post still visible");
    const { data } = await adminClient().from("board_post_reports").select("status, resolved_by, resolved_at, resolution_note").eq("post_id", post).single();
    assert.equal(data?.status, "dismissed");
    assert.equal(data?.resolved_by, staff.id);
    assert.ok(data?.resolved_at);
    assert.equal(data?.resolution_note, "looks fine");

    assert.equal((await queue(staff.client)).some((q) => q.post_id === post), false, "gone from the open list");
    assert.equal((await queue(staff.client, "resolved")).some((q) => q.post_id === post), true, "on the resolved list");
    assertDbError(
      await staff.client.rpc("admin_resolve_post_reports", { p_post_id: post, p_action: "dismiss", p_note: null }),
      "P0002",
      "resolving again has nothing left to resolve",
    );
  });

  it("hide removes the post for every reader but keeps the row, with the moderator reason", async () => {
    const staff = await sharedStaff();
    const author = await sharedAuthor();
    const reporter = await sharedReporter();
    const thread = await startThread(author, "Hide a reply", "Opening.");
    const post = await replyTo(author, thread, "Buy my pills.");
    assertOk(await report(reporter, post, "spam"), "report");

    assertOk(await staff.client.rpc("admin_resolve_post_reports", { p_post_id: post, p_action: "hide_post", p_note: "spam" }), "hide");
    const after = await postRow(post);
    assert.ok(after.hidden_at, "the row is hidden...");
    assert.equal(after.hidden_reason, "removed_by_moderator");
    for (const reader of [author, reporter]) {
      assert.equal((await visiblePosts(reader.client, thread)).some((p) => p.post_id === post), false, "...for every reader, even the author");
    }
    const { data } = await adminClient().from("board_post_reports").select("status").eq("post_id", post).single();
    assert.equal(data?.status, "actioned");
  });

  it("hiding an opening post takes the whole thread; an already-hidden post keeps its first reason", async () => {
    const staff = await sharedStaff();
    const author = await sharedAuthor();
    const reporter = await sharedReporter();
    const thread = await startThread(author, "Hide the opener", "Bad opening.");
    const opener = (await visiblePosts(reporter.client, thread))[0].post_id;
    assertOk(await report(reporter, opener, "harassment"), "report the opener");
    assertOk(await staff.client.rpc("admin_resolve_post_reports", { p_post_id: opener, p_action: "hide_post", p_note: null }), "hide opener");
    const { data: threadRow } = await adminClient().from("board_threads").select("hidden_at, hidden_reason").eq("id", thread).single();
    assert.ok(threadRow?.hidden_at, "thread hidden");
    assert.equal(threadRow?.hidden_reason, "removed_by_moderator");
    const header = assertOk<unknown[]>(await reporter.client.rpc("get_board_thread", { p_thread_id: thread }), "header");
    assert.equal(header.length, 0, "members can no longer open it");

    // A post the AUTHOR archived first keeps that reason: report it before archiving, then archive, then hide.
    const thread2 = await startThread(author, "Keep the first reason", "Opening.");
    const reply = await replyTo(author, thread2, "Reply.");
    assertOk(await report(reporter, reply, "other"), "report the reply");
    assertOk(await author.client.rpc("archive_my_board_post", { p_post_id: reply }), "author archives");
    assertOk(await staff.client.rpc("admin_resolve_post_reports", { p_post_id: reply, p_action: "hide_post", p_note: null }), "hide an already archived post");
    assert.equal((await postRow(reply)).hidden_reason, "archived_by_author", "the original reason is kept");
  });

  it("refuses an unknown action (22023) and a note over 1000 characters (23514)", async () => {
    const staff = await sharedStaff();
    const author = await sharedAuthor();
    const reporter = await sharedReporter();
    const thread = await startThread(author, "Bad inputs", "Opening.");
    const post = await replyTo(author, thread, "Reply.");
    assertOk(await report(reporter, post), "report");
    assertDbError(await staff.client.rpc("admin_resolve_post_reports", { p_post_id: post, p_action: "delete", p_note: null }), "22023", "unknown action");
    assertDbError(await staff.client.rpc("admin_resolve_post_reports", { p_post_id: post, p_action: "dismiss", p_note: "n".repeat(1001) }), "23514", "note 1001");
    assertOk(await staff.client.rpc("admin_resolve_post_reports", { p_post_id: post, p_action: "dismiss", p_note: "n".repeat(1000) }), "note of exactly 1000");
  });
});

// ---------- 5. Accounts ----------
describe("disabling and enabling accounts", () => {
  it("disabling needs a reason, refuses staff, blocks posting and reporting at once, and enabling restores them", async () => {
    const staff = await sharedStaff();
    const otherStaff = await createPerson();
    await makeStaff(otherStaff);
    const bad = await createPerson();
    const victim = await createPerson();
    const thread = await startThread(victim, "Disable test", "Opening.");
    const post = (await visiblePosts(bad.client, thread))[0].post_id;

    assertDbError(await staff.client.rpc("admin_disable_account", { p_account_id: bad.id, p_reason: "   " }), "23514", "blank reason");
    assertDbError(await staff.client.rpc("admin_disable_account", { p_account_id: bad.id, p_reason: "r".repeat(1001) }), "23514", "reason over 1000");
    assertDbError(await staff.client.rpc("admin_disable_account", { p_account_id: bad.id, p_reason: null }), "23514", "no reason at all");
    assertDbError(await staff.client.rpc("admin_disable_account", { p_account_id: otherStaff.id, p_reason: "coup" }), "42501", "another staff account");
    assertDbError(await staff.client.rpc("admin_disable_account", { p_account_id: staff.id, p_reason: "oops" }), "42501", "yourself");
    assertDbError(await staff.client.rpc("admin_disable_account", { p_account_id: crypto.randomUUID(), p_reason: "ghost" }), "P0002", "unknown account");

    // Before: the account can post and report.
    await replyTo(bad, thread, "A normal reply."); // posts before (throws if refused)

    assertOk(await staff.client.rpc("admin_disable_account", { p_account_id: bad.id, p_reason: "  harassing members  " }), "disable");
    assertOk(await staff.client.rpc("admin_disable_account", { p_account_id: bad.id, p_reason: "again" }), "disabling twice is harmless");
    const { data: history } = await adminClient().from("account_disables").select("reason, disabled_by, enabled_at").eq("account_id", bad.id);
    assert.equal(history?.length, 1, "still one active row");
    assert.equal(history?.[0].reason, "harassing members");
    assert.equal(history?.[0].disabled_by, staff.id);
    assert.equal(history?.[0].enabled_at, null);

    assertDbError(await bad.client.rpc("create_board_post", { p_thread_id: thread, p_body: "x", p_anonymous: false }), "NL001", "a disabled account posts");
    assertDbError(await bad.client.rpc("create_board_thread", { p_category_slug: "collabs", p_title: "t", p_body: "b", p_anonymous: false }), "NL001", "starts a thread");
    assertDbError(await report(bad, post), "NL001", "a disabled account reports");

    const listed = assertOk<{ account_id: string; disabled_reason: string }[]>(
      await staff.client.rpc("admin_get_disabled_accounts", { p_limit: 50, p_offset: 0 }),
      "disabled list",
    );
    assert.equal(listed.find((a) => a.account_id === bad.id)?.disabled_reason, "harassing members");

    assertOk(await staff.client.rpc("admin_enable_account", { p_account_id: bad.id }), "enable");
    await replyTo(bad, thread, "Back again."); // posts after being enabled
    const { data: after } = await adminClient().from("account_disables").select("enabled_at, enabled_by").eq("account_id", bad.id).single();
    assert.ok(after?.enabled_at, "the history row is kept, marked enabled");
    assert.equal(after?.enabled_by, staff.id);
    assertDbError(await staff.client.rpc("admin_enable_account", { p_account_id: bad.id }), "P0002", "enabling an account that is not disabled");

    // And it can be disabled a second time: history now has two rows.
    assertOk(await staff.client.rpc("admin_disable_account", { p_account_id: bad.id, p_reason: "second time" }), "disable again");
    const { data: two } = await adminClient().from("account_disables").select("id").eq("account_id", bad.id);
    assert.equal(two?.length, 2);
  });

  it("admin_get_account shows counts and no email; admin_get_account_posts shows hidden and alias posts", async () => {
    const staff = await sharedStaff();
    const target = await createPerson();
    const reporter = await sharedReporter();
    const thread = await startThread(target, "Account page", "Opening.");
    const aliased = await replyTo(target, thread, "Under an alias.", true);
    const archived = await replyTo(target, thread, "Soon archived.");
    assertOk(await target.client.rpc("archive_my_board_post", { p_post_id: archived }), "archive");
    assertOk(await report(reporter, aliased, "spam"), "report");

    const rows = assertOk<Record<string, unknown>[]>(await staff.client.rpc("admin_get_account", { p_account_id: target.id }), "account");
    assert.equal(rows.length, 1);
    const acct = rows[0];
    assert.equal(acct.handle, target.handle);
    assert.equal(Number(acct.post_count), 3);
    assert.equal(Number(acct.reports_against), 1);
    assert.equal(Number(acct.open_reports_against), 1);
    assert.equal(acct.is_disabled, false);
    assert.equal(acct.is_admin, false);
    assert.ok(!JSON.stringify(rows).includes(target.email), "no email in the account data");
    assert.ok(!Object.keys(acct).some((k) => /email/i.test(k)), "no email column");

    const posts = assertOk<{ post_id: string; alias: string | null; hidden_reason: string | null; report_count: number }[]>(
      await staff.client.rpc("admin_get_account_posts", { p_account_id: target.id, p_limit: 50, p_offset: 0 }),
      "account posts",
    );
    assert.equal(posts.length, 3);
    assert.ok(posts.find((p) => p.post_id === aliased)?.alias, "the alias post is listed with its alias");
    assert.equal(Number(posts.find((p) => p.post_id === aliased)?.report_count), 1);
    assert.equal(posts.find((p) => p.post_id === archived)?.hidden_reason, "archived_by_author", "archived posts are listed too");
  });

  it("search finds an account by part of its handle, case-insensitively, and treats % as plain text", async () => {
    const staff = await sharedStaff();
    const target = await createPerson();
    const found = assertOk<{ account_id: string }[]>(await staff.client.rpc("admin_search_accounts", { p_query: target.handle.toUpperCase() }), "search");
    assert.ok(found.some((a) => a.account_id === target.id));
    const wild = assertOk<unknown[]>(await staff.client.rpc("admin_search_accounts", { p_query: "%" }), "wildcard search");
    assert.equal(wild.length, 0, "a percent sign matches nothing, it is not a wildcard");
    assert.deepEqual(assertOk(await staff.client.rpc("admin_search_accounts", { p_query: "   " }), "blank search"), []);
  });

  it("deleting an account removes its disable history and its reports", async () => {
    const staff = await sharedStaff();
    const doomed = await createPerson();
    const author = await sharedAuthor();
    const thread = await startThread(author, "Cascade", "Opening.");
    const post = (await visiblePosts(doomed.client, thread))[0].post_id;
    assertOk(await report(doomed, post), "doomed reports");
    assertOk(await staff.client.rpc("admin_disable_account", { p_account_id: doomed.id, p_reason: "test" }), "disable");
    const { error } = await adminClient().auth.admin.deleteUser(doomed.id);
    assert.equal(error, null, "the account can be deleted");
    const { data: reports } = await adminClient().from("board_post_reports").select("id").eq("reporter_id", doomed.id);
    const { data: disables } = await adminClient().from("account_disables").select("id").eq("account_id", doomed.id);
    assert.equal(reports?.length, 0);
    assert.equal(disables?.length, 0);
  });
});
