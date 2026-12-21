// Integration tests for migration 0044: admin_get_dashboard(), the one read-only function behind the admin Overview page.
// Run with `npm run test:integration -- admin-dashboard` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. Only staff get the document: anon can't call it (no privilege), a normal person and a company get NULL.
//   2. It is COUNTS only: the whole JSON never contains a member's id, handle, name or email, or any post text.
//   3. The numbers follow the data: a new account raises `accounts` and today's daily count, a new post raises the
//      board counts and its category, an open report shows in the queue count and drops when it is resolved.
//   4. The daily series is always 14 days long, oldest first, zero-filled.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser, shared } from "./helpers/users.ts";
import { assertNoPrivilege, assertOk } from "./helpers/expect.ts";
import { parseDashboard } from "../../src/lib/admin-dashboard.ts";

const threadIds: string[] = [];
after(async () => {
  await cleanupUsers();
  const admin = adminClient();
  if (threadIds.length > 0) {
    await admin.from("board_posts").delete().in("thread_id", threadIds);
    await admin.from("board_aliases").delete().in("thread_id", threadIds);
    await admin.from("board_threads").delete().in("id", threadIds);
  }
});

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

const dashboard = async (who: TestUser) => {
  const raw = assertOk<unknown>(await who.client.rpc("admin_get_dashboard"), `${who.handle} reads the dashboard`);
  return { raw, parsed: parseDashboard(raw) };
};

describe("who can read the dashboard", () => {
  it("a stranger (not signed in) can't call it at all", async () => {
    assertNoPrivilege(await anonClient().rpc("admin_get_dashboard"), "anon reads the dashboard");
  });

  it("a normal person and a company get NULL (not staff)", async () => {
    for (const who of [await createPerson(), await createCompany()]) {
      const { raw } = await dashboard(who);
      assert.equal(raw, null, `${who.handle} must get nothing`);
    }
  });

  it("staff get a document the page's parser accepts, with a 14-day oldest-first series", async () => {
    const staff = await sharedStaff();
    const { raw, parsed } = await dashboard(staff);
    assert.ok(parsed, `the parser must accept the document: ${JSON.stringify(raw).slice(0, 200)}`);
    assert.equal(parsed.daily.length, 14);
    const days = parsed.daily.map((d) => d.day);
    assert.deepEqual([...days].sort(), days, "oldest first");
    assert.equal(new Set(days).size, 14, "14 different days");
    assert.ok(parsed.categories.length >= 10, "the ten board categories are listed");
  });
});

describe("what is in the document", () => {
  it("is counts only: no id, handle, name or email of a member appears anywhere in it", async () => {
    const staff = await sharedStaff();
    const other = await createPerson();
    const { raw } = await dashboard(staff);
    const json = JSON.stringify(raw);
    for (const secret of [staff.id, staff.handle, staff.email, other.id, other.handle, other.email]) {
      assert.ok(!json.includes(secret), `the dashboard must not contain ${secret}`);
    }
  });

  it("follows the data: new accounts, posts and open reports change the numbers", async () => {
    const staff = await sharedStaff();
    const before = (await dashboard(staff)).parsed;
    assert.ok(before);

    const author = await createPerson();
    const reporter = await createPerson();
    const threadId = assertOk<string>(
      await author.client.rpc("create_board_thread", {
        p_category_slug: "collabs", p_title: "Dashboard count test", p_body: "Counting this post", p_anonymous: false,
      }),
      "author starts a thread",
    );
    threadIds.push(threadId);
    const posts = assertOk<{ post_id: string }[]>(
      await author.client.rpc("get_board_posts", { p_thread_id: threadId, p_limit: 10, p_offset: 0 }),
      "read the opening post",
    );
    assertOk(await reporter.client.rpc("report_board_post", { p_post_id: posts[0].post_id, p_reason: "spam", p_details: null }), "report it");

    const after1 = (await dashboard(staff)).parsed;
    assert.ok(after1);
    assert.equal(after1.accounts.people, before.accounts.people + 2, "two new people (the author and the reporter)");
    assert.equal(after1.accounts.new7d, before.accounts.new7d + 2);
    assert.equal(after1.board.threads, before.board.threads + 1);
    assert.equal(after1.board.posts, before.board.posts + 1);
    assert.equal(after1.board.posts24h, before.board.posts24h + 1);
    assert.equal(after1.moderation.openReports, before.moderation.openReports + 1, "one reported post");
    const todayBefore = before.daily[13];
    const todayAfter = after1.daily[13];
    assert.equal(todayAfter.posts, todayBefore.posts + 1, "today's bar counts the post");
    assert.equal(todayAfter.accounts, todayBefore.accounts + 2, "today's bar counts the accounts");
    const collabsBefore = before.categories.find((c) => c.slug === "collabs");
    const collabsAfter = after1.categories.find((c) => c.slug === "collabs");
    assert.ok(collabsBefore && collabsAfter);
    assert.equal(collabsAfter.posts7d, collabsBefore.posts7d + 1);

    // Resolving the report takes it out of the open count.
    assertOk(await staff.client.rpc("admin_resolve_post_reports", { p_post_id: posts[0].post_id, p_action: "dismiss", p_note: null }), "dismiss");
    const after2 = (await dashboard(staff)).parsed;
    assert.ok(after2);
    assert.equal(after2.moderation.openReports, before.moderation.openReports, "the dismissed report no longer counts");
  });

  it("a disabled account counts once, and enabling it takes it off", async () => {
    const staff = await sharedStaff();
    const target = await createPerson();
    const before = (await dashboard(staff)).parsed;
    assert.ok(before);
    assertOk(await staff.client.rpc("admin_disable_account", { p_account_id: target.id, p_reason: "dashboard test" }), "disable");
    assert.equal((await dashboard(staff)).parsed?.accounts.disabled, before.accounts.disabled + 1);
    assertOk(await staff.client.rpc("admin_enable_account", { p_account_id: target.id }), "enable");
    assert.equal((await dashboard(staff)).parsed?.accounts.disabled, before.accounts.disabled);
  });
});
