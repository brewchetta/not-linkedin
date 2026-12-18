// A slim footer under every page, for signed-in visitors: the way to report a bug and to see how
// your earlier reports are doing. (There was no footer before this.)
//
// Same markup in both looks: only semantic tokens (`border-line`, `text-fg-soft`), so the worker
// paper and the corporate glass each draw it in their own colours. A Server Component; the report
// link is the small client piece `ReportBugLink`, which adds the page you are on.
import Link from "next/link";
import { bugsHref } from "@/lib/bug-report";
import ReportBugLink from "./ReportBugLink";

export default function SiteFooter() {
  return (
    <footer className="border-t-2 border-line px-4 py-6 text-sm text-fg-soft sm:px-12">
      {/* Centred on phones (owner, Dec 18 2026): `justify-center` centres the links in the row, and each wraps
          to its own centred line if the screen is ever too narrow for both. From `sm` up they sit at the left. */}
      <nav aria-label="Site help" className="flex flex-wrap justify-center gap-x-6 gap-y-2 sm:justify-start">
        <ReportBugLink>Report a bug</ReportBugLink>
        <Link href={bugsHref()}>My bug reports</Link>
      </nav>
    </footer>
  );
}
