"use client";
// Moves keyboard and screen-reader focus to an error message that arrived WITH the page (invisible, renders nothing).
//
// THE PROBLEM: most forms on this site are plain forms bound to Server Actions. When one is rejected, the action
// redirects back with a short code in the address (`?error=...`) and the page is drawn again with a message in a
// `role="alert"` paragraph. But a live region that is already there when a page loads is usually NOT announced: browsers
// and screen readers only announce a change to a region that existed before. So a screen-reader user pressed "Save",
// the page reloaded, and nothing said it had failed (WCAG 3.3.1 Error Identification, 4.1.3 Status Messages).
//
// THE FIX: after each page (or address) change, focus the first `role="alert"` inside <main>. Focusing makes a screen
// reader read it, and a sighted keyboard user is taken to it too. Three safety rules keep it from being annoying:
//   - it only acts when nothing has focus (<body>): it never pulls the cursor out of a field somebody is typing in;
//   - it skips alerts inside a live-results area (`aria-busy`, see LiveSearch.tsx): those change while you type in the
//     search box, and stealing focus there would break typing;
//   - alerts that appear later from client code are announced by the browser already, so they are left alone.
// Nothing here changes what the page shows or what the server does.
import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";

export default function AlertFocus() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  useEffect(() => {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const alert = Array.from(document.querySelectorAll<HTMLElement>('main [role="alert"]')).find((el) => !el.closest("[aria-busy]"));
    if (!alert) return;
    // A paragraph is not focusable by default; -1 allows focus by script but keeps it out of the Tab order.
    alert.setAttribute("tabindex", "-1");
    alert.focus();
  }, [pathname, search]);
  return null;
}
