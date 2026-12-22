// Shared rules for the Barter / Trade match chat (migration 0052): message limits, what a message looks
// like on its way to the screen, the fixed error words, and how a timestamp is printed.
//
// Why a separate file with no `@/` or `server-only` imports? The same reasons as board-chat.ts: the
// Server Action and the drawer both need ONE copy of the rules, and plain TypeScript can be unit-tested
// with Node's built-in runner (barter-chat.test.ts, whose drift tests read migration 0052).
//
// The database is the real gatekeeper (only the two matched people, rate limit, bans, the language
// screen). This file gives friendly early answers and keeps the drawer's message list tidy.

export const MAX_BARTER_MESSAGE_LENGTH = 500; // barter_messages.body check
export const BARTER_CHAT_HISTORY_LIMIT = 100; // get_barter_chat clamps its size to 1-100
export const BARTER_CHAT_PER_MINUTE = 20; // send_barter_message: NL010 beyond this
export const BARTER_CHAT_PER_HOUR = 300; // ... and beyond this
export const BARTER_CHAT_RETENTION_DAYS = 30; // prune_barter_messages

export const BARTER_CHAT_ERRORS = {
  empty: "Write something before sending.",
  too_long: `Messages can be at most ${MAX_BARTER_MESSAGE_LENGTH} characters.`,
  rate_limited: `You're sending messages too fast (at most ${BARTER_CHAT_PER_MINUTE} a minute). Slow down a little.`,
  blocked:
    "That wasn't sent: it contains language that isn't allowed here. We keep a record of blocked messages, and repeated attempts are reported to the site admins.",
  banned: "Your account can't send messages right now.",
  not_allowed: "You can only message people you have matched with, while you are both on Barter / Trade.",
  failed: "Sorry, something went wrong. Please try again.",
} as const;
export type BarterChatErrorCode = keyof typeof BARTER_CHAT_ERRORS;

// `Object.hasOwn` (not `in`): "constructor" must not count as a code.
export function barterChatError(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(BARTER_CHAT_ERRORS, code)
    ? BARTER_CHAT_ERRORS[code as BarterChatErrorCode]
    : null;
}

// Turns a database error code into one of ours (anything unknown is a generic failure).
export function barterChatErrorFromDb(code: string | undefined): BarterChatErrorCode {
  switch (code) {
    case "NL010":
      return "rate_limited";
    case "NL001":
      return "banned";
    case "42501":
      return "not_allowed";
    case "23514":
      return "too_long"; // the only text rule the database can break after our own checks
    default:
      return "failed";
  }
}

// Checks what the composer sent: trimmed, 1-500 characters. Returns the clean text or an error code.
export function parseBarterInput(body: unknown): { ok: true; value: string } | { ok: false; error: BarterChatErrorCode } {
  const text = typeof body === "string" ? body.trim() : "";
  if (text.length === 0) return { ok: false, error: "empty" };
  if (text.length > MAX_BARTER_MESSAGE_LENGTH) return { ok: false, error: "too_long" };
  return { ok: true, value: text };
}

// ---------- What the drawer shows ----------
export type BarterChatMessage = {
  id: number;
  body: string;
  created_at: string;
  from_them: boolean; // true = the other person wrote it
};

// A message id is a positive whole number (a bigint in the database). Anything beyond 2^53 is refused
// so it can't lose precision on the way in.
export function parseBarterMessageId(value: unknown): number | null {
  const n = typeof value === "string" && /^\d{1,15}$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : null;
}

const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.length <= max ? v : null);

// Reads one message from get_barter_chat (which says `from_them`) or from a Realtime broadcast (which
// names the sender by handle, so the caller passes the OTHER person's handle to decide `from_them`).
// The data comes from our own database, but a page that renders it should not trust its shape:
// anything odd returns null and is dropped.
export function parseBarterMessage(raw: unknown, otherHandle?: string): BarterChatMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const id = parseBarterMessageId(r.id);
  const body = text(r.body, MAX_BARTER_MESSAGE_LENGTH);
  const created = text(r.created_at, 40);
  if (id === null || !body || !created || Number.isNaN(Date.parse(created))) return null;
  let fromThem: boolean;
  if (typeof r.from_them === "boolean") fromThem = r.from_them;
  else if (typeof r.from_handle === "string" && otherHandle !== undefined) fromThem = r.from_handle === otherHandle;
  else return null;
  return { id, body, created_at: created, from_them: fromThem };
}

// The whole get_barter_chat document: { topic, messages }. null = the caller is not allowed (the RPC
// returns null) or the shape is wrong. The topic must be the barter channel name and nothing else.
export function parseBarterChat(raw: unknown): { topic: string; messages: BarterChatMessage[] } | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.topic !== "string" || !/^barter-chat:[0-9a-f-]{36}$/.test(r.topic)) return null;
  if (!Array.isArray(r.messages)) return null;
  const messages = r.messages.map((m) => parseBarterMessage(m)).filter((m): m is BarterChatMessage => m !== null);
  return { topic: r.topic, messages };
}

// Adds a message to the list: ignored if that id is already there (a broadcast can arrive twice, or
// after the history that already holds it), kept in id order, and cut to the newest BARTER_CHAT_HISTORY_LIMIT.
export function addBarterMessage(list: readonly BarterChatMessage[], message: BarterChatMessage): BarterChatMessage[] {
  if (list.some((m) => m.id === message.id)) return [...list];
  const next = [...list, message].sort((a, b) => a.id - b.id);
  return next.length > BARTER_CHAT_HISTORY_LIMIT ? next.slice(next.length - BARTER_CHAT_HISTORY_LIMIT) : next;
}

// ---------- Typing indicator (migration 0053) ----------
// While someone types, their drawer shares Realtime PRESENCE `{ typing: true }` on the pair's private
// channel, and stops sharing (untrack) once they pause this long, send, or close the drawer. So
// presence on this channel means "typing right now", never "online". 3 seconds is long enough to keep
// the ship sailing between words, short enough that it docks soon after they stop.
export const BARTER_TYPING_IDLE_MS = 3000;

// Is the OTHER person typing? `state` is the channel's presenceState(): a map from presence key to a
// list of shared objects. Our own drawer's entry is skipped by its key (a random id made each time the
// drawer opens). Presence comes straight from the other person's browser and Postgres never sees it,
// so it is read as untrusted: only an exact `typing: true` counts, and nothing in it is ever shown.
export function isOtherTyping(state: unknown, ownKey: string): boolean {
  if (typeof state !== "object" || state === null) return false;
  for (const [key, metas] of Object.entries(state)) {
    if (key === ownKey || !Array.isArray(metas)) continue;
    if (metas.some((m) => typeof m === "object" && m !== null && (m as Record<string, unknown>).typing === true)) return true;
  }
  return false;
}

// ---------- Timestamps ----------
// "3:05 PM" for a message sent on the same calendar day as `now`, otherwise "Dec 19, 3:05 PM" (with the
// year when it is not this year). `timeZone` is a parameter so tests are exact; the drawer passes none
// (the reader's own zone), because the messages load in the browser after the drawer opens.
export function messageStamp(iso: string, now: Date, timeZone?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(d);
  const day = (x: Date) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(x);
  if (day(d) === day(now)) return time;
  const sameYear = day(d).slice(0, 4) === day(now).slice(0, 4);
  const date = new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) }).format(d);
  return `${date}, ${time}`;
}

// What the Server Action answers the drawer: the new message id, or an error code.
export type BarterSendResult = { ok: true; id: number } | { ok: false; error: BarterChatErrorCode };
