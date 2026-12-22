// Integration tests for migration 0039: the Happy Hour live chat.
// Run with `npm run test:integration -- board-chat` (needs the local Supabase stack WITH Realtime on).
//
// THE PROMISES TESTED HERE
//   1. Users can touch none of the three tables directly (no grant: "permission denied"), so the
//      author of an alias message is never readable. Strangers can call nothing; helpers are closed.
//   2. Three rooms only; everyone signed in (people AND companies) can send and read.
//   3. Alias messages: stable per person per room, unique in a room, and the readable result never
//      contains the author. Companies can't use an alias. `is_mine` is only the caller's own flag.
//   4. Limits: 1-500 characters, history 1-100 newest oldest-first, hidden messages left out.
//   5. Rate limit enforced by the database: the 11th message in a minute is refused (NL010), and
//      the 201st in an hour; other people are unaffected.
//   6. The language screen applies (nothing saved, attempt recorded, 3 attempts open a flag);
//      mild workplace swearing is fine. Bans and disabled accounts can't send.
//   7. Reports: not your own, once per person, not on a hidden message; the admin queue shows the
//      REAL author of an alias message to staff only; hiding takes the message out of the history.
//   8. Real time: a member listening on the private channel receives the sanitised broadcast (no
//      account id, no author for an alias), a hide event arrives too, a stranger can't listen and a
//      member can't broadcast.
//   9. Retention: prune_board_chat removes messages older than 30 days and only the service role may run it.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser, shared } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

const openClients: SupabaseClient[] = [];
after(async () => {
  for (const c of openClients) await c.removeAllChannels();
  // Users first: their messages, aliases and reports cascade away.
  await cleanupUsers();
});

type Row = {
  id: number; body: string; created_at: string; is_anonymous: boolean; alias: string | null;
  author_handle: string | null; author_name: string | null; author_avatar_url: string | null;
  author_type: string | null; is_mine: boolean;
};

const send = (who: TestUser, room: string, body: string, anonymous = false) =>
  who.client.rpc("send_board_chat_message", { p_room: room, p_body: body, p_anonymous: anonymous });
const sendOk = async (who: TestUser, room: string, body: string, anonymous = false) =>
  assertOk<number>(await send(who, room, body, anonymous), `${who.handle} sends`);
const history = async (client: SupabaseClient, room: string, limit = 100) =>
  assertOk<Row[]>(await client.rpc("get_board_chat", { p_room: room, p_limit: limit }), "read history");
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
const report = (who: TestUser, id: number, reason = "spam", details: string | null = null) =>
  who.client.rpc("report_chat_message", { p_message_id: id, p_reason: reason, p_details: details });

// ---------- 1. Closed doors ----------
describe("who can touch the tables and functions", () => {
  it("a user has NO privilege on the three tables", async () => {
    const ana = await createPerson();
    for (const table of ["board_chat_messages", "board_chat_aliases", "board_chat_reports"]) {
      assertNoPrivilege(await ana.client.from(table).select("*").limit(1), `reads ${table}`);
    }
    assertNoPrivilege(await ana.client.from("board_chat_messages").select("author_id").limit(1), "reads author_id");
    assertNoPrivilege(
      await ana.client.from("board_chat_messages").insert({ room: "venting", author_id: ana.id, body: "x" }),
      "inserts a message directly",
    );
    assertNoPrivilege(await ana.client.from("board_chat_messages").update({ body: "y" }).eq("room", "venting"), "updates directly");
    assertNoPrivilege(await ana.client.from("board_chat_messages").delete().eq("room", "venting"), "deletes directly");
  });

  it("a stranger can call none of the functions; users can't call the internal ones", async () => {
    const anon = anonClient();
    assertNoPrivilege(await anon.rpc("send_board_chat_message", { p_room: "venting", p_body: "x", p_anonymous: false }), "anon sends");
    assertNoPrivilege(await anon.rpc("get_board_chat", { p_room: "venting", p_limit: 5 }), "anon reads");
    assertNoPrivilege(await anon.rpc("report_chat_message", { p_message_id: 1, p_reason: "spam", p_details: null }), "anon reports");
    assertNoPrivilege(await anon.rpc("admin_get_chat_reports", { p_status: "open", p_limit: 5, p_offset: 0 }), "anon admin list");
    const ana = await createPerson();
    assertNoPrivilege(await ana.client.rpc("get_or_create_chat_alias", { p_room: "venting", p_account_id: ana.id }), "alias helper");
    assertNoPrivilege(await ana.client.rpc("broadcast_board_chat", { p_room: "venting", p_event: "message", p_payload: {} }), "broadcast helper");
    assertNoPrivilege(await ana.client.rpc("prune_board_chat"), "prune");
  });
});

// ---------- 2 + 4. Rooms, text rules, history ----------
describe("rooms, text and history", () => {
  it("people and companies can send in each of the three rooms, and only those", async () => {
    const ana = await createPerson();
    const acme = await createCompany();
    for (const room of ["venting", "coworking", "collabs"]) {
      await sendOk(ana, room, `hello ${room}`);
      await sendOk(acme, room, `we are hiring ${room}`);
    }
    for (const room of ["announcements", "workshops", "nope", ""]) {
      assertDbError(await send(ana, room, "x"), "P0002", `room ${room}`);
    }
    assertDbError(await send(ana, null as unknown as string, "x"), "P0002", "null room");
  });

  it("trims, and enforces 1-500 characters at both sides of each limit", async () => {
    const ana = await createPerson();
    const id = await sendOk(ana, "coworking", "  padded \n ");
    assert.equal((await history(ana.client, "coworking")).find((r) => r.id === id)?.body, "padded");
    await sendOk(ana, "coworking", "x".repeat(500));
    assertDbError(await send(ana, "coworking", "x".repeat(501)), "23514", "501 characters");
    assertDbError(await send(ana, "coworking", "   \n\t "), "23514", "blank");
    assertDbError(await send(ana, "coworking", ""), "23514", "empty");
    assertDbError(await send(ana, "coworking", null as unknown as string), "23514", "null body");
  });

  it("history: oldest first, a room's own messages only, limit clamped to 1-100", async () => {
    const ana = await createPerson();
    const a = await sendOk(ana, "venting", "first");
    const b = await sendOk(ana, "venting", "second");
    const c = await sendOk(ana, "collabs", "elsewhere");
    const rows = await history(ana.client, "venting");
    const mine = rows.filter((r) => [a, b, c].includes(r.id));
    assert.deepEqual(mine.map((r) => r.id), [a, b], "ordered, and the other room's message is absent");
    // limit 1 = the newest only; 0 and negatives clamp up to 1; huge clamps down (no error).
    assert.deepEqual((await history(ana.client, "venting", 1)).map((r) => r.id), [Math.max(...rows.map((r) => r.id))]);
    assert.equal((await history(ana.client, "venting", 0)).length, 1);
    assert.equal((await history(ana.client, "venting", -5)).length, 1);
    assert.ok((await history(ana.client, "venting", 100000)).length <= 100);
    assert.deepEqual(await history(ana.client, "not-a-room"), [], "unknown room is empty, not an error");
  });
});

// ---------- 3. Aliases and privacy ----------
describe("alias messages", () => {
  it("the alias is stable per person per room, differs between people, and the history never shows the author", async () => {
    const ana = await createPerson("Ana Secret");
    const ben = await createPerson();
    const m1 = await sendOk(ana, "venting", "my boss is a clown", true);
    const m2 = await sendOk(ana, "venting", "second one", true);
    const m3 = await sendOk(ben, "venting", "me too", true);
    const rows = await history(ben.client, "venting");
    const r1 = rows.find((r) => r.id === m1)!;
    const r2 = rows.find((r) => r.id === m2)!;
    const r3 = rows.find((r) => r.id === m3)!;
    assert.equal(r1.is_anonymous, true);
    assert.match(r1.alias ?? "", /^[A-Z][a-z]+ [A-Z][a-z]+ \d\d$/);
    assert.equal(r1.alias, r2.alias, "same person, same room: same alias");
    assert.notEqual(r1.alias, r3.alias, "different people: different aliases");
    // Everything a reader gets, searched for the author's identity.
    const everything = JSON.stringify(await history(ben.client, "venting"));
    for (const secret of [ana.id, ana.handle, "Ana Secret", ana.email]) {
      assert.ok(!everything.includes(secret), `the history must not contain ${secret}`);
    }
    assert.equal(r1.author_name, null);
    assert.equal(r1.author_handle, null);
    assert.equal(r1.author_type, null);
  });

  it("one person gets an alias per room (not linkable across rooms by the alias)", async () => {
    const ana = await createPerson();
    const a = await sendOk(ana, "venting", "v", true);
    const b = await sendOk(ana, "coworking", "c", true);
    const va = (await history(ana.client, "venting")).find((r) => r.id === a)!;
    const vb = (await history(ana.client, "coworking")).find((r) => r.id === b)!;
    assert.ok(va.alias && vb.alias);
    // Two random names could collide by chance (1 in ~57,600), so only the row existence is asserted for the second room.
    const { data } = await adminClient().from("board_chat_aliases").select("room").eq("account_id", ana.id);
    assert.deepEqual((data ?? []).map((r) => r.room).sort(), ["coworking", "venting"]);
  });

  it("named messages show the author's public details; is_mine is only the caller's own flag", async () => {
    const ana = await createPerson("Ana Public");
    const ben = await createPerson();
    const id = await sendOk(ana, "collabs", "looking for a designer");
    const asBen = (await history(ben.client, "collabs")).find((r) => r.id === id)!;
    assert.equal(asBen.author_name, "Ana Public");
    assert.equal(asBen.author_handle, ana.handle);
    assert.equal(asBen.author_type, "person");
    assert.equal(asBen.is_mine, false);
    assert.equal((await history(ana.client, "collabs")).find((r) => r.id === id)!.is_mine, true);
  });

  it("a company can't use an alias (42501) but can chat under its own name", async () => {
    const acme = await createCompany("Acme Chat");
    assertDbError(await send(acme, "venting", "psst", true), "42501", "company alias");
    const id = await sendOk(acme, "venting", "hello from the company");
    const row = (await history(acme.client, "venting")).find((r) => r.id === id)!;
    assert.equal(row.author_type, "company");
    assert.equal(row.author_name, "Acme Chat");
  });
});

// ---------- 5. Rate limit ----------
describe("rate limit", () => {
  it("the 11th message in a minute is refused (NL010) and nobody else is affected", async () => {
    const spammer = await createPerson();
    const calm = await createPerson();
    for (let i = 1; i <= 10; i++) await sendOk(spammer, "venting", `msg ${i}`);
    assertDbError(await send(spammer, "venting", "msg 11"), "NL010", "11th in a minute");
    assertDbError(await send(spammer, "coworking", "other room, same limit"), "NL010", "the limit is per account, not per room");
    await sendOk(calm, "venting", "I'm fine");
    // After the first minute passes (backdated here, never by sleeping) sending works again.
    await adminClient().from("board_chat_messages").update({ created_at: new Date(Date.now() - 61_000).toISOString() }).eq("author_id", spammer.id);
    await sendOk(spammer, "venting", "back again");
  });

  it("the 201st message in an hour is refused, the 200th is fine", async () => {
    const heavy = await createPerson();
    const admin = adminClient();
    // 199 messages spread 2-59 minutes ago (never more than 10 inside the last minute), made with the service role.
    const rows = Array.from({ length: 199 }, (_, i) => ({
      room: "collabs", author_id: heavy.id, body: `old ${i}`,
      created_at: new Date(Date.now() - (120_000 + i * 15_000)).toISOString(),
    }));
    assertOk(await admin.from("board_chat_messages").insert(rows), "backfill");
    await sendOk(heavy, "collabs", "the 200th"); // 199 + 1 = 200: allowed
    assertDbError(await send(heavy, "collabs", "the 201st"), "NL010", "201st in an hour");
  });
});

// ---------- 6. Language screen and bans ----------
describe("language screen and bans", () => {
  it("ordinary workplace swearing is fine", async () => {
    const ana = await createPerson();
    await sendOk(ana, "venting", "this damn meeting was bullshit, my boss is an asshole");
  });

  it("blocked text returns no id, is not saved, is recorded, and the third attempt opens a flag", async () => {
    const ana = await createPerson();
    const before = (await history(ana.client, "venting")).length;
    for (let i = 0; i < 3; i++) {
      const result = await send(ana, "venting", "you should kill yourself");
      assert.equal(result.error, null, "no error");
      assert.equal(result.data, null, "no id");
    }
    assert.equal((await history(ana.client, "venting")).length, before, "nothing saved");
    const admin = adminClient();
    const { data: attempts } = await admin.from("board_blocked_attempts").select("kind, category").eq("account_id", ana.id);
    assert.equal(attempts?.length, 3);
    assert.ok(attempts?.every((a) => a.kind === "chat" && a.category === "threat"));
    const { data: flags } = await admin.from("language_flags").select("status, attempt_count").eq("account_id", ana.id);
    assert.deepEqual(flags, [{ status: "open", attempt_count: 3 }]);
  });

  it("an alias doesn't dodge the screen", async () => {
    const ana = await createPerson();
    const result = await send(ana, "venting", "you should kill yourself", true);
    assert.equal(result.data, null);
    const { data } = await adminClient().from("board_blocked_attempts").select("account_id").eq("account_id", ana.id);
    assert.equal(data?.length, 1, "recorded against the real account");
  });

  it("a banned account can't send (NL001) but can still read", async () => {
    const ana = await createPerson();
    const ben = await createPerson();
    await sendOk(ben, "venting", "something to read");
    assertOk(await adminClient().from("news_comment_bans").insert({ account_id: ana.id, reason: "test" }), "ban");
    assertDbError(await send(ana, "venting", "hi"), "NL001", "banned send");
    assert.ok((await history(ana.client, "venting")).length > 0, "reading still works");
  });

  it("a disabled account can't send (NL001)", async () => {
    const ana = await createPerson();
    assertOk(await adminClient().from("account_disables").insert({ account_id: ana.id, reason: "test" }), "disable");
    assertDbError(await send(ana, "venting", "hi"), "NL001", "disabled send");
  });
});

// ---------- 7. Reports and admin ----------
describe("reports and the admin queue", () => {
  it("report rules: not your own, once per person, reasons checked, details capped, hidden/unknown refused", async () => {
    const ana = await createPerson();
    const ben = await createPerson();
    const cy = await createPerson();
    const id = await sendOk(ana, "venting", "rude message");
    assertDbError(await report(ana, id), "42501", "own message");
    assertOk(await report(ben, id, "harassment", "  they were rude  "), "ben reports");
    assertDbError(await report(ben, id), "23505", "second report by ben");
    assertOk(await report(cy, id, "other", "d".repeat(500)), "500-character details");
    assertDbError(await report(cy, id, "not-a-reason"), "23514", "bad reason");
    assertDbError(await report(ben, 999999999), "P0002", "unknown message");
    const { data } = await adminClient().from("board_chat_reports").select("details").eq("message_id", id).order("id");
    assert.deepEqual(data?.map((r) => r.details?.length), [14, 500], "details are trimmed");
  });

  it("only staff see the queue, with the REAL author of an alias message; hiding removes the message from history", async () => {
    const ana = await createPerson("Ana Hidden");
    const ben = await createPerson();
    const boss = await sharedStaff();
    const id = await sendOk(ana, "collabs", "spam spam spam", true);
    assertOk(await report(ben, id, "spam"), "report");

    // An ordinary user gets nothing from the queue and can't resolve anything.
    assert.deepEqual(assertOk(await ben.client.rpc("admin_get_chat_reports", { p_status: "open", p_limit: 10, p_offset: 0 }), "ben queue"), []);
    assertDbError(await ben.client.rpc("admin_resolve_chat_reports", { p_message_id: id, p_action: "hide_message", p_note: null }), "42501", "ben hides");
    assert.ok((await history(ben.client, "collabs")).some((r) => r.id === id), "still visible");

    type Q = { message_id: number; author_id: string; author_handle: string; author_name: string; is_anonymous: boolean; alias: string; report_count: number; reports: { reason: string }[] };
    const queue = assertOk<Q[]>(await boss.client.rpc("admin_get_chat_reports", { p_status: "open", p_limit: 10, p_offset: 0 }), "staff queue");
    const item = queue.find((q) => q.message_id === id)!;
    assert.ok(item, "reported message is in the queue");
    assert.equal(item.author_id, ana.id, "staff see the real author");
    assert.equal(item.author_name, "Ana Hidden");
    assert.equal(item.is_anonymous, true);
    assert.equal(Number(item.report_count), 1);

    assertDbError(await boss.client.rpc("admin_resolve_chat_reports", { p_message_id: id, p_action: "explode", p_note: null }), "22023", "unknown action");
    assertDbError(await boss.client.rpc("admin_resolve_chat_reports", { p_message_id: id, p_action: "dismiss", p_note: "n".repeat(1001) }), "23514", "note too long");
    const closed = assertOk<number>(await boss.client.rpc("admin_resolve_chat_reports", { p_message_id: id, p_action: "hide_message", p_note: "spam" }), "hide");
    assert.equal(Number(closed), 1);
    assert.ok(!(await history(ben.client, "collabs")).some((r) => r.id === id), "gone from history");
    const { data: row } = await adminClient().from("board_chat_messages").select("hidden_reason").eq("id", id).single();
    assert.equal(row?.hidden_reason, "removed_by_moderator", "the row is kept");
    assert.deepEqual(assertOk<Q[]>(await boss.client.rpc("admin_get_chat_reports", { p_status: "open", p_limit: 10, p_offset: 0 }), "queue after").filter((q) => q.message_id === id), []);
    assertDbError(await report(ben, id), "P0002", "can't report a hidden message");
  });

  it("dismiss leaves the message up", async () => {
    const ana = await createPerson();
    const ben = await createPerson();
    const boss = await sharedStaff();
    const id = await sendOk(ana, "venting", "borderline");
    assertOk(await report(ben, id, "inappropriate"), "report");
    assertOk(await boss.client.rpc("admin_resolve_chat_reports", { p_message_id: id, p_action: "dismiss", p_note: null }), "dismiss");
    assert.ok((await history(ben.client, "venting")).some((r) => r.id === id));
  });
});

// ---------- 8. Real time ----------
describe("real time delivery", () => {
  // Joins a room's private channel as `who` and collects what is broadcast; resolves once subscribed.
  async function listen(who: TestUser, room: string) {
    const events: { event: string; payload: Record<string, unknown> }[] = [];
    await who.client.realtime.setAuth();
    const channel = who.client.channel(`board-chat:${room}`, { config: { private: true } });
    openClients.push(who.client);
    channel.on("broadcast", { event: "message" }, (m) => events.push({ event: "message", payload: m.payload }));
    channel.on("broadcast", { event: "hidden" }, (m) => events.push({ event: "hidden", payload: m.payload }));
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

  it("a member receives a sanitised broadcast; an alias message carries no author; a hide event follows", async () => {
    const ana = await createPerson("Ana Wire");
    const ben = await createPerson();
    const boss = await sharedStaff();
    const room = "coworking";
    const { events, status } = await listen(ben, room);
    assert.equal(status, "SUBSCRIBED", "a member can listen on the private channel");
    // Warm-up messages come from boss, so ana's 10-a-minute limit is untouched.
    await warmUp(events, () => sendOk(boss, room, "warm-up"));

    const named = await sendOk(ana, room, "named wire message");
    const aliased = await sendOk(ana, room, "aliased wire message", true);
    await waitFor(() => events.filter((e) => e.event === "message").length >= 2);
    const msgs = events.filter((e) => e.event === "message").map((e) => e.payload);
    const n = msgs.find((p) => p.id === named)!;
    const a = msgs.find((p) => p.id === aliased)!;
    assert.ok(n && a, `both messages arrived (got ${JSON.stringify(events)}; sent ${named}, ${aliased})`);
    assert.equal(n.author_name, "Ana Wire");
    assert.equal(a.author_name, null);
    assert.equal(a.author_handle, null);
    assert.ok(typeof a.alias === "string" && a.alias.length > 0);
    // No account id anywhere in what went over the wire.
    assert.ok(!JSON.stringify(msgs).includes(ana.id), "the broadcast never contains the author's account id");
    assert.ok(!Object.keys(a).some((k) => /author_id|account/.test(k)), "no id-like key");

    assertOk(await report(ben, aliased, "spam"), "report");
    assertOk(await boss.client.rpc("admin_resolve_chat_reports", { p_message_id: aliased, p_action: "hide_message", p_note: null }), "hide");
    await waitFor(() => events.some((e) => e.event === "hidden"));
    assert.deepEqual(events.find((e) => e.event === "hidden")?.payload, { id: aliased }, "only the id travels");
  });

  // The three refusals below share ONE test so their waits overlap. The realtime server takes about 5 seconds to
  // send a refusal (CHANNEL_ERROR "Unauthorized"), while a permitted join answers in milliseconds. Run one after
  // another, the two refused joins cost about 12 seconds; started together, the whole test takes about 5. We still
  // wait for the server's real answer rather than shortening the timeout, so "not SUBSCRIBED" means the server said
  // no, not just that we stopped waiting.
  it("a stranger can't join the private channel, a room outside the three can't be listened to, and a member can't broadcast", async () => {
    const ben = await createPerson();
    const dan = await createPerson();
    const anon = anonClient();
    openClients.push(anon);
    const ch = anon.channel("board-chat:venting", { config: { private: true } });
    // Started now, awaited at the end: both refusals run while the forged broadcast is tried.
    const anonRefused = new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve("TIMEOUT"), 8000);
      ch.subscribe((s) => {
        if (s === "SUBSCRIBED" || s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") {
          clearTimeout(timer);
          resolve(s);
        }
      });
    });
    const outsideRefused = listen(dan, "announcements");

    // Another member listens; ben tries to broadcast a fake message on the channel.
    const cy = await createPerson();
    const { events, status } = await listen(cy, "venting");
    assert.equal(status, "SUBSCRIBED");
    await ben.client.realtime.setAuth();
    openClients.push(ben.client);
    const sender = ben.client.channel("board-chat:venting", { config: { private: true } });
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 5000);
      sender.subscribe((s) => {
        if (s === "SUBSCRIBED" || s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    await sender.send({ type: "broadcast", event: "message", payload: { id: 1, body: "forged", created_at: new Date().toISOString(), is_anonymous: true, alias: "Fake Fox 11" } });
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(events.filter((e) => e.event === "message").length, 0, "a forged client broadcast must not reach listeners");

    assert.notEqual(await anonRefused, "SUBSCRIBED", "anon must not be allowed to listen");
    assert.notEqual((await outsideRefused).status, "SUBSCRIBED", "a room outside the three can't be listened to");
  });
});

// ---------- 9. Retention ----------
describe("retention", () => {
  it("prune_board_chat removes messages older than 30 days (and keeps the rest); only the service role may run it", async () => {
    const ana = await createPerson();
    const old = await sendOk(ana, "venting", "ancient");
    const fresh = await sendOk(ana, "venting", "recent");
    const admin = adminClient();
    await admin.from("board_chat_messages").update({ created_at: new Date(Date.now() - 31 * 86_400_000).toISOString() }).eq("id", old);
    // 29 days is still kept.
    const keep = await sendOk(ana, "venting", "twenty-nine days");
    await admin.from("board_chat_messages").update({ created_at: new Date(Date.now() - 29 * 86_400_000).toISOString() }).eq("id", keep);
    assertNoPrivilege(await ana.client.rpc("prune_board_chat"), "ana prunes");
    assertOk(await admin.rpc("prune_board_chat"), "service role prunes");
    const { data } = await admin.from("board_chat_messages").select("id").in("id", [old, fresh, keep]);
    assert.deepEqual((data ?? []).map((r) => r.id).sort((a, b) => a - b), [fresh, keep].sort((a, b) => a - b));
  });
});

// ---------- 10. Deleting an account ----------
describe("account deletion", () => {
  it("messages, aliases and reports go with the account", async () => {
    const ana = await createPerson();
    const ben = await createPerson();
    const id = await sendOk(ana, "venting", "bye", true);
    assertOk(await report(ben, id), "report");
    await adminClient().auth.admin.deleteUser(ana.id);
    const admin = adminClient();
    assert.equal((await admin.from("board_chat_messages").select("id").eq("author_id", ana.id)).data?.length, 0);
    assert.equal((await admin.from("board_chat_aliases").select("room").eq("account_id", ana.id)).data?.length, 0);
    assert.equal((await admin.from("board_chat_reports").select("id").eq("message_id", id)).data?.length, 0);
  });
});
