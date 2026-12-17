"use server";

// The Server Action behind the admin panel's bug report page (migration 0045): `updateBugReport`
// saves everything staff can change about one report (status, severity, private note, the message
// the reporter sees, "duplicate of", the GitHub link) in one go.
//
// Three layers keep this admin-only, the same as src/app/admin-actions.ts:
//   1. the pages under /admin hide themselves from non-admins (src/app/admin/layout.tsx);
//   2. this action asks the database "am I staff?" (`am_i_site_admin`) before doing anything;
//   3. `admin_update_bug_report` checks the staff list again INSIDE Postgres, so even a hand-made
//      request to the API from a normal account is refused.
// The admin's id always comes from the SESSION, never from the form.
//
// (`adminOnly` is repeated here instead of imported: a "use server" file can only export async
// Server Actions, so admin-actions.ts can't share its helper.)
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import {
  ADMIN_BUGS_HOME,
  adminBugErrorFromDb,
  adminBugHref,
  adminBugsHref,
  parseAdminBugForm,
  parseBugId,
  type AdminBugErrorCode,
} from "@/lib/bug-report";

export async function updateBugReport(formData: FormData) {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  const user = data.user;

  const { data: isAdmin } = await supabase.rpc("am_i_site_admin");
  if (isAdmin !== true) {
    // Someone who isn't staff reached the action: logged, then sent home without any explanation.
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "admin_action" });
    redirect("/");
  }

  // Which report we are on, so an error can bring the admin back to it.
  const id = parseBugId(String(formData.get("id") ?? "").trim());
  if (!id) redirect(adminBugsHref());
  // A named `never` type, so TypeScript knows the code after `if (!ok) back(...)` only runs on success.
  type Back = (error: AdminBugErrorCode) => never;
  const back: Back = (error) => redirect(adminBugHref(id, { error }));

  const parsed = parseAdminBugForm((name) => formData.get(name));
  if (!parsed.ok) back(parsed.error);
  const update = parsed.value;

  if (!(await takeBudget(perAccountBudget.adminAction(user.id)))) back("rate_limited");

  const { error } = await supabase.rpc("admin_update_bug_report", {
    p_id: update.id,
    p_status: update.status,
    p_severity: update.severity,
    p_note: update.note,
    p_message: update.message,
    p_duplicate_of: update.duplicateOf,
    p_github_url: update.githubUrl,
  });
  if (error) {
    // P0002 (no such report / no such report to link to) and 23514 (a rule) get their own words.
    back(error.code === "P0002" && update.status !== "duplicate" ? "gone" : adminBugErrorFromDb(error.code));
  }

  // The ADMIN is the actor; the details are the new status word only (never the note, the message
  // or whose report it was).
  await logSecurityEvent({ type: "admin.bug_report_updated", actorId: user.id, details: { status: update.status } });
  revalidatePath(ADMIN_BUGS_HOME, "layout");
  redirect(adminBugHref(update.id, { notice: "saved" }));
}
