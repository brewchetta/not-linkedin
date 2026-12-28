// Pure rules behind the site's toasts: the small messages that pop up at the top of the page after an action
// ("Saved.", "That code didn't work..."). The React side lives in src/app/_components/Toaster.tsx and ShowToast.tsx.
//
// Why a separate file with no React and no `@/` imports? Node's test runner can import it directly, so every rule
// below (which role, how long a notice stays, which query parameters are removed, how the stack is trimmed, where
// the stack sits) is unit-tested in src/lib/toast.test.ts without a browser.
//
// SECURITY RULE THIS FILE HELPS KEEP: a toast never shows text taken from the address bar. Server pages read a SHORT
// CODE from the URL (`?error=rate_limited`), look it up in a fixed table (`lookupCode` below, or a feature's own
// table) and hand the looked-up sentence to <ShowToast>. If the code is unknown, nothing is shown. So a crafted link
// like `/login?error=Your account is locked, call 555-...` cannot put words on our page.

/** A notice reports something that went well; an error reports something that did not. */
export type ToastKind = "notice" | "error";

/** One toast on screen. `id` is only for React keys and for dismissing the right one. */
export type Toast = { id: number; kind: ToastKind; text: string };

/** How long a notice stays before it closes by itself (the owner chose 8 seconds, Dec 23 2026). */
export const NOTICE_AUTO_DISMISS_MS = 8000;

/** At most this many toasts are shown at once; older ones make room for newer ones (see `addToast`). */
export const MAX_TOASTS = 3;

/** Gap in pixels between the bottom of the navigation (or the fixed menu button) and the first toast. */
export const TOAST_GAP_PX = 8;

/**
 * The ARIA role for a toast.
 * - "status" is a POLITE live region: a screen reader finishes what it is saying, then reads the notice.
 * - "alert" is an ASSERTIVE live region: it interrupts, which is right for a failure the person must know about.
 * Neither role moves keyboard focus, so a toast never pulls someone out of the field they are typing in.
 */
export function toastRole(kind: ToastKind): "status" | "alert" {
  return kind === "error" ? "alert" : "status";
}

/**
 * How many milliseconds before a toast closes by itself, or null for "never".
 * Errors NEVER close on their own: WCAG 2.2.1 (Timing Adjustable) says people must get enough time to read, and an
 * error usually needs action, so it stays until dismissed. Notices close after NOTICE_AUTO_DISMISS_MS; the Toaster
 * pauses that timer while the pointer is over the toast or keyboard focus is inside it.
 */
export function autoDismissMs(kind: ToastKind): number | null {
  return kind === "error" ? null : NOTICE_AUTO_DISMISS_MS;
}

/** The short visible word in front of the text, so the kind is never told by colour alone (WCAG 1.4.1). */
export function toastLabel(kind: ToastKind): string {
  return kind === "error" ? "Problem" : "Done";
}

/**
 * Looks a short URL code up in a fixed table of sentences. Returns null for anything that is not one of the table's
 * OWN keys: unknown words, whole sentences, "constructor" or "__proto__" (which `code in table` would accept through
 * the prototype; `Object.hasOwn` does not), arrays (Next.js gives `string[]` for a repeated parameter) and undefined.
 */
export function lookupCode<T extends string>(table: Readonly<Record<T, string>>, code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(table, code) ? table[code as T] : null;
}

/** True when the query string (`?a=1&b=2`, with or without the `?`) contains any of `keys`. */
export function hasAnyParam(search: string, keys: readonly string[]): boolean {
  const params = new URLSearchParams(search);
  return keys.some((key) => params.has(key));
}

/**
 * The query string with `keys` removed, ready to put after the path: "" when nothing is left, otherwise "?a=1".
 * Used after a toast has been shown, so a refresh (or sharing the link) doesn't show the same message again.
 * Every other parameter (a search term, a month, a page number) is kept, in its original order.
 */
export function withoutParams(search: string, keys: readonly string[]): string {
  const params = new URLSearchParams(search);
  for (const key of keys) params.delete(key);
  const rest = params.toString();
  return rest ? `?${rest}` : "";
}

/**
 * Adds a toast to the stack and returns the NEW stack (the old array is never changed, as React state requires).
 * - The same kind and text already showing: nothing is added (a double render, or a second identical failure, must
 *   not stack two copies of one message).
 * - More than MAX_TOASTS: the oldest NOTICE is dropped first, because errors are the ones that must be read; only if
 *   every toast is an error is the oldest error dropped.
 */
export function addToast(stack: readonly Toast[], toast: Toast, max: number = MAX_TOASTS): Toast[] {
  if (stack.some((t) => t.kind === toast.kind && t.text === toast.text)) return [...stack];
  const next = [...stack, toast];
  while (next.length > max) {
    const oldestNotice = next.findIndex((t) => t.kind === "notice");
    next.splice(oldestNotice === -1 ? 0 : oldestNotice, 1);
  }
  return next;
}

/** The stack without the toast whose id is `id` (unchanged if there is none). */
export function removeToast(stack: readonly Toast[], id: number): Toast[] {
  return stack.filter((t) => t.id !== id);
}

/**
 * Where the top of the toast stack goes, in pixels from the top of the window.
 * The stack sits just BELOW whichever is lower on screen: the bottom of the site header (it scrolls away with the
 * page, so its bottom can be negative) or the bottom of the fixed menu button (phones and tablets; null when the
 * button is hidden). It never goes above the window's top edge. This is how toasts avoid covering the navigation
 * and the menu button while still sitting "just under the nav" (owner's placement, Dec 23 2026).
 */
export function toastTop(headerBottom: number | null, menuButtonBottom: number | null, gap: number = TOAST_GAP_PX): number {
  return Math.max(headerBottom ?? 0, menuButtonBottom ?? 0, 0) + gap;
}
