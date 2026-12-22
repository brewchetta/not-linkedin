"use client";

// The chat DRAWER of a Barter / Trade match (migration 0052): a "Message" button on a match card that
// slides a panel in from the right (a bottom-to-top full-screen panel on a phone) with the conversation.
//
// How the pieces fit together (the same design as the Happy Hour live chat, BoardChat.tsx):
//   * It is a native <dialog> opened with showModal(): the browser gives us the dimmed backdrop,
//     keeps keyboard focus inside the drawer, closes it on Escape and returns focus to the button.
//   * Nothing is loaded until the drawer opens. Then we ask the database for the history
//     (get_barter_chat). That one call also checks the two people really matched, and tells us the
//     name of the PRIVATE Realtime channel for the pair.
//   * We listen on that channel for the "message" broadcast the DATABASE sends when someone saves a
//     message. The payload is built in SQL and carries only the text, the time and the sender's handle.
//     We still re-check its shape (parseBarterMessage) before drawing anything.
//   * Sending goes through a Server Action (sendBarterMessage), not through the channel: browsers
//     cannot broadcast (the database has no policy for it), so every message passes the match check,
//     rate limit, ban check and language screen first.
//   * If the connection drops we say so in words, and when it comes back we reload the history.
//   * Closing the drawer closes the channel, so a closed drawer costs nothing.
//   * TYPING (migration 0053): while you type, the drawer shares Realtime PRESENCE `{ typing: true }`
//     on the same channel, and stops sharing once you pause for BARTER_TYPING_IDLE_MS, send, clear the
//     box or close the drawer. The other drawer shows a little pirate ship (TypingShip) with the words
//     "<name> is typing…". Presence is the ONLY thing a browser may share on this channel, and it is
//     read with isOtherTyping, which looks at nothing but `typing === true`: no text from it is shown.
//     Our presence key is a random id made each time the drawer opens, never an account id or handle.
// React escapes every string we render, so message text can't inject markup.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/client";
import { sendBarterMessage } from "@/app/barter-actions";
import {
  BARTER_CHAT_HISTORY_LIMIT,
  BARTER_TYPING_IDLE_MS,
  MAX_BARTER_MESSAGE_LENGTH,
  addBarterMessage,
  barterChatError,
  isOtherTyping,
  messageStamp,
  parseBarterChat,
  parseBarterMessage,
  type BarterChatMessage,
} from "@/lib/barter-chat";
import { growHeight, lineHeightPx } from "@/lib/auto-grow";
import Avatar from "./Avatar";
import TypingShip from "./TypingShip";

type Props = { handle: string; name: string; avatarUrl: string | null };

// The message box grows with the text up to this many lines, then scrolls inside.
const COMPOSER_MAX_LINES = 5;

// "live" = subscribed; "connecting" = starting or retrying; "offline" = the channel failed.
type Connection = "connecting" | "live" | "offline";
const CONNECTION_WORDS: Record<Connection, string> = {
  connecting: "Connecting…",
  live: "Live",
  offline: "Offline: reconnecting. New messages may be delayed.",
};

export default function BarterChat({ handle, name, avatarUrl }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stickToBottom = useRef(true);
  const inputId = useId();
  const titleId = useId();

  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<BarterChatMessage[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [connection, setConnection] = useState<Connection>("connecting");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Is the OTHER person typing right now? (Read from the channel's presence.)
  const [otherTyping, setOtherTyping] = useState(false);

  // Our side of the typing indicator. Refs, not state: changing them must not re-render the drawer.
  //   channelRef: the open channel, so the composer can share presence on it (null while closed).
  //   liveRef:    true only while the channel is SUBSCRIBED (tracking on a channel that is not joined fails).
  //   typingRef:  whether we are currently sharing `typing: true` (so we track once, not per keystroke).
  //   idleTimer:  the countdown that stops sharing after a pause.
  const channelRef = useRef<RealtimeChannel | null>(null);
  const liveRef = useRef(false);
  const typingRef = useRef(false);
  const idleTimer = useRef<number | null>(null);

  // Stop telling the other person we are typing (after a pause, a send, an empty box or a drop).
  const stopTyping = useCallback(() => {
    if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
    idleTimer.current = null;
    if (!typingRef.current) return;
    typingRef.current = false;
    if (liveRef.current) void channelRef.current?.untrack();
  }, []);

  // Called on every change of the message box. One `track` when typing starts (not one per key), and
  // the idle countdown restarts on each key, so presence goes quiet BARTER_TYPING_IDLE_MS after the last one.
  function noteTyping(value: string) {
    if (value.trim() === "" || !liveRef.current) {
      stopTyping();
      return;
    }
    if (!typingRef.current) {
      typingRef.current = true;
      void channelRef.current?.track({ typing: true });
    }
    if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(stopTyping, BARTER_TYPING_IDLE_MS);
  }

  // Re-reads the newest messages (after a reconnect, and as a fallback when a push was missed).
  const reload = useCallback(async () => {
    const supabase = createClient();
    const { data, error: rpcError } = await supabase.rpc("get_barter_chat", { p_handle: handle, p_limit: BARTER_CHAT_HISTORY_LIMIT });
    const chat = rpcError ? null : parseBarterChat(data);
    if (chat) setMessages(chat.messages);
  }, [handle]);

  // While the drawer is open: load the history, then listen on the pair's private channel.
  useEffect(() => {
    if (!open) return;
    const supabase = createClient();
    let closed = false;
    let wasLive = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    // A fresh, meaningless presence key for this visit, so our own entry can be told apart from theirs.
    const ownKey = crypto.randomUUID();

    (async () => {
      const { data, error: rpcError } = await supabase.rpc("get_barter_chat", { p_handle: handle, p_limit: BARTER_CHAT_HISTORY_LIMIT });
      if (closed) return;
      const chat = rpcError ? null : parseBarterChat(data);
      if (!chat) {
        // Not matched any more, or the other person opted out: the database says no (null).
        setLoadFailed(true);
        return;
      }
      setMessages(chat.messages);
      setLoaded(true);
      // Private channels check the signed-in user's token against the policy on realtime.messages.
      await supabase.realtime.setAuth();
      if (closed) return;
      channel = supabase
        .channel(chat.topic, { config: { private: true, presence: { key: ownKey } } })
        .on("broadcast", { event: "message" }, ({ payload }) => {
          const m = parseBarterMessage(payload, handle);
          if (m) setMessages((list) => addBarterMessage(list, m));
        })
        // Presence changed (they started or stopped typing, or their drawer closed): re-check.
        .on("presence", { event: "sync" }, () => {
          if (!closed && channel) setOtherTyping(isOtherTyping(channel.presenceState(), ownKey));
        })
        .subscribe((status) => {
          if (closed) return;
          if (status === "SUBSCRIBED") {
            liveRef.current = true;
            setConnection("live");
            // After a drop, fetch what we missed.
            if (wasLive) void reload();
            wasLive = true;
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            // Presence is gone with the connection: forget both sides' typing until we are back.
            liveRef.current = false;
            typingRef.current = false;
            setOtherTyping(false);
            setConnection("offline");
          }
        });
      channelRef.current = channel;
    })();

    return () => {
      closed = true;
      // Removing the channel also drops our presence, so the other drawer's ship docks.
      if (idleTimer.current !== null) window.clearTimeout(idleTimer.current);
      idleTimer.current = null;
      liveRef.current = false;
      typingRef.current = false;
      channelRef.current = null;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [open, handle, reload]);

  // Keep the newest message in view, unless the reader scrolled up to read older ones.
  useEffect(() => {
    const el = logRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages, loaded]);

  // The message box starts one line tall and grows with what is typed, up to COMPOSER_MAX_LINES, then
  // scrolls inside. A layout effect (not a plain effect) so the new height is set before the browser
  // paints, and the box never flickers at the wrong size. It reruns on every change of the text, which
  // also shrinks it back to one line after a send clears the box. The arithmetic is in src/lib/auto-grow.ts.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const cs = getComputedStyle(el);
    const padding = Number.parseFloat(cs.paddingTop) + Number.parseFloat(cs.paddingBottom);
    const border = Number.parseFloat(cs.borderTopWidth) + Number.parseFloat(cs.borderBottomWidth);
    // Shrink to one row first, so scrollHeight measures the text, not the box's current size.
    el.style.height = "auto";
    const { height, scrolls } = growHeight({
      contentHeight: el.scrollHeight - padding,
      lineHeight: lineHeightPx(cs.lineHeight, cs.fontSize),
      padding,
      border,
      maxLines: COMPOSER_MAX_LINES,
    });
    el.style.height = `${height}px`;
    el.style.overflowY = scrolls ? "auto" : "hidden";
  }, [text, loaded]);

  // Put the cursor in the message box once the history is there.
  useEffect(() => {
    if (loaded) inputRef.current?.focus();
  }, [loaded]);

  function openDrawer() {
    // Reset in the click (not in an effect) so a second visit starts clean.
    setMessages([]);
    setLoaded(false);
    setLoadFailed(false);
    setConnection("connecting");
    setOtherTyping(false);
    setError(null);
    stickToBottom.current = true;
    setOpen(true);
    dialogRef.current?.showModal();
  }

  function onScroll() {
    const el = logRef.current;
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  }

  async function send() {
    if (sending || text.trim() === "") return;
    setError(null);
    setSending(true);
    const result = await sendBarterMessage(handle, text);
    setSending(false);
    if (!result.ok) {
      setError(barterChatError(result.error));
      return;
    }
    const body = text.trim();
    setText("");
    stopTyping(); // the message is out, so the ship on their side docks at once

    stickToBottom.current = true;
    // Show it at once; the broadcast (same id) is then ignored as a duplicate.
    setMessages((list) => addBarterMessage(list, { id: result.id, body, created_at: new Date().toISOString(), from_them: false }));
    // If the live push never shows up (Realtime hiccup), pull the history after a moment.
    window.setTimeout(() => void reload(), 2500);
    inputRef.current?.focus();
  }

  const now = new Date();

  return (
    <>
      <button type="button" className="btn btn-secondary" onClick={openDrawer}>
        Message
      </button>

      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        onClose={() => setOpen(false)}
        // A click on the dimmed area (the dialog element itself, outside the panel) closes the drawer.
        onClick={(e) => {
          if (e.target === dialogRef.current) dialogRef.current?.close();
        }}
        // No `display` utility here: a closed <dialog> must stay hidden. The panel fills the screen on a
        // phone and is a 28rem drawer on the right from `sm` up.
        className="fixed inset-y-0 left-auto right-0 m-0 h-dvh max-h-none w-full max-w-none border-0 border-l-2 border-line bg-page p-0 text-left text-fg backdrop:bg-black/60 sm:w-112"
      >
        <div className="flex h-dvh flex-col">
          <header className="flex items-center gap-3 border-b-2 border-line p-4">
            <Avatar url={avatarUrl} name={name} size="sm" />
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className="m-0 truncate text-xl">{name}</h2>
              {/* The status is words, not only a colour. */}
              <p role="status" className="eyebrow m-0 text-muted">{loadFailed ? "Unavailable" : CONNECTION_WORDS[connection]}</p>
            </div>
            <button type="button" className="btn btn-quiet" onClick={() => dialogRef.current?.close()} aria-label={`Close chat with ${name}`}>
              Close
            </button>
          </header>

          <div
            ref={logRef}
            onScroll={onScroll}
            role="log"
            aria-label={`Messages with ${name}`}
            aria-live="polite"
            tabIndex={0}
            className="min-h-0 flex-1 overflow-y-auto p-4"
          >
            {loadFailed ? (
              <p className="m-0 text-muted">You can only message people you matched with, while you are both on Barter / Trade.</p>
            ) : !loaded ? (
              <p className="m-0 text-muted">Loading messages…</p>
            ) : messages.length === 0 ? (
              <p className="m-0 text-muted">No messages yet. Say hello and plan your trade.</p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-3 p-0">
                {messages.map((m) => (
                  <li key={m.id} className={`flex flex-col ${m.from_them ? "items-start" : "items-end"}`}>
                    {/* Who and when are words, so colour and left/right placement are never the only signal.
                        The name is bold and monospaced so it stands out from the time beside it. */}
                    <span className="flex items-baseline gap-2">
                      <span className="font-mono text-base font-extrabold text-fg">{m.from_them ? name : "You"}</span>
                      <time dateTime={m.created_at} className="eyebrow text-muted">{messageStamp(m.created_at, now)}</time>
                    </span>
                    {/* Two colours: the other person's messages sit on a soft tint, yours on the dark inverse colour
                        (both keep text contrast well above the 4.05:1 floor).
                        Rounded like chat bubbles, with one tighter corner (the "tail") at the bottom on the
                        speaker's side: bottom-left for them, bottom-right for you. This matches the First Mate
                        chat (ChatWidget.tsx). The worker look zeroes Tailwind's rounded-sm ... rounded-4xl scale
                        (its zine style is square), so the corners are arbitrary values, which both looks keep. */}
                    <p
                      className={`m-0 mt-1 max-w-[85%] whitespace-pre-wrap break-words border-2 border-line px-3.5 py-2 ${
                        m.from_them
                          ? "rounded-[16px_16px_16px_4px] bg-highlight text-fg"
                          : "rounded-[16px_16px_4px_16px] on-inverse bg-inverse text-on-inverse"
                      }`}
                    >
                      {m.body}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* The typing line. The live region is always in the page (empty when nobody types), because
              screen readers only announce changes to a region that already exists. Fixed height, so the
              conversation does not jump when the ship sails in. The words, not the ship, carry the meaning. */}
          <p role="status" aria-live="polite" className="m-0 flex h-10 items-center gap-2 px-4 text-base text-muted">
            {otherTyping && (
              <>
                <TypingShip />
                <span>{name} is typing…</span>
              </>
            )}
          </p>

          {error && <p role="alert" className="alert mx-4 mb-0">{error}</p>}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
            className="space-y-2 border-t-2 border-line p-4"
          >
            <label htmlFor={inputId} className="eyebrow block text-muted">Message (Enter sends, Shift+Enter adds a line)</label>
            <textarea
              ref={inputRef}
              id={inputId}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                noteTyping(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              // Starts one line tall; the layout effect above grows it up to COMPOSER_MAX_LINES as people type.
              // `resize-none`: the height follows the text, so a drag handle would only fight it.
              rows={1}
              maxLength={MAX_BARTER_MESSAGE_LENGTH}
              disabled={loadFailed}
              className="w-full resize-none"
            />
            <div className="flex items-center gap-4">
              <button type="submit" disabled={sending || loadFailed || text.trim() === ""} className="btn">
                {sending ? "Sending…" : "Send"}
              </button>
              <span className="eyebrow text-muted">{text.length}/{MAX_BARTER_MESSAGE_LENGTH}</span>
            </div>
          </form>
        </div>
      </dialog>
    </>
  );
}
