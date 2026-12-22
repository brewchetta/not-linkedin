// Tests for src/lib/barter-call.ts (the pure rules of Barter / Trade calls). Run with `npm test`.
//
// Numbers are written out by hand on purpose (30 seconds, 6 calls in 10 minutes, 30 days, 20 000 and
// 1 000 characters); the drift tests at the bottom read migration 0054, so a change on only one side fails.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ADMIN_FEATURES_HREF,
  BARTER_CALLS_PER_WINDOW,
  BARTER_CALL_ERRORS,
  BARTER_CALL_RETENTION_DAYS,
  BARTER_CALL_WINDOW_MINUTES,
  BARTER_RING_TIMEOUT_SECONDS,
  END_REASONS,
  END_REASON_WORDS,
  FEATURE_NOTICES,
  IDLE,
  MAX_CANDIDATE_LENGTH,
  MAX_SDP_LENGTH,
  adminFeaturesHref,
  barterCallError,
  barterCallErrorFromDb,
  callReducer,
  callStatusWords,
  callTopic,
  featureNotice,
  formatCallDuration,
  isCallId,
  isEndReason,
  parseAnswerResult,
  parseCallEvent,
  parseCallRecord,
  parseIncomingCall,
  parseRingTopic,
  parseSignal,
  type CallState,
} from "./barter-call.ts";

const ID = "abcdef12-2222-3333-4444-555555555555";
const OTHER_ID = "99999999-8888-7777-6666-555555555555";

describe("policy numbers", () => {
  it("are pinned to the literal values", () => {
    assert.equal(BARTER_RING_TIMEOUT_SECONDS, 30);
    assert.equal(BARTER_CALLS_PER_WINDOW, 6);
    assert.equal(BARTER_CALL_WINDOW_MINUTES, 10);
    assert.equal(BARTER_CALL_RETENTION_DAYS, 30);
    assert.equal(MAX_SDP_LENGTH, 20000);
    assert.equal(MAX_CANDIDATE_LENGTH, 1000);
  });
});

describe("call ids and topics", () => {
  it("accepts a lowercase uuid and nothing else", () => {
    assert.equal(isCallId(ID), true);
    assert.equal(isCallId(ID.toUpperCase()), false, "uppercase is not what Postgres prints");
    assert.equal(isCallId(`${ID}x`), false);
    assert.equal(isCallId(ID.slice(1)), false);
    assert.equal(isCallId(42), false);
    assert.equal(isCallId(null), false);
  });
  it("builds the call topic only from a call id", () => {
    assert.equal(callTopic(ID), "barter-call:abcdef12-2222-3333-4444-555555555555");
    assert.equal(callTopic("x"), null);
    assert.equal(callTopic(undefined), null);
  });
  it("reads a ring topic and refuses anything else", () => {
    assert.equal(parseRingTopic(`barter-ring:${ID}`), `barter-ring:${ID}`);
    assert.equal(parseRingTopic(null), null, "calls off or not opted in");
    assert.equal(parseRingTopic(`barter-call:${ID}`), null, "a call topic is not a ring topic");
    assert.equal(parseRingTopic(`barter-ring:${ID} `), null);
    assert.equal(parseRingTopic(`xbarter-ring:${ID}`), null);
    assert.equal(parseRingTopic(7), null);
  });
});

describe("end reasons", () => {
  it("are exactly the database's five, each with words", () => {
    assert.deepEqual([...END_REASONS], ["declined", "missed", "cancelled", "hung_up", "switched_off"]);
    for (const r of END_REASONS) assert.equal(isEndReason(r), true, r);
    assert.equal(isEndReason("failed"), false, "a browser-only reason is not a database reason");
    assert.equal(isEndReason("constructor"), false);
    assert.equal(isEndReason(null), false);
    assert.equal(END_REASON_WORDS.missed, "No answer");
    assert.equal(END_REASON_WORDS.no_media, "Microphone or camera not available");
  });
});

describe("parseIncomingCall", () => {
  const good = { call_id: ID, from_handle: "ana-1", video: true };
  it("reads the exact push", () => {
    assert.deepEqual(parseIncomingCall(good), { callId: ID, fromHandle: "ana-1", video: true });
    assert.deepEqual(parseIncomingCall({ ...good, video: false }), { callId: ID, fromHandle: "ana-1", video: false });
  });
  it("refuses a bad id, handle or video flag", () => {
    assert.equal(parseIncomingCall({ ...good, call_id: "nope" }), null);
    assert.equal(parseIncomingCall({ ...good, from_handle: "Ana" }), null, "uppercase is not a handle");
    assert.equal(parseIncomingCall({ ...good, from_handle: "a" }), null, "a handle is at least 2 characters");
    assert.equal(parseIncomingCall({ ...good, from_handle: "a".repeat(40) }), null, "and at most 39");
    assert.equal(parseIncomingCall({ ...good, from_handle: 3 }), null);
    assert.equal(parseIncomingCall({ ...good, video: "yes" }), null);
    assert.equal(parseIncomingCall(null), null);
    assert.equal(parseIncomingCall("call"), null);
  });
  it("accepts the longest handle (39 characters)", () => {
    assert.ok(parseIncomingCall({ ...good, from_handle: "a".repeat(39) }));
  });
});

describe("parseCallEvent", () => {
  it("reads answered and ended", () => {
    assert.deepEqual(parseCallEvent("answered", { call_id: ID }), { kind: "answered", callId: ID });
    assert.deepEqual(parseCallEvent("ended", { call_id: ID, reason: "missed" }), { kind: "ended", callId: ID, reason: "missed" });
  });
  it("refuses an unknown event, reason or id", () => {
    assert.equal(parseCallEvent("ended", { call_id: ID, reason: "failed" }), null);
    assert.equal(parseCallEvent("ended", { call_id: ID }), null);
    assert.equal(parseCallEvent("incoming", { call_id: ID }), null);
    assert.equal(parseCallEvent("answered", { call_id: "x" }), null);
    assert.equal(parseCallEvent("answered", null), null);
  });
});

describe("parseCallRecord", () => {
  it("reads a live and an ended call", () => {
    assert.deepEqual(parseCallRecord({ status: "active", end_reason: null, video: false, is_caller: true }), {
      status: "active",
      endReason: null,
      video: false,
      isCaller: true,
    });
    assert.deepEqual(parseCallRecord({ status: "ended", end_reason: "declined", video: true, is_caller: false }), {
      status: "ended",
      endReason: "declined",
      video: true,
      isCaller: false,
    });
    assert.equal(parseCallRecord({ status: "ringing", end_reason: null, video: false, is_caller: false })?.status, "ringing");
  });
  it("refuses a state that the table's check would forbid, or a bad shape", () => {
    assert.equal(parseCallRecord({ status: "ended", end_reason: null, video: false, is_caller: true }), null, "ended without a reason");
    assert.equal(parseCallRecord({ status: "active", end_reason: "missed", video: false, is_caller: true }), null, "live with a reason");
    assert.equal(parseCallRecord({ status: "paused", end_reason: null, video: false, is_caller: true }), null);
    assert.equal(parseCallRecord({ status: "active", end_reason: null, video: "no", is_caller: true }), null);
    assert.equal(parseCallRecord({ status: "active", end_reason: null, video: false, is_caller: 1 }), null);
    assert.equal(parseCallRecord(null), null, "not a member");
  });
});

describe("parseAnswerResult", () => {
  it("knows the four words and nothing else", () => {
    for (const w of ["answered", "declined", "gone", "denied"]) assert.equal(parseAnswerResult(w), w);
    assert.equal(parseAnswerResult("ok"), null);
    assert.equal(parseAnswerResult(null), null);
  });
});

describe("parseSignal", () => {
  it("reads ready and hangup with no extra fields kept", () => {
    assert.deepEqual(parseSignal({ kind: "ready", extra: "<b>x</b>" }), { kind: "ready" });
    assert.deepEqual(parseSignal({ kind: "hangup" }), { kind: "hangup" });
  });
  it("reads an offer or answer up to 20 000 characters, not one more, and not empty", () => {
    assert.deepEqual(parseSignal({ kind: "offer", sdp: "v=0" }), { kind: "offer", sdp: "v=0" });
    assert.deepEqual(parseSignal({ kind: "answer", sdp: "v=0" }), { kind: "answer", sdp: "v=0" });
    assert.ok(parseSignal({ kind: "offer", sdp: "a".repeat(20000) }));
    assert.equal(parseSignal({ kind: "offer", sdp: "a".repeat(20001) }), null);
    assert.equal(parseSignal({ kind: "offer", sdp: "" }), null);
    assert.equal(parseSignal({ kind: "answer", sdp: 5 }), null);
  });
  it("reads a candidate up to 1 000 characters with optional mid and line index", () => {
    assert.deepEqual(parseSignal({ kind: "candidate", candidate: "candidate:1 1 udp", sdpMid: "0", sdpMLineIndex: 0 }), {
      kind: "candidate",
      candidate: "candidate:1 1 udp",
      sdpMid: "0",
      sdpMLineIndex: 0,
    });
    assert.deepEqual(parseSignal({ kind: "candidate", candidate: "" }), { kind: "candidate", candidate: "", sdpMid: null, sdpMLineIndex: null }, "the end-of-candidates marker is empty");
    assert.ok(parseSignal({ kind: "candidate", candidate: "c".repeat(1000), sdpMid: "m".repeat(64), sdpMLineIndex: 64 }));
    assert.equal(parseSignal({ kind: "candidate", candidate: "c".repeat(1001) }), null);
    assert.equal(parseSignal({ kind: "candidate", candidate: 1 }), null);
    assert.equal(parseSignal({ kind: "candidate", candidate: "c", sdpMid: "m".repeat(65) }), null);
    assert.equal(parseSignal({ kind: "candidate", candidate: "c", sdpMid: 0 }), null);
    assert.equal(parseSignal({ kind: "candidate", candidate: "c", sdpMLineIndex: 65 }), null);
    assert.equal(parseSignal({ kind: "candidate", candidate: "c", sdpMLineIndex: -1 }), null);
    assert.equal(parseSignal({ kind: "candidate", candidate: "c", sdpMLineIndex: 1.5 }), null);
    assert.equal(parseSignal({ kind: "candidate", candidate: "c", sdpMLineIndex: "0" }), null);
  });
  it("drops unknown kinds and non-objects", () => {
    assert.equal(parseSignal({ kind: "message", body: "hi" }), null);
    assert.equal(parseSignal({}), null);
    assert.equal(parseSignal(null), null);
    assert.equal(parseSignal("offer"), null);
  });
});

describe("callReducer", () => {
  const ring = { callId: ID, fromHandle: "ana-1", video: true };
  it("caller path: dialled -> answered -> connected -> ended", () => {
    let s: CallState = callReducer(IDLE, { type: "dialled", callId: ID });
    assert.deepEqual(s, { phase: "outgoing", callId: ID });
    s = callReducer(s, { type: "answered", callId: ID });
    assert.deepEqual(s, { phase: "connecting", callId: ID });
    s = callReducer(s, { type: "connected", at: 1000 });
    assert.deepEqual(s, { phase: "live", callId: ID, since: 1000 });
    s = callReducer(s, { type: "ended", callId: ID, reason: "hung_up" });
    assert.deepEqual(s, { phase: "ended", callId: ID, reason: "hung_up" });
    assert.deepEqual(callReducer(s, { type: "reset" }), IDLE);
  });
  it("callee path: ring -> accepted -> connected", () => {
    let s = callReducer(IDLE, { type: "ring", call: ring });
    assert.deepEqual(s, { phase: "incoming", callId: ID, fromHandle: "ana-1", video: true });
    s = callReducer(s, { type: "accepted" });
    assert.deepEqual(s, { phase: "connecting", callId: ID });
  });
  it("a new call can start after an ended one", () => {
    const ended: CallState = { phase: "ended", callId: ID, reason: "missed" };
    assert.deepEqual(callReducer(ended, { type: "dialled", callId: OTHER_ID }), { phase: "outgoing", callId: OTHER_ID });
    assert.equal(callReducer(ended, { type: "ring", call: { ...ring, callId: OTHER_ID } }).phase, "incoming");
  });
  it("ignores a ring or a dial while already in a call", () => {
    const live: CallState = { phase: "live", callId: ID, since: 1 };
    assert.equal(callReducer(live, { type: "ring", call: { ...ring, callId: OTHER_ID } }), live);
    assert.equal(callReducer(live, { type: "dialled", callId: OTHER_ID }), live);
  });
  it("ignores steps that don't fit the current phase", () => {
    assert.equal(callReducer(IDLE, { type: "accepted" }), IDLE);
    assert.equal(callReducer(IDLE, { type: "connected", at: 1 }), IDLE);
    const out: CallState = { phase: "outgoing", callId: ID };
    assert.equal(callReducer(out, { type: "answered", callId: OTHER_ID }), out, "an answer for another call");
    assert.equal(callReducer(out, { type: "connected", at: 1 }), out, "media can't flow before an answer");
    const incoming = callReducer(IDLE, { type: "ring", call: ring });
    assert.equal(callReducer(incoming, { type: "answered", callId: ID }), incoming, "answered is the caller's step");
  });
  it("an 'ended' for another call is ignored; null means this call", () => {
    const live: CallState = { phase: "live", callId: ID, since: 1 };
    assert.equal(callReducer(live, { type: "ended", callId: OTHER_ID, reason: "missed" }), live);
    assert.deepEqual(callReducer(live, { type: "ended", callId: null, reason: "failed" }), { phase: "ended", callId: ID, reason: "failed" });
    assert.equal(callReducer(IDLE, { type: "ended", callId: null, reason: "failed" }), IDLE, "nothing to end");
    const ended: CallState = { phase: "ended", callId: ID, reason: "declined" };
    assert.equal(callReducer(ended, { type: "ended", callId: ID, reason: "hung_up" }), ended, "the first reason stays");
  });
});

describe("formatCallDuration", () => {
  it("prints m:ss, then h:mm:ss", () => {
    assert.equal(formatCallDuration(0), "0:00");
    assert.equal(formatCallDuration(7.9), "0:07");
    assert.equal(formatCallDuration(59), "0:59");
    assert.equal(formatCallDuration(60), "1:00");
    assert.equal(formatCallDuration(133), "2:13");
    assert.equal(formatCallDuration(3599), "59:59");
    assert.equal(formatCallDuration(3600), "1:00:00");
    assert.equal(formatCallDuration(3723), "1:02:03");
  });
  it("never goes negative or prints NaN", () => {
    assert.equal(formatCallDuration(-5), "0:00");
    assert.equal(formatCallDuration(Number.NaN), "0:00");
    assert.equal(formatCallDuration(Number.POSITIVE_INFINITY), "0:00");
  });
});

describe("callStatusWords", () => {
  it("says each phase in words", () => {
    assert.equal(callStatusWords(IDLE, "Ana", 0), "");
    assert.equal(callStatusWords({ phase: "outgoing", callId: ID }, "Ana", 0), "Calling Ana…");
    assert.equal(callStatusWords({ phase: "incoming", callId: ID, fromHandle: "ana-1", video: false }, "Ana", 0), "Ana is calling you");
    assert.equal(callStatusWords({ phase: "incoming", callId: ID, fromHandle: "ana-1", video: true }, "Ana", 0), "Ana is calling you (video requested)");
    assert.equal(callStatusWords({ phase: "connecting", callId: ID }, "Ana", 0), "Connecting…");
    assert.equal(callStatusWords({ phase: "live", callId: ID, since: 10_000 }, "Ana", 143_000), "Connected 2:13");
    assert.equal(callStatusWords({ phase: "ended", callId: ID, reason: "switched_off" }, "Ana", 0), "Calls were switched off");
  });
});

describe("errors", () => {
  it("maps database codes to our codes", () => {
    assert.equal(barterCallErrorFromDb("NL030"), "switched_off");
    assert.equal(barterCallErrorFromDb("NL031"), "busy");
    assert.equal(barterCallErrorFromDb("NL010"), "rate_limited");
    assert.equal(barterCallErrorFromDb("NL001"), "banned");
    assert.equal(barterCallErrorFromDb("42501"), "not_allowed");
    assert.equal(barterCallErrorFromDb("XX000"), "failed");
    assert.equal(barterCallErrorFromDb(undefined), "failed");
  });
  it("looks up fixed words only for own codes", () => {
    assert.equal(barterCallError("busy"), BARTER_CALL_ERRORS.busy);
    assert.match(barterCallError("rate_limited") ?? "", /at most 6 in 10 minutes/);
    assert.equal(barterCallError("constructor"), null);
    assert.equal(barterCallError("<script>"), null);
    assert.equal(barterCallError(undefined), null);
  });
});

describe("admin feature switch notices", () => {
  it("looks up fixed notices and builds the page address", () => {
    assert.equal(featureNotice("calls_off"), FEATURE_NOTICES.calls_off);
    assert.equal(featureNotice("toString"), null);
    assert.equal(featureNotice(["calls_on"]), null);
    assert.equal(ADMIN_FEATURES_HREF, "/admin/features");
    assert.equal(adminFeaturesHref(), "/admin/features");
    assert.equal(adminFeaturesHref("calls_on"), "/admin/features?notice=calls_on");
  });
});

// ---------- Drift: migration 0054 says the same numbers and keeps the topics apart ----------
const sql = readFileSync(new URL("../../supabase/migrations/0054_barter_calls.sql", import.meta.url), "utf8")
  .split("\n")
  .filter((l) => !l.trim().startsWith("--"))
  .join("\n");

describe("migration 0054 matches these rules", () => {
  it("uses the same ring timeout, rate limit and retention", () => {
    assert.match(sql, /created_at < now\(\) - interval '30 seconds'/);
    assert.match(sql, /created_at > now\(\) - interval '10 minutes'\) >= 6/);
    assert.match(sql, /created_at < now\(\) - interval '30 days'/);
  });
  it("lists the same end reasons", () => {
    assert.match(sql, /end_reason in \('declined', 'missed', 'cancelled', 'hung_up', 'switched_off'\)/);
  });
  it("uses the same error codes", () => {
    for (const code of ["NL030", "NL031", "NL010"]) assert.match(sql, new RegExp(`errcode = '${code}'`), code);
  });
  it("starts the switch OFF", () => {
    assert.match(sql, /barter_calls_enabled boolean not null default false/);
  });
  it("lets browsers SEND only on call topics, and never on ring or chat topics", () => {
    const inserts = sql.match(/for insert to authenticated[\s\S]*?\)\s*\$p\$/g) ?? [];
    assert.equal(inserts.length, 1, "exactly one insert policy");
    assert.match(inserts[0], /public\.barter_may_use_call\(/);
    assert.doesNotMatch(sql, /barter_may_ring\(\(select realtime\.topic\(\)\)\)[\s\S]*for insert/, "no send policy after the ring policy");
    assert.doesNotMatch(sql, /barter-chat:/, "the chat topic is not touched");
    assert.doesNotMatch(sql, /\bto anon\b/);
  });
});
