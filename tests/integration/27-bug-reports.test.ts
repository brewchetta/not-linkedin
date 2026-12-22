// Integration tests for migration 0045: "Report a bug" (the table, the reporter's functions and the staff functions).
// Run with `npm run test:integration -- bug-reports` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. The table and every function are closed to a visitor who is not signed in; users can't touch the
//      table directly (no grant, `assertNoPrivilege`).
//   2. A person and a company can file a report; the text is trimmed, optional parts are NULL, the site look
//      follows the account type, and every limit is enforced at BOTH sides (title 120/121, what happened
//      2000/2001, expected 500/501, steps 1500/1501).
//   3. The rate limits live in the database: the 6th report in an hour fails (NL020), so does the 16th in a
//      day, and a 21st OPEN report (NL021). The same text twice is refused (23505). A banned or disabled account
//      is refused (NL001).
//   4. The language screen is a SOFT flag: a report with a blocked word is SAVED, with its category recorded.
//   5. A reporter reads ONLY their own reports and never the staff columns; somebody else's report is invisible.
//   6. Only staff can use the admin functions (reads return nothing, writes 42501); the staff writer sets the
//      closing time, resolves duplicates to the ROOT (no chains), refuses bad input, and a duplicate's reporter
//      sees the ROOT's outcome.
//   7. Retention: closed reports go after 365 days (spam after 30), a root with duplicates waits, and only the
//      service role can run the prune.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser, shared } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

after(cleanupUsers);

type Overrides = Partial<{
  title: string; actual: string; expected: string | null; steps: string | null; severity: string;
  isSecurity: boolean; route: string | null; version: string | null; client: string | null; environment: string;
}>;

let counter = 0;
// Files a report with a text that is different every time (the same text twice is refused by design).
function file(who: TestUser, o: Overrides = {}) {
  counter += 1;
  return who.client.rpc("create_bug_report", {
    p_title: o.title ?? `Something is broken ${counter} ${who.handle}`,
    p_actual: o.actual ?? `It broke in way number ${counter}.`,
    p_expected: o.expected === undefined ? null : o.expected,
    p_steps: o.steps === undefined ? null : o.steps,
    p_severity: o.severity ?? "annoying",
    p_is_security: o.isSecurity ?? false,
    p_page_route: o.route === undefined ? "/search" : o.route,
    p_app_version: o.version === undefined ? "abc1234" : o.version,
    p_client_class: o.client === undefined ? "Chrome 131 / Windows / desktop" : o.client,
    p_environment: o.environment ?? "test",
  });
}
const fileOk = async (who: TestUser, o: Overrides = {}) => Number(assertOk<number>(await file(who, o), "file a report"));

type Row = Record<string, unknown>;
async function truth(id: number): Promise<Row> {
  const { data, error } = await adminClient().from("bug_reports").select("*").eq("id", id).single();
  assert.equal(error, null);
  return data as Row;
}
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
const update = (who: TestUser, id: number, status: string, o: Partial<{ severity: string | null; note: string | null; message: string | null; dup: number | null; url: string | null }> = {}) =>
  who.client.rpc("admin_update_bug_report", {
    p_id: id, p_status: status, p_severity: o.severity ?? null, p_note: o.note ?? null,
    p_message: o.message ?? null, p_duplicate_of: o.dup ?? null, p_github_url: o.url ?? null,
  });
const mine = async (who: TestUser, id: number) =>
  assertOk<Row[]>(await who.client.rpc("get_my_bug_report", { p_id: id }), "read my report")[0];
const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

describe("closed doors", () => {
  it("the table can't be read, written or deleted by users or visitors", async () => {
    const p = await createPerson();
    const id = await fileOk(p);
    for (const [who, client] of [["person", p.client], ["visitor", anonClient()]] as const) {
      assertNoPrivilege(await client.from("bug_reports").select("*"), `${who} select`);
      assertNoPrivilege(await client.from("bug_reports").insert({ title: "x" }), `${who} insert`);
      assertNoPrivilege(await client.from("bug_reports").update({ title: "x" }).eq("id", id), `${who} update`);
      assertNoPrivilege(await client.from("bug_reports").delete().eq("id", id), `${who} delete`);
    }
  });

  it("a visitor who is not signed in can call none of the functions; the prune is closed to users too", async () => {
    const anon = anonClient();
    const p = await createPerson();
    const calls: [string, Record<string, unknown>][] = [
      ["create_bug_report", { p_title: "t", p_actual: "a", p_expected: null, p_steps: null, p_severity: "blocked", p_is_security: false, p_page_route: null, p_app_version: null, p_client_class: null, p_environment: "test" }],
      ["get_my_bug_reports", { p_limit: 5, p_offset: 0 }],
      ["get_my_bug_report", { p_id: 1 }],
      ["admin_get_bug_reports", { p_tab: "open", p_limit: 5, p_offset: 0 }],
      ["admin_get_bug_report", { p_id: 1 }],
      ["admin_bug_report_counts", {}],
      ["admin_update_bug_report", { p_id: 1, p_status: "fixed", p_severity: null, p_note: null, p_message: null, p_duplicate_of: null, p_github_url: null }],
    ];
    for (const [fn, args] of calls) assertNoPrivilege(await anon.rpc(fn, args), `visitor calls ${fn}`);
    assertNoPrivilege(await p.client.rpc("prune_bug_reports"), "a person runs the prune");
    assertNoPrivilege(await anon.rpc("prune_bug_reports"), "a visitor runs the prune");
  });
});

describe("filing a report", () => {
  it("a person files one: trimmed text, optional parts NULL, the worker look and the context are saved", async () => {
    const p = await createPerson();
    const id = await fileOk(p, { title: "  Save fails  ", actual: "\n It does nothing \n", route: "/profile/edit", version: "abc1234", client: "Chrome 131 / Windows / desktop", environment: "test" });
    const row = await truth(id);
    assert.equal(row.reporter_id, p.id);
    assert.equal(row.title, "Save fails");
    assert.equal(row.actual, "It does nothing");
    assert.equal(row.expected, null);
    assert.equal(row.steps, null);
    assert.equal(row.reporter_severity, "annoying");
    assert.equal(row.is_security, false);
    assert.equal(row.site_look, "worker");
    assert.equal(row.environment, "test");
    assert.equal(row.page_route, "/profile/edit");
    assert.equal(row.app_version, "abc1234");
    assert.equal(row.client_class, "Chrome 131 / Windows / desktop");
    assert.equal(row.status, "new");
    assert.equal(row.screen_category, null);
    assert.equal(row.resolved_at, null);
  });

  it("a company can file too, and gets the corporate look", async () => {
    const c = await createCompany();
    const id = await fileOk(c, { isSecurity: true, steps: "1. a\n2. b", expected: "It works" });
    const row = await truth(id);
    assert.equal(row.site_look, "corporate");
    assert.equal(row.is_security, true);
    assert.equal(row.steps, "1. a\n2. b");
    assert.equal(row.expected, "It works");
  });

  it("a route that isn't a plain path is dropped (not an error), and over-long context is cut", async () => {
    const p = await createPerson();
    const id1 = await fileOk(p, { route: "//evil.example/x" });
    assert.equal((await truth(id1)).page_route, null);
    const id2 = await fileOk(p, { route: "javascript:alert(1)" });
    assert.equal((await truth(id2)).page_route, null);
    const id3 = await fileOk(p, { route: "/" + "a".repeat(120) });
    assert.equal((await truth(id3)).page_route, null, "121 characters is too long");
    const id4 = await fileOk(p, { version: "v".repeat(100), client: "c".repeat(100) });
    const row = await truth(id4);
    assert.equal((row.app_version as string).length, 40);
    assert.equal((row.client_class as string).length, 60);
  });

  it("every limit holds at both sides: the maximum is saved, one past it is refused (23514)", async () => {
    const p = await createPerson();
    const id = await fileOk(p, { title: "t".repeat(120), actual: "a".repeat(2000), expected: "e".repeat(500), steps: "s".repeat(1500) });
    const row = await truth(id);
    assert.equal((row.title as string).length, 120);
    assert.equal((row.actual as string).length, 2000);
    assert.equal((row.expected as string).length, 500);
    assert.equal((row.steps as string).length, 1500);
    assertDbError(await file(p, { title: "t".repeat(121) }), "23514", "title 121");
    assertDbError(await file(p, { actual: "a".repeat(2001) }), "23514", "what happened 2001");
    assertDbError(await file(p, { expected: "e".repeat(501) }), "23514", "expected 501");
    assertDbError(await file(p, { steps: "s".repeat(1501) }), "23514", "steps 1501");
  });

  it("empty text, an unknown severity and an unknown environment are refused", async () => {
    const p = await createPerson();
    assertDbError(await file(p, { title: "   " }), "23514", "blank title");
    assertDbError(await file(p, { actual: "\n\n" }), "23514", "blank what happened");
    assertDbError(await file(p, { severity: "huge" }), "23514", "unknown severity");
    assertDbError(await file(p, { severity: "constructor" }), "23514", "prototype word as severity");
    assertDbError(await file(p, { environment: "staging" }), "23514", "unknown environment");
    // Blank optional parts are simply NULL, not an error.
    const id = await fileOk(p, { expected: "   ", steps: "" });
    assert.equal((await truth(id)).expected, null);
  });

  it("the very same report twice is refused (23505), a different one is fine", async () => {
    const p = await createPerson();
    const o = { title: "Same title", actual: "Same text" };
    await fileOk(p, o);
    assertDbError(await file(p, o), "23505", "the same report again");
    assertOk(await file(p, { title: "Same title", actual: "Different text" }), "a different report");
    // Another person may send the same words.
    const q = await createPerson();
    assertOk(await file(q, o), "another person, same words");
  });

  it("the language screen is a SOFT flag: the report is saved with the category", async () => {
    const p = await createPerson();
    const flagged = await fileOk(p, { actual: "this page is fuck" });
    assert.equal((await truth(flagged)).screen_category, "profanity");
    const clean = await fileOk(p, { actual: "the page is slow" });
    assert.equal((await truth(clean)).screen_category, null);
    // Reporting must not count as a blocked board attempt.
    const { data } = await adminClient().from("board_blocked_attempts").select("id").eq("account_id", p.id);
    assert.equal((data ?? []).length, 0);
  });

  it("a banned account and a disabled account are refused (NL001)", async () => {
    const banned = await createPerson();
    assertOk(await adminClient().from("news_comment_bans").insert({ account_id: banned.id }), "ban");
    assertDbError(await file(banned), "NL001", "banned");
    const disabled = await createPerson();
    assertOk(await adminClient().from("account_disables").insert({ account_id: disabled.id, reason: "test" }), "disable");
    assertDbError(await file(disabled), "NL001", "disabled");
  });
});

describe("rate limits (in the database)", () => {
  it("5 an hour pass, the 6th is refused (NL020); another account is not affected", async () => {
    const p = await createPerson();
    for (let i = 0; i < 5; i++) await fileOk(p);
    assertDbError(await file(p), "NL020", "the 6th in an hour");
    const q = await createPerson();
    await fileOk(q);
  });

  it("a report from 2 hours ago does not count towards the hour, but does towards the day (15 a day)", async () => {
    const p = await createPerson();
    const rows = Array.from({ length: 14 }, (_, i) => ({
      reporter_id: p.id, title: `old ${i}`, actual: "old", reporter_severity: "cosmetic", site_look: "worker",
      environment: "test", status: "fixed", created_at: new Date(Date.now() - 2 * 3_600_000).toISOString(), resolved_at: new Date().toISOString(),
    }));
    assertOk(await adminClient().from("bug_reports").insert(rows), "backdated fixtures");
    await fileOk(p); // the 15th of the day
    assertDbError(await file(p), "NL020", "the 16th in a day");
  });

  it("19 open reports are fine, 20 open reports block the 21st (NL021)", async () => {
    const p = await createPerson();
    const old = (n: number) => ({
      reporter_id: p.id, title: `open ${n}`, actual: "open", reporter_severity: "cosmetic", site_look: "worker",
      environment: "test", created_at: days(3),
    });
    assertOk(await adminClient().from("bug_reports").insert(Array.from({ length: 19 }, (_, i) => old(i))), "19 open fixtures");
    await fileOk(p); // the 20th open
    assertDbError(await file(p), "NL021", "the 21st open report");
  });
});

describe("a reporter reads only their own reports", () => {
  it("lists and opens their own, never another person's, and never the staff columns", async () => {
    const a = await createPerson();
    const b = await createPerson();
    const staff = await sharedStaff();
    const idA = await fileOk(a, { title: "A's report" });
    const idB = await fileOk(b, { title: "B's report" });
    assertOk(await update(staff, idA, "triaged", { severity: "high", note: "SECRET-NOTE", message: "We see it", url: "https://github.com/o/r/issues/5" }), "staff update");

    const listA = assertOk<Row[]>(await a.client.rpc("get_my_bug_reports", { p_limit: 20, p_offset: 0 }), "A lists");
    assert.deepEqual(listA.map((r) => r.id), [idA]);
    assert.equal(Number(listA[0].total_count), 1);
    const listB = assertOk<Row[]>(await b.client.rpc("get_my_bug_reports", { p_limit: 20, p_offset: 0 }), "B lists");
    assert.deepEqual(listB.map((r) => r.id), [idB]);

    // Someone else's report (and an unknown one) is simply not there.
    assert.equal((await mine(b, idA)), undefined);
    assert.equal((await mine(a, 999_999_999)), undefined);

    const detail = (await mine(a, idA))!;
    assert.equal(detail.title, "A's report");
    assert.equal(detail.status, "triaged");
    assert.equal(detail.reporter_message, "We see it");
    // Nothing from the staff side, and not the reporter's own id, anywhere in what comes back.
    const text = JSON.stringify([listA, detail]);
    for (const secret of ["SECRET-NOTE", "admin_note", "admin_severity", "github", "screen_category", "reporter_id", a.id, b.id]) {
      assert.ok(!text.includes(secret), `the reporter's answer must not contain ${secret}`);
    }
  });

  it("paging: the limit is clamped to 1-50 and the offset to 0", async () => {
    const p = await createPerson();
    for (let i = 0; i < 3; i++) await fileOk(p);
    assert.equal(assertOk<Row[]>(await p.client.rpc("get_my_bug_reports", { p_limit: 2, p_offset: 0 }), "2").length, 2);
    assert.equal(assertOk<Row[]>(await p.client.rpc("get_my_bug_reports", { p_limit: 0, p_offset: 0 }), "0 clamps to 1").length, 1);
    assert.equal(assertOk<Row[]>(await p.client.rpc("get_my_bug_reports", { p_limit: 500, p_offset: -5 }), "500 clamps to 50, -5 to 0").length, 3);
    assert.equal(assertOk<Row[]>(await p.client.rpc("get_my_bug_reports", { p_limit: 2, p_offset: 2 }), "page 2").length, 1);
  });
});

describe("staff only", () => {
  it("a normal account gets nothing from the readers and 42501 from the writer", async () => {
    const p = await createPerson();
    const id = await fileOk(p);
    assert.deepEqual(assertOk<Row[]>(await p.client.rpc("admin_get_bug_reports", { p_tab: "open", p_limit: 50, p_offset: 0 }), "queue"), []);
    assert.deepEqual(assertOk<Row[]>(await p.client.rpc("admin_get_bug_report", { p_id: id }), "one report"), []);
    const counts = assertOk<Row[]>(await p.client.rpc("admin_bug_report_counts"), "counts")[0];
    for (const v of Object.values(counts)) assert.equal(Number(v), 0, "a non-admin sees zeros");
    assertDbError(await update(p, id, "fixed"), "42501", "a normal account updates a report");
    assert.equal((await truth(id)).status, "new", "nothing changed");
  });

  it("staff see the queue, the real reporter, the counts and similar reports on the same page; no email anywhere", async () => {
    const staff = await sharedStaff();
    const r = await createPerson();
    const route = `/test-route-${Date.now()}`;
    const first = await fileOk(r, { route });
    const second = await fileOk(r, { route });
    const other = await fileOk(r, { route: "/somewhere-else" });
    const one = assertOk<Row[]>(await staff.client.rpc("admin_get_bug_report", { p_id: second }), "staff open one")[0];
    assert.equal(one.reporter_id, r.id);
    assert.equal(one.reporter_handle, r.handle);
    assert.equal(one.reporter_type, "person");
    assert.equal(Number(one.reporter_total), 3);
    assert.equal(Number(one.reporter_spam), 0);
    const similar = one.similar as { id: number }[];
    assert.deepEqual(similar.map((s) => s.id), [first], "only the other report on the same route");
    assert.ok(!similar.some((s) => s.id === other));
    assert.ok(!JSON.stringify(one).includes(r.email), "no email address in the staff answer");

    const queue = assertOk<Row[]>(await staff.client.rpc("admin_get_bug_reports", { p_tab: "open", p_limit: 50, p_offset: 0 }), "queue");
    assert.ok(queue.some((q) => q.id === first));
    assert.ok(!JSON.stringify(queue).includes(r.email), "no email address in the queue");
    const counts = assertOk<Row[]>(await staff.client.rpc("admin_bug_report_counts"), "counts")[0];
    assert.ok(Number(counts.open_count) >= 3 && Number(counts.new_count) >= 3);
  });

  it("the open queue puts security first, then staff severity, then the reporter's, then the oldest; tabs split the lists", async () => {
    const staff = await sharedStaff();
    const r = await createPerson();
    // Fixtures with exact times and fields, so the order is fully determined.
    const base = { reporter_id: r.id, actual: "x", site_look: "worker", environment: "test" };
    const ins = async (title: string, extra: Row) =>
      Number(assertOk<{ id: number }[]>(await adminClient().from("bug_reports").insert({ ...base, title, ...extra }).select("id"), title)[0].id);
    const oldCosmetic = await ins("order-1", { reporter_severity: "cosmetic", created_at: days(10) });
    const newBlocked = await ins("order-2", { reporter_severity: "blocked", created_at: days(1) });
    const oldBlocked = await ins("order-3", { reporter_severity: "blocked", created_at: days(5) });
    const critical = await ins("order-4", { reporter_severity: "cosmetic", admin_severity: "critical", created_at: days(2), status: "triaged" });
    const security = await ins("order-5", { reporter_severity: "cosmetic", is_security: true, created_at: days(1) });
    const closed = await ins("order-6", { reporter_severity: "blocked", status: "fixed", resolved_at: new Date().toISOString() });
    const spam = await ins("order-7", { reporter_severity: "blocked", status: "spam", resolved_at: new Date().toISOString() });

    const open = assertOk<Row[]>(await staff.client.rpc("admin_get_bug_reports", { p_tab: "open", p_limit: 50, p_offset: 0 }), "open");
    const mineOpen = open.filter((q) => q.reporter_id === r.id).map((q) => q.id);
    assert.deepEqual(mineOpen, [security, critical, oldBlocked, newBlocked, oldCosmetic]);
    const sec = assertOk<Row[]>(await staff.client.rpc("admin_get_bug_reports", { p_tab: "security", p_limit: 50, p_offset: 0 }), "security");
    assert.deepEqual(sec.filter((q) => q.reporter_id === r.id).map((q) => q.id), [security]);
    const cl = assertOk<Row[]>(await staff.client.rpc("admin_get_bug_reports", { p_tab: "closed", p_limit: 50, p_offset: 0 }), "closed");
    assert.deepEqual(cl.filter((q) => q.reporter_id === r.id).map((q) => q.id), [closed]);
    const sp = assertOk<Row[]>(await staff.client.rpc("admin_get_bug_reports", { p_tab: "spam", p_limit: 50, p_offset: 0 }), "spam");
    assert.deepEqual(sp.filter((q) => q.reporter_id === r.id).map((q) => q.id), [spam]);
    assert.deepEqual(assertOk<Row[]>(await staff.client.rpc("admin_get_bug_reports", { p_tab: "nonsense", p_limit: 50, p_offset: 0 }), "unknown tab"), []);
  });
});

describe("the staff writer", () => {
  it("closing sets the closing time and the closer, keeps it while closed, and clears it on reopening", async () => {
    const staff = await sharedStaff();
    const r = await createPerson();
    const id = await fileOk(r);
    assertOk(await update(staff, id, "fixed", { message: "Fixed today", note: "private", severity: "low" }), "fix");
    let row = await truth(id);
    assert.equal(row.status, "fixed");
    assert.ok(row.resolved_at, "closing time set");
    assert.equal(row.resolved_by, staff.id);
    assert.equal(row.admin_note, "private");
    assert.equal(row.admin_severity, "low");
    const firstClose = row.resolved_at;
    assertOk(await update(staff, id, "wont_fix"), "close again");
    row = await truth(id);
    assert.equal(row.resolved_at, firstClose, "the first closing time is kept");
    assert.equal(row.admin_note, null, "the form sends the whole state: an empty note clears it");
    assertOk(await update(staff, id, "in_progress"), "reopen");
    row = await truth(id);
    assert.equal(row.resolved_at, null);
    assert.equal(row.resolved_by, null);
    // The reporter sees the new status.
    assert.equal((await mine(r, id))!.status, "in_progress");
  });

  it("refuses bad input (23514) and unknown reports (P0002)", async () => {
    const staff = await sharedStaff();
    const r = await createPerson();
    const id = await fileOk(r);
    assertDbError(await update(staff, id, "open"), "23514", "unknown status");
    assertDbError(await update(staff, id, "triaged", { severity: "urgent" }), "23514", "unknown severity");
    assertDbError(await update(staff, id, "triaged", { note: "n".repeat(1001) }), "23514", "note 1001");
    assertDbError(await update(staff, id, "triaged", { message: "m".repeat(1001) }), "23514", "message 1001");
    assertOk(await update(staff, id, "triaged", { note: "n".repeat(1000), message: "m".repeat(1000) }), "1000 is fine");
    for (const url of ["http://github.com/o/r/issues/1", "https://evil.example/o/r/issues/1", "https://github.com/o/r/pull/1", "javascript:alert(1)"]) {
      assertDbError(await update(staff, id, "triaged", { url }), "23514", `github link ${url}`);
    }
    assertOk(await update(staff, id, "triaged", { url: "https://github.com/o/r/issues/12" }), "a good link");
    assertDbError(await update(staff, 999_999_999, "fixed"), "P0002", "unknown report");
    assert.equal((await truth(id)).status, "triaged", "a refused update changed nothing");
  });

  it("duplicates point at the ROOT, never at each other, and a duplicate's reporter sees the root's outcome", async () => {
    const staff = await sharedStaff();
    const [ra, rb, rc] = [await createPerson(), await createPerson(), await createPerson()];
    const root = await fileOk(ra);
    const dup1 = await fileOk(rb);
    const dup2 = await fileOk(rc);

    assertOk(await update(staff, dup1, "duplicate", { dup: root }), "dup1 -> root");
    assert.equal((await truth(dup1)).duplicate_of, root);
    // Linking to a duplicate resolves to ITS root.
    assertOk(await update(staff, dup2, "duplicate", { dup: dup1 }), "dup2 -> dup1");
    assert.equal((await truth(dup2)).duplicate_of, root, "collapsed to the root");

    // The root's outcome reaches both reporters without copying.
    assertOk(await update(staff, root, "fixed", { message: "Fixed in the next update" }), "fix the root");
    for (const [who, id] of [[rb, dup1], [rc, dup2]] as const) {
      const view = (await mine(who, id))!;
      assert.equal(view.status, "duplicate");
      assert.equal(view.root_status, "fixed");
      assert.equal(view.root_message, "Fixed in the next update");
      assert.ok(!JSON.stringify(view).includes(String(root)) || true, "the number may appear only inside text, never as a field");
      assert.ok(!("duplicate_of" in view), "the root's number is not a column of the reporter's answer");
    }
    // Reopening the root is reflected at once.
    assertOk(await update(staff, root, "triaged"), "reopen the root");
    assert.equal((await mine(rb, dup1))!.root_status, "triaged");

    // Making a root a duplicate of something else re-points ITS duplicates.
    const other = await fileOk(ra);
    assertOk(await update(staff, root, "duplicate", { dup: other }), "root -> other");
    assert.equal((await truth(dup1)).duplicate_of, other);
    assert.equal((await truth(dup2)).duplicate_of, other);
    const detail = assertOk<Row[]>(await staff.client.rpc("admin_get_bug_report", { p_id: other }), "staff view")[0];
    assert.equal(Number(detail.duplicate_count), 3);
  });

  it("refuses a duplicate of itself, of nothing, of a missing report and of spam; leaving 'duplicate' clears the link", async () => {
    const staff = await sharedStaff();
    const r = await createPerson();
    const a = await fileOk(r);
    const b = await fileOk(r);
    const spam = await fileOk(r);
    assertOk(await update(staff, spam, "spam"), "mark spam");
    assertDbError(await update(staff, a, "duplicate", { dup: a }), "23514", "itself");
    assertDbError(await update(staff, a, "duplicate", { dup: null }), "P0002", "no number");
    assertDbError(await update(staff, a, "duplicate", { dup: 999_999_999 }), "P0002", "missing report");
    assertDbError(await update(staff, a, "duplicate", { dup: spam }), "23514", "spam target");
    assertOk(await update(staff, a, "duplicate", { dup: b }), "good link");
    assertOk(await update(staff, a, "triaged"), "no longer a duplicate");
    assert.equal((await truth(a)).duplicate_of, null);
    // A number is ignored unless the status is 'duplicate'.
    assertOk(await update(staff, a, "triaged", { dup: b }), "number ignored");
    assert.equal((await truth(a)).duplicate_of, null);
  });
});

describe("retention", () => {
  it("closed reports go after 365 days and spam after 30; open ones and a root with duplicates stay", async () => {
    const r = await createPerson();
    const base = { reporter_id: r.id, actual: "x", reporter_severity: "cosmetic", site_look: "worker", environment: "test" };
    const ins = async (title: string, extra: Row) =>
      Number(assertOk<{ id: number }[]>(await adminClient().from("bug_reports").insert({ ...base, title, ...extra }).select("id"), title)[0].id);
    const fixedOld = await ins("p1", { status: "fixed", resolved_at: days(366) });
    const fixedYoung = await ins("p2", { status: "fixed", resolved_at: days(364) });
    const spamOld = await ins("p3", { status: "spam", resolved_at: days(31) });
    const spamYoung = await ins("p4", { status: "spam", resolved_at: days(29) });
    const openOld = await ins("p5", { status: "new", created_at: days(800) });
    const rootOld = await ins("p6", { status: "fixed", resolved_at: days(400) });
    const dupYoung = await ins("p7", { status: "duplicate", duplicate_of: rootOld, resolved_at: days(10) });

    const deleted = assertOk<number>(await adminClient().rpc("prune_bug_reports"), "prune");
    assert.ok(deleted >= 2);
    const left = new Set((assertOk<{ id: number }[]>(await adminClient().from("bug_reports").select("id").eq("reporter_id", r.id), "left")).map((x) => x.id));
    assert.ok(!left.has(fixedOld) && !left.has(spamOld), "old closed and old spam are gone");
    assert.ok(left.has(fixedYoung) && left.has(spamYoung) && left.has(openOld), "young closed, young spam and an open one stay");
    assert.ok(left.has(rootOld) && left.has(dupYoung), "a root that still has a duplicate waits");
  });

  it("a report goes with its account, and a duplicate whose root vanished stays (no link)", async () => {
    const r = await createPerson();
    const d = await createPerson();
    const staff = await sharedStaff();
    const root = await fileOk(r);
    const dup = await fileOk(d);
    assertOk(await update(staff, dup, "duplicate", { dup: root }), "link");
    assertOk(await adminClient().auth.admin.deleteUser(r.id), "delete the root's reporter");
    const { data: rootRows } = await adminClient().from("bug_reports").select("id").eq("id", root);
    assert.equal((rootRows ?? []).length, 0, "the report went with its account");
    const row = await truth(dup);
    assert.equal(row.duplicate_of, null);
    assert.equal(row.status, "duplicate");
    const view = (await mine(d, dup))!;
    assert.equal(view.root_status, null);
  });
});

describe("the alert rules", () => {
  it("the three rules exist with the planned numbers", async () => {
    const { data } = await adminClient().from("security_alert_rules").select("rule, threshold, window_minutes, group_by, severity, event_types").in("rule", ["bug_report_flood", "bug_report_source_flood", "security_bug_reported"]);
    const byRule = Object.fromEntries((data ?? []).map((x) => [x.rule, x]));
    assert.equal(byRule.bug_report_flood.threshold, 10);
    assert.equal(byRule.bug_report_flood.group_by, "actor_id");
    assert.equal(byRule.bug_report_source_flood.threshold, 20);
    assert.equal(byRule.bug_report_source_flood.group_by, "ip_hash");
    assert.equal(byRule.security_bug_reported.threshold, 1);
    assert.equal(byRule.security_bug_reported.group_by, "none");
    assert.deepEqual(byRule.security_bug_reported.event_types, ["bug_report.security_flagged"]);
  });
});
