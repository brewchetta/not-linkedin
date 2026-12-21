"use client";

// The chat box for a screening interview.
//
// Why a Client Component? A chat needs state that changes while you use it (the list of
// messages, the text you are typing, "waiting for a reply"), and that needs JavaScript in the
// browser. It is the ONLY client-side piece of the screening feature: everything else is
// rendered on the server. It does NOT talk to Claude or the database itself. It calls the
// Server Action `sendScreeningMessage`, which re-checks who you are and does the real work,
// so nothing here has to be trusted.
import { useEffect, useRef, useState } from "react";
import { sendScreeningMessage } from "../screening-actions";
// Imported from the pure library so the limit shown here is the SAME number the server enforces.
import { MAX_MESSAGE_LENGTH } from "@/lib/screening";

type Message = { role: "user" | "assistant"; content: string };

export default function ScreeningChat({
  sessionId,
  initialMessages,
  initiallyDone,
}: {
  sessionId: string;
  // The conversation so far, loaded by the server when the page was requested.
  initialMessages: Message[];
  // True when the interview has already finished (the box is then read-only).
  initiallyDone: boolean;
}) {
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(initiallyDone);
  // An invisible element at the end of the list, scrolled into view when messages change.
  const bottomRef = useRef<HTMLDivElement>(null);
  // The answer box, so focus can be put back in it after each reply (see `send`).
  const answerRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    // Smooth scrolling is skipped for people who asked their system for less motion (WCAG 2.3.3).
    bottomRef.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "end" });
  }, [messages, pending]);

  async function send(e: React.FormEvent) {
    e.preventDefault(); // stay on the page instead of submitting a normal form
    const text = draft.trim();
    if (!text || pending) return;
    setError(null);
    setPending(true);
    // Show the candidate's own message straight away (the server hasn't stored it yet).
    setMessages((m) => [...m, { role: "user", content: text }]);
    setDraft("");
    try {
      const result = await sendScreeningMessage(sessionId, text);
      if (result.ok) {
        setMessages((m) => [...m, { role: "assistant", content: result.reply }]);
        if (result.completed) setDone(true);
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
      // Sending clears the box and disables the Send button, so focus would fall to <body> after every answer.
      // Once the screen has updated, return it to the answer box, but only if it was lost (WCAG 2.4.3).
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) answerRef.current?.focus();
      });
    }
  }

  return (
    <div className="card p-4 sm:p-6">
      {/* aria-live makes screen readers announce new messages as they arrive. */}
      <div role="log" aria-live="polite" className="max-h-[28rem] space-y-4 overflow-y-auto pr-1">
        {messages.map((m, i) => (
          <div key={i} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
            {/* whitespace-pre-wrap keeps the line breaks people typed. React escapes the text,
                so nothing a candidate or the model writes can inject HTML. */}
            <p
              className={
                "m-0 max-w-[85%] whitespace-pre-wrap px-4 py-3 text-sm leading-relaxed " +
                (m.role === "user" ? "bg-highlight text-fg" : "border-2 border-line on-inverse text-fg")
              }
            >
              <span className="sr-only">{m.role === "user" ? "You: " : "Screening assistant: "}</span>
              {m.content}
            </p>
          </div>
        ))}
        {pending && <p className="m-0 text-sm text-muted">The assistant is typing&hellip;</p>}
        <div ref={bottomRef} />
      </div>

      {error && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      )}

      {done ? (
        <p className="mb-0 mt-4 text-sm text-muted">This interview is complete. Thank you for your time.</p>
      ) : (
        <form onSubmit={send} className="mt-4 flex flex-col gap-2">
          <label htmlFor="screening-answer" className="sr-only">
            Your answer
          </label>
          <textarea
            id="screening-answer"
            ref={answerRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={MAX_MESSAGE_LENGTH}
            rows={4}
            // `readOnly`, not `disabled`: a disabled field cannot keep keyboard focus (WCAG 2.4.3).
            readOnly={pending}
            placeholder="Type your answer…"
          />
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-muted">
              {draft.length}/{MAX_MESSAGE_LENGTH}
            </span>
            <button type="submit" disabled={pending || !draft.trim()} className="disabled:opacity-50">
              {pending ? "Sending…" : "Send"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
