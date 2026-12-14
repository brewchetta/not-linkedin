"use server";

// Server Actions for the company watchlist (table `watchlist_entries`, migration 0031).
//
// WHY SERVER ACTIONS, AND WHY NO ADMIN CLIENT: every action runs with the signed-in person's OWN
// session. Row level security (account_id = auth.uid()) is the real protection: even if someone forges a
// form and sends another company's id or another person's entry id, the database only ever lets them touch
// their own rows. The code here adds friendly errors, rate limits and logging on top.
//
// PRIVACY: a watchlist is private to its owner. We log WHO acted, never the company watched or the note.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { isUuid } from "@/lib/security-log";
import { parseNoteForm, safeBackPath, watchlistErrorFromDb, withCode } from "@/lib/watchlist";

// The signed-in user, or a redirect to /login (the action can be called by anyone who can reach the URL).
async function requireUser() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  return { supabase, user: data.user };
}

// Reads a text field from the form ("" when missing).
const field = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();

// The forms send a hidden `back` field so the person lands on the page they came from (the watchlist or a
// company profile). `safeBackPath` only lets one of our own paths through.
const backOf = (fd: FormData) => safeBackPath(field(fd, "back"));

// Redirect helpers. redirect() works by throwing, so always log BEFORE calling these.
function fail(back: string, code: string): never {
  redirect(withCode(back, "error", code));
}
function done(back: string, code: string): never {
  // The list on the watchlist page and the button on a profile both change, so refresh both.
  revalidatePath("/watchlist");
  revalidatePath(back);
  redirect(withCode(back, "notice", code));
}

// Adds a company to the signed-in account's watchlist.
export async function watchCompany(formData: FormData) {
  const { supabase, user } = await requireUser();
  const back = backOf(formData);
  const companyId = field(formData, "company_id");
  // A hand-made request could send anything: check the shape before it reaches the database.
  if (!isUuid(companyId)) fail(back, "not_a_company");
  if (!(await takeBudget(perAccountBudget.watchChange(user.id)))) fail(back, "rate_limited");

  // account_id comes from the session, never from the form. The database refuses duplicates (23505),
  // people (23503, the foreign key to `companies`), watching yourself (23514) and a 101st entry (54000).
  const { error } = await supabase.from("watchlist_entries").insert({ account_id: user.id, company_id: companyId });
  if (error) {
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "watchlist.insert", details: { code: error.code ?? null } });
    fail(back, watchlistErrorFromDb(error.code));
  }
  await logSecurityEvent({ type: "watchlist.added", actorId: user.id });
  done(back, "watched");
}

// Removes an entry. (We say "remove": the entry really is deleted, and it was only the person's own list.)
export async function unwatchCompany(formData: FormData) {
  const { supabase, user } = await requireUser();
  const back = backOf(formData);
  const companyId = field(formData, "company_id");
  if (!isUuid(companyId)) fail(back, "not_a_company");
  if (!(await takeBudget(perAccountBudget.watchChange(user.id)))) fail(back, "rate_limited");

  // Filter by BOTH ids: RLS already limits this to the caller's own rows, and `.select("id")` returns the
  // rows really removed. Zero rows = a stale page (removed in another tab) or a forged id: logged as a weak
  // signal (`access.denied` only becomes an alert after 5 an hour from one account).
  const { data: removed, error } = await supabase
    .from("watchlist_entries")
    .delete()
    .eq("account_id", user.id)
    .eq("company_id", companyId)
    .select("id");
  if (error) {
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "watchlist.delete", details: { code: error.code ?? null } });
    fail(back, "save_failed");
  }
  if (removed && removed.length > 0) {
    await logSecurityEvent({ type: "watchlist.removed", actorId: user.id });
  } else {
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "watchlist.delete" });
  }
  done(back, "unwatched");
}

// Saves (or, with an empty box, clears) the private note on one watched company.
export async function saveWatchNote(formData: FormData) {
  const { supabase, user } = await requireUser();
  const back = backOf(formData);
  const companyId = field(formData, "company_id");
  if (!isUuid(companyId)) fail(back, "not_a_company");

  const parsed = parseNoteForm(formData);
  if (!parsed.ok) fail(back, parsed.error);
  if (!(await takeBudget(perAccountBudget.watchNote(user.id)))) fail(back, "rate_limited");

  // `.select("id")` shows whether a row was really updated (RLS hides rows that aren't the caller's).
  const { data: updated, error } = await supabase
    .from("watchlist_entries")
    .update({ note: parsed.note })
    .eq("account_id", user.id)
    .eq("company_id", companyId)
    .select("id");
  if (error || !updated || updated.length === 0) {
    await logSecurityEvent({ type: "access.denied", actorId: user.id, subject: "watchlist.note", details: { code: error?.code ?? null } });
    fail(back, error ? watchlistErrorFromDb(error.code) : "save_failed");
  }
  await logSecurityEvent({ type: "watchlist.note_saved", actorId: user.id });
  done(back, parsed.note === null ? "note_cleared" : "note_saved");
}
