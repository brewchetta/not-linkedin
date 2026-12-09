"use client";

// The floating chat bubble ("First Mate", the pirate assistant), shown on every page while a user
// is signed in. The root layout (src/app/layout.tsx) only renders it when there IS a signed-in user.
//
// Why a Client Component? A chat needs state that changes while you use it (is the panel open, the
// messages, the text you are typing, "waiting for a reply"), and that needs JavaScript in the
// browser. It does NOT talk to Claude or the database itself: it calls the Server Actions in
// src/app/chat-actions.ts, which find out who you are from your login session and do the real work.
// So nothing in this file has to be trusted.
//
// The saved conversation is loaded LAZILY, the first time the bubble is opened, so ordinary page
// views don't pay for a database query they may never need.
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { clearChat, loadChatHistory, sendChatMessage } from "../chat-actions";
// Imported from the pure library so the limit shown here is the SAME number the server enforces,
// and so replies can show company/listing paths as links.
import { MAX_MESSAGE_LENGTH, splitLinks } from "@/lib/chatbot";

type Message = { role: "user" | "assistant"; content: string };

// The little buttons in the panel header (Clear chat, Expand, Close, Yes/No). One shared string so
// they all look the same: a bone outline, transparent inside, mono caps. `bg-transparent` is
// needed because the global button style (globals.css) paints every <button> yellow.
const SMALL_BTN =
  "border-2 border-bone bg-transparent px-3 py-1 font-mono text-xs font-bold uppercase tracking-wide text-bone shadow-none hover:bg-bone hover:text-ink";

// An assistant reply as text, with company and listing paths (/p/acme, /jobs/<id>) turned into
// links. React escapes all text, so nothing the AI writes can inject HTML, and splitLinks only
// ever makes links to those two kinds of path on OUR site.
function ReplyText({ text }: { text: string }) {
  return (
    <>
      {splitLinks(text).map((s, i) =>
        s.type === "link" ? (
          <Link key={i} href={s.href} className="underline">
            {s.text}
          </Link>
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </>
  );
}

export default function ChatWidget() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  // Have we asked the server for the saved conversation yet?
  const [loaded, setLoaded] = useState(false);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // "Clear chat" asks "Sure?" first, so a mis-click doesn't wipe the conversation.
  const [confirmingClear, setConfirmingClear] = useState(false);
  // Big or small window. The small one is easy to tuck in a corner; the big one makes long answers
  // (company lists with links) much easier to read. Only a display choice, so it lives in this
  // component and nothing is sent to the server.
  const [expanded, setExpanded] = useState(false);

  const bottomRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const openButtonRef = useRef<HTMLButtonElement>(null);

  // Loads the saved conversation. Called from the click handler the FIRST time the panel opens
  // (an event handler, not an effect: loading is a reaction to a click, and setting state from
  // inside an effect would cause an extra render).
  function loadHistoryOnce() {
    if (loaded) return;
    setLoaded(true);
    loadChatHistory()
      .then((result) => {
        if (result.ok) setMessages(result.messages);
        else setError(result.error);
      })
      .catch(() => setError("Couldn't load the chat."));
  }

  // Keep the newest message in view, and put the cursor in the box when the panel opens.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, pending, open]);
  useEffect(() => {
    if (open) textareaRef.current?.focus();
  }, [open]);

  // Escape closes the panel and returns focus to the bubble (keyboard users shouldn't get lost).
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setOpen(false);
        openButtonRef.current?.focus();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  async function send(e?: React.FormEvent) {
    e?.preventDefault(); // stay on the page instead of submitting a normal form
    const text = draft.trim();
    if (!text || pending) return;
    setError(null);
    setPending(true);
    // Show the user's own message straight away (the server hasn't stored it yet).
    setMessages((m) => [...m, { role: "user", content: text }]);
    setDraft("");
    try {
      const result = await sendChatMessage(text);
      if (result.ok) {
        setMessages((m) => [...m, { role: "assistant", content: result.reply }]);
      } else {
        // Nothing was saved on the server, so take the message back out and let them retry.
        setMessages((m) => m.slice(0, -1));
        setDraft(text);
        setError(result.error);
      }
    } catch {
      setMessages((m) => m.slice(0, -1));
      setDraft(text);
      setError("Something went wrong. Please try again.");
    } finally {
      setPending(false);
    }
  }

  async function clear() {
    setConfirmingClear(false);
    setError(null);
    const result = await clearChat().catch(() => ({ ok: false as const, error: "Something went wrong. Please try again." }));
    if (result.ok) setMessages([]);
    else setError(result.error ?? "Couldn't clear the chat.");
  }

  return (
    // `fixed` pins it to the corner of the window while the page scrolls underneath.
    <div className="fixed bottom-4 right-4 z-50 flex flex-col items-end gap-3">
      {open && (
        <section
          id="chat-panel"
          aria-label="Chat with First Mate, the pirate assistant"
          // The calc() parts keep the window inside the screen: 100vw/100vh is the whole window,
          // minus room for the page margin and the round button underneath. Expanded gets a fixed
          // height (not just a maximum) so it really is bigger even when the chat is short.
          className={
            "panel flex flex-col [--shadow:var(--color-signal)] " +
            (expanded
              ? "h-[min(46rem,calc(100vh-7rem))] w-[min(48rem,calc(100vw-2rem))]"
              : "max-h-[min(36rem,calc(100vh-7rem))] w-[min(24rem,calc(100vw-2rem))]")
          }
        >
          <header className="flex items-center justify-between gap-2 border-b-4 border-bone px-4 py-3">
            <h2 className="m-0 text-2xl">First Mate</h2>
            <div className="flex items-center gap-2">
              {messages.length > 0 &&
                (confirmingClear ? (
                  <>
                    <span className="font-mono text-xs font-bold uppercase text-muted">Clear chat?</span>
                    <button type="button" onClick={clear} className="border-2 border-acid bg-acid px-3 py-1 font-mono text-xs font-bold uppercase text-ink shadow-none">
                      Yes
                    </button>
                    <button type="button" onClick={() => setConfirmingClear(false)} className={SMALL_BTN}>
                      No
                    </button>
                  </>
                ) : (
                  <button type="button" onClick={() => setConfirmingClear(true)} className={SMALL_BTN}>
                    Clear chat
                  </button>
                ))}
              {/* Expand / shrink. The label changes with the state, and aria-pressed tells screen
                  readers whether the window is currently expanded. */}
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                aria-label={expanded ? "Shrink chat window" : "Expand chat window"}
                aria-pressed={expanded}
                title={expanded ? "Shrink" : "Expand"}
                className={SMALL_BTN + " flex items-center !px-2"}
              >
                {/* Two small inline icons (arrows pointing out / in). aria-hidden: the button's
                    label already says what it does. */}
                {expanded ? (
                  <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" />
                  </svg>
                ) : (
                  <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
                  </svg>
                )}
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  openButtonRef.current?.focus();
                }}
                aria-label="Close chat"
                className={SMALL_BTN}
              >
                Close
              </button>
            </div>
          </header>

          {/* aria-live makes screen readers announce new messages as they arrive. */}
          <div role="log" aria-live="polite" className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
            {messages.length === 0 && !pending && (
              <p className="m-0 text-sm text-muted">
                Ahoy! I&apos;m First Mate, an AI that talks like a pirate. Ask me about companies and job listings on
                NotLinkedIn, or which companies fit your skills.
              </p>
            )}
            {messages.map((m, i) => (
              <div key={i} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
                {/* whitespace-pre-wrap keeps the line breaks. React escapes the text. */}
                <p
                  className={
                    "m-0 max-w-[85%] whitespace-pre-wrap border-2 px-3 py-2 leading-relaxed " +
                    (expanded ? "text-base " : "text-sm ") +
                    // You: a yellow block with a red hard shadow. First Mate: a dark panel with a bone border
                    // (so the yellow links inside it stay readable).
                    (m.role === "user"
                      ? "border-ink bg-acid text-ink shadow-[4px_4px_0_var(--color-signal)]"
                      : "border-bone bg-ink-soft text-bone")
                  }
                >
                  <span className="sr-only">{m.role === "user" ? "You: " : "First Mate: "}</span>
                  {m.role === "assistant" ? <ReplyText text={m.content} /> : m.content}
                </p>
              </div>
            ))}
            {pending && <p className="m-0 font-mono text-sm uppercase text-muted">First Mate is thinking&hellip;</p>}
            <div ref={bottomRef} />
          </div>

          {error && (
            <p role="alert" className="alert-punk mx-4 mb-2 mt-0 text-sm">
              {error}
            </p>
          )}

          <form onSubmit={send} className="flex flex-col gap-2 border-t-4 border-bone p-3">
            <label htmlFor="chat-input" className="sr-only">
              Your message to First Mate
            </label>
            <textarea
              id="chat-input"
              ref={textareaRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                // Enter sends; Shift+Enter makes a new line.
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) send();
              }}
              maxLength={MAX_MESSAGE_LENGTH}
              rows={2}
              disabled={pending}
              placeholder="Ask about companies or jobs…"
              className="resize-none"
            />
            <div className="flex items-center justify-between gap-3">
              <span className="font-mono text-xs text-muted">
                {draft.length}/{MAX_MESSAGE_LENGTH}
              </span>
              <button type="submit" disabled={pending || !draft.trim()} className="disabled:opacity-50">
                {pending ? "Sending…" : "Send"}
              </button>
            </div>
            <p className="m-0 text-xs text-muted">AI assistant: it can make mistakes. It only knows companies and job listings, never other users.</p>
          </form>
        </section>
      )}

      <button
        ref={openButtonRef}
        type="button"
        onClick={() => {
          if (!open) loadHistoryOnce();
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        aria-controls="chat-panel"
        // The same yellow punk button as everywhere else, with a red hard shadow.
        className="btn-punk [--shadow:var(--color-signal)]"
      >
        {open ? "Hide chat" : "\u{1F3F4}‍☠️ Ask First Mate"}
      </button>
    </div>
  );
}
