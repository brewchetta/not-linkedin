import type { Metadata } from "next";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { signOut } from "./actions";

export const metadata: Metadata = {
  title: "NotLinkedIn",
  description: "Find work. Know the company.",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  let handle: string | null = null;
  if (data.user) {
    const { data: me } = await supabase.from("accounts").select("handle").eq("id", data.user.id).single();
    handle = me?.handle ?? null;
  }

  return (
    <html lang="en">
      <body>
        <nav>
          <Link href="/">NotLinkedIn</Link>{" "}
          {data.user ? (
            <>
              <Link href="/search">Search</Link>{" "}
              {handle && <Link href={`/p/${handle}`}>My profile</Link>}{" "}
              <Link href="/profile/edit">Edit profile</Link>{" "}
              <form action={signOut} style={{ display: "inline" }}>
                <button type="submit">Log out</button>
              </form>
            </>
          ) : (
            <>
              <Link href="/login">Log in</Link> <Link href="/signup">Sign up</Link>
            </>
          )}
        </nav>
        <hr />
        <main>{children}</main>
      </body>
    </html>
  );
}
