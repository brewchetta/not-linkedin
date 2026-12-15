// Tests for src/lib/board-chat.ts (the live chat's pure rules). Run with `npm test`.
//
// Numbers are written out by hand on purpose (500 characters, 10 a minute, 200 an hour, 30 days);
// the drift tests at the bottom read migration 0039, so a change on only one side fails.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CHAT_ERRORS,
  CHAT_HISTORY_LIMIT,
  CHAT_PER_HOUR,
  CHAT_PER_MINUTE,
  CHAT_RETENTION_DAYS,
  CHAT_ROOMS,
  MAX_CHAT_LENGTH,
  addChatMessage,
  chatAuthorLabel,
  chatErrorFromDb,
  chatErrorMessage,
  chatTopic,
  isChatRoom,
  parseChatInput,
  parseChatMessage,
  parseChatMessageId,
  parseChatReport,
  parseHiddenPayload,
  removeChatMessage,
  type ChatMessage,
} from "./board-chat.ts";

const sql = readFileSync(new URL("../../supabase/migrations/0039_board_chat.sql", import.meta.url), "utf8");

const named = (over: Record<string, unknown> = {}) => ({
  id: 7, body: "hello", created_at: "2026-12-15T10:00:00Z", is_anonymous: false, alias: null,
  author_handle: "ana", author_name: "Ana", author_avatar_url: null, author_type: "person", ...over,
});
const aliased = (over: Record<string, unknown> = {}) => ({
  id: 8, body: "psst", created_at: "2026-12-15T10:01:00Z", is_anonymous: true, alias: "Quiet Falcon 41",
  author_handle: null, author_name: null, author_avatar_url: null, author_type: null, ...over,
});
const msg = (id: number): ChatMessage => parseChatMessage(named({ id }))!;

describe("rooms", () => {
  it("are exactly venting, coworking and collabs", () => {
    assert.deepEqual([...CHAT_ROOMS], ["venting", "coworking", "collabs"]);
  });
  it("isChatRoom accepts the three and nothing else", () => {
    for (const r of CHAT_ROOMS) assert.equal(isChatRoom(r), true, r);
    for (const bad of ["announcements", "", "VENTING", "constructor", "__proto__", null, undefined, 3, {}])
      assert.equal(isChatRoom(bad), false, String(bad));
  });
  it("chatTopic builds the channel name the realtime policy allows", () => {
    assert.equal(chatTopic("venting"), "board-chat:venting");
  });
});

describe("parseChatInput", () => {
  it("trims, and refuses empty / whitespace-only text", () => {
    const ok = parseChatInput("  hi there \n", false);
    assert.ok(ok.ok);
    assert.equal(ok.value.body, "hi there");
    for (const bad of ["", "   \n\t ", null, undefined, 5]) {
      const r = parseChatInput(bad, false);
      assert.ok(!r.ok && r.error === "empty", String(bad));
    }
  });
  it("accepts exactly 500 characters and refuses 501 (counted after trimming)", () => {
    assert.ok(parseChatInput("x".repeat(500), false).ok);
    const r = parseChatInput("x".repeat(501), false);
    assert.ok(!r.ok && r.error === "too_long");
    assert.ok(parseChatInput(` ${"x".repeat(500)} `, false).ok, "spaces around 500 characters don't count");
  });
  it("anonymous is true only for the boolean true", () => {
    const flag = (v: unknown) => {
      const r = parseChatInput("hi", v);
      assert.ok(r.ok);
      return r.value.anonymous;
    };
    assert.equal(flag(true), true);
    for (const v of [false, "on", "true", 1, null, undefined]) assert.equal(flag(v), false, String(v));
  });
});

describe("parseChatReport / parseChatMessageId", () => {
  it("needs a known reason; details are trimmed, empty = null, at most 500", () => {
    assert.deepEqual(parseChatReport("spam", "  "), { ok: true, value: { reason: "spam", details: null } });
    assert.deepEqual(parseChatReport("other", " why "), { ok: true, value: { reason: "other", details: "why" } });
    const noReason = parseChatReport("nope", "x");
    assert.ok(!noReason.ok && noReason.error === "report_reason");
    const constructorReason = parseChatReport("constructor", "x");
    assert.ok(!constructorReason.ok && constructorReason.error === "report_reason");
    assert.ok(parseChatReport("spam", "d".repeat(500)).ok);
    const long = parseChatReport("spam", "d".repeat(501));
    assert.ok(!long.ok && long.error === "details_too_long");
  });
  it("message ids are positive safe integers (numbers or digit strings)", () => {
    assert.equal(parseChatMessageId(5), 5);
    assert.equal(parseChatMessageId("12"), 12);
    for (const bad of [0, -1, 1.5, "0", "-3", "1e3", "", "abc", "1234567890123456", 2 ** 53, null, undefined, {}])
      assert.equal(parseChatMessageId(bad), null, String(bad));
    assert.equal(parseChatMessageId("999999999999999"), 999999999999999);
  });
});

describe("error words", () => {
  it("maps database codes", () => {
    assert.equal(chatErrorFromDb("NL010"), "rate_limited");
    assert.equal(chatErrorFromDb("NL001"), "banned");
    assert.equal(chatErrorFromDb("42501"), "not_allowed");
    assert.equal(chatErrorFromDb("P0002"), "gone");
    assert.equal(chatErrorFromDb("23505"), "already_reported");
    assert.equal(chatErrorFromDb("23514"), "too_long");
    assert.equal(chatErrorFromDb("XX000"), "failed");
    assert.equal(chatErrorFromDb(undefined), "failed");
  });
  it("looks codes up safely", () => {
    assert.equal(chatErrorMessage("empty"), CHAT_ERRORS.empty);
    for (const bad of ["constructor", "toString", "nope", 1, null, undefined]) assert.equal(chatErrorMessage(bad), null, String(bad));
  });
  it("the rate-limit message names the real number, and no message says 'delete'", () => {
    assert.match(CHAT_ERRORS.rate_limited, /10 a minute/);
    for (const m of Object.values(CHAT_ERRORS)) assert.doesNotMatch(m, /delete/i);
  });
});

describe("parseChatMessage", () => {
  it("reads a named message and an alias message", () => {
    const a = parseChatMessage(named());
    assert.ok(a);
    assert.equal(a.author_name, "Ana");
    assert.equal(a.is_mine, false);
    assert.equal(chatAuthorLabel(a), "Ana");
    const b = parseChatMessage(aliased());
    assert.ok(b);
    assert.equal(b.alias, "Quiet Falcon 41");
    assert.equal(chatAuthorLabel(b), "Quiet Falcon 41");
  });
  it("forces the author fields to null for an alias message even if some were sent", () => {
    const b = parseChatMessage(aliased({ author_handle: "leak", author_name: "Leak", author_avatar_url: "https://x", author_type: "person" }));
    assert.ok(b);
    assert.equal(b.author_handle, null);
    assert.equal(b.author_name, null);
    assert.equal(b.author_avatar_url, null);
    assert.equal(b.author_type, null);
  });
  it("is_mine comes from the argument or the row", () => {
    assert.equal(parseChatMessage(named(), true)?.is_mine, true);
    assert.equal(parseChatMessage(named({ is_mine: true }))?.is_mine, true);
    assert.equal(parseChatMessage(named({ is_mine: "yes" }))?.is_mine, false);
  });
  it("drops anything malformed", () => {
    const bad: [string, unknown][] = [
      ["not an object", "x"], ["null", null], ["no id", named({ id: undefined })], ["bad id", named({ id: -4 })],
      ["empty body", named({ body: "" })], ["body over 500", named({ body: "x".repeat(501) })],
      ["no date", named({ created_at: undefined })], ["bad date", named({ created_at: "not a date" })],
      ["named without a name", named({ author_name: null })], ["named without a handle", named({ author_handle: null })],
      ["alias message without an alias", aliased({ alias: null })], ["alias too long", aliased({ alias: "a".repeat(61) })],
    ];
    for (const [name, raw] of bad) assert.equal(parseChatMessage(raw), null, name);
    assert.ok(parseChatMessage(named({ body: "x".repeat(500) })), "exactly 500 is fine");
  });
  it("an unknown author_type becomes null", () => {
    assert.equal(parseChatMessage(named({ author_type: "robot" }))?.author_type, null);
    assert.equal(parseChatMessage(named({ author_type: "company" }))?.author_type, "company");
  });
});

describe("addChatMessage / removeChatMessage / parseHiddenPayload", () => {
  it("adds in id order and ignores a repeated id", () => {
    const list = addChatMessage(addChatMessage([], msg(5)), msg(3));
    assert.deepEqual(list.map((m) => m.id), [3, 5]);
    assert.deepEqual(addChatMessage(list, msg(5)).map((m) => m.id), [3, 5]);
  });
  it("keeps only the newest 100", () => {
    assert.equal(CHAT_HISTORY_LIMIT, 100);
    let list: ChatMessage[] = [];
    for (let i = 1; i <= 100; i++) list = addChatMessage(list, msg(i));
    assert.equal(list.length, 100);
    assert.equal(list[0].id, 1);
    list = addChatMessage(list, msg(101)); // one over: the oldest goes
    assert.equal(list.length, 100);
    assert.equal(list[0].id, 2);
    assert.equal(list[99].id, 101);
  });
  it("does not change its input", () => {
    const before = [msg(1)];
    addChatMessage(before, msg(2));
    removeChatMessage(before, 1);
    assert.equal(before.length, 1);
  });
  it("removes one id and reads the hidden payload", () => {
    assert.deepEqual(removeChatMessage([msg(1), msg(2)], 1).map((m) => m.id), [2]);
    assert.equal(removeChatMessage([msg(1)], 9).length, 1);
    assert.equal(parseHiddenPayload({ id: 4 }), 4);
    assert.equal(parseHiddenPayload({ id: "x" }), null);
    assert.equal(parseHiddenPayload(null), null);
    assert.equal(parseHiddenPayload("4"), null);
  });
});

describe("matches migration 0039", () => {
  it("limits", () => {
    assert.equal(MAX_CHAT_LENGTH, 500);
    assert.match(sql, /char_length\(body\) between 1 and 500/);
    assert.equal(CHAT_PER_MINUTE, 10);
    assert.match(sql, /interval '1 minute'\)\s*>= 10/);
    assert.equal(CHAT_PER_HOUR, 200);
    assert.match(sql, /interval '1 hour'\)\s*>= 200/);
    assert.equal(CHAT_RETENTION_DAYS, 30);
    assert.match(sql, /interval '30 days'/);
    assert.match(sql, /least\(coalesce\(p_limit, 100\), 100\)/);
  });
  it("the room list appears the same in the table, the alias table, the function and the realtime policy", () => {
    const list = CHAT_ROOMS.map((r) => `'${r}'`).join(", ");
    assert.equal(sql.split(`room in (${list})`).length - 1, 2, "two CHECKs");
    assert.match(sql, new RegExp(`p_room not in \\(${list}\\)`));
    for (const r of CHAT_ROOMS) assert.ok(sql.includes(`'${chatTopic(r)}'`), r);
  });
  it("tables are closed to users and RLS is on", () => {
    for (const t of ["board_chat_messages", "board_chat_aliases", "board_chat_reports"])
      assert.match(sql, new RegExp(`alter table ${t} enable row level security;`), t);
    assert.match(sql, /revoke all on board_chat_messages, board_chat_aliases, board_chat_reports from anon, authenticated;/);
  });
  it("only the five user-facing functions are granted, to authenticated; helpers are closed", () => {
    const granted = [...sql.matchAll(/^grant execute on function (\w+)\(/gm)].map((m) => m[1]).sort();
    assert.deepEqual(granted, ["admin_get_chat_reports", "admin_resolve_chat_reports", "get_board_chat", "report_chat_message", "send_board_chat_message"]);
    for (const fn of ["get_or_create_chat_alias(text, uuid)", "broadcast_board_chat(text, text, jsonb)", "prune_board_chat()"])
      assert.ok(sql.includes(`revoke execute on function ${fn} from public, anon, authenticated;`), fn);
  });
  it("the realtime policy only allows listening (select), never sending", () => {
    assert.match(sql, /for select to authenticated/);
    assert.doesNotMatch(sql, /on realtime\.messages\s+for (insert|all|update|delete)/);
  });
  it("the broadcast payload never contains an account id", () => {
    const send = sql.slice(sql.indexOf("create function send_board_chat_message"), sql.indexOf("-- ---------- 5."));
    const payload = send.slice(send.indexOf("jsonb_build_object"));
    assert.doesNotMatch(payload, /author_id|v_uid/);
  });
  it("the report reasons equal the board's four", () => {
    assert.match(sql, /reason in \('spam', 'inappropriate', 'harassment', 'other'\)/);
  });
});

describe("admin chat page helpers", () => {
  it("parseChatResolveForm needs a real id, a known action and a note of at most 1000", async () => {
    const { parseChatResolveForm, adminChatHref, adminChatResultMessage, MAX_CHAT_NOTE_LENGTH } = await import("./board-chat.ts");
    assert.deepEqual(parseChatResolveForm("5", "dismiss", "  "), { messageId: 5, action: "dismiss", note: null });
    assert.deepEqual(parseChatResolveForm(5, "hide_message", " bye "), { messageId: 5, action: "hide_message", note: "bye" });
    assert.equal(parseChatResolveForm("0", "dismiss", ""), null);
    assert.equal(parseChatResolveForm("5", "constructor", ""), null);
    assert.equal(parseChatResolveForm("5", "nuke", ""), null);
    assert.equal(MAX_CHAT_NOTE_LENGTH, 1000);
    assert.ok(parseChatResolveForm("5", "dismiss", "n".repeat(1000)));
    assert.equal(parseChatResolveForm("5", "dismiss", "n".repeat(1001)), null);
    assert.match(sql, /char_length\(resolution_note\) between 1 and 1000/);
    assert.match(sql, /char_length\(v_note\) > 1000/);
    assert.equal(adminChatHref(), "/admin/chat");
    assert.equal(adminChatHref({ page: 1 }), "/admin/chat");
    assert.equal(adminChatHref({ page: 3, result: "hidden" }), "/admin/chat?page=3&result=hidden");
    assert.equal(adminChatResultMessage("hidden"), "Message hidden and reports closed.");
    for (const bad of ["constructor", "x", null, 4]) assert.equal(adminChatResultMessage(bad), null);
  });
});
