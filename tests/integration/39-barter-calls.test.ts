// Integration tests for migration 0054: Barter / Trade CALLS (a localhost test behind an admin switch).
// Run with `npm run test:integration -- barter-calls` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. The tables and helpers are closed to users; strangers (anon) can call nothing.
//   2. The switch: only staff can read or change it; while it is OFF nobody can start or answer a call, no
//      ring topic is handed out and no call topic may be joined; switching OFF ends every live call.
//   3. Only the two matched, opted-in people: strangers, companies and opted-out people can't call; only
//      the CALLEE can answer; only the two members can read or end the call.
//   4. Busy (one live call per person), the 30-second ring timeout and 6 calls in 10 minutes (NL010).
//   5. The Realtime helpers: call topics only for a live call's members, ring topics only for their owner.
//   6. Real time: the callee hears the database's "incoming" push (only call id, handle and video), the two
//      members can swap signals on the call topic, and an outsider can't join it.
//   7. Log rows carry the reason and length only.
//
// The switch is SITE-WIDE, so this file turns it on and off itself and leaves it OFF (the default) at the end.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

const RUN = randomBytes(3).toString("hex");
// Far from any seed data (like 37/38), so nobody else is ever "nearby".
const LAT = 64.86;
const LNG = -147.71;

const openClients: SupabaseClient[] = [];
let staff: TestUser;

// Switch calls on or off as staff (through the real function, like the admin page does).
const setCalls = async (on: boolean) => assertOk<number>(await staff.client.rpc("admin_set_barter_calls", { p_on: on }), `calls ${on ? "on" : "off"}`);

before(async () => {
  staff = await createPerson(`Call staff ${RUN}`);
  assertOk(await adminClient().from("site_admins").insert({ account_id: staff.id }), "make staff");
});
after(async () => {
  for (const c of openClients) await c.removeAllChannels();
  // Leave the switch at its default (OFF) for everyone else using the local stack.
  await adminClient().from("site_settings").update({ barter_calls_enabled: false }).eq("id", true);
  await cleanupUsers();
});

const join = async (who: TestUser) =>
  assertOk<boolean>(await who.client.rpc("set_my_barter", { opt_in: true, p_lat: LAT, p_lng: LNG }), `${who.handle} joins`);
const swipe = async (who: TestUser, target: TestUser, choice: string) =>
  assertOk<boolean>(await who.client.rpc("barter_swipe", { target_handle: target.handle, p_choice: choice }), `${who.handle} swipes`);
const start = (who: TestUser, to: TestUser, video = false) => who.client.rpc("start_barter_call", { p_handle: to.handle, p_video: video });
const answer = (who: TestUser, callId: string, accept: boolean) => who.client.rpc("answer_barter_call", { p_call_id: callId, p_accept: accept });
const end = (who: TestUser, callId: string) => who.client.rpc("end_barter_call", { p_call_id: callId });
const get = (who: TestUser, callId: string) => who.client.rpc("get_barter_call", { p_call_id: callId });

type CallRecord = { status: string; end_reason: string | null; video: boolean; is_caller: boolean };

async function match(a: TestUser, b: TestUser) {
  await swipe(a, b, "yes");
  assert.equal(await swipe(b, a, "yes"), true, "the second yes matches");
}
// Two opted-in people who matched.
async function matchedPair(): Promise<[TestUser, TestUser]> {
  const a = await createPerson(`Call A ${RUN}`);
  const b = await createPerson(`Call B ${RUN}`);
  await join(a);
  await join(b);
  await match(a, b);
  return [a, b];
}
// Moves a call's start time into the past (fixtures only: no user can write this table).
const backdate = async (callId: string, seconds: number) =>
  assertOk(await adminClient().from("barter_calls").update({ created_at: new Date(Date.now() - seconds * 1000).toISOString() }).eq("call_id", callId), "backdate");

describe("closed to everyone but the functions", () => {
  it("users cannot touch the tables or helpers, and strangers can call nothing", async () => {
    const ana = await createPerson();
    for (const table of ["barter_calls", "barter_ring_topics", "site_settings"]) {
      assertNoPrivilege(await ana.client.from(table).select("*").limit(1), `ana reads ${table}`);
    }
    assertNoPrivilege(await ana.client.from("site_settings").update({ barter_calls_enabled: true }).eq("id", true), "ana flips the switch");
    assertNoPrivilege(await ana.client.rpc("barter_finish_call", { p_id: 1, p_reason: "hung_up", p_subject: "x" }), "finish helper");
    assertNoPrivilege(await ana.client.rpc("broadcast_barter_call", { p_topic: "barter-call:x", p_event: "ended", p_payload: {} }), "broadcast helper");
    assertNoPrivilege(await ana.client.rpc("barter_ring_topic_for", { p_account: ana.id }), "ring topic helper");
    assertNoPrivilege(await ana.client.rpc("barter_expire_stale_calls"), "expiry helper");
    assertNoPrivilege(await ana.client.rpc("prune_barter_calls"), "prune");

    const anon = anonClient();
    const id = "11111111-2222-3333-4444-555555555555";
    assertNoPrivilege(await anon.rpc("barter_calls_enabled"), "anon reads the switch");
    assertNoPrivilege(await anon.rpc("start_barter_call", { p_handle: ana.handle, p_video: false }), "anon calls");
    assertNoPrivilege(await anon.rpc("answer_barter_call", { p_call_id: id, p_accept: true }), "anon answers");
    assertNoPrivilege(await anon.rpc("end_barter_call", { p_call_id: id }), "anon ends");
    assertNoPrivilege(await anon.rpc("get_barter_call", { p_call_id: id }), "anon reads a call");
    assertNoPrivilege(await anon.rpc("get_my_barter_ring_topic"), "anon ring topic");
    assertNoPrivilege(await anon.rpc("admin_set_barter_calls", { p_on: true }), "anon flips the switch");
    assertNoPrivilege(await anon.rpc("barter_may_use_call", { p_topic: "barter-call:x" }), "anon asks about a call topic");
  });
});

describe("the admin switch", () => {
  it("only staff can read or change it", async () => {
    const ana = await createPerson();
    assertDbError(await ana.client.rpc("admin_set_barter_calls", { p_on: true }), "42501", "a member can't switch calls on");
    assert.deepEqual(assertOk(await ana.client.rpc("admin_get_site_settings"), "member reads settings"), [], "a member sees nothing");
    await setCalls(false);
    const rows = assertOk<{ barter_calls_enabled: boolean; updated_by_handle: string }[]>(await staff.client.rpc("admin_get_site_settings"), "staff reads");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].barter_calls_enabled, false);
    assert.equal(rows[0].updated_by_handle, staff.handle, "who changed it last");
  });

  it("while OFF: no calls, no answers, no ring topic, and every member sees 'off'", async () => {
    const [a, b] = await matchedPair();
    await setCalls(true);
    const callId = assertOk<string>(await start(a, b), "start while on");
    await setCalls(false);
    assert.equal(assertOk(await a.client.rpc("barter_calls_enabled"), "a reads the switch"), false);
    assertDbError(await start(a, b), "NL030", "start while off");
    assertDbError(await answer(b, callId, true), "NL030", "answer while off");
    assert.equal(assertOk(await b.client.rpc("get_my_barter_ring_topic"), "ring topic while off"), null);
  });

  it("switching OFF ends every live call (ringing and active) with reason switched_off", async () => {
    const [a, b] = await matchedPair();
    const [c, d] = await matchedPair();
    await setCalls(true);
    const active = assertOk<string>(await start(a, b), "start 1");
    assert.equal(assertOk(await answer(b, active, true), "answer 1"), "answered");
    const ringing = assertOk<string>(await start(c, d), "start 2");
    const ended = await setCalls(false);
    assert.ok(ended >= 2, `at least our two calls were ended (got ${ended})`);
    for (const [who, id] of [[a, active], [c, ringing]] as const) {
      const rec = assertOk<CallRecord>(await get(who, id), "read after off");
      assert.equal(rec.status, "ended");
      assert.equal(rec.end_reason, "switched_off");
    }
  });
});

describe("only the two matched, opted-in people", () => {
  before(async () => {
    await setCalls(true);
  });

  it("a call rings, the callee answers, both read it, and either can end it once", async () => {
    const [a, b] = await matchedPair();
    const callId = assertOk<string>(await start(a, b, true), "start");
    assert.match(callId, /^[0-9a-f-]{36}$/);

    assert.deepEqual(assertOk(await get(a, callId), "a reads"), { status: "ringing", end_reason: null, video: true, is_caller: true });
    assert.deepEqual(assertOk(await get(b, callId), "b reads"), { status: "ringing", end_reason: null, video: true, is_caller: false });
    assert.equal(assertOk(await answer(a, callId, true), "the caller answers own call"), "denied", "only the callee may answer");
    assert.equal(assertOk(await answer(b, callId, true), "b answers"), "answered");
    assert.equal((assertOk<CallRecord>(await get(a, callId), "a reads")).status, "active");
    assert.equal(assertOk(await answer(b, callId, true), "answer again"), "gone", "an active call no longer rings");

    assert.equal(assertOk(await end(b, callId), "b hangs up"), true);
    assert.equal(assertOk(await end(a, callId), "a hangs up too"), false, "already over");
    const rec = assertOk<CallRecord>(await get(a, callId), "after");
    assert.equal(rec.status, "ended");
    assert.equal(rec.end_reason, "hung_up");
  });

  it("decline and cancel record the right reason", async () => {
    const [a, b] = await matchedPair();
    const declined = assertOk<string>(await start(a, b), "start");
    assert.equal(assertOk(await answer(b, declined, false), "decline"), "declined");
    assert.equal(assertOk<CallRecord>(await get(a, declined), "read").end_reason, "declined");

    const cancelled = assertOk<string>(await start(a, b), "start again");
    assert.equal(assertOk(await end(a, cancelled), "caller cancels"), true);
    assert.equal(assertOk<CallRecord>(await get(b, cancelled), "read").end_reason, "cancelled", "hung up before an answer");
  });

  it("a stranger, a one-sided yes and a company are refused; outsiders can't read, answer or end", async () => {
    const [a, b] = await matchedPair();
    const eve = await createPerson();
    await join(eve);
    await swipe(eve, a, "yes"); // one-sided: no match
    assert.equal(assertOk(await start(eve, a), "eve calls a"), null);
    const acme = await createCompany();
    assert.equal(assertOk(await start(acme, a), "a company calls"), null);

    const callId = assertOk<string>(await start(a, b), "start");
    assert.equal(assertOk(await get(eve, callId), "eve reads"), null);
    assert.equal(assertOk(await answer(eve, callId, true), "eve answers"), "denied");
    assert.equal(assertOk(await end(eve, callId), "eve ends"), false);
    assert.equal(assertOk<CallRecord>(await get(a, callId), "still ringing").status, "ringing", "the outsider changed nothing");
    await end(a, callId);
  });

  it("a person who opted out can't call or be called, and a disabled account is refused", async () => {
    const [a, b] = await matchedPair();
    assertOk(await b.client.rpc("set_my_barter", { opt_in: false, p_lat: null, p_lng: null }), "b opts out");
    assert.equal(assertOk(await start(a, b), "call an opted-out match"), null);
    assert.equal(assertOk(await start(b, a), "an opted-out person calls"), null);

    const [c, d] = await matchedPair();
    assertOk(await adminClient().from("account_disables").insert({ account_id: d.id, reason: "test" }), "disable d");
    assert.equal(assertOk(await start(c, d), "call a disabled match"), null);
  });

  it("busy: nobody can call a person who is already in a call", async () => {
    const [a, b] = await matchedPair();
    const c = await createPerson(`Call C ${RUN}`);
    await join(c);
    await match(c, b);
    const callId = assertOk<string>(await start(a, b), "a calls b");
    assertDbError(await start(c, b), "NL031", "c calls busy b");
    assertDbError(await start(b, c), "NL031", "busy b calls c");
    await end(a, callId);
    const next = assertOk<string>(await start(c, b), "c calls b once free");
    await end(c, next);
  });

  it("a call still ringing after 30 seconds is missed (and 29 seconds is not)", async () => {
    const [a, b] = await matchedPair();
    const callId = assertOk<string>(await start(a, b), "start");
    await backdate(callId, 29);
    assert.equal(assertOk<CallRecord>(await get(a, callId), "29 s").status, "ringing");
    await backdate(callId, 31);
    const rec = assertOk<CallRecord>(await get(b, callId), "31 s");
    assert.equal(rec.status, "ended");
    assert.equal(rec.end_reason, "missed");
    assert.equal(assertOk(await answer(b, callId, true), "answer too late"), "gone");
  });

  it("allows 6 calls in 10 minutes and refuses the 7th with NL010", async () => {
    const [a, b] = await matchedPair();
    for (let i = 1; i <= 6; i++) {
      const id = assertOk<string>(await start(a, b), `call ${i}`);
      assert.equal(assertOk(await end(a, id), `cancel ${i}`), true);
    }
    assertDbError(await start(a, b), "NL010", "the 7th call");
    // The other person is not limited by a's calls.
    const theirs = assertOk<string>(await start(b, a), "b calls a");
    await end(b, theirs);
  });

  it("logs the end reason and length only", async () => {
    const [a, b] = await matchedPair();
    const callId = assertOk<string>(await start(a, b), "start");
    await answer(b, callId, false);
    const { data } = await adminClient()
      .from("security_events").select("event_type, details")
      .in("event_type", ["barter.call_started", "barter.call_ended"]).in("actor_id", [a.id, b.id]);
    const ended = (data ?? []).find((r) => r.event_type === "barter.call_ended");
    assert.deepEqual(ended?.details, { reason: "declined", seconds: 0 });
    const started = (data ?? []).find((r) => r.event_type === "barter.call_started");
    assert.deepEqual(started?.details, { video: false });
    assert.ok(!JSON.stringify(data).includes(callId), "no call id in the log");
  });
});

describe("Realtime topics", () => {
  before(async () => {
    await setCalls(true);
  });

  it("call topics are for a live call's two members only; ring topics for their owner only", async () => {
    const [a, b] = await matchedPair();
    const eve = await createPerson();
    await join(eve);
    const callId = assertOk<string>(await start(a, b), "start");
    const topic = `barter-call:${callId}`;
    assert.equal(assertOk(await a.client.rpc("barter_may_use_call", { p_topic: topic }), "a"), true);
    assert.equal(assertOk(await b.client.rpc("barter_may_use_call", { p_topic: topic }), "b"), true);
    assert.equal(assertOk(await eve.client.rpc("barter_may_use_call", { p_topic: topic }), "eve"), false);
    await end(a, callId);
    assert.equal(assertOk(await a.client.rpc("barter_may_use_call", { p_topic: topic }), "a after end"), false, "an ended call's topic is closed");

    const ring = assertOk<string>(await b.client.rpc("get_my_barter_ring_topic"), "b's ring topic");
    assert.match(ring, /^barter-ring:[0-9a-f-]{36}$/);
    assert.ok(!ring.includes(b.id), "the topic name never contains an account id");
    assert.equal(assertOk(await b.client.rpc("get_my_barter_ring_topic"), "asked again"), ring, "the same topic every time");
    assert.equal(assertOk(await b.client.rpc("barter_may_ring", { p_topic: ring }), "owner"), true);
    assert.equal(assertOk(await a.client.rpc("barter_may_ring", { p_topic: ring }), "someone else"), false);

    const outsider = await createPerson();
    assert.equal(assertOk(await outsider.client.rpc("get_my_barter_ring_topic"), "not opted in"), null);
  });

  async function listen(who: TestUser, topic: string, events: string[]) {
    const got: { event: string; payload: Record<string, unknown> }[] = [];
    await who.client.realtime.setAuth();
    openClients.push(who.client);
    const channel = who.client.channel(topic, { config: { private: true } });
    for (const event of events) channel.on("broadcast", { event }, (m) => got.push({ event, payload: m.payload }));
    const status = await new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve("TIMEOUT"), 8000);
      channel.subscribe((s) => {
        if (s === "SUBSCRIBED" || s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") {
          clearTimeout(timer);
          resolve(s);
        }
      });
    });
    return { got, status, channel };
  }
  const waitFor = async (cond: () => boolean, tries = 40) => {
    for (let i = 0; i < tries && !cond(); i++) await new Promise((r) => setTimeout(r, 100));
  };

  it("the callee hears the ring, the two members swap signals, and an outsider can't join", async () => {
    const [a, b] = await matchedPair();
    const eve = await createPerson();
    await join(eve);
    const ringTopic = assertOk<string>(await b.client.rpc("get_my_barter_ring_topic"), "b's ring topic");
    const ring = await listen(b, ringTopic, ["incoming"]);
    assert.equal(ring.status, "SUBSCRIBED", "b may listen on their own ring topic");

    // WARM-UP (see 38-barter-chat.test.ts): an idle local realtime server may miss the very first database push
    // while it creates its replication slot, so we cancel and call again until a ring arrives (at most 4 calls,
    // well under the limit of 6).
    let callId = "";
    for (let attempt = 0; attempt < 4 && ring.got.length === 0; attempt++) {
      if (callId) await end(a, callId);
      callId = assertOk<string>(await start(a, b, true), "a calls b");
      await waitFor(() => ring.got.length > 0, 20);
    }
    const incoming = ring.got.find((m) => m.payload.call_id === callId);
    assert.ok(incoming, `the ring arrived (got ${JSON.stringify(ring.got)})`);
    // Realtime adds `id` to every database push: the random id of its own realtime.messages row, not an account.
    const { id: realtimeRowId, ...fields } = incoming.payload;
    assert.notEqual(realtimeRowId, a.id);
    assert.deepEqual(fields, { call_id: callId, from_handle: a.handle, video: true }, "only these fields travel");
    assert.ok(!JSON.stringify(incoming.payload).includes(a.id), "no account id on the wire");

    assert.equal(assertOk(await answer(b, callId, true), "b answers"), "answered");
    const topic = `barter-call:${callId}`;
    const aSide = await listen(a, topic, ["signal"]);
    const bSide = await listen(b, topic, ["signal"]);
    assert.equal(aSide.status, "SUBSCRIBED", "the caller may join the call topic");
    assert.equal(bSide.status, "SUBSCRIBED", "the callee may join the call topic");
    // Started now, awaited at the end (a refusal takes the server a few seconds to answer).
    const outsiderRefused = listen(eve, topic, ["signal"]);

    // Browsers MAY broadcast on a call topic: that is how the WebRTC setup data travels.
    const sent = await bSide.channel.send({ type: "broadcast", event: "signal", payload: { kind: "ready" } });
    assert.equal(sent, "ok", "a member may send on the call topic");
    await waitFor(() => aSide.got.length > 0);
    assert.deepEqual(aSide.got[0]?.payload, { kind: "ready" }, "the other member receives it");

    assert.notEqual((await outsiderRefused).status, "SUBSCRIBED", "an outsider must not be allowed to join");
    await end(a, callId);
  });
});
