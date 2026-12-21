"use client";

// Live search: a search form that fetches and shows new results WITHOUT reloading the page.
//
// How it works (and why it is built this way):
//  - The pages stay Server Components that read `?q=...` from the address and query the database as the
//    signed-in user (RLS, budgets and the language screen are all unchanged). This component only changes
//    HOW the address is reached: instead of the browser doing a full page load on submit, we call the Next.js
//    client router, which asks the server for the page's rendered result in the background and swaps it in.
//    So no rule moves into the browser, and nothing here can see more data than the page already shows.
//  - It is progressive enhancement: the <form> is still a real GET form with a real `action`, so with
//    JavaScript off (or before it has loaded) pressing Search works exactly as before.
//  - The text boxes are uncontrolled (`defaultValue` from the server) so the cursor and focus are never
//    disturbed when the new results arrive.
//  - `LiveSearch` wraps the form AND the results so both can share one "a search is running" flag
//    (React context); `LiveResults` uses it to dim the old results and tell screen readers they are busy.
//
// Two modes, chosen with the `typing` prop:
//  - typing: results update as you type (debounced) and when a select / checkbox changes. Only for searches
//    that are cheap and un-budgeted, and whose box stays on the same page while you type.
//  - submit only: results update when you press Enter / Search. Used where every search costs a budgeted
//    call (job search) or where the box lives on a different page than the results (the Happy Hour boards).
import { createContext, useContext, useEffect, useRef, useTransition, type FormEvent, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { LIVE_SEARCH_DEBOUNCE_MS, searchUrl } from "@/lib/live-search";

// One context carries both the "a search is running" flag and the function that starts a transition.
type Ctx = { pending: boolean; start: (callback: () => void) => void };
const LiveContext = createContext<Ctx | null>(null);

// Wraps the form AND the results. The transition lives here, in the common parent: the form starts it, and
// both children can see `pending` (a transition kept inside the form would hide `pending` from the results).
export function LiveSearch({ children }: { children: ReactNode }) {
  const [pending, start] = useTransition();
  return <LiveContext.Provider value={{ pending, start }}>{children}</LiveContext.Provider>;
}

/**
 * Wrap the results part of the page: dimmed (and `aria-busy`) while a search is running.
 *
 * `summary` is a short sentence about the new results, e.g. "12 results" or "No postings found". Results are
 * swapped in place without a page load, so for someone who cannot see the screen NOTHING would say that the
 * search finished or what it found (WCAG 4.1.3 Status Messages). The sentence goes in a visually hidden
 * `role="status"` region, which screen readers read out politely whenever its text changes. The region must already
 * be on the page when the text changes (a region added together with its text is often not announced), which
 * is why it lives here, in a component that stays mounted while the results inside it are replaced.
 */
export function LiveResults({ children, summary }: { children: ReactNode; summary?: string }) {
  const ctx = useContext(LiveContext);
  const pending = ctx?.pending ?? false;
  return (
    <>
      <p role="status" className="sr-only">
        {pending ? "Searching…" : summary}
      </p>
      <div aria-busy={pending} className={pending ? "opacity-60 transition-opacity" : "transition-opacity"}>
        {children}
      </div>
    </>
  );
}

/**
 * The form. `action` is the results page's path (what a plain GET form would load).
 * Everything else a normal <form> takes (className, aria-label, role, children) is passed through.
 */
export function LiveSearchForm({
  action,
  typing = false,
  className,
  role,
  "aria-label": ariaLabel,
  children,
}: {
  action: string;
  typing?: boolean;
  className?: string;
  role?: string;
  "aria-label"?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const start = useContext(LiveContext)?.start;
  const formRef = useRef<HTMLFormElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The address we last asked for, so an unchanged form (arrow keys in a box, say) sends nothing.
  const lastUrl = useRef<string | null>(null);

  // Typing as you go is only safe when you are ALREADY on the results page: from another page (the board's
  // front page) the first keystroke would navigate away and unmount the box you are typing in.
  const live = typing && pathname === action;

  useEffect(() => () => clearTimeout(timer.current), []);

  // The address changed from OUTSIDE the form (a "Clear" link, the Back button, a pager link). The boxes are
  // uncontrolled, so they would keep the old text; copy the address back into them. Skipped while the person is
  // typing in this form (a slow answer to an earlier keystroke must never overwrite newer text), and for hidden
  // fields (they are fixed by the page, e.g. the board category).
  const addressNow = `${pathname}${searchParams.size ? `?${searchParams.toString()}` : ""}`;
  useEffect(() => {
    const form = formRef.current;
    if (!form || addressNow === lastUrl.current) return;
    if (form.contains(document.activeElement)) return;
    for (const el of Array.from(form.elements)) {
      if (el instanceof HTMLInputElement && el.name) {
        if (el.type === "hidden") continue;
        if (el.type === "checkbox") el.checked = searchParams.getAll(el.name).includes(el.value);
        else el.value = searchParams.get(el.name) ?? "";
      } else if (el instanceof HTMLSelectElement && el.name) {
        el.value = searchParams.get(el.name) ?? "";
      }
    }
    lastUrl.current = addressNow;
  }, [addressNow, searchParams]);

  // Reads the form's fields into an address and navigates there in place.
  const go = () => {
    const form = formRef.current;
    if (!form) return;
    const url = searchUrl(action, new FormData(form).entries());
    if (url === lastUrl.current) return;
    lastUrl.current = url;
    const navigate = () => router.replace(url, { scroll: false });
    // Same page: replace, so the Back button is not filled with one entry per keystroke.
    // A different page (board front page -> results): push, so Back returns to where you were.
    const run = pathname === action ? navigate : () => router.push(url, { scroll: false });
    if (start) start(run);
    else run();
  };

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); // no full page load
    clearTimeout(timer.current);
    lastUrl.current = null; // an explicit Search press always asks again
    go();
  };

  // React's `onChange` on a <form> hears every keystroke in a text box and every select / checkbox change.
  const onChange = (e: FormEvent<HTMLFormElement>) => {
    if (!live) return;
    // Don't search half-composed text (Japanese / Chinese input methods).
    if ((e.nativeEvent as InputEvent).isComposing) return;
    clearTimeout(timer.current);
    const target = e.target as HTMLElement;
    const instant = target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && target.type === "checkbox");
    timer.current = setTimeout(go, instant ? 0 : LIVE_SEARCH_DEBOUNCE_MS);
  };

  return (
    <form
      ref={formRef}
      action={action}
      method="get"
      role={role}
      aria-label={ariaLabel}
      className={className}
      onSubmit={onSubmit}
      onChange={onChange}
    >
      {children}
    </form>
  );
}
