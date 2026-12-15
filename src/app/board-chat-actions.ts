"use server";

// Server Actions for the Happy Hour live chat (migration 0039): send a message and report one.
//
// Why Server Actions (and not the browser calling the database directly)? Two reasons that match
// the rest of the project: (1) the user id comes from the SESSION on the server, never from the
// browser, and (2) this is where security logging happens. The database still decides everything
// that matters (bans, the 10-a-minute / 200-an-hour rate limit, the language screen, "companies
// can't use an alias"); the rules in src/lib/board-chat.ts only give friendly early answers.
//
// Unlike the board's forms these are called from a Client Component (the chat updates without a
// page load), so they RETURN a result `{ ok, ... }` instead of redirecting. The real-time part is
// not here at all: the database broadcasts each saved message to the room's private channel.
import { createClient } from "@/lib/supabase/server";
import { logSecurityEvent } from "@/lib/security-events";
import {
  chatErrorFromDb,
  isChatRoom,
  parseChatInput,
  parseChatMessageId,
  parseChatReport,
  type ChatErrorCode,
} from "@/lib/board-chat";

export type ChatActionResult = { ok: true; id?: number } | { ok: false; error: ChatErrorCode };

// A signed-in caller, or null (the client then shows "sign in").
async function signedIn() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  return data.user ? { supabase, user: data.user } : null;
}

// ---------- Send ----------
export async function sendChatMessage(room: string, body: string, anonymous: boolean): Promise<ChatActionResult> {
  const session = await signedIn();
  if (!session) return { ok: false, error: "not_allowed" };
  const { supabase, user } = session;

  // `room` arrives from the browser, so it is checked against the three real rooms.
  if (!isChatRoom(room)) return { ok: false, error: "gone" };
  const parsed = parseChatInput(body, anonymous);
  if (!parsed.ok) return parsed;

  // One database function: checks ban/disabled and the company-alias rule, enforces the rate limit,
  // runs the language screen, saves the message and broadcasts it. NULL (no error) = blocked.
  const { data: id, error } = await supabase.rpc("send_board_chat_message", {
    p_room: room,
    p_body: parsed.value.body,
    p_anonymous: parsed.value.anonymous,
  });

  if (error) {
    const code = chatErrorFromDb(error.code);
    if (code === "rate_limited") {
      await logSecurityEvent({ type: "board.chat_rate_limited", actorId: user.id, details: { category: room } });
    } else if (error.code === "NL001" || error.code === "42501") {
      await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "send_board_chat_message", details: { code: error.code } });
    }
    return { ok: false, error: code };
  }
  if (typeof id !== "number") {
    // No error and no id: the language screen refused it (nothing was saved, the attempt is recorded).
    await logSecurityEvent({ type: "board.post_blocked", actorId: user.id, details: { kind: "chat" } });
    return { ok: false, error: "blocked" };
  }
  // Actor + room + anonymous only: never the text, alias or id.
  await logSecurityEvent({ type: "board.chat_sent", actorId: user.id, details: { anonymous: parsed.value.anonymous, category: room } });
  return { ok: true, id };
}

// ---------- Report ----------
export async function reportChatMessage(messageId: number, reason: string, details: string): Promise<ChatActionResult> {
  const session = await signedIn();
  if (!session) return { ok: false, error: "not_allowed" };
  const { supabase, user } = session;

  const id = parseChatMessageId(messageId);
  if (id === null) return { ok: false, error: "gone" };
  const parsed = parseChatReport(reason, details);
  if (!parsed.ok) return parsed;

  const { error } = await supabase.rpc("report_chat_message", {
    p_message_id: id,
    p_reason: parsed.value.reason,
    p_details: parsed.value.details,
  });
  if (error) {
    if (error.code === "NL001" || error.code === "42501") {
      await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "report_chat_message", details: { code: error.code } });
    }
    return { ok: false, error: chatErrorFromDb(error.code) };
  }
  await logSecurityEvent({ type: "board.chat_reported", actorId: user.id, details: { reason: parsed.value.reason } });
  return { ok: true };
}
