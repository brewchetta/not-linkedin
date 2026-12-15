/*
  Which "side" of the site someone sees.

  NotLinkedIn has two looks (the dual redesign, Dec 2026):
    - "worker": the punk, photocopied-zine look for PERSON accounts (and for signed-out visitors,
      because the front page speaks to workers first);
    - "corporate": the sleek glass-and-wide-capitals look for COMPANY accounts.

  The root layout (src/app/layout.tsx) asks this file which side to use and writes the answer on
  the <html> element as `data-side="worker"` or `data-side="corporate"`. Every colour, font and
  shared class in globals.css reads that attribute, so the whole page switches at once.

  This file is pure (no `server-only`, no `@/` imports) so Node's test runner can import it
  (see side.test.ts).
*/

/** The two looks. The strings are exactly what goes in the `data-side` attribute. */
export const SIDES = ["worker", "corporate"] as const;
export type Side = (typeof SIDES)[number];

/** The look for visitors who are not signed in (the login page is the front page). */
export const SIGNED_OUT_SIDE: Side = "worker";

/**
  Picks the side from `accounts.account_type`.

  Only a value that is positively "company" gives the corporate look. Anything else (a person,
  a missing row, a value we don't recognise) gets the worker look. Why default to worker? The look
  is only about presentation, never about permission: the pages and the database check who may do
  what on their own. So a wrong guess can only show the wrong colours, and the worker look is the
  one most visitors (people) expect.

  @param accountType the `account_type` column of the signed-in account, or null/undefined when
    nobody is signed in or the row could not be read.
*/
export function sideFor(accountType: string | null | undefined): Side {
  if (accountType === "company") return "corporate";
  return SIGNED_OUT_SIDE;
}
