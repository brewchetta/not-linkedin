import type { Metadata } from "next";
// Inter is a clean, modern typeface. `next/font` downloads it at build time and
// serves it from our own domain, so there's no flash of unstyled text and no
// request to Google when a visitor loads the page.
import { Inter } from "next/font/google";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { signOut } from "./actions";
import Avatar from "./_components/Avatar";
import ChatWidget from "./_components/ChatWidget";
// Importing the global stylesheet here (in the root layout) applies it to every
// page. It contains the Tailwind import, our colors and the base styles.
import "./globals.css";

// Load Inter in heavy weights for the "big and bold" look. `variable` exposes
// the font as the CSS variable --font-inter, which globals.css points to.
const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  weight: ["400", "500", "600", "700", "800", "900"],
});

export const metadata: Metadata = {
  title: "NotLinkedIn",
  description: "Find work. Know the company.",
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
  }

  // Classes reused by the nav links, so the styling lives in one place.
  const navLink = "text-sm font-semibold text-white/80 transition hover:text-white";

  return (
    // `inter.variable` adds the class that defines the --font-inter variable.
    <html lang="en" className={inter.variable}>
      {/* `overflow-x-clip` hides anything that pokes past the page's sides (like the
          globe's blurred glow), which would otherwise add a horizontal scrollbar. */}
      <body className="min-h-screen overflow-x-clip">
        {/* Top bar: flex puts logo and links in a row; max-w + mx-auto centers
            it to the same width as the page content below. */}
        <nav className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-6 py-5">
          {/* `mr-auto` pushes everything after the logo to the right edge. */}
          {/* aria-label gives screen readers the full name, since the logo text is split by a styled <span>. */}
          <Link href="/" aria-label="NotLinkedIn home" className="mr-auto text-2xl font-black tracking-tight text-white hover:text-white">
            Not<span className="text-lime-pop">Linked</span>In
          </Link>
          {data.user ? (
            <>
              <Link href="/search" className={navLink}>Search</Link>
              {/* Match program: jobs ranked by how many of your skills they mention. */}
              <Link href="/matches" className={navLink}>Job matches</Link>
              {/* Employers only: candidates the screening assistant has flagged. */}
              {isCompany && <Link href="/shortlist" className={navLink}>Shortlist</Link>}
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
                <button
                  type="submit"
                  className="rounded-full border border-white/25 bg-transparent px-4 py-1.5 text-sm font-semibold text-white transition hover:bg-white/10"
                >
                  Log out
                </button>
              </form>
            </>
          ) : (
            <>
              <Link href="/login" className={navLink}>Log in</Link>
              {/* The main call to action gets a bright filled "pill" button look. */}
              <Link
                href="/signup"
                className="rounded-full bg-lime-pop px-5 py-2 text-sm font-bold text-ink transition hover:bg-white hover:text-ink"
              >
                Sign up
              </Link>
            </>
          )}
        </nav>
        {/* Page content sits in a centered column with side padding. */}
        <main className="mx-auto w-full max-w-6xl px-6 pb-16 pt-4">{children}</main>
        {/* The pirate chat bubble: only for signed-in users. The Server Actions behind it check
            the login again, so hiding it here is a convenience, not the protection. */}
        {data.user && <ChatWidget />}
      </body>
    </html>
  );
}
