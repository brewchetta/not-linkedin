// The admin panel's frame: a title and a small menu, around every /admin page.
//
// Only staff (the accounts in `site_admins`) may see anything here. Everybody else gets the same
// "page not found" a mistyped address gets, so the panel doesn't announce itself. This is only the
// FRIENDLY layer: the pages' data comes from `admin_*` database functions that check the staff list
// again, and the Server Actions check it a third time (src/app/admin-actions.ts).
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { logSecurityEvent } from "@/lib/security-events";
import { ADMIN_HOME, ADMIN_REPORTS, adminUsersHref } from "@/lib/moderation";
import { WORDS_HOME } from "@/lib/blocked-words";
import { ADMIN_CHAT_HREF } from "@/lib/board-chat";
import { ADMIN_BUGS_HOME } from "@/lib/bug-report";
import { ADMIN_CONTACT_HREF } from "@/lib/contact";

// The pages are different for every visit (they read the session), so never build them ahead of time.
export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");

  const { data: isAdmin } = await supabase.rpc("am_i_site_admin");
  if (isAdmin !== true) {
    // A signed-in non-admin found the address (or followed an old link). Worth a log line: a run of
    // these from one account is someone probing (the `access_denied_spike` alert counts them).
    await logSecurityEvent({ type: "access.denied", actorId: data.user.id, subject: "admin_panel" });
    notFound();
  }

  return (
    <>
      <p className="eyebrow m-0 text-muted">Staff only</p>
      <h1 className="mt-4 text-3xl sm:text-5xl">Admin panel</h1>
      <nav aria-label="Admin" className="mb-8 flex flex-wrap gap-x-6 gap-y-2">
        <Link href={ADMIN_HOME}>Overview</Link>
        <Link href={ADMIN_REPORTS}>Reports</Link>
        <Link href={adminUsersHref()}>Find an account</Link>
        <Link href={ADMIN_CHAT_HREF}>Chat reports</Link>
        <Link href={ADMIN_BUGS_HOME}>Bug reports</Link>
        <Link href={WORDS_HOME}>Blocked words</Link>
        <Link href={ADMIN_CONTACT_HREF}>Contact messages</Link>
      </nav>
      {children}
    </>
  );
}
