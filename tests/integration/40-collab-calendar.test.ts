// Integration tests for migration 0056: the calendar inside a collab project, and its reminders.
// Run with `npm run test:integration -- collab-calendar` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. The event tables and the reminder run's function are closed to users; anon can call nothing.
//   2. MEMBERS ONLY: non-members (people or companies) can't add or read events.
//   3. Editing and deleting: the person who added an event (while still a member) or the owner; nobody else.
//   4. The rules: times (not in the past, end after start, at most 14 days), 100 upcoming per project,
//      a 100-day read window, the language screen.
//   5. "My upcoming collab events" lists only my OPEN projects' events of the next days.
//   6. The reminder function (service role) lists due events once per person: a claimed event is left out,
//      and moving an event's start clears its claim. The 'collab_reminders' email topic exists.
//   7. Log rows carry no text.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

const RUN = randomBytes(3).toString("hex");
const DESCRIPTION = "A collab used by the calendar tests: planning sessions, sketch reviews and a launch party.";
const threadIds: string[] = [];
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();

after(async () => {
  await cleanupUsers();
  if (threadIds.length > 0) {
    const admin = adminClient();
    await admin.from("board_posts").delete().in("thread_id", threadIds);
    await admin.from("board_threads").delete().in("id", threadIds);
  }
});

async function start(owner: TestUser): Promise<string> {
  const id = assertOk<string>(
    await owner.client.rpc("create_collab", { p_title: `Calendar ${RUN}`, p_description: DESCRIPTION, p_skill_names: [] }),
    "start a collab",
  );
  const p = assertOk<{ thread_id: string }[]>(await owner.client.rpc("get_collab", { p_project_id: id }), "read")[0];
  threadIds.push(p.thread_id);
  return id;
}
async function addMember(owner: TestUser, id: string, who: TestUser) {
  assert.equal(assertOk(await owner.client.rpc("send_collab_invite", { p_project_id: id, p_handle: who.handle, p_note: null }), "invite"), "ok");
  const inv = assertOk<{ invite_id: string; project_id: string }[]>(await who.client.rpc("get_my_collab_invites"), "inbox").find((i) => i.project_id === id)!;
  assert.equal(assertOk(await who.client.rpc("respond_collab_invite", { p_invite_id: inv.invite_id, p_accept: true }), "accept"), "ok");
}
const add = (who: TestUser, id: string, over: Partial<{ title: string; starts: string; ends: string | null; location: string | null; details: string | null }> = {}) =>
  who.client.rpc("add_collab_event", {
    p_project_id: id,
    p_title: over.title ?? `Review ${RUN}`,
    p_starts_at: over.starts ?? at(2 * DAY),
    p_ends_at: over.ends ?? null,
    p_location: over.location ?? "Video call",
    p_details: over.details ?? null,
  });
const addOk = async (who: TestUser, id: string, over = {}) => assertOk<string>(await add(who, id, over), `${who.handle} adds an event`);
const events = async (who: TestUser, id: string, from = at(-DAY), to = at(30 * DAY)) =>
  assertOk<{ id: string; title: string; can_edit: boolean; created_by_name: string | null; updated_by_name: string | null }[]>(
    await who.client.rpc("get_collab_events", { p_project_id: id, p_from: from, p_to: to }),
    `${who.handle} reads events`,
  );
const update = (who: TestUser, eventId: string, title: string, starts = at(2 * DAY)) =>
  who.client.rpc("update_collab_event", { p_event_id: eventId, p_title: title, p_starts_at: starts, p_ends_at: null, p_location: null, p_details: "Updated" });

describe("closed to everyone but the public functions", () => {
  it("users cannot touch the tables or call the reminder function; anon can call nothing", async () => {
    const ana = await createPerson();
    for (const t of ["collab_events", "collab_reminder_sends"]) assertNoPrivilege(await ana.client.from(t).select("*").limit(1), `ana reads ${t}`);
    assertNoPrivilege(await ana.client.rpc("collab_reminders_due", { p_person: ana.id, p_from: at(0), p_to: at(DAY) }), "collab_reminders_due");
    assertNoPrivilege(await ana.client.rpc("collab_event_check", { p_title: "x", p_starts_at: at(0), p_ends_at: null, p_location: null, p_details: null }), "collab_event_check");
    const z = "00000000-0000-0000-0000-000000000000";
    const anon = anonClient();
    const calls: [string, Record<string, unknown>][] = [
      ["add_collab_event", { p_project_id: z, p_title: "x", p_starts_at: at(0), p_ends_at: null, p_location: null, p_details: null }],
      ["update_collab_event", { p_event_id: z, p_title: "x", p_starts_at: at(0), p_ends_at: null, p_location: null, p_details: null }],
      ["delete_collab_event", { p_event_id: z }],
      ["get_collab_events", { p_project_id: z, p_from: at(0), p_to: at(DAY) }],
      ["get_collab_event_for_edit", { p_event_id: z }],
      ["get_my_upcoming_collab_events", { p_days: 7 }],
    ];
    for (const [fn, args] of calls) assertNoPrivilege(await anon.rpc(fn, args), `anon calls ${fn}`);
  });
});

describe("members only", () => {
  it("a member adds and reads; a non-member or a company can do neither", async () => {
    const owner = await createPerson();
    const ben = await createPerson();
    const outsider = await createPerson();
    const acme = await createCompany();
    const id = await start(owner);
    await addMember(owner, id, ben);

    const e = await addOk(ben, id, { title: `Sketches ${RUN}`, details: "Bring pages 1-4" });
    assert.deepEqual((await events(owner, id)).map((r) => r.id), [e]);
    assertDbError(await add(outsider, id), "42501", "an outsider adds");
    assertDbError(await add(acme, id), "42501", "a company adds");
    assert.deepEqual(await events(outsider, id), [], "an outsider reads nothing");
    assert.deepEqual(await events(acme, id), [], "a company reads nothing");
  });
});

describe("who may edit and delete", () => {
  it("the adder or the owner; not another member; not the adder after leaving", async () => {
    const owner = await createPerson();
    const ben = await createPerson();
    const cy = await createPerson();
    const id = await start(owner);
    await addMember(owner, id, ben);
    await addMember(owner, id, cy);
    const e = await addOk(ben, id);

    // can_edit as the page sees it.
    const flags = async (who: TestUser) => (await events(who, id)).find((r) => r.id === e)!.can_edit;
    assert.equal(await flags(ben), true);
    assert.equal(await flags(owner), true);
    assert.equal(await flags(cy), false);

    assert.equal(assertOk(await update(cy, e, "Hijacked"), "cy edits"), false);
    assert.equal(assertOk(await cy.client.rpc("delete_collab_event", { p_event_id: e }), "cy deletes"), false);
    assert.deepEqual(assertOk(await cy.client.rpc("get_collab_event_for_edit", { p_event_id: e }), "cy edit page"), []);
    assert.equal(assertOk(await update(ben, e, `Ben's title ${RUN}`), "ben edits"), true);
    assert.equal(assertOk(await update(owner, e, `Owner's title ${RUN}`), "owner edits"), true);
    const row = (await events(ben, id)).find((r) => r.id === e)!;
    assert.equal(row.title, `Owner's title ${RUN}`);
    assert.equal(row.created_by_name, ben.displayName);
    assert.equal(row.updated_by_name, owner.displayName);

    // Ben leaves: he can no longer change his own event (or see the calendar); the owner still can.
    assert.equal(assertOk(await ben.client.rpc("leave_collab", { p_project_id: id }), "ben leaves"), true);
    assert.equal(assertOk(await update(ben, e, "After leaving"), "ben edits after leaving"), false);
    assert.deepEqual(await events(ben, id), []);
    assert.equal(assertOk(await owner.client.rpc("delete_collab_event", { p_event_id: e }), "owner deletes"), true);
    assert.deepEqual(await events(owner, id), []);
  });
});

describe("rules", () => {
  it("times, lengths, the 100-day window and the 100-upcoming limit", async () => {
    const owner = await createPerson();
    const id = await start(owner);
    assertDbError(await add(owner, id, { starts: at(-2 * HOUR) }), "23514", "start two hours ago");
    assertDbError(await add(owner, id, { starts: at(800 * DAY) }), "23514", "start over two years ahead");
    assertDbError(await add(owner, id, { starts: at(DAY), ends: at(DAY) }), "23514", "end equal to start");
    assertDbError(await add(owner, id, { starts: at(DAY), ends: at(16 * DAY) }), "23514", "15 days long");
    assertDbError(await add(owner, id, { title: "ab" }), "23514", "2-character title");
    assertDbError(await add(owner, id, { details: "d".repeat(1001) }), "23514", "1001-character details");
    // Edges pass: 30 minutes ago, 14 days long, 80/200/1000 characters.
    await addOk(owner, id, { starts: at(-30 * 60 * 1000), title: "t".repeat(80), location: "l".repeat(200), details: "d".repeat(1000) });
    await addOk(owner, id, { starts: at(DAY), ends: at(15 * DAY - 60_000) });

    // A window over 100 days answers nothing.
    assert.deepEqual(await events(owner, id, at(-DAY), at(100 * DAY)), []);

    // 100 upcoming events (fixtures; the rule under test is the 101st). Two exist already, one of them in the past.
    const admin = adminClient();
    const rows = Array.from({ length: 99 }, (_, i) => ({ project_id: id, created_by: owner.id, updated_by: owner.id, title: `Fixture ${i}`, starts_at: at((3 + i) * DAY) }));
    assertOk(await admin.from("collab_events").insert(rows), "99 fixtures");
    assertDbError(await add(owner, id), "54000", "the 101st upcoming event");
  });

  it("the language screen blocks offensive text and saves nothing", async () => {
    const owner = await createPerson();
    const id = await start(owner);
    const r = await add(owner, id, { title: `Fuck this ${RUN}` });
    assert.equal(r.error, null);
    assert.equal(r.data, null);
    assert.deepEqual(await events(owner, id), []);
    const e = await addOk(owner, id);
    assert.equal(assertOk(await update(owner, e, `Fuck that ${RUN}`), "blocked edit"), null);
  });
});

describe("in-app reminders", () => {
  it("lists my open projects' events of the next days only", async () => {
    const owner = await createPerson();
    const ben = await createPerson();
    const a = await start(owner);
    const b = await start(owner);
    await addMember(owner, a, ben);
    const soon = await addOk(owner, a, { starts: at(DAY) });
    await addOk(owner, a, { starts: at(10 * DAY) }); // beyond 7 days
    await addOk(owner, b, { starts: at(DAY) }); // ben isn't in project b
    const mine = assertOk<{ event_id: string; project_title: string }[]>(await ben.client.rpc("get_my_upcoming_collab_events", { p_days: 7 }), "ben's upcoming");
    assert.deepEqual(mine.map((r) => r.event_id), [soon]);
    assert.equal(mine[0].project_title, `Calendar ${RUN}`);
    // Closing the project hides it.
    assertOk(await owner.client.rpc("set_collab_status", { p_project_id: a, p_status: "closed" }), "close");
    assert.deepEqual(assertOk(await ben.client.rpc("get_my_upcoming_collab_events", { p_days: 7 }), "after close"), []);
  });
});

describe("email reminders (service role)", () => {
  it("due events are listed once per person; moving the start clears the claim; the topic exists", async () => {
    const owner = await createPerson();
    const id = await start(owner);
    const e = await addOk(owner, id, { starts: at(10 * HOUR) });
    await addOk(owner, id, { starts: at(3 * DAY) }); // outside the window
    const admin = adminClient();
    const due = async () =>
      assertOk<{ event_id: string }[]>(await admin.rpc("collab_reminders_due", { p_person: owner.id, p_from: at(0), p_to: at(36 * HOUR) }), "due").map((r) => r.event_id);
    assert.deepEqual(await due(), [e]);

    // Claimed (as the run does): no longer due, and a second claim conflicts.
    assertOk(await admin.from("collab_reminder_sends").insert({ event_id: e, person_id: owner.id }), "claim");
    assert.deepEqual(await due(), []);
    assert.equal((await admin.from("collab_reminder_sends").insert({ event_id: e, person_id: owner.id })).error?.code, "23505");

    // Moving the start (10 h -> 11 h from now) clears the claim, so the moved event is reminded about again.
    assert.equal(assertOk(await update(owner, e, `Moved ${RUN}`, at(11 * HOUR)), "move"), true);
    assert.deepEqual(await due(), [e]);

    // The email topic is accepted by the owner-only preference function.
    assertOk(await owner.client.rpc("set_my_email_preference", { p_topic: "collab_reminders", p_subscribed: true }), "opt in");
    const prefs = assertOk<{ topic: string; subscribed: boolean }[]>(await owner.client.rpc("get_my_email_preferences"), "prefs");
    assert.deepEqual(prefs.filter((p) => p.topic === "collab_reminders"), [{ topic: "collab_reminders", subscribed: true }]);
  });
});

describe("the security log", () => {
  it("event rows carry no text", async () => {
    const owner = await createPerson();
    const id = await start(owner);
    const e = await addOk(owner, id, { title: `Secret title ${RUN}`, location: `Secret place ${RUN}` });
    assertOk(await owner.client.rpc("delete_collab_event", { p_event_id: e }), "delete");
    const { data } = await adminClient().from("security_events").select("event_type, details").eq("actor_id", owner.id).like("event_type", "collab.event_%");
    assert.deepEqual((data ?? []).map((r) => r.event_type).sort(), ["collab.event_added", "collab.event_deleted"]);
    for (const row of data ?? []) assert.doesNotMatch(JSON.stringify(row), new RegExp(RUN));
  });
});
