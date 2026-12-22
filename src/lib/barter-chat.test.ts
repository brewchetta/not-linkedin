// Tests for src/lib/barter-chat.ts (the match chat's pure rules). Run with `npm test`.
//
// Numbers are written out by hand on purpose (500 characters, 20 a minute, 300 an hour, 30 days); the
// drift tests at the bottom read migration 0052, so a change on only one side fails.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BARTER_CHAT_ERRORS,
  BARTER_CHAT_HISTORY_LIMIT,
  BARTER_CHAT_PER_HOUR,
  BARTER_CHAT_PER_MINUTE,
  BARTER_CHAT_RETENTION_DAYS,
  BARTER_TYPING_IDLE_MS,
  MAX_BARTER_MESSAGE_LENGTH,
  addBarterMessage,
  barterChatError,
  barterChatErrorFromDb,
  isOtherTyping,
  messageStamp,
  parseBarterChat,
  parseBarterInput,
  parseBarterMessage,
  parseBarterMessageId,
  type BarterChatMessage,
} from "./barter-chat.ts";

const TOPIC = "barter-chat:11111111-2222-3333-4444-555555555555";
const msg = (id: number, over: Partial<BarterChatMessage> = {}): BarterChatMessage => ({
  id,
  body: `hello ${id}`,
  created_at: "2026-12-21T15:05:00Z",
  from_them: false,
  ...over,
});

describe("limits", () => {
  it("are pinned to the policy numbers", () => {
    assert.equal(MAX_BARTER_MESSAGE_LENGTH, 500);
    assert.equal(BARTER_CHAT_HISTORY_LIMIT, 100);
    assert.equal(BARTER_CHAT_PER_MINUTE, 20);
    assert.equal(BARTER_CHAT_PER_HOUR, 300);
    assert.equal(BARTER_CHAT_RETENTION_DAYS, 30);
  });
});

describe("parseBarterInput", () => {
  it("trims the text", () => {
    assert.deepEqual(parseBarterInput("  hi there \n"), { ok: true, value: "hi there" });
  });
  it("refuses empty, whitespace-only and non-string input", () => {
    for (const v of ["", "   \n\t", null, undefined, 42, {}]) {
      assert.deepEqual(parseBarterInput(v), { ok: false, error: "empty" });
    }
  });
  it("accepts exactly 500 characters and refuses 501 (after trimming)", () => {
    assert.equal(parseBarterInput("a".repeat(500)).ok, true);
    assert.deepEqual(parseBarterInput("a".repeat(501)), { ok: false, error: "too_long" });
    assert.equal(parseBarterInput(` ${"a".repeat(500)} `).ok, true);
  });
});

describe("errors", () => {
  it("looks codes up by own property only", () => {
    assert.equal(barterChatError("rate_limited"), BARTER_CHAT_ERRORS.rate_limited);
    assert.equal(barterChatError("constructor"), null);
    assert.equal(barterChatError("toString"), null);
    assert.equal(barterChatError(7), null);
    assert.equal(barterChatError(undefined), null);
  });
  it("maps database codes to ours", () => {
    assert.equal(barterChatErrorFromDb("NL010"), "rate_limited");
    assert.equal(barterChatErrorFromDb("NL001"), "banned");
    assert.equal(barterChatErrorFromDb("42501"), "not_allowed");
    assert.equal(barterChatErrorFromDb("23514"), "too_long");
    assert.equal(barterChatErrorFromDb("XX000"), "failed");
    assert.equal(barterChatErrorFromDb(undefined), "failed");
  });
  it("the rate-limit words name the real per-minute number", () => {
    assert.match(BARTER_CHAT_ERRORS.rate_limited, /at most 20 a minute/);
    assert.match(BARTER_CHAT_ERRORS.too_long, /500 characters/);
  });
});

describe("parseBarterMessageId", () => {
  it("accepts positive safe integers and digit strings", () => {
    assert.equal(parseBarterMessageId(5), 5);
    assert.equal(parseBarterMessageId("123"), 123);
  });
  it("refuses zero, negatives, fractions, huge, and non-numbers", () => {
    for (const v of [0, -1, 1.5, 2 ** 53, "0", "-3", "1e3", "1234567890123456", "abc", null, {}]) {
      assert.equal(parseBarterMessageId(v), null, String(v));
    }
  });
});

describe("parseBarterMessage", () => {
  it("reads a history row, which says from_them itself", () => {
    const row = { id: 3, body: "hi", created_at: "2026-12-21T15:05:00Z", from_them: true };
    assert.deepEqual(parseBarterMessage(row), { id: 3, body: "hi", created_at: "2026-12-21T15:05:00Z", from_them: true });
  });
  it("reads a broadcast, deciding from_them by comparing the sender's handle with the other person's", () => {
    const b = { id: 4, body: "yo", created_at: "2026-12-21T15:06:00Z", from_handle: "priya" };
    assert.equal(parseBarterMessage(b, "priya")?.from_them, true);
    assert.equal(parseBarterMessage(b, "marcus")?.from_them, false);
  });
  it("drops a broadcast when no handle was given to compare, and a row with neither field", () => {
    assert.equal(parseBarterMessage({ id: 4, body: "yo", created_at: "2026-12-21T15:06:00Z", from_handle: "priya" }), null);
    assert.equal(parseBarterMessage({ id: 4, body: "yo", created_at: "2026-12-21T15:06:00Z" }, "priya"), null);
  });
  it("drops malformed messages", () => {
    const ok = { id: 1, body: "x", created_at: "2026-12-21T15:05:00Z", from_them: false };
    assert.notEqual(parseBarterMessage(ok), null);
    for (const bad of [
      null, "text", 5,
      { ...ok, id: 0 },
      { ...ok, id: "abc" },
      { ...ok, body: "" },
      { ...ok, body: "a".repeat(501) },
      { ...ok, body: 5 },
      { ...ok, created_at: "not a date" },
      { ...ok, created_at: undefined },
      { ...ok, from_them: "yes" },
    ]) {
      assert.equal(parseBarterMessage(bad), null, JSON.stringify(bad));
    }
  });
  it("does not carry extra fields through (an id of someone else can't ride along)", () => {
    const out = parseBarterMessage({ id: 1, body: "x", created_at: "2026-12-21T15:05:00Z", from_them: true, sender_id: "secret" });
    assert.deepEqual(Object.keys(out ?? {}).sort(), ["body", "created_at", "from_them", "id"]);
  });
});

describe("parseBarterChat", () => {
  it("reads the topic and the good messages, dropping bad ones", () => {
    const doc = {
      topic: TOPIC,
      messages: [{ id: 1, body: "a", created_at: "2026-12-21T15:05:00Z", from_them: true }, { id: "x" }, 7],
    };
    const out = parseBarterChat(doc);
    assert.equal(out?.topic, TOPIC);
    assert.deepEqual(out?.messages.map((m) => m.id), [1]);
  });
  it("accepts an empty conversation", () => {
    assert.deepEqual(parseBarterChat({ topic: TOPIC, messages: [] }), { topic: TOPIC, messages: [] });
  });
  it("refuses a missing document, a wrong topic, or a missing list", () => {
    assert.equal(parseBarterChat(null), null); // the RPC's answer to a caller who isn't allowed
    assert.equal(parseBarterChat("x"), null);
    assert.equal(parseBarterChat({ topic: "board-chat:venting", messages: [] }), null);
    assert.equal(parseBarterChat({ topic: `${TOPIC}/../x`, messages: [] }), null);
    assert.equal(parseBarterChat({ topic: TOPIC }), null);
    assert.equal(parseBarterChat({ topic: 5, messages: [] }), null);
  });
});

describe("addBarterMessage", () => {
  it("ignores a message that is already there", () => {
    const list = [msg(1), msg(2)];
    assert.deepEqual(addBarterMessage(list, msg(2, { body: "changed" })).map((m) => m.body), ["hello 1", "hello 2"]);
  });
  it("keeps id order even when a message arrives late", () => {
    assert.deepEqual(addBarterMessage([msg(1), msg(3)], msg(2)).map((m) => m.id), [1, 2, 3]);
  });
  it("keeps only the newest 100", () => {
    const list = Array.from({ length: 100 }, (_, i) => msg(i + 1));
    const next = addBarterMessage(list, msg(101));
    assert.equal(next.length, 100);
    assert.equal(next[0].id, 2);
    assert.equal(next[99].id, 101);
  });
  it("does not change the list it was given", () => {
    const list = [msg(1)];
    addBarterMessage(list, msg(2));
    assert.equal(list.length, 1);
  });
});

describe("messageStamp", () => {
  const NOW = new Date("2026-12-21T20:00:00Z"); // 3:00 PM in New York
  it("shows only the time for today", () => {
    assert.equal(messageStamp("2026-12-21T15:05:00Z", NOW, "America/New_York"), "10:05 AM");
  });
  it("adds the date for another day this year", () => {
    assert.equal(messageStamp("2026-12-19T15:05:00Z", NOW, "America/New_York"), "Dec 19, 10:05 AM");
  });
  it("adds the year for an earlier year", () => {
    assert.equal(messageStamp("2025-12-21T15:05:00Z", NOW, "America/New_York"), "Dec 21, 2025, 10:05 AM");
  });
  it("uses the reader's zone to decide what 'today' is (late evening UTC is still yesterday in New York)", () => {
    // 2026-12-22 02:00 UTC = Dec 21 9:00 PM in New York, same day as NOW there, but the next day in UTC.
    assert.equal(messageStamp("2026-12-22T02:00:00Z", NOW, "America/New_York"), "9:00 PM");
    assert.equal(messageStamp("2026-12-22T02:00:00Z", NOW, "UTC"), "Dec 22, 2:00 AM");
  });
  it("returns nothing for a date it can't read", () => {
    assert.equal(messageStamp("nope", NOW, "UTC"), "");
  });
  it("works without an explicit zone", () => {
    assert.match(messageStamp("2026-12-21T20:00:00Z", NOW), /\d{1,2}:\d{2}\s?[AP]M/);
  });
});

// ---------- Drift: the numbers above equal the database's (migration 0052) ----------
const sql = readFileSync(new URL("../../supabase/migrations/0052_barter_chat.sql", import.meta.url), "utf8")
  .split("\n")
  .filter((l) => !l.trim().startsWith("--"))
  .join("\n");

describe("migration 0052 matches this file", () => {
  it("body length 1-500", () => {
    assert.match(sql, /char_length\(body\) between 1 and 500/);
    assert.match(sql, /char_length\(v_body\) > 500/);
  });
  it("rate limit 20 a minute and 300 an hour", () => {
    assert.match(sql, /interval '1 minute'\) >= 20/);
    assert.match(sql, /interval '1 hour'\) >= 300/);
  });
  it("retention is 30 days", () => {
    assert.match(sql, /interval '30 days'/);
  });
  it("history is clamped to 100", () => {
    assert.match(sql, /least\(coalesce\(p_limit, 100\), 100\)/);
  });
  it("the topic format is barter-chat:<uuid> in the reader, the broadcaster and the policy helper", () => {
    assert.equal((sql.match(/'barter-chat:' \|\| [a-z_.]*chat_id::text/g) ?? []).length, 3);
  });
  it("users can run only the two chat functions, and not the helpers", () => {
    assert.match(sql, /grant execute on function get_barter_chat\(text, int\) to authenticated/);
    assert.match(sql, /grant execute on function send_barter_message\(text, text\) to authenticated/);
    assert.doesNotMatch(sql, /to anon/);
    for (const fn of ["barter_find_match(text)", "broadcast_barter_chat(uuid, text, jsonb)", "prune_barter_messages()"]) {
      assert.ok(sql.includes(`revoke execute on function ${fn} from public, anon, authenticated`), fn);
    }
  });
  it("the table has RLS on and no user privileges", () => {
    assert.match(sql, /alter table barter_messages enable row level security/);
    assert.match(sql, /revoke all on barter_messages from anon, authenticated/);
  });
  it("the realtime policy lets members only receive (no insert policy)", () => {
    assert.match(sql, /for select to authenticated/);
    assert.doesNotMatch(sql, /for insert/);
  });
});

// ---------- Typing indicator (migration 0053) ----------
describe("isOtherTyping", () => {
  const ME = "me-key";
  it("pauses 3 seconds before the ship docks", () => {
    assert.equal(BARTER_TYPING_IDLE_MS, 3000);
  });
  it("is true when another key shares typing: true", () => {
    assert.equal(isOtherTyping({ them: [{ typing: true, presence_ref: "x" }] }, ME), true);
  });
  it("is true when any one of several entries of the other key is typing", () => {
    assert.equal(isOtherTyping({ them: [{ typing: false }, { typing: true }] }, ME), true);
  });
  it("ignores our own entry, even when it is typing", () => {
    assert.equal(isOtherTyping({ [ME]: [{ typing: true }] }, ME), false);
    assert.equal(isOtherTyping({ [ME]: [{ typing: true }], them: [{ typing: false }] }, ME), false);
  });
  it("is false when nobody else is there", () => {
    assert.equal(isOtherTyping({}, ME), false);
  });
  it("counts only an exact boolean true (presence comes from the other browser, untrusted)", () => {
    for (const typing of ["true", 1, "yes", null, undefined, {}, [true]]) {
      assert.equal(isOtherTyping({ them: [{ typing }] }, ME), false, JSON.stringify(typing));
    }
  });
  it("survives a malformed state without throwing", () => {
    for (const state of [null, undefined, "typing", 42, true]) assert.equal(isOtherTyping(state, ME), false, String(state));
    assert.equal(isOtherTyping({ them: "typing" }, ME), false, "not a list");
    assert.equal(isOtherTyping({ them: [null, "typing", 7] }, ME), false, "odd entries");
    assert.equal(isOtherTyping({ them: [null, { typing: true }] }, ME), true, "an odd entry does not hide a good one");
  });
});

// ---------- Drift: migration 0053 opens presence only, and only to the match ----------
const typingSql = readFileSync(new URL("../../supabase/migrations/0053_barter_chat_typing.sql", import.meta.url), "utf8")
  .split("\n")
  .filter((l) => !l.trim().startsWith("--"))
  .join("\n");

describe("migration 0053 (typing) keeps broadcast closed", () => {
  it("adds exactly one select and one insert policy, both for authenticated users", () => {
    assert.equal((typingSql.match(/for select to authenticated/g) ?? []).length, 1);
    assert.equal((typingSql.match(/for insert to authenticated/g) ?? []).length, 1);
    assert.doesNotMatch(typingSql, /\banon\b/);
  });
  it("both policies are limited to presence and to the two members of the match", () => {
    assert.equal((typingSql.match(/realtime\.messages\.extension = 'presence'/g) ?? []).length, 2);
    assert.equal((typingSql.match(/public\.barter_may_listen\(\(select realtime\.topic\(\)\)\)/g) ?? []).length, 2);
  });
  it("never opens broadcast (a browser still cannot send or forge a message)", () => {
    assert.doesNotMatch(typingSql, /'broadcast'/);
  });
});
