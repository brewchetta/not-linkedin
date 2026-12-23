"use client";
/*
  The bridge from a server-rendered page to the toast stack. Renders nothing itself.

  HOW A PAGE USES IT: a Server Action redirects back with a short code (`?error=rate_limited`). The page, still a
  Server Component, looks the code up in its FIXED table and renders, for example:

      <ShowToast kind="error" text={lookupCode(MY_ERRORS, query.error)} clear={["error"]} />

  Only the looked-up sentence crosses to the browser. This component never reads text from the URL, so a crafted
  link cannot make the site say something it doesn't (CLAUDE.md: "never show free text from a URL").

  What happens in the browser (an effect, after the page has appeared):
  1. If the address still holds one of the `clear` parameters, the toast is shown (when `text` is not null).
  2. Those parameters are removed from the address with `history.replaceState`, so refreshing, going back, or
     sharing the link doesn't show the same message again. Other parameters and the #section are kept. Next.js 16
     folds native replaceState calls into its router, so useSearchParams elsewhere stays correct.
  An unknown code (text === null) is removed from the address too, silently.

  WITHOUT JAVASCRIPT the forms on this site still work (they post straight to Server Actions), but no effect runs, so
  no toast could appear. For those visitors the same sentence is rendered inside <noscript>, as the side's ordinary
  alert box, right where the page put <ShowToast>. Browsers with JavaScript ignore <noscript> content entirely.

  WHY CHECK THE ADDRESS FIRST, and run on every render rather than "when the props change"? The same failure twice
  in a row (the same code, so the same props) must show the toast again. The second redirect puts the code back into
  the address, the page renders again, and the check sees it. Once removed, later renders find nothing to do. That
  also makes React's development double-run of effects harmless.
*/
import { useEffect } from "react";
import { hasAnyParam, withoutParams, type ToastKind } from "@/lib/toast";
import { showToast } from "./toast-store";

type Props = {
  kind: ToastKind;
  /** A sentence from a fixed table, or null/undefined for an unknown or missing code (nothing is shown). Some of the
      older lookup helpers return undefined rather than null, so both are accepted. */
  text: string | null | undefined;
  /** The query parameters this message came from; removed from the address once handled. */
  clear: readonly string[];
};

export default function ShowToast({ kind, text, clear }: Props) {
  useEffect(() => {
    const { pathname, search, hash } = window.location;
    if (!hasAnyParam(search, clear)) return;
    if (text) showToast(kind, text);
    // `null` state, as the Next.js docs show: Next keeps its own router state for native history calls.
    window.history.replaceState(null, "", `${pathname}${withoutParams(search, clear)}${hash}`);
  });
  if (!text) return null;
  return (
    <noscript>
      <p className={kind === "error" ? "alert" : "alert-notice"}>{text}</p>
    </noscript>
  );
}
