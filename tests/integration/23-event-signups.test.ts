// Integration tests for migration 0033: one-click event signups (`event_signups`,
// `event_signup_closures` and the functions around them). Run with
// `npm run test:integration -- event-signups` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. Both tables and every internal helper are closed to users; every function is closed to a
//      signed-out visitor.
//   2. One click signs you up; a second click is harmless (returns false); cancelling is idempotent.
//   3. The database refuses: your own event, a hidden or unknown event, a 'career' posting, an event
//      that is over (NL004), closed signups (NL002), a full event (NL003), a banned account (NL001),
//      and a 51st upcoming signup (NL005). A person who is already in keeps their place when signups
//      close, and can always cancel.
//   4. Capacity holds under a RACE: 24 people clicking the last 3 seats at once get exactly 3 seats.
//   5. PRIVACY: who signed up is visible only to that person, the organizer and admins. Everyone else
//      gets a bare count, and the JSON of the count lookup never contains a signer's id or handle.
//   6. Only the organizer or an admin can close or reopen signups.
//   7. Deleting an event or an account removes the signups that hung on it.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser, shared } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertNoRows, assertOk } from "./helpers/expect.ts";

// Events made by these tests (so we can tidy their board threads afterwards; the events themselves
// disappear with their organizer account).
const threadIds: string[] = [];
after(async () => {
  await cleanupUsers();
  if (threadIds.length) await adminClient().from("board_threads").delete().in("id", threadIds);
});

const DAY = 86_400_000;
type Info = { event_id: string; signup_count: number; capacity: number | null; closed: boolean; signed_up: boolean; is_organizer: boolean };
type Roster = { handle: string; display_name: string; account_type: string };

// Makes an event with the closed helper `add_event` (service role), starting `startsInDays` from now.
async function makeEvent(
  organizer: TestUser,
  opts: { type?: string; capacity?: number | null; startsInDays?: number; title?: string } = {},
): Promise<string> {
  const start = new Date(Date.now() + (opts.startsInDays ?? 5) * DAY);
  const end = new Date(start.getTime() + 2 * 3600_000);
  const id = assertOk<string>(
    await adminClient().rpc("add_event", {
      p_organizer: organizer.id,
      p_event_type: opts.type ?? "workshop",
      p_title: opts.title ?? "Integration test workshop",
      p_description: "A made-up event for a test.",
      p_starts_at: start.toISOString(),
      p_ends_at: end.toISOString(),
      p_location: null,
      p_is_online: true,
      p_industry: null,
      p_skill_names: [],
      p_capacity: opts.capacity === undefined ? 10 : opts.capacity,
    }),
    "add_event",
  );
  const [row] = assertOk<{ thread_id: string }[]>(await adminClient().from("events").select("thread_id").eq("id", id), "read thread");
  threadIds.push(row.thread_id);
  return id;
}

const signUp = (who: TestUser, eventId: string) => who.client.rpc("signup_for_event", { p_event_id: eventId });
const cancel = (who: TestUser, eventId: string) => who.client.rpc("cancel_my_signup", { p_event_id: eventId });
const info = async (who: TestUser, ids: string[]) =>
  assertOk<Info[]>(await who.client.rpc("get_event_signup_info", { p_event_ids: ids }), "info");
const roster = (who: TestUser, eventId: string) => who.client.rpc("get_event_signups", { p_event_id: eventId });
const setClosed = (who: TestUser, eventId: string, closed: boolean) =>
  who.client.rpc("set_event_signups_closed", { p_event_id: eventId, p_closed: closed });
// ONE organizer company for the file. It only owns events (each test makes its own), and no test deletes, bans or
// counts it, so a new company per test was pure set-up cost. Signing up, rosters and closing are all per event.
const sharedOrg = shared(() => createCompany());

// ONE staff account for the file (see `shared` in helpers/users.ts): the tests only check what staff may see.
const makeAdmin = shared(async (): Promise<TestUser> => {
  const u = await createPerson();
  assertOk(await adminClient().from("site_admins").insert({ account_id: u.id }), "make staff");
  return u;
});

describe("closed doors", () => {
  it("users can't touch either table directly, nor can a stranger", async () => {
    const me = await createPerson();
    const org = await sharedOrg();
    const ev = await makeEvent(org);
    for (const table of ["event_signups", "event_signup_closures"]) {
      assertNoPrivilege(await me.client.from(table).select("*"), `select ${table}`);
      assertNoPrivilege(await anonClient().from(table).select("*"), `anon select ${table}`);
    }
    assertNoPrivilege(await me.client.from("event_signups").insert({ event_id: ev, account_id: me.id }), "direct insert");
    assertNoPrivilege(await me.client.from("event_signup_closures").insert({ event_id: ev }), "direct closure insert");
  });

  it("the internal helper is closed to users", async () => {
    const me = await createPerson();
    assertNoPrivilege(await me.client.rpc("event_type_takes_signups", { p_type: "workshop" }), "helper");
  });

  it("every user-facing function is closed to a signed-out visitor", async () => {
    const anon = anonClient();
    const id = "5eed0000-0000-4000-d000-000000000999";
    assertNoPrivilege(await anon.rpc("signup_for_event", { p_event_id: id }), "signup");
    assertNoPrivilege(await anon.rpc("cancel_my_signup", { p_event_id: id }), "cancel");
    assertNoPrivilege(await anon.rpc("get_event_signup_info", { p_event_ids: [id] }), "info");
    assertNoPrivilege(await anon.rpc("get_event_signups", { p_event_id: id }), "roster");
    assertNoPrivilege(await anon.rpc("set_event_signups_closed", { p_event_id: id, p_closed: true }), "close");
    assertNoPrivilege(await anon.rpc("get_my_signups"), "mine");
  });
});

describe("one click", () => {
  it("signs up once, says so on a second click, shows in the info, then cancels (twice is fine)", async () => {
    const me = await createPerson();
    const ev = await makeEvent(await createCompany());
    assert.equal(assertOk(await signUp(me, ev), "first click"), true, "first click is new");
    assert.equal(assertOk(await signUp(me, ev), "second click"), false, "second click changes nothing");
    const [i] = await info(me, [ev]);
    assert.equal(i.signup_count, 1);
    assert.equal(i.signed_up, true);
    assert.equal(assertOk(await cancel(me, ev), "cancel"), true);
    assert.equal(assertOk(await cancel(me, ev), "cancel again"), false);
    const [after] = await info(me, [ev]);
    assert.equal(after.signup_count, 0);
    assert.equal(after.signed_up, false);
  });

  it("a company account can sign up too, and every non-career type takes signups", async () => {
    const guest = await createCompany();
    const org = await createPerson();
    for (const type of ["workshop", "volunteering", "office_hours", "collab"]) {
      const ev = await makeEvent(org, { type });
      assert.equal(assertOk(await signUp(guest, ev), type), true, type);
    }
  });
});

describe("what the database refuses", () => {
  it("your own event (42501), a career posting (42501), an unknown event (P0002) and a hidden event (P0002)", async () => {
    const org = await createPerson();
    const other = await createPerson();
    assertDbError(await signUp(org, await makeEvent(org)), "42501", "organizer signs up to own event");
    assertDbError(await signUp(other, await makeEvent(org, { type: "career" })), "42501", "career posting");
    assertDbError(await signUp(other, "5eed0000-0000-4000-d000-0000000000aa"), "P0002", "unknown event");
    const hidden = await makeEvent(org);
    assertOk(await adminClient().from("events").update({ hidden_at: new Date().toISOString(), hidden_reason: "archived_by_author" }).eq("id", hidden), "archive");
    assertDbError(await signUp(other, hidden), "P0002", "hidden event");
  });

  it("an event that is over (NL004), at both sides of its end", async () => {
    const org = await sharedOrg();
    const guest = await createPerson();
    const ev = await makeEvent(org);
    // Over: ended a minute ago.
    const past = (ms: number) => new Date(Date.now() + ms).toISOString();
    assertOk(await adminClient().from("events").update({ starts_at: past(-3600_000), ends_at: past(-60_000) }).eq("id", ev), "backdate");
    assertDbError(await signUp(guest, ev), "NL004", "ended a minute ago");
    // Still running: ends in a minute.
    assertOk(await adminClient().from("events").update({ ends_at: past(60_000) }).eq("id", ev), "running");
    assert.equal(assertOk(await signUp(guest, ev), "still running"), true);
    // No end time: the start decides.
    const noEnd = await makeEvent(org);
    assertOk(await adminClient().from("events").update({ starts_at: past(-60_000), ends_at: null }).eq("id", noEnd), "no end, started");
    assertDbError(await signUp(guest, noEnd), "NL004", "no end time and started a minute ago");
  });

  it("a full event (NL003), at capacity - 1 and at capacity", async () => {
    const org = await sharedOrg();
    const [a, b, c] = [await createPerson(), await createPerson(), await createPerson()];
    const ev = await makeEvent(org, { capacity: 2 });
    assert.equal(assertOk(await signUp(a, ev), "seat 1"), true);
    assert.equal(assertOk(await signUp(b, ev), "seat 2 (capacity - 1 was free)"), true);
    assertDbError(await signUp(c, ev), "NL003", "seat 3 of 2");
    // Someone leaves, the seat is free again.
    assertOk(await cancel(a, ev), "a leaves");
    assert.equal(assertOk(await signUp(c, ev), "c takes the freed seat"), true);
    // An already-signed-up person clicking again on a full event is not an error.
    assert.equal(assertOk(await signUp(b, ev), "b clicks again"), false);
  });

  it("unlimited events (capacity NULL) never fill", async () => {
    const ev = await makeEvent(await createCompany(), { capacity: null });
    const guests = await Promise.all([createPerson(), createPerson(), createPerson()]);
    for (const g of guests) assert.equal(assertOk(await signUp(g, ev), "unlimited"), true);
  });

  it("closed signups (NL002) refuse newcomers but not people who are in; they can still cancel", async () => {
    const org = await sharedOrg();
    const inside = await createPerson();
    const late = await createPerson();
    const ev = await makeEvent(org);
    assertOk(await signUp(inside, ev), "inside signs up");
    assertOk(await setClosed(org, ev, true), "organizer closes");
    assertDbError(await signUp(late, ev), "NL002", "newcomer on a closed event");
    assert.equal(assertOk(await signUp(inside, ev), "inside clicks again"), false, "a person already in is not refused");
    assert.equal((await info(late, [ev]))[0].closed, true);
    assert.equal(assertOk(await cancel(inside, ev), "inside leaves a closed event"), true);
  });

  it("a banned account can't sign up (NL001) but can cancel its existing signup", async () => {
    const org = await sharedOrg();
    const user = await createPerson();
    const ev = await makeEvent(org);
    assertOk(await signUp(user, ev), "signs up before the ban");
    assertOk(await adminClient().from("news_comment_bans").insert({ account_id: user.id, reason: "test" }), "ban");
    assertDbError(await signUp(user, await makeEvent(org)), "NL001", "banned signs up");
    assert.equal(assertOk(await cancel(user, ev), "banned cancels"), true);
  });

  it("at most 50 upcoming signups per account (NL005); cancelling one frees a slot; past events don't count", async () => {
    const org = await sharedOrg();
    const user = await createPerson();
    const events: string[] = [];
    // 51 events made in parallel (one round of 51 calls instead of 51 in a row); their order doesn't matter.
    events.push(...(await Promise.all(Array.from({ length: 51 }, (_, i) => makeEvent(org, { title: `Cap event ${i}` })))));
    // Fill 50 slots with the service role (faster than 50 clicks); the 51st goes through the real function.
    assertOk(await adminClient().from("event_signups").insert(events.slice(0, 50).map((event_id) => ({ event_id, account_id: user.id }))), "fill 50");
    assertDbError(await signUp(user, events[50]), "NL005", "51st upcoming signup");
    assertOk(await cancel(user, events[0]), "cancel one");
    assert.equal(assertOk(await signUp(user, events[50]), "now there is room"), true);
    // A signup for an event that has since ended no longer counts toward the 50.
    const past = new Date(Date.now() - DAY).toISOString();
    assertOk(await adminClient().from("events").update({ starts_at: new Date(Date.now() - 2 * DAY).toISOString(), ends_at: past }).eq("id", events[1]), "event 1 is over");
    assertOk(await cancel(user, events[2]), "free one so we stand at 49 + ended");
    assert.equal(assertOk(await signUp(user, events[0]), "ended event frees a slot"), true);
  });
});

describe("capacity under a race", () => {
  it("24 people clicking 3 seats at once get exactly 3 seats", async () => {
    const org = await sharedOrg();
    const ev = await makeEvent(org, { capacity: 3 });
    const guests = await Promise.all(Array.from({ length: 24 }, () => createPerson()));
    const results = await Promise.all(guests.map((g) => signUp(g, ev)));
    const ok = results.filter((r) => !r.error);
    const full = results.filter((r) => r.error?.code === "NL003");
    assert.equal(ok.length, 3, `3 should get in, results: ${JSON.stringify(results.map((r) => r.error?.code ?? "ok"))}`);
    assert.equal(full.length, 21, "the other 21 are told the event is full");
    const [row] = assertOk<{ n: number }[]>(await adminClient().from("event_signups").select("event_id").eq("event_id", ev).then((r) => ({ data: [{ n: r.data?.length ?? 0 }], error: r.error })), "count");
    assert.equal(row.n, 3, "the table holds exactly 3 rows");
  });
});

describe("privacy: who signed up", () => {
  it("only the organizer and admins see the roster; the signer-up and everyone else get no rows", async () => {
    const org = await sharedOrg();
    const alice = await createPerson();
    const bob = await createPerson();
    const stranger = await createPerson();
    const staff = await makeAdmin();
    const ev = await makeEvent(org);
    assertOk(await signUp(alice, ev), "alice");
    assertOk(await signUp(bob, ev), "bob");

    const seen = assertOk<Roster[]>(await roster(org, ev), "organizer reads");
    assert.deepEqual(seen.map((r) => r.handle).sort(), [alice.handle, bob.handle].sort());
    assert.equal(assertOk<Roster[]>(await roster(staff, ev), "admin reads").length, 2);
    // The roster has no way to show an account id.
    assert.ok(!("account_id" in seen[0]) && !("id" in seen[0]), "no id column in the roster");

    assertNoRows(await roster(alice, ev), "a signed-up person can't see the others");
    assertNoRows(await roster(stranger, ev), "a stranger sees nothing");
    assertNoRows(await roster(await createCompany(), ev), "another company sees nothing");
  });

  it("the count lookup shows a number and the viewer's own state, never anyone's id or handle", async () => {
    const org = await sharedOrg();
    const alice = await createPerson();
    const stranger = await createPerson();
    const ev = await makeEvent(org);
    assertOk(await signUp(alice, ev), "alice");
    const res = assertOk<Info[]>(await stranger.client.rpc("get_event_signup_info", { p_event_ids: [ev] }), "stranger asks");
    assert.equal(res[0].signup_count, 1);
    assert.equal(res[0].signed_up, false, "the stranger is not the signer-up");
    assert.equal(res[0].is_organizer, false);
    const json = JSON.stringify(res);
    for (const secret of [alice.id, alice.handle, alice.email, alice.displayName]) {
      assert.ok(!json.includes(secret), `the count lookup must not contain ${secret}`);
    }
    const [mine] = await info(org, [ev]);
    assert.equal(mine.is_organizer, true);
  });

  it("get_my_signups returns only the caller's own upcoming, visible signups", async () => {
    const org = await sharedOrg();
    const alice = await createPerson();
    const bob = await createPerson();
    const e1 = await makeEvent(org, { title: "Mine 1", startsInDays: 3 });
    const e2 = await makeEvent(org, { title: "Mine 2", startsInDays: 2 });
    const e3 = await makeEvent(org, { title: "Bob only" });
    const e4 = await makeEvent(org, { title: "Archived" });
    for (const e of [e1, e2, e4]) assertOk(await signUp(alice, e), "alice signs up");
    assertOk(await signUp(bob, e3), "bob signs up");
    assertOk(await adminClient().from("events").update({ hidden_at: new Date().toISOString(), hidden_reason: "archived_by_author" }).eq("id", e4), "archive");
    const mine = assertOk<{ title: string }[]>(await alice.client.rpc("get_my_signups"), "alice lists");
    assert.deepEqual(mine.map((m) => m.title), ["Mine 2", "Mine 1"], "soonest first, no one else's, no archived event");
  });

  it("the count lookup leaves out hidden events and unknown ids", async () => {
    const org = await sharedOrg();
    const me = await createPerson();
    const visible = await makeEvent(org);
    const hidden = await makeEvent(org);
    assertOk(await adminClient().from("events").update({ hidden_at: new Date().toISOString(), hidden_reason: "removed_by_moderator" }).eq("id", hidden), "hide");
    const rows = await info(me, [visible, hidden, "5eed0000-0000-4000-d000-0000000000bb"]);
    assert.deepEqual(rows.map((r) => r.event_id), [visible]);
  });
});

describe("opening and closing signups", () => {
  it("only the organizer or an admin may (42501 for anyone else), an unknown event is P0002, and reopening works", async () => {
    const org = await sharedOrg();
    const stranger = await createPerson();
    const staff = await makeAdmin();
    const late = await createPerson();
    const ev = await makeEvent(org);
    assertDbError(await setClosed(stranger, ev, true), "42501", "stranger closes");
    assertNoRows({ data: await adminClient().from("event_signup_closures").select("event_id").eq("event_id", ev).then((r) => r.data), error: null }, "nothing was closed");
    assertDbError(await setClosed(org, "5eed0000-0000-4000-d000-0000000000cc", true), "P0002", "unknown event");

    assertOk(await setClosed(org, ev, true), "organizer closes");
    assertOk(await setClosed(org, ev, true), "closing twice is fine");
    assertDbError(await signUp(late, ev), "NL002", "closed");
    assertDbError(await setClosed(stranger, ev, false), "42501", "stranger reopens");
    assertOk(await setClosed(staff, ev, false), "an admin reopens");
    assert.equal(assertOk(await signUp(late, ev), "open again"), true);
    assertOk(await setClosed(staff, ev, true), "an admin closes");
    assert.equal((await info(late, [ev]))[0].closed, true);
  });
});

describe("cleanup rules", () => {
  it("deleting an event removes its signups and closure", async () => {
    const org = await sharedOrg();
    const guest = await createPerson();
    const ev = await makeEvent(org);
    assertOk(await signUp(guest, ev), "sign up");
    assertOk(await setClosed(org, ev, true), "close");
    assertOk(await adminClient().from("events").delete().eq("id", ev), "delete the event");
    assertNoRows(await adminClient().from("event_signups").select("event_id").eq("event_id", ev), "signups gone");
    assertNoRows(await adminClient().from("event_signup_closures").select("event_id").eq("event_id", ev), "closure gone");
  });

  it("deleting a person's account removes their signups, and leaves other people's alone", async () => {
    const org = await sharedOrg();
    const leaver = await createPerson();
    const stayer = await createPerson();
    const ev = await makeEvent(org);
    assertOk(await signUp(leaver, ev), "leaver");
    assertOk(await signUp(stayer, ev), "stayer");
    assertOk(await adminClient().auth.admin.deleteUser(leaver.id).then((r) => ({ data: null, error: r.error as never })), "delete leaver");
    const left = assertOk<{ account_id: string }[]>(await adminClient().from("event_signups").select("account_id").eq("event_id", ev), "read back");
    assert.deepEqual(left.map((r) => r.account_id), [stayer.id]);
  });
});
