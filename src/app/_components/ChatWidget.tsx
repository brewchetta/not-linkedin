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
//
// THE LOOK ("Night Deck"): the rest of the site is square-cornered with hard, flat shadows (see the
// rules at the top of globals.css). The chat window deliberately breaks those two rules, and only
// here, so it reads as a conversation instead of a stack of boxes:
//   - rounded message bubbles, each with one tighter corner (the "tail") on the speaker's side;
//   - First Mate's replies are light "paper" bubbles with a pirate avatar and a name label, yours
//     are yellow, so the two sides are obvious at a glance;
//   - soft, layered shadows (several blurred shadows stacked) to give the window and the bubbles depth.
// Tailwind note: this project zeroes `rounded-xs ... rounded-4xl` in globals.css (the site is
// square), so rounded corners here are written as arbitrary values like `rounded-[16px]`;
// `rounded-full` still works because it is not zeroed.
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { clearChat, loadChatHistory, sendChatMessage } from "../chat-actions";
// Imported from the pure library so the limit shown here is the SAME number the server enforces,
// and so replies can show company/listing paths as links.
import { MAX_MESSAGE_LENGTH, splitLinks } from "@/lib/chatbot";

type Message = { role: "user" | "assistant"; content: string };

// ---------- Shared style strings ----------
// Kept as constants so every bubble/button of a kind looks identical. (Tailwind finds classes by
// scanning the source for complete strings, so each class must be written out in full here.)

// A soft, two-layer shadow for bubbles: a tight dark edge plus a wider, fainter spread.
const BUBBLE_SHADOW = "shadow-[0_1px_2px_rgba(0,0,0,0.4),0_4px_10px_rgba(0,0,0,0.3)]";

// The round icon buttons in the header (clear, expand, close). `bg-bone/10` = bone at 10% opacity,
// a faint lighter circle on the dark panel. `p-0 rounded-full` undo the global button style
// (globals.css paints every <button> yellow, square and padded). 44px square = a comfortable tap target.
const ICON_BTN =
  "flex h-11 w-11 flex-none items-center justify-center rounded-full bg-bone/10 p-0 text-bone transition-colors hover:bg-bone/20";

// The little text buttons (Yes / No) in the "clear chat?" bar.
const PILL_BTN = "rounded-full px-4 py-2 text-sm leading-none";

// ---------- Small pieces ----------

// The pirate avatar (a skull over crossed bones in a yellow circle). Drawn as an inline SVG so it
// needs no image file and uses the site's own colours (`fill-acid`, `stroke-ink`... are Tailwind
// utilities made from the colours in globals.css). aria-hidden: it is decoration, the name label
// next to it says who is speaking.
function PirateAvatar({ size }: { size: number }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 32" width={size} height={size} className="flex-none">
      <circle cx="16" cy="16" r="16" className="fill-acid" />
      <path d="M8 26L24 20M24 26L8 20" className="stroke-ink" strokeWidth="2.4" strokeLinecap="round" fill="none" />
      <path
        d="M16 6c-4.4 0-7 2.6-7 6.2 0 2.1 1 3.6 2.4 4.6V21h9.2v-4.2c1.4-1 2.4-2.5 2.4-4.6C23 8.6 20.4 6 16 6z"
        className="fill-bone stroke-ink"
        strokeWidth="1.6"
      />
      <circle cx="13" cy="12.5" r="1.7" className="fill-ink" />
      <circle cx="19" cy="12.5" r="1.7" className="fill-ink" />
      <path d="M16 15.4l-1.1 1.9h2.2z" className="fill-ink" />
    </svg>
  );
}

// An assistant reply as text, with company and listing paths (/p/acme, /jobs/<id>) turned into
// links. React escapes all text, so nothing the AI writes can inject HTML, and splitLinks only
// ever makes links to those two kinds of path on OUR site.
// The reply bubble is light (bone), so links are ink, bold and underlined: the site's normal yellow
// link colour would be unreadable on it. `hover:text-ink` is needed because the global stylesheet
// turns every link bone on hover, which would vanish on a bone bubble.
function ReplyText({ text }: { text: string }) {
  return (
    <>
      {splitLinks(text).map((s, i) =>
        s.type === "link" ? (
          <Link key={i} href={s.href} className="font-bold text-ink underline underline-offset-4 hover:bg-acid hover:text-ink">
            {s.text}
          </Link>
        ) : (
          <span key={i}>{s.text}</span>
        ),
      )}
    </>
  );
}

// One of First Mate's messages: the avatar, a small name label and the bubble. `children` is the
// bubble's content. Used for real replies, the welcome message and the "thinking" bubble, so they
// all look alike. `text-base` / `text-sm` follows the expanded/small window size.
function AssistantRow({ expanded, children }: { expanded: boolean; children: React.ReactNode }) {
  return (
    // items-end: the avatar sits at the bottom corner of the bubble, like a messaging app.
    <div className="flex max-w-[94%] items-end gap-2 self-start">
      <PirateAvatar size={28} />
      <div className="min-w-0">
        {/* aria-hidden: screen readers already hear "First Mate:" from the hidden prefix in the bubble. */}
        <p aria-hidden="true" className="mb-1 ml-1 mt-0 font-mono text-[11px] font-bold uppercase tracking-[0.08em] text-muted">
          First Mate
        </p>
        <div
          className={
            "rounded-[16px_16px_16px_4px] bg-bone px-3.5 py-2.5 leading-normal text-ink " +
            BUBBLE_SHADOW +
            (expanded ? " text-base" : " text-sm")
          }
        >
          {children}
        </div>
      </div>
    </div>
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
  // `error` and `confirmingClear` are in the list because the error box and the "clear chat?" bar
  // appear above/below the message list and make it shorter, which would otherwise push the newest
  // message (or the "thinking" bubble) out of sight.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, pending, open, error, confirmingClear]);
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
          // The window: a dark panel with 20px corners, a hairline light edge (`border-bone/15` =
          // bone at 15% opacity) and a layered soft shadow. On the site's black pages a black shadow
          // is nearly invisible, so the hairline edge and the faint top highlight (the `inset`
          // shadow) are what lift the window; the blurred shadows show on the lighter sections.
          // The calc() parts keep the window inside the screen: 100vw/100vh is the whole window,
          // minus room for the page margin and the round button underneath. Expanded gets a fixed
          // height (not just a maximum) so it really is bigger even when the chat is short.
          className={
            "flex flex-col rounded-[20px] border border-bone/15 bg-ink-soft " +
            "shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_2px_4px_rgba(0,0,0,0.35),0_14px_30px_rgba(0,0,0,0.45),0_34px_70px_rgba(0,0,0,0.4)] " +
            (expanded
              ? "h-[min(46rem,calc(100vh-7rem))] w-[min(48rem,calc(100vw-2rem))]"
              : "max-h-[min(36rem,calc(100vh-7rem))] w-[min(24rem,calc(100vw-2rem))]")
          }
        >
          <header className="flex h-16 flex-none items-center gap-3 border-b border-bone/10 pl-4 pr-2.5">
            <PirateAvatar size={36} />
            <div className="min-w-0 flex-1">
              <h2 className="m-0 text-[22px] leading-none text-bone">First Mate</h2>
              <p className="mb-0 mt-[5px] font-mono text-[11px] font-bold uppercase leading-none tracking-[0.08em] text-muted">
                AI pirate assistant
              </p>
            </div>
            <div className="flex items-center gap-1">
              {/* Clear chat: only when there is something to clear. It is an icon button now (the
                  header is narrow), so it needs an aria-label. The "Sure?" step is the bar below. */}
              {messages.length > 0 && (
                <button
                  type="button"
                  onClick={() => setConfirmingClear(true)}
                  aria-label="Clear chat"
                  title="Clear chat"
                  className={ICON_BTN}
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6" />
                  </svg>
                </button>
              )}
              {/* Expand / shrink. The label changes with the state, and aria-pressed tells screen
                  readers whether the window is currently expanded. */}
              <button
                type="button"
                onClick={() => setExpanded((v) => !v)}
                aria-label={expanded ? "Shrink chat window" : "Expand chat window"}
                aria-pressed={expanded}
                title={expanded ? "Shrink" : "Expand"}
                className={ICON_BTN}
              >
                {/* Two small inline icons (arrows pointing out / in). aria-hidden: the button's
                    label already says what it does. */}
                {expanded ? (
                  <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" />
                  </svg>
                ) : (
                  <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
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
                title="Close"
                className={ICON_BTN}
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
          </header>

          {/* The "are you sure?" step for Clear chat: a slim bar under the header instead of
              swapping the header buttons (there is no room for words up there any more). */}
          {confirmingClear && (
            <div className="flex flex-none items-center gap-2 border-b border-bone/10 px-4 py-2">
              <span className="flex-1 text-sm text-muted">Clear this conversation?</span>
              <button type="button" onClick={clear} className={PILL_BTN + " bg-acid text-ink"}>
                Yes
              </button>
              <button type="button" onClick={() => setConfirmingClear(false)} className={PILL_BTN + " bg-bone/10 text-bone hover:bg-bone/20"}>
                No
              </button>
            </div>
          )}

          {/* aria-live makes screen readers announce new messages as they arrive. The two
              `scrollbar-*` classes give the scrollbar a thin, faint-bone look that fits the dark panel
              (the browser default is a bright grey bar). */}
          <div
            role="log"
            aria-live="polite"
            className="flex flex-1 flex-col gap-3 overflow-y-auto p-4 [scrollbar-color:rgba(241,235,221,0.3)_transparent] [scrollbar-width:thin]"
          >
            {messages.length === 0 && !pending && (
              // The welcome message looks like a reply from First Mate (it is not saved or sent).
              <AssistantRow expanded={expanded}>
                Ahoy! I&apos;m First Mate, an AI that talks like a pirate. Ask me about companies and job listings on
                NotLinkedIn, or which companies fit your skills.
              </AssistantRow>
            )}
            {messages.map((m, i) =>
              m.role === "user" ? (
                <div
                  key={i}
                  className={
                    "max-w-[82%] self-end whitespace-pre-wrap rounded-[16px_16px_4px_16px] bg-acid px-3.5 py-2.5 leading-normal text-ink " +
                    BUBBLE_SHADOW +
                    (expanded ? " text-base" : " text-sm")
                  }
                >
                  <span className="sr-only">You: </span>
                  {m.content}
                </div>
              ) : (
                <AssistantRow key={i} expanded={expanded}>
                  {/* whitespace-pre-wrap keeps the line breaks. React escapes the text. */}
                  <span className="whitespace-pre-wrap">
                    <span className="sr-only">First Mate: </span>
                    <ReplyText text={m.content} />
                  </span>
                </AssistantRow>
              ),
            )}
            {/* "Thinking": three bouncing dots in a bubble. The dots are decoration (aria-hidden);
                the hidden text is what screen readers announce. `motion-safe:` means people who
                turned on "reduce motion" in their system settings get still dots instead. The
                staggered delays make the dots bounce one after another. */}
            {pending && (
              <AssistantRow expanded={expanded}>
                <span className="sr-only">First Mate is thinking</span>
                <span aria-hidden="true" className="flex h-5 items-center gap-1.5">
                  <span className="h-1.5 w-1.5 rounded-full bg-ink/70 motion-safe:animate-bounce" />
                  <span className="h-1.5 w-1.5 rounded-full bg-ink/70 motion-safe:animate-bounce [animation-delay:150ms]" />
                  <span className="h-1.5 w-1.5 rounded-full bg-ink/70 motion-safe:animate-bounce [animation-delay:300ms]" />
                </span>
              </AssistantRow>
            )}
            <div ref={bottomRef} className="-mt-3" />
          </div>

          {error && (
            // `alert-punk` is the site's red notice box; the extra classes soften its corners and
            // drop its thick border so it matches the rest of the chat window.
            <p role="alert" className="alert-punk mx-4 mb-2 mt-0 rounded-[12px] border-0 px-3.5 py-2.5 text-sm">
              {error}
            </p>
          )}

          <form onSubmit={send} className="flex flex-none flex-col gap-2 border-t border-bone/10 p-3">
            <label htmlFor="chat-input" className="sr-only">
              Your message to First Mate
            </label>
            <div className="flex items-end gap-2">
              {/* The global textarea style is a square bone box with a thick border; these classes
                  round it and swap the border for a soft inner shadow. */}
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
                className="min-w-0 flex-1 resize-none rounded-[16px] border-0 px-3.5 py-2.5 text-sm shadow-[inset_0_2px_4px_rgba(0,0,0,0.18)]"
              />
              {/* A round "send" arrow. Icon-only, so it needs an aria-label. */}
              <button
                type="submit"
                disabled={pending || !draft.trim()}
                aria-label={pending ? "Sending" : "Send message"}
                className="flex h-11 w-11 flex-none items-center justify-center rounded-full p-0 shadow-[0_2px_6px_rgba(0,0,0,0.4)]"
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 19V5M6 11l6-6 6 6" />
                </svg>
              </button>
            </div>
            <div className="flex items-start justify-between gap-3">
              <p className="m-0 text-xs leading-snug text-muted">AI assistant: it can make mistakes. It only knows companies and job listings, never other users.</p>
              <span className="flex-none font-mono text-xs text-muted">
                {draft.length}/{MAX_MESSAGE_LENGTH}
              </span>
            </div>
          </form>
        </section>
      )}

      {/* The round yellow button that opens and closes the chat: a pill with a soft shadow (it used
          to be the site's square "punk" button with a hard red shadow). */}
      <button
        ref={openButtonRef}
        type="button"
        onClick={() => {
          if (!open) loadHistoryOnce();
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        aria-controls="chat-panel"
        className="inline-flex h-12 items-center justify-center rounded-full px-6 text-lg tracking-[0.06em] shadow-[0_2px_4px_rgba(0,0,0,0.4),0_10px_22px_rgba(0,0,0,0.4)] transition-transform hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:hover:translate-y-0"
      >
        {open ? "Hide chat" : "\u{1F3F4}‍☠️ Ask First Mate"}
      </button>
    </div>
  );
}
