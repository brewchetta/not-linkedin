// Integration tests for migration 0035: `email_preferences`, the opt-in record behind the daily
// email and its unsubscribe link. Run with `npm run test:integration` (local Supabase stack).
//
// PROMISES TESTED
//   1. The table is closed: nobody but the service role can read or write it directly.
//   2. A signed-in user reads and changes ONLY their own preferences, through the two functions
//      (which use auth.uid(), so no one can pass someone else's id). Anon can't call them.
//   3. Opt-in: a new account has no row (= not subscribed).
//   4. Setting a state twice leaves one row; an unknown topic is refused (23514).
//   5. The unsubscribe write (service role upsert of subscribed=false, what the link does) flips
//      an existing "on" row and creates an "off" row when there was none.
//   6. Deleting the account removes its rows; a deleted account's id can't get a row (23503).
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createPerson } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

after(cleanupUsers);

type Pref = { topic: string; subscribed: boolean };
const mine = async (client: ReturnType<typeof anonClient>) => assertOk<Pref[]>(await client.rpc("get_my_email_preferences"), "read my preferences");
const adminRows = async (id: string) =>
  assertOk<Pref[]>(await adminClient().from("email_preferences").select("topic, subscribed").eq("account_id", id), "service role reads");

describe("email_preferences: closed table", () => {
  it("visitor and signed-in person can't read, insert, update or delete directly", async () => {
    const p = await createPerson();
    assertOk(await adminClient().from("email_preferences").insert({ account_id: p.id, topic: "daily_digest", subscribed: true }), "service role inserts");
    for (const [who, c] of [["anon", anonClient()], ["person", p.client]] as const) {
      assertNoPrivilege(await c.from("email_preferences").select("*"), `${who} select`);
      assertNoPrivilege(await c.from("email_preferences").insert({ account_id: p.id, topic: "event_reminders", subscribed: true }), `${who} insert`);
      assertNoPrivilege(await c.from("email_preferences").update({ subscribed: false }).eq("account_id", p.id), `${who} update`);
      assertNoPrivilege(await c.from("email_preferences").delete().eq("account_id", p.id), `${who} delete`);
    }
    assert.deepEqual(await adminRows(p.id), [{ topic: "daily_digest", subscribed: true }], "nothing changed");
  });
});

describe("owner functions", () => {
  it("anon can't call either function", async () => {
    assertNoPrivilege(await anonClient().rpc("get_my_email_preferences"), "anon get");
    assertNoPrivilege(await anonClient().rpc("set_my_email_preference", { p_topic: "daily_digest", p_subscribed: true }), "anon set");
  });

  it("opt-in: a new account has no preferences", async () => {
    const p = await createPerson();
    assert.deepEqual(await mine(p.client), []);
  });

  it("a person turns a topic on and off; saying the same state twice leaves one row", async () => {
    const p = await createPerson();
    for (const wanted of [true, true, false, false, true]) {
      assertOk(await p.client.rpc("set_my_email_preference", { p_topic: "daily_digest", p_subscribed: wanted }), `set ${wanted}`);
      assert.deepEqual(await mine(p.client), [{ topic: "daily_digest", subscribed: wanted }], `after ${wanted}`);
    }
    assert.equal((await adminRows(p.id)).length, 1);
  });

  it("topics are independent, and an unknown topic is refused with 23514", async () => {
    const p = await createPerson();
    assertOk(await p.client.rpc("set_my_email_preference", { p_topic: "daily_digest", p_subscribed: true }), "digest on");
    assertOk(await p.client.rpc("set_my_email_preference", { p_topic: "event_reminders", p_subscribed: false }), "reminders off");
    const rows = (await mine(p.client)).sort((a, b) => a.topic.localeCompare(b.topic));
    assert.deepEqual(rows, [{ topic: "daily_digest", subscribed: true }, { topic: "event_reminders", subscribed: false }]);
    assertDbError(await p.client.rpc("set_my_email_preference", { p_topic: "everything", p_subscribed: true }), "23514", "unknown topic");
  });

  it("people only see their own rows", async () => {
    const a = await createPerson();
    const b = await createPerson();
    assertOk(await a.client.rpc("set_my_email_preference", { p_topic: "daily_digest", p_subscribed: true }), "a on");
    assert.deepEqual(await mine(b.client), [], "b sees nothing of a's");
    assertOk(await b.client.rpc("set_my_email_preference", { p_topic: "daily_digest", p_subscribed: false }), "b off");
    assert.deepEqual(await mine(a.client), [{ topic: "daily_digest", subscribed: true }], "a is unchanged by b");
  });
});

describe("the unsubscribe write (service role, what the link does)", () => {
  const unsubscribe = (id: string) =>
    adminClient().from("email_preferences").upsert({ account_id: id, topic: "daily_digest", subscribed: false, changed_at: new Date().toISOString() }, { onConflict: "account_id,topic" });

  it("flips an 'on' row to off, and creates an 'off' row when there was none", async () => {
    const on = await createPerson();
    assertOk(await on.client.rpc("set_my_email_preference", { p_topic: "daily_digest", p_subscribed: true }), "on");
    assertOk(await unsubscribe(on.id), "unsubscribe");
    assert.deepEqual(await mine(on.client), [{ topic: "daily_digest", subscribed: false }]);

    const none = await createPerson();
    assertOk(await unsubscribe(none.id), "unsubscribe with no row");
    assert.deepEqual(await adminRows(none.id), [{ topic: "daily_digest", subscribed: false }]);
    assertOk(await unsubscribe(none.id), "twice is fine");
  });

  it("an id that is not an account fails the foreign key (23503)", async () => {
    assertDbError(await unsubscribe("00000000-0000-4000-8000-000000000000"), "23503", "unknown account");
  });

  it("deleting the account removes its rows", async () => {
    const p = await createPerson();
    assertOk(await p.client.rpc("set_my_email_preference", { p_topic: "daily_digest", p_subscribed: true }), "on");
    assertOk(await adminClient().auth.admin.deleteUser(p.id).then((r) => ({ data: r.data, error: r.error as never })), "delete user");
    assert.deepEqual(await adminRows(p.id), []);
  });
});
