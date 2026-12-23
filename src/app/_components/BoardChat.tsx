"use client";

// The live chat panel of a Happy Hour room (migration 0039). It is the only client component of the
// chat, because it has to update without a page load.
//
// How the pieces fit together:
//   * The page (a Server Component) loads the last messages with get_board_chat and passes them in
//     as `initial`, so the chat is readable even before this component starts.
//   * Here we open a PRIVATE Supabase Realtime channel for the room and listen for two broadcast
//     events the DATABASE sends: "message" (a new message) and "hidden" (an admin removed one).
//     The payloads are built in SQL and never contain an account id; an alias message carries only
//     its alias. We still re-check their shape (parseChatMessage) before drawing anything.
//   * Sending goes through a Server Action (sendChatMessage), not through the channel: browsers
//     cannot broadcast (the database has no policy for it), so every message passes the rate limit,
//     the ban check and the language screen first.
//   * If the connection drops we say so in words, and when it comes back we reload the history so
//     nothing is missed.
// React escapes every string we render, so message text can't inject markup.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { reportChatMessage, sendChatMessage } from "@/app/board-chat-actions";
import { REPORT_REASONS, MAX_REPORT_DETAILS_LENGTH } from "@/lib/board";
import {
  CHAT_HISTORY_LIMIT,
  MAX_CHAT_LENGTH,
  addChatMessage,
  chatAuthorLabel,
  chatErrorMessage,
  chatTopic,
  parseChatMessage,
  parseHiddenPayload,
  removeChatMessage,
  type ChatMessage,
  type ChatRoom,
} from "@/lib/board-chat";
import Avatar from "./Avatar";
import { showToast } from "@/app/_components/toast-store";

type Props = {
  room: ChatRoom;
  initial: ChatMessage[];
  viewerIsCompany: boolean;
  viewerName: string;
};

// "live" = subscribed; "connecting" = starting or retrying; "offline" = the channel failed.
type Connection = "connecting" | "live" | "offline";

const SMALL_BUTTON =
  "ml-0 cursor-pointer border-2 border-line bg-transparent px-2 py-0.5 font-mono text-xs font-bold normal-case tracking-normal text-fg hover:bg-raised hover:text-fg";

const CONNECTION_WORDS: Record<Connection, string> = {
  connecting: "Connecting…",
  live: "Live",
  offline: "Offline: reconnecting. New messages may be delayed.",
};

const timeFormat = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });

export default function BoardChat({ room, initial, viewerIsCompany, viewerName }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>(initial);
  const [connection, setConnection] = useState<Connection>("connecting");
  const [text, setText] = useState("");
  // A unique id for the message box (was the fixed "chat-input", which the First Mate chat also used: both on one page
  // meant the labels pointed at the wrong box, WCAG 1.3.1 / 4.1.2).
  const inputId = useId();
  const [anonymous, setAnonymous] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reporting, setReporting] = useState<number | null>(null);
  // Ids of messages THIS browser sent. A broadcast can't say who sent it, and it can arrive before
  // the Server Action's answer, so we remember the ids and mark the message "mine" either way.
  const mine = useRef<Set<number>>(new Set());
  const logRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  // Re-reads the newest messages (used after a reconnect, and as a fallback when a push was missed).
  const reload = useCallback(async () => {
    const supabase = createClient();
    const { data, error: rpcError } = await supabase.rpc("get_board_chat", { p_room: room, p_limit: CHAT_HISTORY_LIMIT });
    if (rpcError || !Array.isArray(data)) return;
    const fresh = data.map((row) => parseChatMessage(row)).filter((m): m is ChatMessage => m !== null);
    setMessages(fresh.map((m) => (mine.current.has(m.id) ? { ...m, is_mine: true } : m)));
  }, [room]);

  // Open the private channel for this room; close it when leaving the page.
  useEffect(() => {
    const supabase = createClient();
    let closed = false;
    let wasLive = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;

    (async () => {
      // Private channels check the signed-in user's token against the policy on realtime.messages.
      await supabase.realtime.setAuth();
      if (closed) return;
      channel = supabase
        .channel(chatTopic(room), { config: { private: true } })
        .on("broadcast", { event: "message" }, ({ payload }) => {
          const m = parseChatMessage(payload, mine.current.has(Number((payload as { id?: unknown })?.id)));
          if (m) setMessages((list) => addChatMessage(list, m));
        })
        .on("broadcast", { event: "hidden" }, ({ payload }) => {
          const id = parseHiddenPayload(payload);
          if (id !== null) setMessages((list) => removeChatMessage(list, id));
        })
        .subscribe((status) => {
          if (closed) return;
          if (status === "SUBSCRIBED") {
            setConnection("live");
            // After a drop, fetch what we missed.
            if (wasLive) void reload();
            wasLive = true;
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            setConnection("offline");
          }
        });
    })();

    return () => {
      closed = true;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [room, reload]);

  // Keep the newest message in view, unless the reader scrolled up to read older ones.
  useEffect(() => {
    const el = logRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  function onScroll() {
    const el = logRef.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  }

  async function send() {
    if (sending) return;
    setError(null);
    setSending(true);
    const result = await sendChatMessage(room, text, anonymous);
    setSending(false);
    if (!result.ok) {
      setError(chatErrorMessage(result.error));
      return;
    }
    setText("");
    stickToBottom.current = true;
    if (typeof result.id === "number") {
      const id = result.id;
      mine.current.add(id);
      setMessages((list) => list.map((m) => (m.id === id ? { ...m, is_mine: true } : m)));
      // If the live push never shows up (Realtime hiccup), pull the history after a moment.
      window.setTimeout(() => void reload(), 2500);
    }
  }

  async function report(formData: FormData, messageId: number) {
    const result = await reportChatMessage(messageId, String(formData.get("reason") ?? ""), String(formData.get("details") ?? ""));
    setReporting(null);
    // The outcome pops up as a toast (Toaster.tsx): a one-off result, not something that stays on the chat.
    // Both texts are fixed sentences (chatErrorMessage looks a code up in a fixed table).
    if (result.ok) showToast("notice", "Thanks, our admins will look at it.");
    else showToast("error", chatErrorMessage(result.error) ?? "Sorry, that report couldn't be sent. Please try again.");
  }

  return (
    <section aria-labelledby="chat-heading" className="card p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="chat-heading" className="m-0 text-2xl">Live chat</h2>
        {/* The status is words, not only a colour. */}
        <p role="status" className="eyebrow m-0 text-muted">
          {CONNECTION_WORDS[connection]}
        </p>
      </div>
      <p className="m-0 mt-2 text-sm text-muted">
        Messages are kept for 30 days. Be honest, not cruel: slurs and threats are blocked, and admins can see who wrote a reported message.
      </p>

      <div
        ref={logRef}
        onScroll={onScroll}
        role="log"
        aria-label="Chat messages"
        aria-live="polite"
        tabIndex={0}
        className="my-4 h-80 overflow-y-auto border-2 border-line/30 p-3"
      >
        {messages.length === 0 ? (
          <p className="m-0 text-muted">No messages yet. Say hello.</p>
        ) : (
          <ul className="m-0 list-none space-y-3 p-0">
            {messages.map((m) => (
              <li key={m.id} className="text-base">
                <div className="flex items-center gap-2">
                  {!m.is_anonymous && <Avatar name={chatAuthorLabel(m)} url={m.author_avatar_url} size="sm" />}
                  <span className="font-bold">{chatAuthorLabel(m)}</span>
                  {m.is_anonymous && <span className="tag-quiet px-1 text-xs">alias</span>}
                  {m.is_mine && <span className="tag px-1 text-xs">you</span>}
                  <span className="eyebrow text-muted">{timeFormat.format(new Date(m.created_at))}</span>
                  {!m.is_mine && (
                    <button type="button" className={`${SMALL_BUTTON} ml-auto`} onClick={() => setReporting(reporting === m.id ? null : m.id)} aria-expanded={reporting === m.id}>
                      Report
                    </button>
                  )}
                </div>
                <p className="m-0 mt-1 whitespace-pre-wrap break-words">{m.body}</p>
                {reporting === m.id && (
                  <form action={(fd) => report(fd, m.id)} className="mt-2 space-y-2 border-l-4 border-line/40 pl-3">
                    <label htmlFor={`report-reason-${m.id}`} className="eyebrow block text-muted">Why are you reporting this?</label>
                    <select id={`report-reason-${m.id}`} name="reason" required defaultValue="">
                      <option value="" disabled>Pick a reason</option>
                      {(Object.keys(REPORT_REASONS) as (keyof typeof REPORT_REASONS)[]).map((r) => (
                        <option key={r} value={r}>{REPORT_REASONS[r]}</option>
                      ))}
                    </select>
                    <label htmlFor={`report-details-${m.id}`} className="eyebrow block text-muted">Details (optional)</label>
                    <input id={`report-details-${m.id}`} name="details" maxLength={MAX_REPORT_DETAILS_LENGTH} className="w-full" />
                    <button type="submit" className={SMALL_BUTTON}>Send report</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {error && <p role="alert" className="alert">{error}</p>}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        className="space-y-2"
      >
        <label htmlFor={inputId} className="eyebrow block text-muted">Message (Enter sends, Shift+Enter adds a line)</label>
        <textarea
          id={inputId}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          rows={2}
          maxLength={MAX_CHAT_LENGTH}
          className="w-full"
        />
        {viewerIsCompany ? (
          <p className="m-0 text-sm text-muted">Companies chat under their own name: this will appear as {viewerName}.</p>
        ) : (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} />
            Chat under a random alias instead of my name ({viewerName})
          </label>
        )}
        <div className="flex items-center gap-4">
          <button type="submit" disabled={sending || text.trim() === ""} className="btn">
            {sending ? "Sending…" : "Send"}
          </button>
          <span className="eyebrow text-muted">{text.length}/{MAX_CHAT_LENGTH}</span>
        </div>
      </form>
    </section>
  );
}
