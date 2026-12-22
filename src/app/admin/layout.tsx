// The admin panel's frame: a title and a small menu, around every /admin page.
//
// Only staff (the accounts in `site_admins`) may see anything here. Everybody else gets the same
// "page not found" a mistyped address gets, so the panel doesn't announce itself. This is only the
// FRIENDLY layer: the pages' data comes from `admin_*` database functions that check the staff list
// again, and the Server Actions check it a third time (src/app/admin-actions.ts).
import AdminNavLink from "../_components/AdminNavLink";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { logSecurityEvent } from "@/lib/security-events";
import { ADMIN_HOME, ADMIN_REPORTS, adminUsersHref } from "@/lib/moderation";
import { WORDS_HOME } from "@/lib/blocked-words";
import { ADMIN_CHAT_HREF } from "@/lib/board-chat";
import { ADMIN_BUGS_HOME } from "@/lib/bug-report";
import { ADMIN_CONTACT_HREF } from "@/lib/contact";
import { ADMIN_FEATURES_HREF } from "@/lib/barter-call";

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
    // Phones (owner, Dec 18 2026): every heading in the admin panel (h1 to h3, on this layout and on every admin page
    // inside it) is centred, along with the "Staff only" line above the title. `max-sm:[&_h1]:...` means "any h1 below
    // here, below 640px"; the text inside every `.card` is centred too. From `sm` up nothing changes.
    <div className="max-sm:[&_h1]:text-center max-sm:[&_h2]:text-center max-sm:[&_h3]:text-center max-sm:[&_.card]:text-center">
      <p className="eyebrow m-0 text-muted max-sm:text-center">Staff only</p>
      <h1 className="mt-4 text-3xl sm:text-5xl">Admin panel</h1>
      {/* Phones (owner, Dec 18 2026): the menu links are stacked one under the next and centred; from `sm` up they are the
          old wrapping row at the left. */}
      <nav aria-label="Admin" className="mb-8 flex flex-col items-center gap-y-3 sm:flex-row sm:flex-wrap sm:items-start sm:gap-x-6 sm:gap-y-2">
        <AdminNavLink href={ADMIN_HOME} exact>Overview</AdminNavLink>
        <AdminNavLink href={ADMIN_REPORTS}>Reports</AdminNavLink>
        <AdminNavLink href={adminUsersHref()}>Find an account</AdminNavLink>
        <AdminNavLink href={ADMIN_CHAT_HREF}>Chat reports</AdminNavLink>
        <AdminNavLink href={ADMIN_BUGS_HOME}>Bug reports</AdminNavLink>
        <AdminNavLink href={WORDS_HOME}>Blocked words</AdminNavLink>
        <AdminNavLink href={ADMIN_CONTACT_HREF}>Contact messages</AdminNavLink>
        <AdminNavLink href={ADMIN_FEATURES_HREF}>Feature switches</AdminNavLink>
      </nav>
      {children}
    </div>
  );
}
