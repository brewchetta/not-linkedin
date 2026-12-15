// Shared rules for the Happy Hour LIVE CHAT (migration 0039): the three rooms, message limits, what
// a chat message looks like on the way to the screen, and the fixed error words.
//
// Why a separate file with no `@/` or `server-only` imports? The same reasons as board.ts:
//   1. the Server Actions, the chat component and the admin page all need ONE copy of the rules;
//   2. plain TypeScript can be unit-tested with Node's built-in runner (board-chat.test.ts), and
//      drift tests there read migration 0039 to check every number below equals the database's.
//
// The database is the real gatekeeper (rate limit, bans, the language screen, the alias rule for
// companies). This file gives friendly early answers and keeps the page's message list tidy.
import { MAX_REPORT_DETAILS_LENGTH, isReportReason, type ReportReason } from "./board.ts";

// ---------- Rooms and limits (each equals something in migration 0039) ----------
// One room per board category. The room's name IS the category slug, so a room's page is the
// category page /happy-hour/<room>. The database CHECK on board_chat_messages.room has the same list.
export const CHAT_ROOMS = ["venting", "coworking", "collabs"] as const;
export type ChatRoom = (typeof CHAT_ROOMS)[number];

// `includes` on a readonly tuple would accept any string typed as ChatRoom by mistake; this
// guard is the one honest "is it a room?" check (it also rejects non-strings).
export function isChatRoom(value: unknown): value is ChatRoom {
  return typeof value === "string" && (CHAT_ROOMS as readonly string[]).includes(value);
}

export const MAX_CHAT_LENGTH = 500; // board_chat_messages.body check
export const CHAT_HISTORY_LIMIT = 100; // get_board_chat clamps its size to 1-100
export const CHAT_PER_MINUTE = 10; // send_board_chat_message: NL010 beyond this
export const CHAT_PER_HOUR = 200; // ... and beyond this
export const CHAT_RETENTION_DAYS = 30; // prune_board_chat

// The Realtime channel a room's messages are pushed on. The policy on realtime.messages only lets
// members listen to exactly these three names.
export const chatTopic = (room: ChatRoom) => `board-chat:${room}`;

// ---------- Messages ----------
export const CHAT_ERRORS = {
  empty: "Write something before sending.",
  too_long: `Messages can be at most ${MAX_CHAT_LENGTH} characters.`,
  rate_limited: `You're sending messages too fast (at most ${CHAT_PER_MINUTE} a minute). Slow down a little.`,
  blocked:
    "That wasn't sent: it contains language that isn't allowed here. We keep a record of blocked messages, and repeated attempts are reported to the site admins.",
  banned: "Your account can't post on the board right now.",
  not_allowed: "You can't do that here.",
  gone: "That room or message is no longer available.",
  report_reason: "Pick a reason for your report.",
  details_too_long: `Report details can be at most ${MAX_REPORT_DETAILS_LENGTH} characters.`,
  already_reported: "You have already reported that message. Our admins will look at it.",
  failed: "Sorry, something went wrong. Please try again.",
} as const;
export type ChatErrorCode = keyof typeof CHAT_ERRORS;

// `Object.hasOwn` (not `in`): "constructor" must not count as a code.
export function chatErrorMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(CHAT_ERRORS, code) ? CHAT_ERRORS[code as ChatErrorCode] : null;
}

// Turns a database error code into one of ours (anything unknown is a generic failure).
export function chatErrorFromDb(code: string | undefined): ChatErrorCode {
  switch (code) {
    case "NL010":
      return "rate_limited";
    case "NL001":
      return "banned";
    case "42501":
      return "not_allowed";
    case "P0002":
      return "gone";
    case "23505":
      return "already_reported";
    case "23514":
      return "too_long"; // the only text rule the database can break after our own checks
    default:
      return "failed";
  }
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: ChatErrorCode };
export type ChatInput = { body: string; anonymous: boolean };

// Checks what the composer sent: the text (trimmed) and the alias flag. `anonymous` is true only for
// the real boolean `true`. Whether the caller MAY be anonymous (companies may not) is the database's decision.
export function parseChatInput(body: unknown, anonymous: unknown): Parsed<ChatInput> {
  const text = typeof body === "string" ? body.trim() : "";
  if (text.length === 0) return { ok: false, error: "empty" };
  if (text.length > MAX_CHAT_LENGTH) return { ok: false, error: "too_long" };
  return { ok: true, value: { body: text, anonymous: anonymous === true } };
}

export type ChatReportInput = { reason: ReportReason; details: string | null };

// Checks a report: a reason from the board's list and optional details.
export function parseChatReport(reason: unknown, details: unknown): Parsed<ChatReportInput> {
  if (!isReportReason(reason)) return { ok: false, error: "report_reason" };
  const text = typeof details === "string" ? details.trim() : "";
  if (text.length > MAX_REPORT_DETAILS_LENGTH) return { ok: false, error: "details_too_long" };
  return { ok: true, value: { reason, details: text === "" ? null : text } };
}

// A message id is a positive whole number (a bigint in the database). Numbers beyond 2^53 are
// refused so they can't lose precision on the way in.
export function parseChatMessageId(value: unknown): number | null {
  const n = typeof value === "string" && /^\d{1,15}$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : null;
}

// ---------- What the page shows ----------
// One chat line. Author fields are null for an alias message (the database never sends them).
export type ChatMessage = {
  id: number;
  body: string;
  created_at: string;
  is_anonymous: boolean;
  alias: string | null;
  author_handle: string | null;
  author_name: string | null;
  author_avatar_url: string | null;
  author_type: "person" | "company" | null;
  is_mine: boolean;
};

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length <= max ? v : null);

// Reads one message from a Realtime broadcast OR a get_board_chat row. The data comes from our own
// database, but a page that renders it should not trust its shape: anything odd returns null and is dropped.
// `mine` says whether the viewer sent it (a broadcast can't tell, so the component remembers its own ids).
export function parseChatMessage(raw: unknown, mine = false): ChatMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const id = parseChatMessageId(r.id);
  const body = str(r.body, MAX_CHAT_LENGTH);
  const created = str(r.created_at, 40);
  if (id === null || !body || !created || Number.isNaN(Date.parse(created))) return null;
  const anonymous = r.is_anonymous === true;
  const alias = str(r.alias, 60);
  // An alias message needs an alias; a named one needs a name. Anything else is malformed.
  const name = str(r.author_name, 200);
  const handle = str(r.author_handle, 100);
  if (anonymous ? !alias : !name || !handle) return null;
  const type = r.author_type === "person" || r.author_type === "company" ? r.author_type : null;
  return {
    id,
    body,
    created_at: created,
    is_anonymous: anonymous,
    alias: anonymous ? alias : null,
    // For an alias message the author fields are forced to null even if something sent them.
    author_handle: anonymous ? null : handle,
    author_name: anonymous ? null : name,
    author_avatar_url: anonymous ? null : str(r.author_avatar_url, 1000),
    author_type: anonymous ? null : type,
    is_mine: mine || r.is_mine === true,
  };
}

// Reads the id out of a 'hidden' broadcast ({ id }).
export function parseHiddenPayload(raw: unknown): number | null {
  return typeof raw === "object" && raw !== null ? parseChatMessageId((raw as Record<string, unknown>).id) : null;
}

// Adds a message to the list: ignored if that id is already there (a broadcast can arrive twice, or
// after the history that already holds it), kept in id order, and cut to the newest CHAT_HISTORY_LIMIT.
export function addChatMessage(list: readonly ChatMessage[], message: ChatMessage): ChatMessage[] {
  if (list.some((m) => m.id === message.id)) return [...list];
  const next = [...list, message].sort((a, b) => a.id - b.id);
  return next.length > CHAT_HISTORY_LIMIT ? next.slice(next.length - CHAT_HISTORY_LIMIT) : next;
}

// Removes a message (an admin hid it).
export function removeChatMessage(list: readonly ChatMessage[], id: number): ChatMessage[] {
  return list.filter((m) => m.id !== id);
}

// The name to print: the alias, or the real name (a company's is its name too).
export function chatAuthorLabel(m: ChatMessage): string {
  return m.is_anonymous ? (m.alias ?? "Anonymous") : (m.author_name ?? "Member");
}

// ---------- Admin: the chat reports page (/admin/chat) ----------
export const ADMIN_CHAT_HREF = "/admin/chat";
export const CHAT_RESOLVE_ACTIONS = {
  dismiss: "Dismiss: the message is fine, leave it up",
  hide_message: "Hide the message (a copy is kept; it disappears from every open chat)",
} as const;
export type ChatResolveAction = keyof typeof CHAT_RESOLVE_ACTIONS;
export const MAX_CHAT_NOTE_LENGTH = 1000; // board_chat_reports.resolution_note check

// Fixed words for `?result=<code>` on the admin page (a code in the address, never free text).
export const ADMIN_CHAT_RESULTS = {
  dismissed: "Reports dismissed.",
  hidden: "Message hidden and reports closed.",
  rate_limited: "You're doing that too often. Please wait a moment.",
  failed: "Sorry, that didn't work. Please try again.",
} as const;
export type AdminChatResult = keyof typeof ADMIN_CHAT_RESULTS;
export function adminChatResultMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(ADMIN_CHAT_RESULTS, code) ? ADMIN_CHAT_RESULTS[code as AdminChatResult] : null;
}
export function adminChatHref(opts: { page?: number; result?: AdminChatResult } = {}): string {
  const q = new URLSearchParams();
  if (opts.page && opts.page > 1) q.set("page", String(opts.page));
  if (opts.result) q.set("result", opts.result);
  const s = q.toString();
  return s ? `${ADMIN_CHAT_HREF}?${s}` : ADMIN_CHAT_HREF;
}

export type ChatResolveInput = { messageId: number; action: ChatResolveAction; note: string | null };
// Checks the admin's decision form. null = malformed (the action just sends the admin back).
export function parseChatResolveForm(messageId: unknown, action: unknown, note: unknown): ChatResolveInput | null {
  const id = parseChatMessageId(messageId);
  if (id === null || typeof action !== "string" || !Object.hasOwn(CHAT_RESOLVE_ACTIONS, action)) return null;
  const text = typeof note === "string" ? note.trim() : "";
  if (text.length > MAX_CHAT_NOTE_LENGTH) return null;
  return { messageId: id, action: action as ChatResolveAction, note: text === "" ? null : text };
}

// One row of admin_get_chat_reports.
export type ChatReportRow = {
  message_id: number;
  total_count: number;
  room: string;
  body: string;
  message_created_at: string;
  message_hidden: boolean;
  is_anonymous: boolean;
  alias: string | null;
  author_id: string;
  author_handle: string;
  author_name: string;
  author_type: string;
  report_count: number;
  open_count: number;
  latest_report_at: string;
  reports: { id: number; reason: string; details: string | null; status: string; created_at: string; reporter_handle: string }[] | null;
};
