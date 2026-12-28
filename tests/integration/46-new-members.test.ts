// Integration tests for migrations 0065 and 0066: the "New members" strip (`get_new_members`, names only since 0066),
// the private opt-in (`people.spotlight_opt_in`, `get_my_spotlight`, `set_my_spotlight`) and the closed
// `accounts.created_at` leak.
// Run with `npm run test:integration -- new-members` (needs the local Supabase stack, see CLAUDE.md "Testing").
// NEVER run against the hosted project: dev and production share one hosted database.
//
// THE PROMISES TESTED HERE
//   1. Who appears is decided in the database: new companies always; new people only if they opted in, and only
//      for a COMPANY viewer (a person viewer sees companies only). Never the viewer, never a disabled account, and a
//      disabled viewer gets nothing.
//   2. "New" = joined in the last 14 days: 13 days ago is in, 15 days ago is out (rows are backdated, never slept on).
//   3. The rows carry only the handle and the display name (0066): no id, date, photo, type or industry.
//   4. At most 8 rows, whatever limit the caller sends (null = 8, below 1 = 1).
//   5. The opt-in is private: no direct read or write, only the owner functions, which act on the caller alone,
//      refuse companies, and log the change (actor and on/off only).
//   6. A signed-in user can no longer read `accounts.created_at` (or `select *` on accounts), but still reads the
//      columns the app uses. A visitor who is not signed in can call none of the functions.
//
// HOW THE TESTS STAY DETERMINISTIC
// The function returns at most 8 accounts from EVERY account in the window, and other test files (or seeds) may
// have made accounts minutes ago. So each test first moves every account already in the window out of it
// (`quietWindow`, an admin fixture step that backdates `created_at`), then makes its own accounts. The runner
// takes one test file at a time (--test-concurrency=1), and nothing else in the suite depends on those older
// accounts' exact join times, so this can't disturb another file.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, createTargetCompanies, type TestUser } from "./helpers/users.ts";
import { assertNoPrivilege, assertOk } from "./helpers/expect.ts";

after(cleanupUsers);

const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();

type Row = { handle: string; display_name: string };

// Fixture: push every account that joined in the last 15 days out to 60 days ago, so only the accounts a test
// makes AFTER this call are "new". Admin client: this is setting up data, not testing a permission.
async function quietWindow(): Promise<void> {
  assertOk(await adminClient().from("accounts").update({ created_at: daysAgo(60) }).gt("created_at", daysAgo(15)), "quiet the window");
}

// Fixture: set an account's join time.
async function joinedDaysAgo(user: { id: string }, days: number): Promise<void> {
  assertOk(await adminClient().from("accounts").update({ created_at: daysAgo(days) }).eq("id", user.id), "backdate");
}

// What `viewer` sees in the strip (asking for the most it can get).
async function stripFor(viewer: TestUser, limit: number | null = 8): Promise<Row[]> {
  return assertOk<Row[]>(await viewer.client.rpc("get_new_members", { p_limit: limit }), "get_new_members");
}
const handles = (rows: Row[]) => rows.map((r) => r.handle).sort();

async function optIn(person: TestUser, on = true): Promise<void> {
  assert.equal(assertOk<boolean>(await person.client.rpc("set_my_spotlight", { p_on: on }), "set_my_spotlight"), true);
}

describe("who appears", () => {
  it("a company viewer sees new companies and opted-in people; a person viewer sees the companies only", async () => {
    await quietWindow();
    const viewerCo = await createCompany();
    const viewerPerson = await createPerson();
    const newCo = await createCompany();
    const shy = await createPerson(); // never opts in
    const keen = await createPerson();
    await optIn(keen);

    // The company viewer: the new company and the opted-in person. Not the person viewer (not opted in), not itself.
    assert.deepEqual(handles(await stripFor(viewerCo)), [keen.handle, newCo.handle].sort());
    // The person viewer: companies only, never the opted-in person (and never the shy one).
    assert.deepEqual(handles(await stripFor(viewerPerson)), [newCo.handle, viewerCo.handle].sort());
    // The shy person is never anyone's card.
    for (const viewer of [viewerCo, viewerPerson, keen]) assert.ok(!handles(await stripFor(viewer)).includes(shy.handle));
  });

  it("turning the opt-in off takes the person out again", async () => {
    await quietWindow();
    const viewer = await createCompany();
    const person = await createPerson();
    await optIn(person);
    assert.deepEqual(handles(await stripFor(viewer)), [person.handle]);
    await optIn(person, false);
    assert.deepEqual(await stripFor(viewer), []);
  });

  it("never shows the viewer themselves", async () => {
    await quietWindow();
    const a = await createCompany();
    const b = await createCompany();
    assert.deepEqual(handles(await stripFor(a)), [b.handle]);
    assert.deepEqual(handles(await stripFor(b)), [a.handle]);
  });

  it("never shows a disabled account, and a disabled viewer sees nothing", async () => {
    await quietWindow();
    const viewer = await createCompany();
    const gone = await createCompany();
    const stays = await createCompany();
    assertOk(await adminClient().from("account_disables").insert({ account_id: gone.id, reason: "test" }), "disable gone");
    assert.deepEqual(handles(await stripFor(viewer)), [stays.handle]);

    assertOk(await adminClient().from("account_disables").insert({ account_id: viewer.id, reason: "test" }), "disable viewer");
    assert.deepEqual(await stripFor(viewer), []);
  });

  it("a re-enabled account is shown again (only an OPEN disable row counts)", async () => {
    await quietWindow();
    const viewer = await createCompany();
    const back = await createCompany();
    assertOk(await adminClient().from("account_disables").insert({ account_id: back.id, reason: "test", enabled_at: new Date().toISOString() }), "old disable");
    assert.deepEqual(handles(await stripFor(viewer)), [back.handle]);
  });
});

describe("the 14-day window", () => {
  it("13 days ago is in, 15 days ago is out, for companies and opted-in people alike", async () => {
    await quietWindow();
    const viewer = await createCompany();
    const co13 = await createCompany();
    const co15 = await createCompany();
    const p13 = await createPerson();
    const p15 = await createPerson();
    await optIn(p13);
    await optIn(p15);
    await joinedDaysAgo(co13, 13);
    await joinedDaysAgo(p13, 13);
    await joinedDaysAgo(co15, 15);
    await joinedDaysAgo(p15, 15);
    assert.deepEqual(handles(await stripFor(viewer)), [co13.handle, p13.handle].sort());
  });
});

describe("what a row carries", () => {
  it("exactly the handle and the display name, for companies and people: no id, date, photo, type or industry", async () => {
    await quietWindow();
    const viewer = await createCompany();
    const co = await createCompany("Acme Tools");
    // An industry and a photo are set, to prove they are NOT handed out even when the account has them.
    assertOk(await adminClient().from("companies").update({ industry: "Hardware" }).eq("account_id", co.id), "set industry");
    assertOk(await adminClient().from("accounts").update({ avatar_url: "https://x.example/a.png" }).eq("id", co.id), "set photo");
    const person = await createPerson("Sam Lee");
    await optIn(person);

    const rows = await stripFor(viewer);
    assert.equal(rows.length, 2);
    for (const row of rows) assert.deepEqual(Object.keys(row).sort(), ["display_name", "handle"]);
    assert.deepEqual(rows.find((r) => r.handle === co.handle), { handle: co.handle, display_name: "Acme Tools" });
    assert.deepEqual(rows.find((r) => r.handle === person.handle), { handle: person.handle, display_name: "Sam Lee" });
  });
});

describe("the row limit", () => {
  it("never more than 8, whatever is asked; null means 8 and anything below 1 means 1", async () => {
    await quietWindow();
    const viewer = await createCompany();
    await createTargetCompanies(10);
    assert.equal((await stripFor(viewer, 50)).length, 8);
    assert.equal((await stripFor(viewer, 8)).length, 8);
    assert.equal((await stripFor(viewer, 7)).length, 7);
    assert.equal((await stripFor(viewer, null)).length, 8);
    assert.equal((await stripFor(viewer, 0)).length, 1);
    assert.equal((await stripFor(viewer, -5)).length, 1);
  });

  it("the order is the same on two calls the same day (a daily shuffle, so the strip doesn't jump while you type)", async () => {
    await quietWindow();
    const viewer = await createCompany();
    await createTargetCompanies(5);
    const first = (await stripFor(viewer)).map((r) => r.handle);
    const second = (await stripFor(viewer)).map((r) => r.handle);
    assert.equal(first.length, 5);
    assert.deepEqual(second, first);
  });
});

describe("the opt-in is private", () => {
  it("is off by default, and the owner turns it on and off through the functions", async () => {
    const person = await createPerson();
    assert.equal(assertOk<boolean>(await person.client.rpc("get_my_spotlight"), "get default"), false);
    await optIn(person);
    assert.equal(assertOk<boolean>(await person.client.rpc("get_my_spotlight"), "get on"), true);
    await optIn(person, false);
    assert.equal(assertOk<boolean>(await person.client.rpc("get_my_spotlight"), "get off"), false);
  });

  it("can't be read or written directly, not even by the owner", async () => {
    const person = await createPerson();
    assertNoPrivilege(await person.client.from("people").select("spotlight_opt_in").eq("account_id", person.id), "direct read");
    assertNoPrivilege(await person.client.from("people").update({ spotlight_opt_in: true }).eq("account_id", person.id), "direct write");
  });

  it("each caller changes only their own: one person switching on leaves another's off", async () => {
    const a = await createPerson();
    const b = await createPerson();
    await optIn(b);
    assert.equal(assertOk<boolean>(await a.client.rpc("get_my_spotlight"), "a"), false);
    const truth = assertOk<{ spotlight_opt_in: boolean }>(await adminClient().from("people").select("spotlight_opt_in").eq("account_id", a.id).single(), "truth");
    assert.equal(truth.spotlight_opt_in, false);
  });

  it("a company can't switch it (false, logged as access.denied) and reads null", async () => {
    const company = await createCompany();
    assert.equal(assertOk<boolean>(await company.client.rpc("set_my_spotlight", { p_on: true }), "company set"), false);
    assert.equal(assertOk<boolean | null>(await company.client.rpc("get_my_spotlight"), "company get"), null);
    const events = assertOk<{ event_type: string }[]>(
      await adminClient().from("security_events").select("event_type").eq("actor_id", company.id).eq("subject", "set_my_spotlight"),
      "events",
    );
    assert.deepEqual(events.map((e) => e.event_type), ["access.denied"]);
  });

  it("logs the change with the actor and on/off only", async () => {
    const person = await createPerson();
    await optIn(person);
    const events = assertOk<{ event_type: string; details: unknown }[]>(
      await adminClient().from("security_events").select("event_type, details").eq("actor_id", person.id).eq("subject", "set_my_spotlight"),
      "events",
    );
    assert.deepEqual(events, [{ event_type: "spotlight.setting", details: { on: true } }]);
  });

  it("a visitor who isn't signed in can call none of the functions", async () => {
    const anon = anonClient();
    assertNoPrivilege(await anon.rpc("get_new_members", { p_limit: 8 }), "anon strip");
    assertNoPrivilege(await anon.rpc("get_my_spotlight"), "anon get");
    assertNoPrivilege(await anon.rpc("set_my_spotlight", { p_on: true }), "anon set");
  });
});

describe("accounts.created_at is no longer readable", () => {
  it("a signed-in user can't select created_at, or *, but still reads the columns the app uses", async () => {
    const person = await createPerson();
    const company = await createCompany();
    assertNoPrivilege(await person.client.from("accounts").select("created_at").eq("id", company.id), "read another's join time");
    assertNoPrivilege(await person.client.from("accounts").select("created_at").eq("id", person.id), "read my own join time");
    assertNoPrivilege(await person.client.from("accounts").select("*").eq("id", company.id), "select *");
    // Filtering or sorting by it is reading it too.
    assertNoPrivilege(await person.client.from("accounts").select("handle").gt("created_at", daysAgo(14)), "filter by join time");
    const row = assertOk<{ handle: string }>(
      await person.client.from("accounts").select("id, account_type, handle, display_name, avatar_url").eq("id", company.id).single(),
      "the public columns",
    );
    assert.equal(row.handle, company.handle);
  });
});
