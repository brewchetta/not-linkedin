"use client";
// A link to the "Report a bug" form that remembers which page you were on.
//
// Why a Client Component? Only the browser knows the current page while you navigate (`usePathname`),
// and the footer lives in the root layout, which doesn't re-render per page. The link adds
// `?from=<path>`: the path only, never the query string (which can hold search words). The form page
// and the Server Action normalise it again (ids become `:id`), so what is stored is harmless context.
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { bugsNewHref } from "@/lib/bug-report";

export default function ReportBugLink({ className, children }: { className?: string; children: ReactNode }) {
  const pathname = usePathname() ?? "";
  // Reporting from the report pages themselves would only point the report at the form.
  const from = pathname.startsWith("/bugs") ? null : pathname;
  return (
    <Link href={bugsNewHref({ from })} className={className}>
      {children}
    </Link>
  );
}
