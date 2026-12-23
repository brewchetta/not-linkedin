// The list of toasts currently on screen, shared by the whole page.
//
// WHY A TINY MODULE-LEVEL STORE (and not React context)? Toasts are started from many unrelated places: a
// <ShowToast> that a Server Component page rendered, or a client component after a successful action ("Copied",
// "Reported"). With a store in a plain module, any client code can call `showToast(...)` without being wrapped in a
// provider, and the one <Toaster> in the root layout re-renders when the list changes, through React's
// `useSyncExternalStore` (the hook React provides for exactly this: reading a value that lives outside React).
//
// The rules (no duplicates, at most three, oldest notice dropped first) are pure functions in src/lib/toast.ts,
// unit-tested there; this file only holds the current list and tells subscribers when it changes.
//
// SECURITY: callers pass text from a FIXED table or a fixed sentence in code, never text read from the URL or typed
// by another member. React escapes the text when drawing it, so it can never become HTML either.
import { addToast, removeToast, type Toast, type ToastKind } from "@/lib/toast";

let stack: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

// The server never has toasts: this constant is what the server render (and the first browser render) sees.
const EMPTY: Toast[] = [];

function emit() {
  for (const listener of listeners) listener();
}

/** Puts a toast on screen. Safe to call from any client code (an effect or an event handler, not during render). */
export function showToast(kind: ToastKind, text: string): void {
  stack = addToast(stack, { id: nextId++, kind, text });
  emit();
}

/** Removes one toast (the Dismiss button, a click on the toast, Escape, or a notice's timer). */
export function dismissToast(id: number): void {
  stack = removeToast(stack, id);
  emit();
}

// The three functions useSyncExternalStore needs. `getSnapshot` must return the SAME array until something
// changes (React compares with Object.is); addToast/removeToast always build a new array, so that holds.
export function subscribeToasts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function getToasts(): Toast[] {
  return stack;
}
export function getServerToasts(): Toast[] {
  return EMPTY;
}
