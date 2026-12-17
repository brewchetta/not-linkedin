/*
  The top navigation bar, drawn in the look of the visitor's side.

  It is a Server Component: the root layout already knows who is signed in, so it passes that in and
  nothing here runs in the browser except the small <NavLink> pieces (they highlight the current page).

  Same links, two looks:
    - worker:    a masthead strip ("printed by the people who do the work" + a barcode), then the
                 Rubik Dirt logo and Courier Prime capitals; the current page gets a hand-drawn red
                 underline.
    - corporate: one floating glass pill with the wide logo; the current page sits in a white pill.
  The styles are the `.site-*` classes in globals.css.

  Which links show is ONLY about what to show: every page and Server Action checks the signed-in
  account itself, so hiding a link is never the protection.
*/
import Link from "next/link";
import { signOut } from "../actions";
import type { Side } from "@/lib/side";
import Avatar from "./Avatar";
import NavLink from "./NavLink";

type Props = {
  side: Side;
  /** null when nobody is signed in. */
  user: {
    handle: string | null;
    displayName: string;
    avatarUrl: string | null;
    isCompany: boolean;
    isAdmin: boolean;
  } | null;
  /** The masthead's issue line, e.g. "Dec 2026" (worked out by the layout so it is the same on every page). */
  issueMonth: string;
};

/** The main links, in order. Employers also get "Shortlist"; staff get "Admin". */
function mainLinks(user: NonNullable<Props["user"]>) {
  return [
    { href: "/search", label: "Search" },
    // Match program: jobs ranked by how many of your skills they mention.
    { href: "/matches", label: "Job matches" },
    // Companies you watch, ranked by their most recent job posting, with a private note on each.
    { href: "/watchlist", label: "Watchlist" },
    // Happy Hour: the community board.
    { href: "/happy-hour", label: "Happy Hour" },
    // Employers only: candidates the screening assistant has flagged.
    ...(user.isCompany ? [{ href: "/shortlist", label: "Shortlist" }] : []),
    // Resources: tools and guides (the cost estimator, the brand kit).
    { href: "/resources", label: "Resources" },
    ...(user.isAdmin ? [{ href: "/admin", label: "Admin" }] : []),
    // "Edit profile" used to be here. It now lives on your own profile page, under your name
    // (see EditProfileButton in p/[handle]/page.tsx), so it is next to the thing it changes.
  ];
}

export default function SiteNav({ side, user, issueMonth }: Props) {
  return (
    <header className="site-header">
      {/* The worker masthead strip. Pure decoration plus a tagline, so the barcode is hidden from
          screen readers. The corporate side doesn't have one. */}
      {side === "worker" && (
        <div className="site-masthead">
          <span>Vol. 3 / {issueMonth}</span>
          <span className="hidden sm:inline">Printed by the people who do the work</span>
          <Barcode />
        </div>
      )}
      <nav aria-label="Main" className="site-nav">
        {/* aria-label gives screen readers one clean name for the logo link. */}
        <Link href="/" aria-label="NotLinkedIn home" className="site-logo">
          NotLinkedIn
        </Link>
        {user ? (
          <>
            <div className="site-nav-links">
              {mainLinks(user).map((link) => (
                <NavLink key={link.href} href={link.href} className="site-nav-link">
                  {link.label}
                </NavLink>
              ))}
            </div>
            <div className="site-nav-end">
              {user.handle && (
                // The avatar sits inside the link, so clicking the picture also opens your profile.
                <NavLink href={`/p/${user.handle}`} className="site-nav-user">
                  <Avatar url={user.avatarUrl} name={user.displayName} size="sm" />
                  My profile
                </NavLink>
              )}
              {/* Log out is a <form> (not a link) so it can call the signOut Server Action. */}
              <form action={signOut}>
                <button type="submit" className="btn-secondary site-nav-button">
                  Log out
                </button>
              </form>
            </div>
          </>
        ) : (
          <div className="site-nav-end">
            <NavLink href="/login" className="site-nav-link">
              Log in
            </NavLink>
            {/* The main call to action for visitors. */}
            <Link href="/signup" className="btn site-nav-button">
              Join the crew
            </Link>
          </div>
        )}
      </nav>
    </header>
  );
}

/** A small decorative barcode for the masthead (bars of different widths, like a zine's cover). */
function Barcode() {
  // [x, width] of each bar inside a 120 x 22 box.
  const bars: [number, number][] = [
    [0, 3], [5, 1], [8, 2], [12, 4], [18, 1], [21, 3], [26, 1], [29, 2], [33, 5], [40, 1], [43, 2],
    [47, 3], [52, 1], [55, 4], [61, 2], [65, 1], [68, 3], [73, 2], [77, 1], [80, 4], [86, 1], [89, 3],
    [94, 2], [98, 1], [101, 4], [107, 2], [111, 1], [114, 3], [119, 1],
  ];
  return (
    <svg aria-hidden="true" width="120" height="22" viewBox="0 0 120 22" className="site-barcode">
      {bars.map(([x, w]) => (
        <rect key={x} x={x} width={w} height={22} />
      ))}
    </svg>
  );
}
