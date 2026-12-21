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
// THE LOOK ("Night Deck"): a dark window (`.on-inverse`, so the text tokens like `text-fg` and
// `text-muted` turn light inside it) in BOTH looks of the site. On the worker side it deliberately
// breaks the zine's square corners, and only here, so it reads as a conversation instead of a stack
// of boxes:
//   - rounded message bubbles, each with one tighter corner (the "tail") on the speaker's side;
//   - First Mate's replies are light "paper" bubbles with a pirate avatar and a name label, yours
//     use `.chat-mine` (red-ink with paper text on the worker side, sky with ink on the corporate
//     side), so the two sides of the conversation are obvious at a glance;
//   - soft, layered shadows (several blurred shadows stacked) to give the window and the bubbles depth.
// Tailwind note: the worker side zeroes `rounded-xs ... rounded-4xl` in globals.css (the zine is
// square), so rounded corners here are written as arbitrary values like `rounded-[16px]`;
// `rounded-full` still works because it is not zeroed.
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { clearChat, loadChatHistory, sendChatMessage } from "../chat-actions";
import ReportBugLink from "./ReportBugLink";
// Imported from the pure library so the limit shown here is the SAME number the server enforces,
// and so replies can show company/listing paths as links.
import { MAX_MESSAGE_LENGTH, splitLinks } from "@/lib/chatbot";

type Message = { role: "user" | "assistant"; content: string };

// ---------- Shared style strings ----------
// Kept as constants so every bubble/button of a kind looks identical. (Tailwind finds classes by
// scanning the source for complete strings, so each class must be written out in full here.)

// A soft, two-layer shadow for bubbles: a tight dark edge plus a wider, fainter spread.
const BUBBLE_SHADOW = "shadow-[0_1px_2px_rgba(0,0,0,0.4),0_4px_10px_rgba(0,0,0,0.3)]";

// The round icon buttons in the header (clear, expand, close). `bg-fg/10` = the (light, inside the
// dark window) text colour at 10% opacity: a faint lighter circle. `p-0 rounded-full` undo the global
// button style (globals.css gives every <button> a fill and padding). 44px square = a comfortable tap target.
const ICON_BTN =
  "flex h-11 w-11 flex-none items-center justify-center rounded-full bg-fg/10 p-0 text-fg transition-colors hover:bg-fg/20";

// The little text buttons (Yes / No) in the "clear chat?" bar.
const PILL_BTN = "rounded-full px-4 py-2 text-sm leading-none";

// ---------- Small pieces ----------

// The pirate avatar (a skull over crossed bones in a light circle). Drawn as an inline SVG so it
// needs no image file and uses the site's own colours (`fill-emphasis`, `stroke-ink`... are Tailwind
// utilities made from the colours in globals.css). aria-hidden: it is decoration, the name label
// next to it says who is speaking.
function PirateAvatar({ size }: { size: number }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 32" width={size} height={size} className="flex-none">
      <circle cx="16" cy="16" r="16" className="fill-emphasis" />
      <path d="M8 26L24 20M24 26L8 20" className="stroke-ink" strokeWidth="2.4" strokeLinecap="round" fill="none" />
      <path
        d="M16 6c-4.4 0-7 2.6-7 6.2 0 2.1 1 3.6 2.4 4.6V21h9.2v-4.2c1.4-1 2.4-2.5 2.4-4.6C23 8.6 20.4 6 16 6z"
        className="fill-paper stroke-ink"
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
// The reply bubble is light (paper), so links are ink, bold and underlined: inside the dark window the
// link colour is the light one, which would vanish on the light bubble. `hover:text-ink` keeps them
// ink on hover too.
function ReplyText({ text }: { text: string }) {
  return (
    <>
      {splitLinks(text).map((s, i) =>
        s.type === "link" ? (
          <Link key={i} href={s.href} className="font-bold text-ink underline underline-offset-4 hover:bg-highlight hover:text-ink">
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
        <p aria-hidden="true" className="mb-1 ml-1 mt-0 font-mono text-sm font-bold uppercase tracking-[0.08em] text-muted">
          First Mate
        </p>
        <div
          className={
            "rounded-[16px_16px_16px_4px] bg-raised px-3.5 py-2.5 leading-normal text-ink " +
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

/** True when the visitor's system asks for less motion, so scrolling should jump instead of glide (WCAG 2.3.3). */
function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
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
  // A unique id for the message box. It used to be the fixed "chat-input", which the Happy Hour live chat (BoardChat)
  // also used: with both on one page the First Mate label pointed at the other chat's box and this one had no
  // accessible name (WCAG 1.3.1 / 4.1.2). `useId` gives every instance its own.
  const inputId = useId();
  const openButtonRef = useRef<HTMLButtonElement>(null);
  // The fixed container that holds the panel and the button (see the footer effect below).
  const dockRef = useRef<HTMLDivElement>(null);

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
    // Smooth scrolling is skipped for people who asked their system for less motion (WCAG 2.3.3).
    bottomRef.current?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "end" });
  }, [messages, pending, open, error, confirmingClear]);
  useEffect(() => {
    if (open) textareaRef.current?.focus();
  }, [open]);

  // Keep the chat button (and the open panel above it) from sitting ON the page footer (owner, Dec 18 2026).
  // The container is `fixed` to the bottom of the window, so at the very end of a page it would cover the footer's
  // links. This lifts it by exactly as much of the footer as is on screen: while the footer is below the window's
  // bottom edge nothing changes (the container keeps its 16px gap, the `bottom-4` class); once the footer starts to
  // show, the container's `bottom` grows to (the footer's visible height + the gap below), so it rests just above the footer
  // and scrolls up with it. It sets the style directly on the element instead of using state, so scrolling never
  // re-renders the chat. `requestAnimationFrame` batches the work to once per painted frame. The footer only
  // exists for signed-in users, like this widget; if a page has none, nothing is lifted.
  useEffect(() => {
    const dock = dockRef.current;
    if (!dock) return;
    // The gap kept between the button and the footer: 16px (the same 1rem as the `bottom-4` class), and on phones
    // (under 640px, Tailwind's `sm`) 10px more, so the bubble and its tail are not crowded against the footer's line
    // (owner, Dec 18 2026). Read on every move so rotating the phone or resizing the window picks the right one.
    const PHONE_EXTRA = 10;
    let frame = 0;
    function place() {
      frame = 0;
      const footer = document.querySelector("footer");
      const visible = footer ? Math.max(0, window.innerHeight - footer.getBoundingClientRect().top) : 0;
      const gap = 16 + (window.innerWidth < 640 ? PHONE_EXTRA : 0);
      dock!.style.bottom = visible > 0 ? `${visible + gap}px` : "";
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(place);
    }
    place();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    // The footer also moves when the page above it changes height (images load, a section opens).
    const observer = new ResizeObserver(schedule);
    observer.observe(document.body);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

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
      // Sending clears the box, which disables the Send button; if that button (or the box) had keyboard focus,
      // the browser drops focus to <body> and a keyboard user has to tab all the way back in after every reply
      // (WCAG 2.4.3). Once the screen has updated, put focus back in the message box, but only if it was lost: we
      // never pull focus away from somewhere the user moved on purpose.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) textareaRef.current?.focus();
      });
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
    <div ref={dockRef} className="fixed bottom-4 right-4 z-50 flex flex-col items-end gap-3">
      {open && (
        <section
          id="chat-panel"
          aria-label="Chat with First Mate, the pirate assistant"
          // The window: a dark panel (`on-inverse`) with 20px corners, a hairline light edge
          // (`border-fg/15`: the light text colour at 15% opacity) and a layered soft shadow.
          // The calc() parts keep the window inside the screen: 100vw/100dvh is the whole window,
          // (`dvh` = the visible height: unlike `vh` it shrinks when a phone's on-screen keyboard or toolbar appears, so the
          // typing box is never hidden under the keyboard, WCAG 1.4.10) minus room for the page margin and the round button underneath. Expanded gets a fixed
          // height (not just a maximum) so it really is bigger even when the chat is short.
          className={
            "on-inverse flex flex-col rounded-[20px] border border-fg/15 " +
            "shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_2px_4px_rgba(0,0,0,0.35),0_14px_30px_rgba(0,0,0,0.45),0_34px_70px_rgba(0,0,0,0.4)] " +
            (expanded
              ? "h-[min(46rem,calc(100dvh-7rem))] w-[min(48rem,calc(100vw-2rem))]"
              : "max-h-[min(36rem,calc(100dvh-7rem))] w-[min(24rem,calc(100vw-2rem))]")
          }
        >
          <header className="flex h-16 flex-none items-center gap-3 border-b border-fg/10 pl-4 pr-2.5">
            <PirateAvatar size={36} />
            <div className="min-w-0 flex-1">
              <h2 className="m-0 text-[22px] leading-none text-fg">First Mate</h2>
              <p className="mb-0 mt-[5px] font-mono text-sm font-bold uppercase leading-none tracking-[0.08em] text-muted">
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
            <div className="flex flex-none items-center gap-2 border-b border-fg/10 px-4 py-2">
              <span className="flex-1 text-sm text-muted">Clear this conversation?</span>
              <button type="button" onClick={clear} className={PILL_BTN + " chat-mine"}>
                Yes
              </button>
              <button type="button" onClick={() => setConfirmingClear(false)} className={PILL_BTN + " bg-fg/10 text-fg hover:bg-fg/20"}>
                No
              </button>
            </div>
          )}

          {/* aria-live makes screen readers announce new messages as they arrive. The two
              `scrollbar-*` classes give the scrollbar a thin, faint light look that fits the dark panel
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
                    "max-w-[82%] self-end whitespace-pre-wrap rounded-[16px_16px_4px_16px] chat-mine px-3.5 py-2.5 leading-normal " +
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

          <form onSubmit={send} className="flex flex-none flex-col gap-2 border-t border-fg/10 p-3">
            <label htmlFor={inputId} className="sr-only">
              Your message to First Mate
            </label>
            <div className="flex items-end gap-2">
              {/* The global textarea style is a square field with a rule underneath; these classes
                  round it and swap the border for a soft inner shadow. */}
              <textarea
                id={inputId}
                ref={textareaRef}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  // Enter sends; Shift+Enter makes a new line.
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) send();
                }}
                maxLength={MAX_MESSAGE_LENGTH}
                rows={2}
                // `readOnly`, not `disabled`, while a reply is on its way: a disabled field cannot keep focus, so
                // focus fell to <body> on every send. A read-only one keeps it, and send() ignores input meanwhile.
                readOnly={pending}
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
            {/* A plain link, NOT a chatbot tool: the assistant must never be able to file a report (its tool
                list is a privacy promise). ReportBugLink adds the page you are on. */}
            <p className="m-0 text-xs text-muted">
              Something broken on the site? <ReportBugLink className="text-muted underline">Report a bug</ReportBugLink>
            </p>
          </form>
        </section>
      )}

      {/* The button that opens and closes the chat. Its fill and font come from the side's plain-button style in
          globals.css (ink with paper text on the worker side, the ink pill on the corporate side).
          Two shapes (owner, Dec 18 2026):
            - `sm` and wider: the pill with "Ask First Mate" / "Hide chat", as before;
            - phones: a small SPEECH BUBBLE holding the same pirate flag emoji as the pill, or a cross while the
              chat is open. The bubble's outline (rounded body plus a curved tail) is a `clip-path` on the button,
              and the shadow is a `drop-shadow` on the `.chat-launcher` wrapper, because a shadow on the clipped
              button itself would be cut off too. Both live in globals.css (`.chat-launcher`, `.chat-launcher-btn`).
          The words are `hidden` on phones, so the button gets an `aria-label` that always names it. */}
      <span className="chat-launcher">
        <button
          ref={openButtonRef}
          type="button"
          onClick={() => {
            if (!open) loadHistoryOnce();
            setOpen((o) => !o);
          }}
          aria-label={open ? "Hide chat" : "Ask First Mate"}
          aria-expanded={open}
          aria-controls="chat-panel"
          className={
            "chat-launcher-btn inline-flex h-12 items-center justify-center rounded-full px-6 text-lg tracking-[0.06em] " +
            "shadow-[0_2px_4px_rgba(0,0,0,0.4),0_10px_22px_rgba(0,0,0,0.4)] transition-transform hover:-translate-y-0.5 motion-reduce:transition-none motion-reduce:hover:translate-y-0"
          }
        >
          {open ? (
            <>
              <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" className="sm:hidden">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
              <span className="hidden sm:inline">Hide chat</span>
            </>
          ) : (
            <>
              <span aria-hidden="true" className="text-[26px] leading-none sm:hidden">{"\u{1F3F4}‍☠️"}</span>
              <span className="hidden sm:inline">{"\u{1F3F4}‍☠️ Ask First Mate"}</span>
            </>
          )}
        </button>
      </span>
    </div>
  );
}
