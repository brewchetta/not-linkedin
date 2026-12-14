import type { Metadata } from "next";
// Four Google fonts, each with a job (see globals.css for the rules of the look).
// `next/font` downloads them at build time and serves them from our own domain, so
// there's no flash of unstyled text and no request to Google when a visitor loads the page.
import { Anton, Archivo, Permanent_Marker, Space_Mono } from "next/font/google";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { signOut } from "./actions";
import Avatar from "./_components/Avatar";
import ChatWidget from "./_components/ChatWidget";
// Importing the global stylesheet here (in the root layout) applies it to every
// page. It contains the Tailwind import, our colors and the base styles.
import "./globals.css";

// Anton: the tall, condensed "shouting" face for headings, buttons and big numbers.
// It only comes in one weight (400). `variable` exposes the font as a CSS variable
// (--font-anton), which the `--font-display` token in globals.css points to.
const anton = Anton({ subsets: ["latin"], variable: "--font-anton", weight: "400" });
// Archivo: the readable body face. A variable font, so we can ask for any weight.
const archivo = Archivo({ subsets: ["latin"], variable: "--font-archivo", weight: ["400", "600", "800"] });
// Space Mono: small uppercase labels, numbers and metadata, like the text on a record sleeve.
const spaceMono = Space_Mono({ subsets: ["latin"], variable: "--font-space-mono", weight: ["400", "700"] });
// Permanent Marker: used very sparingly for hand-written scribbles ("we mean it").
const marker = Permanent_Marker({ subsets: ["latin"], variable: "--font-marker-pen", weight: "400" });

export const metadata: Metadata = {
  title: "NotLinkedIn",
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
    const { data: staff } = await supabase.rpc("am_i_site_admin");
    isAdmin = staff === true;
  }

  // Classes reused by the nav links, so the styling lives in one place: small monospace
  // capitals with a yellow underline that appears on hover. `border-b-[3px]` is always
  // there (transparent) so the links don't jump by 3px when the line shows up.
  const navLink =
    "border-b-[3px] border-transparent py-1 font-mono text-sm font-bold uppercase tracking-wider text-bone no-underline transition hover:border-acid hover:text-acid";

  return (
    // All four font variables go on <html> so every element below can use them.
    <html lang="en" className={`${anton.variable} ${archivo.variable} ${spaceMono.variable} ${marker.variable}`}>
      {/* `overflow-x-clip` hides anything that pokes past the page's sides (like the
          crooked stickers and the marquee), which would otherwise add a horizontal scrollbar. */}
      <body className="min-h-screen overflow-x-clip">
        {/* Top bar: a full-width strip with a thick bone line under it, like the
            edge of a poster. The inner div centers the content to the page width. */}
        <header className="border-b-4 border-bone">
          <nav aria-label="Main" className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-3 px-6 py-4">
            {/* `mr-auto` pushes everything after the logo to the right edge. */}
            {/* aria-label gives screen readers the full name, since the logo text is split by a styled <span>. */}
            <Link
              href="/"
              aria-label="NotLinkedIn home"
              className="mr-auto font-display text-4xl leading-none uppercase tracking-tight text-bone no-underline hover:text-bone"
            >
              {/* "NOT" sits on a red tab, tilted a few degrees: the logo's whole joke. */}
              <span className="mr-1.5 inline-block -rotate-3 bg-signal px-2 text-ink">Not</span>Linkedin
            </Link>
            {data.user ? (
              <>
                <Link href="/search" className={navLink}>Search</Link>
                {/* Match program: jobs ranked by how many of your skills they mention. */}
                <Link href="/matches" className={navLink}>Job matches</Link>
                {/* Companies you watch, ranked by their most recent job posting, with a private note on each. */}
                <Link href="/watchlist" className={navLink}>Watchlist</Link>
                {/* Happy Hour: the community board (threads in categories, plus a thread per news story). */}
                <Link href="/happy-hour" className={navLink}>Happy Hour</Link>
                {/* Employers only: candidates the screening assistant has flagged. */}
                {isCompany && <Link href="/shortlist" className={navLink}>Shortlist</Link>}
                {/* Resources: tools and guides (starting with the app feature cost estimator). */}
                <Link href="/resources" className={navLink}>Resources</Link>
                {isAdmin && <Link href="/admin" className={navLink}>Admin</Link>}
                {handle && (
                  // The avatar sits inside the link, so clicking the picture also opens your profile.
                  <Link href={`/p/${handle}`} className={`${navLink} flex items-center gap-2`}>
                    <Avatar url={avatarUrl} name={displayName} size="sm" />
                    My profile
                  </Link>
                )}
                <Link href="/profile/edit" className={navLink}>Edit profile</Link>
                {/* Log out is a <form> (not a link) so it can call the signOut Server Action. */}
                <form action={signOut}>
                  <button type="submit" className="btn-punk btn-ghost min-h-11 text-lg [--shadow:var(--color-signal)]">
                    Log out
                  </button>
                </form>
              </>
            ) : (
              <>
                <Link href="/login" className={navLink}>Log in</Link>
                {/* The main call to action: yellow block with a red shadow. */}
                <Link href="/signup" className="btn-punk min-h-11 text-lg [--shadow:var(--color-signal)]">
                  Join the crew
                </Link>
              </>
            )}
          </nav>
        </header>
        {/* Page content sits in a centered column with side padding. `overflow-x-clip` is here as well
            as on <body>: on a phone the crooked stickers, tape and the banner strip poke past the
            screen edge, and body's clip alone doesn't stop the browser from adding a sideways scrollbar. */}
        <main className="mx-auto w-full max-w-6xl overflow-x-clip px-6 pb-16 pt-8">{children}</main>
        {/* The pirate chat bubble: only for signed-in users. The Server Actions behind it check
            the login again, so hiding it here is a convenience, not the protection. */}
        {data.user && <ChatWidget />}
      </body>
    </html>
  );
}
