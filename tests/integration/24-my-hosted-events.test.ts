// Integration tests for migration 0037: `get_my_hosted_events()`, the read-only list behind the
// "Your hosted events" side panel. Run with `npm run test:integration -- hosted-events`.
//
// THE PROMISES TESTED HERE
//   1. Closed to a signed-out visitor.
//   2. Own events only: an organizer (person OR company) sees theirs; anyone else gets nothing.
//   3. Upcoming and visible only: archived events, events that ended, and other people's are left out;
//      the boundary (ended a minute ago / ends in a minute / no end time) is tested on both sides.
//   4. Soonest first, at most 100.
//   5. Counts only: the signup count, capacity and closed flag are right, and the answer never contains
//      a signer's id, handle, email or name.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertNoPrivilege, assertOk } from "./helpers/expect.ts";

const threadIds: string[] = [];
after(async () => {
  await cleanupUsers();
  if (threadIds.length) await adminClient().from("board_threads").delete().in("id", threadIds);
});

const DAY = 86_400_000;
type Hosted = { event_id: string; event_type: string; title: string; signup_count: number; capacity: number | null; closed: boolean };

// Makes an event with the closed helper `add_event` (service role).
async function makeEvent(
  organizer: TestUser,
  opts: { type?: string; capacity?: number | null; startsMs?: number; endsMs?: number | null; title?: string } = {},
): Promise<string> {
  const start = new Date(opts.startsMs ?? Date.now() + 5 * DAY);
  const end = opts.endsMs === null ? null : new Date(opts.endsMs ?? start.getTime() + 2 * 3600_000);
  const id = assertOk<string>(
    await adminClient().rpc("add_event", {
      p_organizer: organizer.id, p_event_type: opts.type ?? "workshop", p_title: opts.title ?? "Hosted test event",
      p_description: "A made-up event for a test.", p_starts_at: start.toISOString(), p_ends_at: end?.toISOString() ?? null,
      p_location: null, p_is_online: true, p_industry: null, p_skill_names: [], p_capacity: opts.capacity === undefined ? 10 : opts.capacity,
    }),
    "add_event",
  );
  const [row] = assertOk<{ thread_id: string }[]>(await adminClient().from("events").select("thread_id").eq("id", id), "thread");
  threadIds.push(row.thread_id);
  return id;
}
const mine = async (who: TestUser) => assertOk<Hosted[]>(await who.client.rpc("get_my_hosted_events"), "get_my_hosted_events");

describe("get_my_hosted_events", () => {
  it("is closed to a signed-out visitor", async () => {
    assertNoPrivilege(await anonClient().rpc("get_my_hosted_events"), "anon");
  });

  it("returns an organizer's own events, for a person and for a company; strangers get nothing", async () => {
    const person = await createPerson();
    const company = await createCompany();
    const stranger = await createPerson();
    const pe = await makeEvent(person, { title: "Person's workshop" });
    const ce = await makeEvent(company, { type: "volunteering", title: "Company's shift", capacity: null });
    assert.deepEqual((await mine(person)).map((r) => r.event_id), [pe]);
    assert.deepEqual((await mine(company)).map((r) => r.event_id), [ce]);
    assert.deepEqual(await mine(stranger), [], "someone who hosts nothing gets an empty list");
  });

  it("leaves out archived events and events that are over, at both sides of the end time", async () => {
    const org = await createCompany();
    const now = Date.now();
    const archived = await makeEvent(org, { title: "Archived" });
    assertOk(await adminClient().from("events").update({ hidden_at: new Date().toISOString(), hidden_reason: "archived_by_author" }).eq("id", archived), "archive");
    const endedAMinuteAgo = await makeEvent(org, { title: "Over", startsMs: now - 3600_000, endsMs: now - 60_000 });
    const endsInAMinute = await makeEvent(org, { title: "Still on", startsMs: now - 3600_000, endsMs: now + 60_000 });
    const noEndStarted = await makeEvent(org, { title: "No end, started", startsMs: now - 60_000, endsMs: null });
    const noEndAhead = await makeEvent(org, { title: "No end, ahead", startsMs: now + 60_000, endsMs: null });
    const ids = (await mine(org)).map((r) => r.event_id);
    assert.ok(!ids.includes(archived), "archived is hidden");
    assert.ok(!ids.includes(endedAMinuteAgo), "ended a minute ago is hidden");
    assert.ok(!ids.includes(noEndStarted), "no end time and already started is hidden");
    assert.ok(ids.includes(endsInAMinute), "ends in a minute is shown");
    assert.ok(ids.includes(noEndAhead), "no end time and still ahead is shown");
  });

  it("lists soonest first", async () => {
    const org = await createPerson();
    const late = await makeEvent(org, { title: "Late", startsMs: Date.now() + 9 * DAY });
    const early = await makeEvent(org, { title: "Early", startsMs: Date.now() + 2 * DAY });
    const middle = await makeEvent(org, { title: "Middle", startsMs: Date.now() + 5 * DAY });
    assert.deepEqual((await mine(org)).map((r) => r.event_id), [early, middle, late]);
  });

  it("shows the count, capacity and closed flag, and never who signed up", async () => {
    const org = await createCompany();
    const alice = await createPerson();
    const bob = await createPerson();
    const ev = await makeEvent(org, { capacity: 5 });
    assertOk(await alice.client.rpc("signup_for_event", { p_event_id: ev }), "alice");
    assertOk(await bob.client.rpc("signup_for_event", { p_event_id: ev }), "bob");
    let [row] = await mine(org);
    assert.equal(row.signup_count, 2);
    assert.equal(row.capacity, 5);
    assert.equal(row.closed, false);
    assertOk(await org.client.rpc("set_event_signups_closed", { p_event_id: ev, p_closed: true }), "close");
    [row] = await mine(org);
    assert.equal(row.closed, true);
    assertOk(await alice.client.rpc("cancel_my_signup", { p_event_id: ev }), "alice leaves");
    assert.equal((await mine(org))[0].signup_count, 1, "the count follows cancellations");
    const json = JSON.stringify(await mine(org));
    for (const secret of [alice.id, alice.handle, alice.email, alice.displayName, bob.id, bob.handle, bob.email, bob.displayName]) {
      assert.ok(!json.includes(secret), `the hosted list must not contain ${secret}`);
    }
  });

  it("returns at most 100 events", async () => {
    const org = await createCompany();
    const base = Date.now() + 3 * DAY;
    for (let batch = 0; batch < 11; batch++) {
      await Promise.all(Array.from({ length: 10 }, (_, i) => makeEvent(org, { title: `Bulk ${batch * 10 + i}`, startsMs: base + (batch * 10 + i) * 60_000 })));
    }
    assert.equal((await mine(org)).length, 100, "110 events exist, 100 come back");
  });
});

describe("matches migration 0037", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0037_my_hosted_events.sql", import.meta.url), "utf8");
  it("is one read-only definer function with a pinned search_path, owner-only and closed to anon", () => {
    assert.equal((sql.match(/create function /g) ?? []).length, 1);
    assert.match(sql, /security definer stable set search_path = public/);
    assert.match(sql, /e\.organizer_id = auth\.uid\(\)/);
    assert.match(sql, /limit 100/);
    assert.match(sql, /revoke execute on function get_my_hosted_events\(\) from public, anon/);
    assert.match(sql, /grant execute on function get_my_hosted_events\(\) to authenticated/);
    // Read-only: nothing in it creates a table or writes a row.
    assert.doesNotMatch(sql, /\bcreate table\b|\binsert into\b|\bdelete from\b|\bupdate \w+ set\b/i);
  });
});
