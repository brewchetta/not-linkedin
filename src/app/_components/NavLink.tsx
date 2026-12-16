"use client";
/*
  One link in the top navigation bar.

  Why a Client Component? It needs to know which page is open, so it can mark its own link as the
  current page (`aria-current="page"`, which screen readers announce and the CSS draws as the red
  hand-drawn underline on the worker side or the white pill on the corporate side). `usePathname()`
  only works in the browser bundle, so this small piece is client-side while the rest of the nav
  stays a Server Component.
*/
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

/**
  True when `pathname` is the link's page or a page inside it ("/happy-hour/calendar" counts for
  "/happy-hour"). The home link "/" only matches the home page itself, otherwise it would match
  every page.
*/
function isCurrent(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export default function NavLink({
  href,
  className,
  children,
}: {
  href: string;
  className: string;
  children: ReactNode;
}) {
  const pathname = usePathname() ?? "";
  const current = isCurrent(pathname, href);
  return (
    <Link href={href} className={className} aria-current={current ? "page" : undefined}>
      {children}
      {/* The worker side's hand-drawn underline under the current page. Decoration only, so it is
          hidden from screen readers (they hear aria-current instead). The corporate CSS draws it as a straight line.
          It is only in the page while this link is the current one, so each time a link becomes current the
          underline appears and the CSS animation (see `.nav-underline` in globals.css) draws it in from the
          left. `pathLength={1}` makes the path "1 unit long", which is what the dash animation counts in. */}
      {current && (
        <svg className="nav-underline" aria-hidden="true" viewBox="0 0 120 10" preserveAspectRatio="none">
          <path d="M2 6 C 30 2, 60 9, 118 3" pathLength={1} strokeWidth="3.5" fill="none" strokeLinecap="round" />
        </svg>
      )}
    </Link>
  );
}
