// Shared rules for Barter / Trade CALLS (migration 0054, a localhost test behind an admin switch):
// the policy numbers, the topic names, strict readers for everything that arrives over Realtime, the
// call's state machine, and the fixed words the screen shows.
//
// Why a separate file with no `@/` or `server-only` imports? The Server Actions, the call panel and the
// ring listener all need ONE copy of these rules, and plain TypeScript can be unit-tested with Node's
// built-in runner (barter-call.test.ts, whose drift tests read migration 0054).
//
// The database is the real gatekeeper (the switch, only matched opted-in people, busy, rate limit, who
// may join which topic). This file makes sure the BROWSER never trusts the shape of what it receives:
//   * pushes from the database (incoming / answered / ended) are re-checked before use;
//   * WebRTC setup data from the OTHER browser ("signals") is read field by field with size limits and
//     only ever handed to RTCPeerConnection, never shown on screen.

// ---------- Policy numbers (the same as migration 0054) ----------
export const BARTER_RING_TIMEOUT_SECONDS = 30; // barter_expire_stale_calls: a ringing call becomes "missed"
export const BARTER_CALLS_PER_WINDOW = 6; // start_barter_call: NL010 on the 7th call ...
export const BARTER_CALL_WINDOW_MINUTES = 10; // ... started within this many minutes
export const BARTER_CALL_RETENTION_DAYS = 30; // prune_barter_calls

// Size limits for signals. A real SDP offer for audio + video is a few kilobytes and an ICE candidate
// line is about 100-200 characters; the limits leave plenty of room but stop a member from pushing
// megabytes into the other person's browser.
export const MAX_SDP_LENGTH = 20_000;
export const MAX_CANDIDATE_LENGTH = 1_000;

// ---------- Names ----------
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The accounts.handle check of migration 0001.
const HANDLE_RE = /^[a-z0-9][a-z0-9-]{1,38}$/;

export function isCallId(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

// The private Realtime topic of one call (null for anything that is not a call id).
export function callTopic(callId: unknown): string | null {
  return isCallId(callId) ? `barter-call:${callId}` : null;
}

// get_my_barter_ring_topic answers a topic or null; anything else is refused.
export function parseRingTopic(raw: unknown): string | null {
  return typeof raw === "string" && /^barter-ring:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(raw) ? raw : null;
}

// ---------- Why a call ended ----------
// The database's reasons (barter_calls.end_reason) ...
export const END_REASONS = ["declined", "missed", "cancelled", "hung_up", "switched_off"] as const;
export type EndReason = (typeof END_REASONS)[number];
// ... plus two that only the browser knows: the connection never came up, or no microphone / camera.
export type LocalEndReason = EndReason | "failed" | "no_media";

export const END_REASON_WORDS: Record<LocalEndReason, string> = {
  declined: "Declined",
  missed: "No answer",
  cancelled: "Cancelled",
  hung_up: "Call ended",
  switched_off: "Calls were switched off",
  failed: "Couldn't connect",
  no_media: "Microphone or camera not available",
};

export function isEndReason(value: unknown): value is EndReason {
  return typeof value === "string" && (END_REASONS as readonly string[]).includes(value);
}

// ---------- What the database pushes ----------
export type IncomingCall = { callId: string; fromHandle: string; video: boolean };

// The "incoming" push on a ring topic: { call_id, from_handle, video }. Exactly these fields.
export function parseIncomingCall(raw: unknown): IncomingCall | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (!isCallId(r.call_id) || typeof r.from_handle !== "string" || !HANDLE_RE.test(r.from_handle) || typeof r.video !== "boolean") return null;
  return { callId: r.call_id, fromHandle: r.from_handle, video: r.video };
}

export type CallEvent = { kind: "answered"; callId: string } | { kind: "ended"; callId: string; reason: EndReason };

// The "answered" / "ended" pushes on a call or ring topic. `event` is the broadcast's event name.
export function parseCallEvent(event: unknown, raw: unknown): CallEvent | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (!isCallId(r.call_id)) return null;
  if (event === "answered") return { kind: "answered", callId: r.call_id };
  if (event === "ended" && isEndReason(r.reason)) return { kind: "ended", callId: r.call_id, reason: r.reason };
  return null;
}

// get_barter_call: { status, end_reason, video, is_caller } for a member, null for anyone else.
export type CallRecord = { status: "ringing" | "active" | "ended"; endReason: EndReason | null; video: boolean; isCaller: boolean };

export function parseCallRecord(raw: unknown): CallRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.status !== "ringing" && r.status !== "active" && r.status !== "ended") return null;
  if (typeof r.video !== "boolean" || typeof r.is_caller !== "boolean") return null;
  // An ended call always has a reason; a live one never does (the table's check says the same).
  if (r.status === "ended" ? !isEndReason(r.end_reason) : r.end_reason !== null) return null;
  return { status: r.status, endReason: r.status === "ended" ? (r.end_reason as EndReason) : null, video: r.video, isCaller: r.is_caller };
}

// answer_barter_call answers one of these words.
export type AnswerResult = "answered" | "declined" | "gone" | "denied";
export function parseAnswerResult(raw: unknown): AnswerResult | null {
  return raw === "answered" || raw === "declined" || raw === "gone" || raw === "denied" ? raw : null;
}

// ---------- What the OTHER browser sends (WebRTC signalling) ----------
// On the call topic each browser broadcasts event "signal" with one of these. It comes straight from
// the other person's browser (Postgres never sees it), so every field is checked and nothing else is kept.
//   ready      the person being called has their microphone and is listening: the caller may send an offer
//   offer      a session description (also sent again when someone turns their camera on mid-call)
//   answer     the reply to an offer
//   candidate  one network address to try
//   hangup     "I hung up" (the database's "ended" push is the reliable one; this one is just faster)
export type Signal =
  | { kind: "ready" }
  | { kind: "hangup" }
  | { kind: "offer" | "answer"; sdp: string }
  | { kind: "candidate"; candidate: string; sdpMid: string | null; sdpMLineIndex: number | null };

export function parseSignal(raw: unknown): Signal | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  switch (r.kind) {
    case "ready":
    case "hangup":
      return { kind: r.kind };
    case "offer":
    case "answer":
      return typeof r.sdp === "string" && r.sdp.length > 0 && r.sdp.length <= MAX_SDP_LENGTH ? { kind: r.kind, sdp: r.sdp } : null;
    case "candidate": {
      if (typeof r.candidate !== "string" || r.candidate.length > MAX_CANDIDATE_LENGTH) return null;
      const mid = r.sdpMid ?? null;
      const index = r.sdpMLineIndex ?? null;
      if (mid !== null && (typeof mid !== "string" || mid.length > 64)) return null;
      if (index !== null && (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 64)) return null;
      return { kind: "candidate", candidate: r.candidate, sdpMid: mid, sdpMLineIndex: index };
    }
    default:
      return null;
  }
}

// ---------- The call's state machine ----------
// One call at a time, seen from THIS browser. The panel's words and buttons come from this, and keeping
// it pure means every step is unit-tested without a browser.
//   idle -> outgoing (we dialled) -> connecting (they answered) -> live (media flows) -> ended
//   idle -> incoming (it rings)   -> connecting (we accepted)   -> live               -> ended
export type CallState =
  | { phase: "idle" }
  | { phase: "outgoing"; callId: string }
  | { phase: "incoming"; callId: string; fromHandle: string; video: boolean }
  | { phase: "connecting"; callId: string }
  | { phase: "live"; callId: string; since: number }
  | { phase: "ended"; callId: string | null; reason: LocalEndReason };

export type CallAction =
  | { type: "dialled"; callId: string }
  | { type: "ring"; call: IncomingCall }
  | { type: "accepted" }
  | { type: "answered"; callId: string }
  | { type: "connected"; at: number }
  | { type: "ended"; callId: string | null; reason: LocalEndReason }
  | { type: "reset" };

export const IDLE: CallState = { phase: "idle" };

const isOver = (s: CallState) => s.phase === "idle" || s.phase === "ended";

export function callReducer(state: CallState, action: CallAction): CallState {
  switch (action.type) {
    case "dialled":
      return isOver(state) ? { phase: "outgoing", callId: action.callId } : state;
    case "ring":
      // Already in a call: the new ring is ignored here (the database refuses to ring a busy person anyway).
      return isOver(state) ? { phase: "incoming", ...action.call } : state;
    case "accepted":
      return state.phase === "incoming" ? { phase: "connecting", callId: state.callId } : state;
    case "answered":
      return state.phase === "outgoing" && state.callId === action.callId ? { phase: "connecting", callId: state.callId } : state;
    case "connected":
      return state.phase === "connecting" ? { phase: "live", callId: state.callId, since: action.at } : state;
    case "ended":
      // An "ended" for some OTHER call (an old push arriving late) must not end this one. `null` means
      // "this call, whichever it is" (local failures such as no microphone).
      // (Written out instead of isOver so TypeScript knows `state.callId` exists below.)
      if (state.phase === "idle" || state.phase === "ended") return state;
      if (action.callId !== null && action.callId !== state.callId) return state;
      return { phase: "ended", callId: state.callId, reason: action.reason };
    case "reset":
      return IDLE;
  }
}

// "0:07", "2:13", "1:02:03": how long a live call has been going.
export function formatCallDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

// The status line, in words (never colour alone). `name` is the other person's name; `now` is a time in ms.
export function callStatusWords(state: CallState, name: string, now: number): string {
  switch (state.phase) {
    case "idle":
      return "";
    case "outgoing":
      return `Calling ${name}…`;
    case "incoming":
      return state.video ? `${name} is calling you (video requested)` : `${name} is calling you`;
    case "connecting":
      return "Connecting…";
    case "live":
      return `Connected ${formatCallDuration((now - state.since) / 1000)}`;
    case "ended":
      return END_REASON_WORDS[state.reason];
  }
}

// ---------- Errors the Server Actions answer ----------
export const BARTER_CALL_ERRORS = {
  switched_off: "Calls are switched off right now.",
  busy: "One of you is already in a call. Try again in a moment.",
  rate_limited: `You've started too many calls (at most ${BARTER_CALLS_PER_WINDOW} in ${BARTER_CALL_WINDOW_MINUTES} minutes). Please wait a little.`,
  banned: "Your account can't make calls right now.",
  not_allowed: "You can only call people you have matched with, while you are both on Barter / Trade.",
  gone: "That call is no longer ringing.",
  failed: "Sorry, something went wrong. Please try again.",
} as const;
export type BarterCallErrorCode = keyof typeof BARTER_CALL_ERRORS;

// `Object.hasOwn` (not `in`): "constructor" must not count as a code.
export function barterCallError(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(BARTER_CALL_ERRORS, code) ? BARTER_CALL_ERRORS[code as BarterCallErrorCode] : null;
}

// A database error code turned into one of ours (anything unknown is a generic failure).
export function barterCallErrorFromDb(code: string | undefined): BarterCallErrorCode {
  switch (code) {
    case "NL030":
      return "switched_off";
    case "NL031":
      return "busy";
    case "NL010":
      return "rate_limited";
    case "NL001":
      return "banned";
    case "42501":
      return "not_allowed";
    default:
      return "failed";
  }
}

export type BarterCallStartResult = { ok: true; callId: string } | { ok: false; error: BarterCallErrorCode };
export type BarterCallAnswerResult = { ok: true; result: "answered" | "declined" } | { ok: false; error: BarterCallErrorCode };

// ---------- The admin switch (/admin/features) ----------
// Notices travel in the URL as fixed codes; never free text.
export const FEATURE_NOTICES = {
  calls_on: "Barter calls are ON. Matched people on Barter / Trade can now call each other.",
  calls_off: "Barter calls are OFF. Any calls in progress were ended.",
  rate_limited: "Too many admin actions in a short time. Please wait a little.",
  failed: "That didn't work. Please try again.",
} as const;
export type FeatureNoticeCode = keyof typeof FEATURE_NOTICES;

export function featureNotice(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(FEATURE_NOTICES, code) ? FEATURE_NOTICES[code as FeatureNoticeCode] : null;
}

export const ADMIN_FEATURES_HREF = "/admin/features";
export function adminFeaturesHref(notice?: FeatureNoticeCode): string {
  return notice ? `${ADMIN_FEATURES_HREF}?notice=${notice}` : ADMIN_FEATURES_HREF;
}
