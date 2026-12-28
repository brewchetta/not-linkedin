import type { Metadata } from "next";
// The fonts of BOTH looks (see globals.css). `next/font` downloads them at build time and serves
// them from our own domain, so there's no flash of unstyled text and no request to Google when a
// visitor loads the page. Each one is exposed as a CSS variable (`variable: "--font-..."`), and the
// font tokens in globals.css pick the right ones for the visitor's side.
//
// `preload: false` on the faces only one side uses: a preload would make EVERY visitor download them.
// Without it the browser fetches a font file only when some text on the page actually uses it.
import { Archivo, Archivo_Black, Courier_Prime, Permanent_Marker, Rubik_Dirt } from "next/font/google";
import { createClient } from "@/lib/supabase/server";
import { sideFor, SIGNED_OUT_SIDE } from "@/lib/side";
import { Suspense } from "react";
import AlertFocus from "./_components/AlertFocus";
import ChatWidget from "./_components/ChatWidget";
import SiteFooter from "./_components/SiteFooter";
import SiteNav from "./_components/SiteNav";
import Toaster from "./_components/Toaster";
// Importing the global stylesheet here (in the root layout) applies it to every
// page. It contains the Tailwind import, both looks' tokens and the shared classes.
import "./globals.css";

// Worker side: Rubik Dirt (photocopied headlines), Archivo Black (section titles),
// Courier Prime (reading text and labels; the owner chose a monospace body) and Permanent Marker
// (hand-written scribbles, at most two per screen).
const rubikDirt = Rubik_Dirt({ subsets: ["latin"], variable: "--font-rubik-dirt", weight: "400", preload: false });
const archivoBlack = Archivo_Black({ subsets: ["latin"], variable: "--font-archivo-black", weight: "400", preload: false });
const courierPrime = Courier_Prime({ subsets: ["latin"], variable: "--font-courier-prime", weight: ["400", "700"], preload: false });
const marker = Permanent_Marker({ subsets: ["latin"], variable: "--font-permanent-marker", weight: "400", preload: false });
// Corporate side: Archivo for everything. It is a variable font; asking for the `wdth` (width) axis
// is what lets the headings use `font-stretch: 125%`, the wide capitals of the corporate look.
const archivo = Archivo({ subsets: ["latin"], variable: "--font-archivo", axes: ["wdth"], preload: false });

/** "Dec 2026": the issue line of the worker masthead, in New York time like the rest of the site. */
function issueMonth(now: Date): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "America/New_York" }).format(now);
}

export const metadata: Metadata = {
  // A page that exports its own `title: "Search"` becomes "Search | NotLinkedIn"; a page without one
  // gets the default. Every page has its own title so a screen reader announces where you are and
  // several open tabs can be told apart (WCAG 2.4.2).
  title: { template: "%s | NotLinkedIn", default: "NotLinkedIn" },
  description: "Find work. Know the company. Owned by the people who use it.",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  let handle: string | null = null;
  // We also load the name and photo so the nav bar can show the user's own avatar.
  let displayName = "";
  let avatarUrl: string | null = null;
  // Company accounts get an extra nav link (the screening shortlist). This only decides what to
  // SHOW: the shortlist page and its data are protected on the server regardless.
  let isCompany = false;
  // Staff get an "Admin" link. Again only about what to SHOW: /admin and its actions check the staff
  // list themselves, in the page layout, the Server Actions and the database functions.
  let isAdmin = false;
  // Which look this visitor gets (see src/lib/side.ts): companies see the corporate side, people
  // and signed-out visitors the worker side.
  let side = SIGNED_OUT_SIDE;
  if (data.user) {
    const { data: me } = await supabase
      .from("accounts")
      .select("handle, display_name, avatar_url, account_type")
      .eq("id", data.user.id)
      .single();
    handle = me?.handle ?? null;
    displayName = me?.display_name ?? "";
    avatarUrl = me?.avatar_url ?? null;
    isCompany = me?.account_type === "company";
    side = sideFor(me?.account_type);
    const { data: staff } = await supabase.rpc("am_i_site_admin");
    isAdmin = staff === true;
  }

  return (
    // All font variables go on <html> so every element below can use them, and `data-side` tells
    // globals.css which look to draw. Every page under this layout inherits both.
    <html
      lang="en"
      data-side={side}
      className={`${rubikDirt.variable} ${archivoBlack.variable} ${courierPrime.variable} ${marker.variable} ${archivo.variable}`}
    >
      {/* `overflow-x-clip` hides anything that pokes past the page's sides (tilted cards, the
          marquee), which would otherwise add a horizontal scrollbar. */}
      <body className="min-h-screen overflow-x-clip">
        {/* "Skip to main content": the first thing a keyboard user reaches with Tab, hidden until it has focus (see
            `.skip-link` in globals.css). Without it, every page makes keyboard and screen-reader users tab
            through the whole navigation bar again before the content (WCAG 2.4.1 Bypass Blocks). */}
        <a href="#main-content" className="skip-link">
          Skip to main content
        </a>
        <SiteNav
          side={side}
          issueMonth={issueMonth(new Date())}
          user={data.user ? { handle, displayName, avatarUrl, isCompany, isAdmin } : null}
        />
        {/* The bottom padding is 96px on phones (64px from `sm` up): the chat button rests just above the footer at
            the end of a page (ChatWidget.tsx lifts it), and on a phone that bubble plus its gap is about 82px tall,
            so it needs this much empty room to settle in without covering the last thing on the page. */}
        {/* Page content: full width with side gutters. `overflow-x-clip` is here as well as on <body>:
            on a phone, tilted pieces poke past the screen edge, and body's clip alone doesn't stop
            the browser from adding a sideways scrollbar. */}
        {/* `id` is the skip link's target. `tabIndex={-1}` lets the browser move keyboard focus here when the link is
            followed (so the next Tab starts inside the content) without adding <main> to the normal tab order. */}
        <main id="main-content" tabIndex={-1} className="w-full overflow-x-clip px-4 pb-24 pt-8 sm:px-12 sm:pb-16">{children}</main>
        {/* The toast stack (Toaster.tsx): pops up messages like "Saved." just under the navigation. It is mounted
            here, once, for signed-in and signed-out visitors alike (login errors are toasts too), and sits OUTSIDE
            <main> so AlertFocus below never moves focus to a toast. */}
        <Toaster />
        {/* Moves focus to a server-rendered error message so screen readers announce it (see AlertFocus.tsx). The Suspense
            boundary is required because the component reads the address's query string. */}
        <Suspense fallback={null}>
          <AlertFocus />
        </Suspense>
        {/* "Report a bug" and "My bug reports": signed-in only (the report form needs an account). */}
        {data.user && <SiteFooter />}
        {/* The pirate chat bubble: only for signed-in users. The Server Actions behind it check
            the login again, so hiding it here is a convenience, not the protection. */}
        {data.user && <ChatWidget />}
      </body>
    </html>
  );
}
