"use server";

// Server Actions for the admin panel (migration 0028): resolve the reports on a post, disable an
// account, enable it again.
//
// Three layers keep this admin-only, so no single mistake opens it up:
//   1. the pages under /admin hide themselves from non-admins (src/app/admin/layout.tsx);
//   2. every action below asks the database "am I staff?" (`am_i_site_admin`) before doing anything;
//   3. the database functions (`admin_*`) check the staff list again INSIDE Postgres, so even a
//      hand-made request to the API from a normal account is refused.
// The user id always comes from the SESSION, never from the form.
//
// Disabling an account has two halves, done in this order on purpose:
//   a. `admin_disable_account` (database): records who/why/when and, through `assert_can_take_part`,
//      stops the account posting or reporting immediately;
//   b. Supabase Auth's own ban (service-role key, which only this server holds): the account can no
//      longer sign in or refresh its session. A token already issued still works for reads until it
//      expires (up to an hour), which is why (a) comes first and blocks writes straight away.
// If (b) fails the account is still blocked from posting, and the admin is told to try again.
// After a decision the person is EMAILED (post removed / account disabled, with the reason; while
// testing every email is rerouted to one address, see src/lib/moderation-email.ts). The email comes
// last and can never undo a decision: if it fails the admin is told, nothing else changes.
// Enabling goes the other way round (Auth first), so a half-finished enable can only leave the
// account MORE restricted, never less.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { parsePage } from "@/lib/pagination";
import { adminChatHref, parseChatResolveForm } from "@/lib/board-chat";
import { ADMIN_FEATURES_HREF, adminFeaturesHref } from "@/lib/barter-call";
import { notifyAccountDisabled, notifyPostRemoved, readPostSnapshot, type NoticeOutcome } from "@/lib/moderation-notify";
import {
  ADMIN_HOME,
  adminAccountHref,
  adminErrorFromDb,
  adminHref,
  parseAccountId,
  parseAdminTab,
  parseDisableForm,
  parseFlagResolveForm,
  parseResolveForm,
  type AdminErrorCode,
  type AdminNotice,
} from "@/lib/moderation";
import {
  ADMIN_CONTACT_HREF,
  contactAdminErrorFromDb,
  parseContactUpdateForm,
  type ContactAdminErrorCode,
} from "@/lib/contact";
import { inboxHref, parseInboxStatus } from "@/lib/admin-inbox";
import {
  parseAddTermForm,
  parseDeleteForm,
  parseWordSearch,
  wordErrorFromDb,
  wordsHref,
  type WordErrorCode,
} from "@/lib/blocked-words";

// "Go back to where the form was, showing this error." `never` return type: the code after
// `if (!ok) back(...)` only runs on success (same trick as board-actions.ts).
type Back = (error: AdminErrorCode) => never;

// About 100 years: Supabase Auth takes a duration string, and "none" lifts the ban.
const AUTH_BAN_FOREVER = "876000h";

// Tells Next the panel's pages have new data (a redirect to the same address would otherwise show
// the old page).
function refreshAdmin() {
  revalidatePath(ADMIN_HOME, "layout");
}

// A form field read as a trimmed string ("" when missing).
const str = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();

// Everything every action needs first: a signed-in ADMIN. Anyone else is logged and sent home
// (the page for them doesn't even exist, see the layout), never told what the panel would do.
async function adminOnly() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  const { data: isAdmin } = await supabase.rpc("am_i_site_admin");
  if (isAdmin !== true) {
    await logSecurityEvent({ type: "access.denied", actorId: data.user.id, subject: "admin_action" });
    redirect("/");
  }
  return { supabase, user: data.user };
}

// Which confirmation the admin sees, depending on whether the email went out.
function resolveNotice(action: "dismiss" | "hide_post", emailed: NoticeOutcome): AdminNotice {
  if (action === "dismiss") return "dismissed";
  return emailed === "sent" ? "hidden_emailed" : emailed === "failed" ? "hidden_email_failed" : "hidden";
}
function disableNotice(emailed: NoticeOutcome): AdminNotice {
  return emailed === "sent" ? "disabled_emailed" : emailed === "failed" ? "disabled_email_failed" : "disabled";
}

// ---------- Resolve the reports on a post ----------
export async function resolveReports(formData: FormData) {
  const { supabase, user } = await adminOnly();

  // Where to return to: the tab and page the admin was on (both shape-checked).
  const tab = parseAdminTab(str(formData, "tab"));
  const page = parsePage(str(formData, "page"));
  const back: Back = (error) => redirect(adminHref({ tab, page, error }));

  const parsed = parseResolveForm((name) => formData.get(name));
  if (!parsed.ok) back(parsed.error);
  const { postId, action, note } = parsed.value;

  if (!(await takeBudget(perAccountBudget.adminAction(user.id)))) back("rate_limited");

  // For "hide": read the post and the reasons BEFORE the reports are closed (afterwards the open
  // reports are gone), so we can tell its author what happened. The admin is already verified.
  const service = createAdminClient();
  const snapshot = action === "hide_post" && service ? await readPostSnapshot(service, postId) : null;

  const { data: closed, error } = await supabase.rpc("admin_resolve_post_reports", {
    p_post_id: postId,
    p_action: action,
    p_note: note,
  });
  if (error) back(adminErrorFromDb(error.code));

  // The ADMIN is the actor; the details are the action word and how many reports it closed (never
  // the note, the post or whose it was).
  await logSecurityEvent({
    type: "admin.reports_resolved",
    actorId: user.id,
    details: { action, closed: typeof closed === "number" ? closed : 0 },
  });
  refreshAdmin();

  // Tell the author, unless the post was already hidden before (e.g. they archived it themselves:
  // "we removed your post" would not be true).
  let emailed: NoticeOutcome = "skipped";
  if (service && snapshot && !snapshot.alreadyHidden) emailed = await notifyPostRemoved(service, user.id, snapshot, note);
  redirect(adminHref({ tab, page, notice: resolveNotice(action, emailed) }));
}

// ---------- Disable an account ----------
export async function disableAccount(formData: FormData) {
  const { supabase, user } = await adminOnly();

  const accountId = parseAccountId((name) => formData.get(name));
  if (!accountId) redirect(ADMIN_HOME);
  const back: Back = (error) => redirect(adminAccountHref(accountId, { error }));

  const parsed = parseDisableForm((name) => formData.get(name));
  if (!parsed.ok) back(parsed.error);

  if (!(await takeBudget(perAccountBudget.adminAction(user.id)))) back("rate_limited");

  // (a) Record it and block posting. We already know the caller is staff, so a 42501 here means
  // "the target is a staff account".
  const { error } = await supabase.rpc("admin_disable_account", { p_account_id: accountId, p_reason: parsed.value.reason });
  if (error) back(adminErrorFromDb(error.code, "protected"));

  // (b) Block sign-in at Supabase Auth.
  const admin = createAdminClient();
  const authResult = admin
    ? await admin.auth.admin.updateUserById(accountId, { ban_duration: AUTH_BAN_FOREVER })
    : null;
  if (!authResult || authResult.error) {
    await logSecurityEvent({
      type: "external.failed",
      actorId: user.id,
      subject: "supabase.auth_ban",
      details: { reason: admin ? "auth_error" : "no_service_key" },
    });
    back("auth_failed");
  }

  await logSecurityEvent({ type: "admin.account_disabled", actorId: user.id });
  refreshAdmin();

  // Tell the person why (the reason the admin just wrote). The decision is already final.
  const emailed = admin ? await notifyAccountDisabled(admin, user.id, accountId, parsed.value.reason) : "skipped";
  redirect(adminAccountHref(accountId, { notice: disableNotice(emailed) }));
}

// ---------- Enable an account again ----------
export async function enableAccount(formData: FormData) {
  const { supabase, user } = await adminOnly();

  const accountId = parseAccountId((name) => formData.get(name));
  if (!accountId) redirect(ADMIN_HOME);
  const back: Back = (error) => redirect(adminAccountHref(accountId, { error }));

  if (!(await takeBudget(perAccountBudget.adminAction(user.id)))) back("rate_limited");

  // Auth first (see the header): lifting the Auth ban on an account that is not disabled is harmless,
  // and a failure after it leaves the account still unable to post.
  const admin = createAdminClient();
  const authResult = admin ? await admin.auth.admin.updateUserById(accountId, { ban_duration: "none" }) : null;
  if (!authResult || authResult.error) {
    await logSecurityEvent({
      type: "external.failed",
      actorId: user.id,
      subject: "supabase.auth_ban",
      details: { reason: admin ? "auth_error" : "no_service_key" },
    });
    back("auth_failed");
  }

  const { error } = await supabase.rpc("admin_enable_account", { p_account_id: accountId });
  if (error) back(adminErrorFromDb(error.code));

  await logSecurityEvent({ type: "admin.account_enabled", actorId: user.id });
  refreshAdmin();
  redirect(adminAccountHref(accountId, { notice: "enabled" }));
}

// ---------- Close an automatic language flag ----------
// The language screen (migration 0029) opens a flag by itself when an account makes repeated blocked
// attempts. An admin looks at what they tried to post and closes it: "dismiss" or "handled".
// Disabling the account, if warranted, is a separate step on the account's page.
export async function resolveLanguageFlag(formData: FormData) {
  const { supabase, user } = await adminOnly();

  const page = parsePage(str(formData, "page"));
  const back: Back = (error) => redirect(adminHref({ tab: "flags", page, error }));

  const parsed = parseFlagResolveForm((name) => formData.get(name));
  if (!parsed.ok) back(parsed.error);
  const { flagId, action, note } = parsed.value;

  if (!(await takeBudget(perAccountBudget.adminAction(user.id)))) back("rate_limited");

  const { error } = await supabase.rpc("admin_resolve_language_flag", { p_flag_id: flagId, p_action: action, p_note: note });
  if (error) back(adminErrorFromDb(error.code));

  await logSecurityEvent({ type: "admin.language_flag_resolved", actorId: user.id, details: { action } });
  refreshAdmin();
  redirect(adminHref({ tab: "flags", page, notice: action === "dismiss" ? "flag_dismissed" : "flag_handled" }));
}

// ---------- Close the reports on a CHAT message (migration 0039) ----------
// Same idea as resolveReports: "dismiss" leaves the message up, "hide_message" takes it down (the
// database also tells every open chat to remove it). No email goes out for chat messages (yet).
export async function resolveChatReports(formData: FormData) {
  const { supabase, user } = await adminOnly();

  const page = parsePage(str(formData, "page"));
  const parsed = parseChatResolveForm(formData.get("message_id"), formData.get("action"), formData.get("note"));
  if (!parsed) redirect(adminChatHref({ page, result: "failed" }));

  if (!(await takeBudget(perAccountBudget.adminAction(user.id)))) redirect(adminChatHref({ page, result: "rate_limited" }));

  const { data: closed, error } = await supabase.rpc("admin_resolve_chat_reports", {
    p_message_id: parsed.messageId,
    p_action: parsed.action,
    p_note: parsed.note,
  });
  if (error) redirect(adminChatHref({ page, result: "failed" }));

  // The ADMIN is the actor; details are the action word and a count (never the text, note or author).
  await logSecurityEvent({
    type: "admin.chat_reports_resolved",
    actorId: user.id,
    details: { action: parsed.action, closed: typeof closed === "number" ? closed : 0 },
  });
  refreshAdmin();
  redirect(adminChatHref({ page, result: parsed.action === "dismiss" ? "dismissed" : "hidden" }));
}

// ---------- The blocked list (migrations 0042 and 0050): add a term, delete one ----------
// The list is the language screen's word list (`blocked_terms`). Both actions go through the
// admin_* database functions, which check staff again inside Postgres (the third lock, see the
// header). Terms were once only switched off; since migration 0050 an admin can delete one.
// Neither the term nor its id is ever logged: the list is secret from members.

// "Go back to the words page, showing this error." Declared with an explicit `never` return type so
// TypeScript knows the code after `if (!ok) fail(...)` only runs on success (same trick as `Back`).
type WordsBack = (error: WordErrorCode) => never;

export async function addBlockedTerm(formData: FormData) {
  const { supabase, user } = await adminOnly();
  const q = parseWordSearch(str(formData, "q"));
  const fail: WordsBack = (error) => redirect(wordsHref({ q, page: parsePage(str(formData, "page")), error }));

  const parsed = parseAddTermForm((name) => formData.get(name));
  if (!parsed.ok) fail(parsed.error);
  if (!(await takeBudget(perAccountBudget.adminAction(user.id)))) fail("rate_limited");

  const { error } = await supabase.rpc("admin_add_blocked_term", { p_term: parsed.value.term, p_category: parsed.value.category });
  if (error) fail(wordErrorFromDb(error.code));

  await logSecurityEvent({ type: "admin.blocked_term_added", actorId: user.id, details: { category: parsed.value.category } });
  refreshAdmin();
  // Back to page 1 of the list (keeping the search) with a confirmation: the cleaned term can differ
  // from what was typed, so we don't try to filter by it.
  redirect(wordsHref({ q, notice: "added" }));
}

// Deletes a term from the blocked list for good (migration 0050). The page asks "Delete this term?" first (a link to
// `?confirm=<id>`); only the confirm form posts here. The log line carries NO details: the term and its id stay out of it,
// because the list is secret from members.
export async function deleteBlockedTerm(formData: FormData) {
  const { supabase, user } = await adminOnly();
  const q = parseWordSearch(str(formData, "q"));
  const page = parsePage(str(formData, "page"));
  const fail: WordsBack = (error) => redirect(wordsHref({ q, page, error }));

  const parsed = parseDeleteForm((name) => formData.get(name));
  if (!parsed.ok) fail(parsed.error);
  if (!(await takeBudget(perAccountBudget.adminAction(user.id)))) fail("rate_limited");

  const { error } = await supabase.rpc("admin_delete_blocked_term", { p_id: parsed.value.id });
  if (error) fail(wordErrorFromDb(error.code));

  await logSecurityEvent({ type: "admin.blocked_term_deleted", actorId: user.id });
  refreshAdmin();
  redirect(wordsHref({ q, page, notice: "deleted" }));
}

// ---------- Contact messages (migration 0046): mark read / mark new / archive ----------
// The messages come from the public "Contact us" form on the login page (src/app/contact-actions.ts). Staff
// read them at /admin/contact and move each one between three states; nothing is ever deleted. Like every
// action here it goes through `adminOnly()` and a per-admin budget, then the `admin_set_contact_status`
// database function, which checks the staff list a third time inside Postgres.
// The ADMIN is the actor in the log and the details are only the new state word: NEVER the message, the
// sender's name or email, or the message id (the sender is a stranger who never agreed to be in a log).

// "Go back to the inbox tab the admin was on, showing this error." Explicit `never` return type, same trick
// as `Back` above.
type ContactBack = (error: ContactAdminErrorCode) => never;

export async function updateContactMessage(formData: FormData) {
  const { supabase, user } = await adminOnly();

  // Where to return to: the tab and page the admin was on (both shape-checked by the shared inbox helper).
  const tab = parseInboxStatus(str(formData, "tab"));
  const page = parsePage(str(formData, "page"));
  const fail: ContactBack = (error) => redirect(inboxHref(ADMIN_CONTACT_HREF, { status: tab, page, error }));

  const parsed = parseContactUpdateForm((name) => formData.get(name));
  if (!parsed.ok) fail(parsed.error);
  if (!(await takeBudget(perAccountBudget.adminAction(user.id)))) fail("rate_limited");

  const { error } = await supabase.rpc("admin_set_contact_status", { p_id: parsed.value.id, p_status: parsed.value.status });
  if (error) fail(contactAdminErrorFromDb(error.code));

  await logSecurityEvent({ type: "admin.contact_updated", actorId: user.id, details: { status: parsed.value.status } });
  refreshAdmin();
  redirect(inboxHref(ADMIN_CONTACT_HREF, { status: tab, page, notice: parsed.value.status }));
}

// ---------- Feature switches (/admin/features) ----------
// Turns Barter / Trade calls (migration 0054, a localhost test) on or off. The database checks the staff list
// again (assert_site_admin) and, when switching OFF, ends every ringing or active call and tells both browsers.
// The form sends a fixed "true" / "false"; anything else is refused before the database is asked.
export async function setBarterCalls(formData: FormData) {
  const { supabase, user } = await adminOnly();
  const raw = str(formData, "on");
  if (raw !== "true" && raw !== "false") redirect(adminFeaturesHref("failed"));
  const on = raw === "true";
  if (!(await takeBudget(perAccountBudget.adminAction(user.id)))) redirect(adminFeaturesHref("rate_limited"));

  const { data: ended, error } = await supabase.rpc("admin_set_barter_calls", { p_on: on });
  if (error) redirect(adminFeaturesHref("failed"));

  // The admin is the actor; details are on/off and how many calls were ended. Never who was in them.
  await logSecurityEvent({ type: "admin.barter_calls_switched", actorId: user.id, details: { on, ended: typeof ended === "number" ? ended : 0 } });
  // The barter page decides on the server whether to draw Call buttons, so drop any cached copy.
  revalidatePath("/happy-hour/barter");
  revalidatePath(ADMIN_FEATURES_HREF);
  redirect(adminFeaturesHref(on ? "calls_on" : "calls_off"));
}
