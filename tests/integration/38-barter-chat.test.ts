// Integration tests for migration 0052: the Barter / Trade match chat.
// Run with `npm run test:integration -- barter-chat` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. The message table and the helpers are closed to users; strangers (anon) can call nothing.
//   2. Only the TWO people of a match can read or send in their conversation, and only while both are
//      opted in. A one-sided yes, a stranger or a company gets nothing; the refusal is logged.
//   3. Each side sees the same messages with `from_them` from its own point of view, in order.
//   4. Text rules: 1-500 characters; at most 20 messages a minute (NL010).
//   5. The log row for a sent message carries no text.
//   6. Real time: a match member receives the sanitised broadcast; an outsider cannot join the
//      private channel, and nobody can broadcast from a browser.
//   7. Typing (migration 0053): a member's presence (`typing: true`) reaches the other member and goes
//      away on untrack. Opening presence did not open broadcast: the forged-message check in (6) runs
//      with the 0053 policies in place.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

const RUN = randomBytes(3).toString("hex");
// Far from any seed data, like 37-barter.test.ts, so nobody else is ever "nearby".
const LAT = 64.85;
const LNG = -147.7;

const openClients: SupabaseClient[] = [];
after(async () => {
  for (const c of openClients) await c.removeAllChannels();
  await cleanupUsers();
});

const join = async (who: TestUser) =>
  assertOk<boolean>(await who.client.rpc("set_my_barter", { opt_in: true, p_lat: LAT, p_lng: LNG }), `${who.handle} joins`);
const swipe = async (who: TestUser, target: TestUser, choice: string) =>
  assertOk<boolean>(await who.client.rpc("barter_swipe", { target_handle: target.handle, p_choice: choice }), `${who.handle} swipes`);
const send = (who: TestUser, to: TestUser, body: string) => who.client.rpc("send_barter_message", { p_handle: to.handle, p_body: body });
const read = (who: TestUser, other: TestUser, limit = 100) => who.client.rpc("get_barter_chat", { p_handle: other.handle, p_limit: limit });

type Chat = { topic: string; messages: { id: number; body: string; created_at: string; from_them: boolean }[] };

// Two opted-in people who matched.
async function matchedPair(): Promise<[TestUser, TestUser]> {
  const a = await createPerson(`Chat A ${RUN}`);
  const b = await createPerson(`Chat B ${RUN}`);
  await join(a);
  await join(b);
  await swipe(a, b, "yes");
  assert.equal(await swipe(b, a, "yes"), true, "the second yes matches");
  return [a, b];
}

const deniedCount = async (who: TestUser, subject: string) => {
  const { count } = await adminClient()
    .from("security_events").select("id", { count: "exact", head: true })
    .eq("actor_id", who.id).eq("event_type", "access.denied").eq("subject", subject);
  return count ?? 0;
};

describe("closed to everyone but the two functions", () => {
  it("users cannot touch the table or the helpers, and strangers can call nothing", async () => {
    const ana = await createPerson();
    assertNoPrivilege(await ana.client.from("barter_messages").select("*").limit(1), "ana reads messages");
    assertNoPrivilege(await ana.client.from("barter_messages").insert({ a_id: ana.id, b_id: ana.id, sender_id: ana.id, body: "x" }), "ana writes a message");
    assertNoPrivilege(await ana.client.rpc("barter_find_match", { p_handle: ana.handle }), "match helper");
    assertNoPrivilege(await ana.client.rpc("broadcast_barter_chat", { p_chat_id: "11111111-2222-3333-4444-555555555555", p_event: "message", p_payload: {} }), "broadcast helper");
    assertNoPrivilege(await ana.client.rpc("prune_barter_messages"), "prune");
    assertNoPrivilege(await ana.client.from("barter_matches").select("chat_id").limit(1), "chat ids are unreadable");

    const anon = anonClient();
    assertNoPrivilege(await anon.rpc("send_barter_message", { p_handle: ana.handle, p_body: "hi" }), "anon sends");
    assertNoPrivilege(await anon.rpc("get_barter_chat", { p_handle: ana.handle, p_limit: 10 }), "anon reads");
    assertNoPrivilege(await anon.rpc("barter_may_listen", { p_topic: "barter-chat:x" }), "anon asks about a channel");
  });
});

describe("only the two matched, opted-in people", () => {
  it("they send and read each other's messages, each from their own point of view", async () => {
    const [a, b] = await matchedPair();
    const m1 = assertOk<number>(await send(a, b, "Hi! I can photograph your menu."), "a sends");
    const m2 = assertOk<number>(await send(b, a, "Great, I can edit your website copy."), "b sends");
    assert.ok(m2 > m1, "ids grow");

    const seenByA = assertOk<Chat>(await read(a, b), "a reads");
    const seenByB = assertOk<Chat>(await read(b, a), "b reads");
    assert.deepEqual(seenByA.messages.map((m) => [m.body, m.from_them]), [["Hi! I can photograph your menu.", false], ["Great, I can edit your website copy.", true]]);
    assert.deepEqual(seenByB.messages.map((m) => [m.body, m.from_them]), [["Hi! I can photograph your menu.", true], ["Great, I can edit your website copy.", false]]);
    assert.equal(seenByA.topic, seenByB.topic, "both sides get the same channel");
    assert.match(seenByA.topic, /^barter-chat:[0-9a-f-]{36}$/);
    assert.ok(!seenByA.topic.includes(a.id) && !seenByA.topic.includes(b.id), "the channel name never contains an account id");
    assert.ok(seenByA.messages.every((m) => !("sender_id" in m)), "no sender id is returned");
  });

  it("returns the newest messages, oldest first, and clamps the page size", async () => {
    const [a, b] = await matchedPair();
    for (const n of [1, 2, 3]) assertOk(await send(a, b, `message ${n}`), `send ${n}`);
    const two = assertOk<Chat>(await read(b, a, 2), "limit 2");
    assert.deepEqual(two.messages.map((m) => m.body), ["message 2", "message 3"]);
    const zero = assertOk<Chat>(await read(b, a, 0), "limit 0 is clamped up to 1");
    assert.deepEqual(zero.messages.map((m) => m.body), ["message 3"]);
  });

  it("a stranger, a one-sided yes and a company are refused, and refusals are logged", async () => {
    const [a, b] = await matchedPair();
    const eve = await createPerson();
    await join(eve);
    const co = await createCompany();
    // Eve is opted in but not matched with a or b.
    assert.equal(assertOk(await send(eve, a, "let me in"), "eve sends to a"), 0, "eve sends to a is refused (0)");
    assert.equal(assertOk(await read(eve, a), "eve reads"), null, "eve gets nothing, not even a channel name");
    // One-sided yes: a says yes to eve; eve has not answered.
    await swipe(a, eve, "yes");
    assert.equal(assertOk(await send(a, eve, "hello?"), "a messages someone who has not said yes"), 0, "a messages someone who has not said yes is refused (0)");
    assert.equal(assertOk(await send(eve, a, "hello?"), "eve messages someone she has not said yes to"), 0, "eve messages someone she has not said yes to is refused (0)");
    // A company can't take part at all.
    assert.equal(assertOk(await send(co, a, "buy now"), "company sends"), 0, "company sends is refused (0)");
    assert.equal(assertOk(await read(co, a), "company reads"), null);
    assert.ok((await deniedCount(eve, "send_barter_message")) >= 1, "the refusal is logged");
    assert.ok((await deniedCount(co, "send_barter_message")) >= 1, "the company's refusal is logged");
    // The matched pair never saw any of it.
    assert.deepEqual(assertOk<Chat>(await read(a, b), "a reads").messages, []);
  });

  it("a non-opted-in caller is refused even with an old match, and opting out hides the conversation", async () => {
    const [a, b] = await matchedPair();
    assertOk(await send(a, b, "before opting out"), "send");
    assertOk(await b.client.rpc("set_my_barter", { opt_in: false, p_lat: null, p_lng: null }), "b opts out");
    assert.equal(assertOk(await send(a, b, "still there?"), "a messages someone who opted out"), 0, "a messages someone who opted out is refused (0)");
    assert.equal(assertOk(await read(a, b), "a reads"), null, "a can't read it while b is out");
    assert.equal(assertOk(await send(b, a, "hi from out"), "b, opted out, can't send"), 0, "b, opted out, can't send is refused (0)");
    assert.equal(assertOk(await read(b, a), "b reads"), null);
    // Back in: the conversation is still there.
    await join(b);
    assert.deepEqual(assertOk<Chat>(await read(a, b), "a reads again").messages.map((m) => m.body), ["before opting out"]);
  });

  it("a disabled account can't be messaged or message", async () => {
    const [a, b] = await matchedPair();
    await adminClient().from("account_disables").insert({ account_id: b.id, reason: "test" });
    assert.equal(assertOk(await send(a, b, "are you there"), "messaging a disabled account"), 0, "messaging a disabled account is refused (0)");
    assert.equal(assertOk(await read(a, b), "reading"), null);
  });
});

describe("text rules and the rate limit", () => {
  it("accepts 500 characters, refuses 501 and empty text with 23514, and trims", async () => {
    const [a, b] = await matchedPair();
    assertOk(await send(a, b, "a".repeat(500)), "exactly 500");
    assertDbError(await send(a, b, "a".repeat(501)), "23514", "501");
    assertDbError(await send(a, b, "   \n "), "23514", "only spaces");
    assertDbError(await send(a, b, ""), "23514", "empty");
    assertDbError(await send(a, b, null as unknown as string), "23514", "null");
    assertOk(await send(a, b, "  padded  "), "padded");
    const last = assertOk<Chat>(await read(b, a), "read").messages.at(-1);
    assert.equal(last?.body, "padded");
  });

  it("allows 20 messages a minute and refuses the 21st with NL010", async () => {
    const [a, b] = await matchedPair();
    for (let i = 1; i <= 20; i++) assertOk(await send(a, b, `rate ${i}`), `message ${i}`);
    assertDbError(await send(a, b, "rate 21"), "NL010", "the 21st in a minute");
    // The other person has their own allowance.
    assertOk(await send(b, a, "my turn"), "b is unaffected");
  });
});

describe("logging", () => {
  it("writes barter.message_sent with no text and no counts of private things", async () => {
    const [a, b] = await matchedPair();
    assertOk(await send(a, b, "secret-words-xyz"), "send");
    const { data } = await adminClient()
      .from("security_events").select("details, subject").eq("actor_id", a.id).eq("event_type", "barter.message_sent");
    assert.equal(data?.length, 1);
    assert.deepEqual(data?.[0].details, {});
    assert.ok(!JSON.stringify(data).includes("secret-words-xyz"));
  });
});

describe("real time delivery", () => {
  async function listen(who: TestUser, topic: string) {
    const events: Record<string, unknown>[] = [];
    await who.client.realtime.setAuth();
    openClients.push(who.client);
    const channel = who.client.channel(topic, { config: { private: true } });
    channel.on("broadcast", { event: "message" }, (m) => events.push(m.payload));
    const status = await new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve("TIMEOUT"), 8000);
      channel.subscribe((s) => {
        if (s === "SUBSCRIBED" || s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") {
          clearTimeout(timer);
          resolve(s);
        }
      });
    });
    return { events, status, channel };
  }
  const waitFor = async (cond: () => boolean) => {
    for (let i = 0; i < 80 && !cond(); i++) await new Promise((r) => setTimeout(r, 100));
  };
  // WARM-UP. When the local realtime server has been idle, the first subscription makes it connect to the database
  // and CREATE a new replication slot (its log says "Create replication slot ... Starting stream replication"). A slot
  // only sees changes made after it exists, so a message sent in that moment is never broadcast, and the first live
  // test in a file failed now and then with "got []". So before the real message we send warm-up messages until one
  // arrives (up to 5 tries, 2 seconds each), then forget them: the test's own checks run unchanged, on a pipeline
  // that is known to be live. Polling for a delivery is waiting for something to happen, not sleeping for a set time.
  const warmUp = async (events: unknown[], sendOne: () => PromiseLike<unknown>) => {
    for (let attempt = 0; attempt < 5 && events.length === 0; attempt++) {
      await sendOne();
      for (let i = 0; i < 20 && events.length === 0; i++) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(events.length > 0, "the realtime pipeline never delivered a warm-up message");
    events.length = 0;
  };

  it("the other person receives a sanitised broadcast, and an outsider cannot listen or forge one", async () => {
    const [a, b] = await matchedPair();
    const eve = await createPerson();
    await join(eve);
    const { topic } = assertOk<Chat>(await read(b, a), "topic");

    const mine = await listen(b, topic);
    assert.equal(mine.status, "SUBSCRIBED", "a match member can listen on the private channel");

    // The two refusals below take the server about 5 seconds each to answer (a permitted join takes milliseconds).
    // They are STARTED now and awaited at the end, so they run while the message and the forged broadcast are
    // checked: one 5-second wait instead of two after everything else. We still wait for the server's real answer.
    const outsiderRefused = listen(eve, topic);
    const anon = anonClient();
    openClients.push(anon);
    const anonCh = anon.channel(topic, { config: { private: true } });
    const anonRefused = new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve("TIMEOUT"), 8000);
      anonCh.subscribe((s) => {
        if (s === "SUBSCRIBED" || s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") {
          clearTimeout(timer);
          resolve(s);
        }
      });
    });

    // a sends the warm-up too (only a and b may message each other); 20 a minute leaves plenty of room.
    await warmUp(mine.events, () => send(a, b, "warm-up"));
    const id = assertOk<number>(await send(a, b, "live hello"), "send");
    await waitFor(() => mine.events.length >= 1);
    const payload = mine.events.find((p) => p.id === id);
    assert.ok(payload, `the message arrived (got ${JSON.stringify(mine.events)})`);
    assert.equal(payload.body, "live hello");
    assert.equal(payload.from_handle, a.handle);
    assert.deepEqual(Object.keys(payload).sort(), ["body", "created_at", "from_handle", "id"], "only these fields travel");
    assert.ok(!JSON.stringify(payload).includes(a.id), "no account id on the wire");

    // A member can't broadcast from a browser (no insert policy), so a forged message never arrives.
    await mine.channel.send({ type: "broadcast", event: "message", payload: { id: 99999999, body: "forged", created_at: new Date().toISOString(), from_handle: a.handle } });
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok(!mine.events.some((p) => p.body === "forged"), "a forged broadcast is not delivered");

    // Someone who is not in the match, and anon, are refused the channel (started above, answered by now or soon).
    assert.notEqual((await outsiderRefused).status, "SUBSCRIBED", "an outsider must not be allowed to listen");
    assert.notEqual(await anonRefused, "SUBSCRIBED", "anon must not be allowed to listen");
  });

  it("typing: one member's presence reaches the other, and goes away when they stop", async () => {
    const [a, b] = await matchedPair();
    const { topic } = assertOk<Chat>(await read(a, b), "topic");

    // Join with presence the way the drawer does: a random key per visit and a sync listener.
    async function joinWithPresence(who: TestUser, key: string) {
      await who.client.realtime.setAuth();
      openClients.push(who.client);
      const channel = who.client.channel(topic, { config: { private: true, presence: { key } } });
      let state: Record<string, unknown[]> = {};
      channel.on("presence", { event: "sync" }, () => {
        state = channel.presenceState();
      });
      const status = await new Promise<string>((resolve) => {
        const timer = setTimeout(() => resolve("TIMEOUT"), 8000);
        channel.subscribe((s) => {
          if (s === "SUBSCRIBED" || s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") {
            clearTimeout(timer);
            resolve(s);
          }
        });
      });
      return { channel, status, state: () => state };
    }

    const typer = await joinWithPresence(a, `key-a-${RUN}`);
    const watcher = await joinWithPresence(b, `key-b-${RUN}`);
    assert.equal(typer.status, "SUBSCRIBED", "a member may join with presence");
    assert.equal(watcher.status, "SUBSCRIBED", "the other member may join with presence");

    const aTyping = () => (watcher.state()[`key-a-${RUN}`] ?? []).some((m) => (m as { typing?: unknown }).typing === true);
    const sent = await typer.channel.track({ typing: true });
    assert.equal(sent, "ok", "a member is allowed to share presence");
    await waitFor(aTyping);
    assert.ok(aTyping(), `b sees a typing (state ${JSON.stringify(watcher.state())})`);

    await typer.channel.untrack();
    await waitFor(() => !aTyping());
    assert.ok(!aTyping(), "b no longer sees a typing after untrack");
  });

  it("barter_may_listen is true for the two members and false for everyone else", async () => {
    const [a, b] = await matchedPair();
    const eve = await createPerson();
    const { topic } = assertOk<Chat>(await read(a, b), "topic");
    assert.equal(assertOk(await a.client.rpc("barter_may_listen", { p_topic: topic }), "a"), true);
    assert.equal(assertOk(await b.client.rpc("barter_may_listen", { p_topic: topic }), "b"), true);
    assert.equal(assertOk(await eve.client.rpc("barter_may_listen", { p_topic: topic }), "eve"), false);
    assert.equal(assertOk(await a.client.rpc("barter_may_listen", { p_topic: "barter-chat:00000000-0000-0000-0000-000000000000" }), "a, other"), false);
    assert.equal(assertOk(await a.client.rpc("barter_may_listen", { p_topic: "board-chat:venting" }), "a, board topic"), false);
  });
});
