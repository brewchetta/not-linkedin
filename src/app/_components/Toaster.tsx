"use client";
/*
  The toast stack: small messages that pop up near the top of the page after an action ("Saved.", "Too many attempts").
  Mounted ONCE, in the root layout, outside <main>. Toasts get here through toast-store.ts, from a <ShowToast> on a
  server-rendered page or from client code after a successful action.

  WHY A CLIENT COMPONENT? Showing, timing and dismissing toasts needs state, timers and keyboard listeners, none of
  which exist on the server. The pages themselves stay Server Components: they only render a tiny <ShowToast> with a
  sentence they looked up from a fixed table.

  Placement (owner, Dec 23 2026): top centre on every screen size, just below the navigation, with the stack growing
  DOWNWARD. The site header is not fixed (it scrolls away), but the phone/tablet menu button is. So the stack's top
  edge is measured from both (`toastTop` in src/lib/toast.ts) and re-measured on scroll and resize: under the header
  while it is visible, under the fixed menu button once the header has scrolled off. It never covers either.

  Accessibility (WCAG 2.2 AA):
  - Two live regions that are ALWAYS in the page, even when empty: `role="alert"` for errors (assertive) and
    `role="status"` for notices (polite). A live region that appears together with its text is often NOT announced;
    one that already exists and then gains content is. That is why the regions are mounted with the layout and
    toasts are only added afterwards (by an effect).
  - Errors never close by themselves (2.2.1 Timing Adjustable). Notices close after 8 seconds, but the timer pauses
    while the pointer is over the toast or keyboard focus is inside it.
  - Each toast has a visible "Dismiss" button whose accessible name includes the message. Clicking anywhere on the
    toast also dismisses it (unless you were selecting its text), and Escape dismisses the newest one.
  - Focus is never moved to a toast: it would pull people out of what they were doing. The live regions do the
    announcing. Toasts sit outside <main>, so AlertFocus.tsx (which focuses server-rendered errors in <main>) leaves
    them alone.
  - The word "Problem" or "Done" comes before the text, so the kind isn't shown by colour alone (1.4.1).
  - The slide-in animation only runs when the visitor has not asked for reduced motion (see `.toast` in globals.css).
*/
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { autoDismissMs, toastLabel, toastTop, type Toast } from "@/lib/toast";
import { dismissToast, getServerToasts, getToasts, subscribeToasts } from "./toast-store";

export default function Toaster() {
  const toasts = useSyncExternalStore(subscribeToasts, getToasts, getServerToasts);
  const [top, setTop] = useState<number | null>(null);
  const hasToasts = toasts.length > 0;

  // Keep the stack just under the header / menu button. Only runs while there is something to show, so a page
  // with no toasts has no scroll listener at all. requestAnimationFrame limits the work to once per frame.
  // A LAYOUT effect runs before the browser paints, so a new toast never flashes at the CSS fallback position first.
  useLayoutEffect(() => {
    if (!hasToasts) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const header = document.querySelector(".site-header");
      const button = document.querySelector<HTMLElement>(".site-menu-button");
      // A hidden button (desktop widths) has no layout box: getClientRects() is empty, so it doesn't count.
      const buttonBottom = button && button.getClientRects().length > 0 ? button.getBoundingClientRect().bottom : null;
      setTop(toastTop(header ? header.getBoundingClientRect().bottom : null, buttonBottom));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [hasToasts]);

  // Escape dismisses the newest toast. Skipped when something else should handle Escape first: an event a
  // dialog or menu already handled (`defaultPrevented`), an open <dialog>, or the open phone menu.
  useEffect(() => {
    if (!hasToasts) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector("dialog[open], .site-menu-button[aria-expanded='true']")) return;
      const newest = getToasts().at(-1);
      if (newest) dismissToast(newest.id);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [hasToasts]);

  const errors = toasts.filter((t) => t.kind === "error");
  const notices = toasts.filter((t) => t.kind === "notice");

  return (
    // `toast-stack` is fixed and centred; it ignores the pointer itself (`pointer-events: none` in CSS) so the empty
    // space around the toasts never blocks clicks on the page. `top` falls back to the CSS value before measuring.
    <div className="toast-stack" style={top === null ? undefined : { top }}>
      {/* Errors first: they matter more and never close on their own. Each list is a live region (see above). */}
      <div role="alert" className="toast-list">
        {errors.map((t) => (
          <ToastItem key={t.id} toast={t} />
        ))}
      </div>
      <div role="status" className="toast-list">
        {notices.map((t) => (
          <ToastItem key={t.id} toast={t} />
        ))}
      </div>
    </div>
  );
}

function ToastItem({ toast }: { toast: Toast }) {
  // Paused while hovered or while focus is inside (the Dismiss button). The countdown keeps the time LEFT, so
  // pausing at 6 s and resuming gives the remaining 2 s, not a fresh 8.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const remaining = useRef(autoDismissMs(toast.kind));
  const paused = hovered || focused;

  useEffect(() => {
    const left = remaining.current;
    if (left === null || paused) return; // errors (null) never close by themselves
    const startedAt = Date.now();
    const timer = setTimeout(() => dismissToast(toast.id), left);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(0, left - (Date.now() - startedAt));
    };
  }, [paused, toast.id]);

  return (
    // A click anywhere on the toast dismisses it (the owner's request). This box is not focusable and needs no key
    // handler of its own: the real <button> inside is the keyboard path, and Escape works from anywhere.
    <div
      className={`toast ${toast.kind === "error" ? "alert" : "alert-notice"}`}
      onClick={() => {
        // Selecting the text (to copy it) is a click too; don't throw the message away mid-selection.
        if (window.getSelection()?.toString()) return;
        dismissToast(toast.id);
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <p className="toast-text">
        <strong>{toastLabel(toast.kind)}:</strong> {toast.text}
      </p>
      {/* The button's name includes the message, so a screen-reader user tabbing through two toasts knows which
          one each button closes. stopPropagation: the box's own click handler would otherwise run a second time. */}
      <button
        type="button"
        className="btn-quiet toast-dismiss"
        aria-label={`Dismiss: ${toast.text}`}
        onClick={(event) => {
          event.stopPropagation();
          dismissToast(toast.id);
        }}
      >
        Dismiss
      </button>
    </div>
  );
}
