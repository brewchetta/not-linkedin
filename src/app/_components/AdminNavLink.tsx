"use client";
// One link in the admin panel's menu (see src/app/admin/layout.tsx), marking the page you are on.
//
// WHY a Client Component: the admin layout is a Server Component and does not know which admin page is open.
// `usePathname()` does (browser only), so the "current page" mark lives in this small piece. The mark is
// `aria-current="page"` (screen readers announce "current page") AND bold text, so sighted people get a cue that is
// not colour alone (WCAG 1.4.1, 4.1.2). Like every link, this only decides what to SHOW: each admin page and
// Server Action re-checks that the visitor is staff.
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

export default function AdminNavLink({ href, exact = false, children }: { href: string; exact?: boolean; children: ReactNode }) {
  const pathname = usePathname() ?? "";
  // `exact`: the Overview link is "/admin" itself, which is the START of every admin address, so it only counts
  // when it is the whole path. The others also count for the pages inside them (/admin/users/123 for Find an account).
  const current = exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
  return (
    <Link href={href} aria-current={current ? "page" : undefined} className={`inline-flex min-h-11 items-center ${current ? "font-bold" : ""}`}>
      {children}
    </Link>
  );
}
