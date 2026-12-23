/*
  The top navigation bar, drawn in the look of the visitor's side.

  It is a Server Component: the root layout already knows who is signed in, so it passes that in and
  nothing here runs in the browser except the small <NavLink> pieces (they highlight the current page).

  Same links, two looks:
    - worker:    a masthead strip ("printed by the people who do the work"; when signed in, also "My
                 profile" and the CLOCK OUT barcode: a real Code 39 barcode that reads CHECK OUT, with the
                 words "Clock out" under it), then the Rubik Dirt logo and Courier Prime capitals; the
                 current page gets a hand-drawn red underline.
    - corporate: one floating glass pill with the wide logo; the current page sits in a white pill.
  The styles are the `.site-*` classes in globals.css.

  Small screens (under 1024px): the link row, "My profile" and Clock out are hidden (class
`.site-wide-only`) and a fixed hamburger button (<NavMenu>) in the top right opens a full-screen colour
  panel with the same things, centred and stacked.
  The panel's content is built here on the server, so the signOut Server Action and the avatar stay
  server-side; NavMenu only adds the open/close behaviour. Signed-out visitors keep their two buttons
  in the bar: there is nothing worth hiding.

  Which links show is ONLY about what to show: every page and Server Action checks the signed-in
  account itself, so hiding a link is never the protection.
*/
import Link from "next/link";
import { signOut } from "../actions";
import type { Side } from "@/lib/side";
import { code39 } from "@/lib/code39";
import Avatar from "./Avatar";
import NavLink from "./NavLink";
import NavMenu from "./NavMenu";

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

/** The main links, in order. Employers also get "Shortlist" and "Resources", everyone else "Pitch deck"; staff get "Admin". */
function mainLinks(user: NonNullable<Props["user"]>) {
  return [
    { href: "/search", label: "Search" },
    // Match program: jobs ranked by how many of your skills they mention.
    { href: "/matches", label: "Job matches" },
    // Same-day jobs (migration 0058): companies post and bid, people set their availability and
    // answer bids. One link for both; the page shows each side its own view.
    { href: "/same-day", label: "Same-day" },
    // Companies you watch, ranked by their most recent job posting, with a private note on each.
    { href: "/watchlist", label: "Watchlist" },
    // Happy Hour: the community board.
    { href: "/happy-hour", label: "Happy Hour" },
    // Employers only: candidates the screening assistant has flagged.
    ...(user.isCompany ? [{ href: "/shortlist", label: "Shortlist" }] : []),
    // Resources: tools and guides (the cost estimator, the brand kit...). COMPANIES ONLY (the owner's rule, Dec 23 2026).
    // Hiding the link is only a courtesy: every Resources page and Server Action checks the account type itself
    // (`canUseResources` in src/lib/resources.ts), because anyone can type the address or call an action directly.
    ...(user.isCompany ? [{ href: "/resources", label: "Resources" }] : []),
    // Pitch deck designer: PEOPLE ONLY (the owner's rule, Dec 21 2026), so it left Resources when Resources became
    // company-only. Shown to every account that isn't a company; the page and its Server Action accept only an exact
    // "person" (an account with no row yet would see the link but get the "for people" note), so this is a courtesy too.
    ...(user.isCompany ? [] : [{ href: "/pitch-deck", label: "Pitch deck" }]),
    ...(user.isAdmin ? [{ href: "/admin", label: "Admin" }] : []),
    // "Edit profile" used to be here. It now lives on your own profile page, under your name
    // (see EditProfileButton in p/[handle]/page.tsx), so it is next to the thing it changes.
  ];
}

export default function SiteNav({ side, user, issueMonth }: Props) {
  return (
    <header className="site-header">
      {/* The worker masthead strip. The tagline is decoration. When someone is signed in the right end holds
          "My profile" and the clock out barcode button (the corporate side has no masthead: its bar keeps
          "My profile" and a "Clock out" button, see below). */}
      {side === "worker" && (
        <div className="site-masthead">
          <span>Vol. 3 / {issueMonth}</span>
          {/* When signed in the right end needs the room, so the tagline waits for a wide screen (xl). */}
          <span className={user ? "hidden xl:inline" : "hidden sm:inline"}>Printed by the people who do the work</span>
          {user && (
            <div className="site-masthead-end site-wide-only">
              {user.handle && <ProfileLink handle={user.handle} user={user} className="site-nav-user site-masthead-profile" />}
              {/* Clock out (the old "Log out") is a <form> (not a link) so it can call the signOut Server Action. The whole barcode
                  is the button: the picture is hidden from screen readers and the visible words
                  "Clock out" are its name. */}
              <form action={signOut}>
                <button type="submit" className="site-checkout">
                  <CheckoutBarcode />
                  <span>Clock out</span>
                </button>
              </form>
            </div>
          )}
        </div>
      )}
      <nav aria-label="Main" className="site-nav">
        {/* aria-label gives screen readers one clean name for the logo link. */}
        <Link href="/" aria-label="NotLinkedIn home" className="site-logo">
          NotLinkedIn
        </Link>
        {user ? (
          <>
            <div className="site-nav-links site-wide-only">
              {mainLinks(user).map((link) => (
                <NavLink key={link.href} href={link.href} className="site-nav-link">
                  {link.label}
                </NavLink>
              ))}
            </div>
            {/* On the worker side "My profile" and Clock out live in the masthead strip above. */}
            {side === "corporate" && (
              <div className="site-nav-end site-wide-only">
                {user.handle && <ProfileLink handle={user.handle} user={user} className="site-nav-user" />}
                <form action={signOut}>
                  <button type="submit" className="btn-secondary site-nav-button">
                    Clock out
                  </button>
                </form>
              </div>
            )}
          </>
        ) : (
          <div className="site-nav-end">
            {/* Help links for visitors (owner, Dec 18 2026): the FAQ and the contact form sit at the very bottom of
                the login page, where nobody would think to look. These plain links jump straight there
                (`#faq` and `#contact` are ids in LoginHelp.tsx; the login page scrolls smoothly). They use
                `/login#...` rather than just `#...` so they also work from the sign-up and code pages.
                They are ordinary <Link>s, not <NavLink>s: a link to part of a page is never "the current page". */}
            <Link href="/login#faq" className="site-nav-link">
              FAQ
            </Link>
            <Link href="/login#contact" className="site-nav-link">
              Contact us
            </Link>
            <NavLink href="/login" className="site-nav-link">
              Clock in
            </NavLink>
            {/* The main call to action for visitors. */}
            <Link href="/signup" className="btn site-nav-button">
              Join the crew
            </Link>
          </div>
        )}
      </nav>
      {/* The hamburger and its full-screen menu: shown only below 1024px. It sits OUTSIDE the <nav> bar on
          purpose: the corporate bar uses `backdrop-filter`, and a filtered element becomes the containing
          block for `position: fixed` children, which would trap the fixed button and full-screen panel
          inside the pill. Same links as the bar, stacked and centred, then "My profile" and Clock out
          (the barcode on the worker side, a button on the corporate side). */}
      {user && (
        <NavMenu>
          <nav aria-label="Menu" className="site-menu-nav">
            <div className="site-menu-links">
              {mainLinks(user).map((link) => (
                <NavLink key={link.href} href={link.href} className="site-nav-link">
                  {link.label}
                </NavLink>
              ))}
            </div>
            <div className="site-menu-account">
              {user.handle && <ProfileLink handle={user.handle} user={user} className="site-nav-user" />}
              <form action={signOut}>
                {side === "worker" ? (
                  <button type="submit" className="site-checkout">
                    <CheckoutBarcode />
                    <span>Clock out</span>
                  </button>
                ) : (
                  <button type="submit" className="btn-secondary site-nav-button">
                    Clock out
                  </button>
                )}
              </form>
            </div>
          </nav>
        </NavMenu>
      )}
    </header>
  );
}

/** "My profile": the avatar sits inside the link, so clicking the picture also opens your profile. */
function ProfileLink({
  handle,
  user,
  className,
}: {
  handle: string;
  user: NonNullable<Props["user"]>;
  className: string;
}) {
  return (
    <NavLink href={`/p/${handle}`} className={className}>
      <Avatar url={user.avatarUrl} name={user.displayName} size="sm" />
      My profile
    </NavLink>
  );
}

/** The words the barcode reads when scanned. */
const CHECKOUT_TEXT = "CHECK OUT";
/** Drawn height in px (the width follows from the bars, at 1.1px per unit so it is about 190px wide). */
const BARCODE_HEIGHT = 26;
const PX_PER_UNIT = 1.1;

/**
 * The clock out barcode: a real Code 39 barcode (see src/lib/code39.ts) that a scanner reads as
 * CHECK OUT. Drawn as SVG rectangles; hidden from screen readers because the button's visible
 * "Clock out" label is its name.
 */
function CheckoutBarcode() {
  // code39() only returns null for text it can't draw; CHECKOUT_TEXT is a constant that can be.
  const code = code39(CHECKOUT_TEXT);
  if (!code) return null;
  return (
    <svg
      aria-hidden="true"
      width={Math.round(code.width * PX_PER_UNIT)}
      height={BARCODE_HEIGHT}
      viewBox={`0 0 ${code.width} ${BARCODE_HEIGHT}`}
      preserveAspectRatio="none"
      className="site-barcode"
    >
      {code.bars.map(([x, w]) => (
        <rect key={x} x={x} width={w} height={BARCODE_HEIGHT} />
      ))}
    </svg>
  );
}
