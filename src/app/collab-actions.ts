"use server";

// Server Actions for collab projects in Happy Hour (migration 0055): start and edit a project, close
// or reopen it, invite a person a member found by scouting, answer an invite, withdraw one, leave,
// remove a member, and switch "don't send me collab invites".
//
// WHY SERVER ACTIONS: the forms post here, we check who is signed in (from the SESSION, never the
// form), clean the input with the shared rules (src/lib/collab.ts), take a per-account budget, and
// only then call the database. The real rules (people only, members only, the language screen, the
// invite limits) live in the `security definer` database functions, because anyone with the public
// API key can call those directly. These actions add friendly early answers, rate limits and logs.
//
// NO ADMIN CLIENT: everything runs with the person's OWN session, and the collab tables have no grants.
//
// Scouting is not an action: it is a plain GET form on the project page (the search is in the
// address, so it survives a reload), and the page takes the `collabScout` budget itself.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget, type BudgetSpec } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { BOARD_HOME } from "@/lib/board";
import {
  collabErrorFromDb,
  collabHref,
  editCollabHref,
  inviteResultError,
  myCollabsHref,
  newCollabHref,
  parseCollabForm,
  parseCollabId,
  parseHandle,
  parseInviteNote,
  respondResultError,
  scoutSkillsFromQuery,
  type CollabErrorCode,
} from "@/lib/collab";
import {
  collabCalendarHref,
  editEventHref,
  eventErrorFromDb,
  parseEventForm,
  type EventErrorCode,
} from "@/lib/collab-calendar";
import { monthOfInstant, type YearMonth } from "@/lib/calendar";

type Back = (error: CollabErrorCode) => never;

async function signedIn() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  return { supabase, user: data.user };
}

// Spends one use of a per-account budget, or goes back with "too many requests". The budget code
// logs the refusal itself (`budget.account_limited`).
async function allow(spec: BudgetSpec, back: Back) {
  if (!(await takeBudget(spec))) back("rate_limited");
}

// A refusal worth a log line: a banned account, or a request the forms can't produce (a company
// calling a people-only function). The subject is a fixed label; never the text.
async function logRefusal(userId: string, subject: string, dbCode: string | undefined) {
  if (dbCode === "NL001" || dbCode === "42501") {
    await logSecurityEvent({ type: "access.denied", actorId: userId, subject, details: { code: dbCode } });
  }
}

// Collab pages, the Collabs category page (its project list) and the thread pages may all change.
function refresh() {
  revalidatePath(BOARD_HOME, "layout");
}

// The project id from a hidden field, or back to the inbox (nothing useful to show without one).
function projectId(formData: FormData): string {
  const id = parseCollabId(String(formData.get("project_id") ?? ""));
  if (!id) redirect(myCollabsHref({ error: "gone" }));
  return id;
}

// ---------- Start a collab ----------
export async function createCollab(formData: FormData) {
  const { supabase, user } = await signedIn();
  const back: Back = (error) => redirect(newCollabHref({ error }));

  const parsed = parseCollabForm((name) => formData.get(name));
  if (!parsed.ok) back(parsed.error);
  const { title, description, skills } = parsed.value;

  // Starting a collab also starts a board thread, so it spends BOTH budgets: the board's thread
  // limit still holds for someone who would use collabs to flood the Collabs category.
  await allow(perAccountBudget.collabWrite(user.id), back);
  await allow(perAccountBudget.boardThread(user.id), back);

  // One database function does it all in one transaction: checks the caller is a person who may
  // take part, screens the text, creates the thread and its opening post, the project, the owner
  // membership and the wanted skills.
  const { data: id, error } = await supabase.rpc("create_collab", {
    p_title: title,
    p_description: description,
    p_skill_names: skills,
  });
  if (error || typeof id !== "string") {
    await logRefusal(user.id, "create_collab", error?.code);
    // No error and no id: the language screen refused the text (it recorded the attempt).
    if (!error) await logSecurityEvent({ type: "collab.blocked", actorId: user.id, details: { kind: "project" } });
    back(error ? collabErrorFromDb(error.code) : "blocked");
  }
  refresh();
  redirect(collabHref(id, { notice: "created" }));
}

// ---------- Edit a collab (owner) ----------
export async function updateCollab(formData: FormData) {
  const { supabase, user } = await signedIn();
  const id = projectId(formData);
  const back: Back = (error) => redirect(editCollabHref(id, { error }));

  const parsed = parseCollabForm((name) => formData.get(name));
  if (!parsed.ok) back(parsed.error);
  await allow(perAccountBudget.collabWrite(user.id), back);

  const { data: ok, error } = await supabase.rpc("update_collab", {
    p_project_id: id,
    p_title: parsed.value.title,
    p_description: parsed.value.description,
    p_skill_names: parsed.value.skills,
  });
  if (error) {
    await logRefusal(user.id, "update_collab", error.code);
    back(collabErrorFromDb(error.code));
  }
  if (ok === null) {
    await logSecurityEvent({ type: "collab.blocked", actorId: user.id, details: { kind: "project" } });
    back("blocked");
  }
  // false: not the owner (or no such project). The database logged `access.denied`.
  if (ok !== true) back("not_allowed");
  refresh();
  redirect(collabHref(id, { notice: "saved" }));
}

// ---------- Close or reopen (owner) ----------
export async function setCollabStatus(formData: FormData) {
  const { supabase, user } = await signedIn();
  const id = projectId(formData);
  const status = formData.get("status") === "closed" ? "closed" : "open";
  const back: Back = (error) => redirect(collabHref(id, { error }));
  await allow(perAccountBudget.collabWrite(user.id), back);

  const { data: ok, error } = await supabase.rpc("set_collab_status", { p_project_id: id, p_status: status });
  if (error || ok !== true) back("not_allowed");
  refresh();
  redirect(collabHref(id, { notice: status === "closed" ? "closed" : "reopened" }));
}

// ---------- Invite a person a member found (any member) ----------
export async function sendCollabInvite(formData: FormData) {
  const { supabase, user } = await signedIn();
  const id = projectId(formData);
  // Back to the same scout search, so the member can keep inviting from the list.
  const skills = scoutSkillsFromQuery(String(formData.get("skills") ?? ""));
  const back: Back = (error) => redirect(collabHref(id, { error, skills, scout: true, hash: "scout" }));

  const handle = parseHandle(formData.get("handle"));
  if (!handle) back("unknown");
  const note = parseInviteNote(formData.get("note"));
  if (!note.ok) back(note.error);
  await allow(perAccountBudget.collabInvite(user.id), back);

  const { data: result, error } = await supabase.rpc("send_collab_invite", {
    p_project_id: id,
    p_handle: handle,
    p_note: note.value,
  });
  if (error) back(collabErrorFromDb(error.code));
  const problem = inviteResultError(result);
  if (problem === "blocked") await logSecurityEvent({ type: "collab.blocked", actorId: user.id, details: { kind: "invite" } });
  if (problem) back(problem);
  refresh();
  redirect(collabHref(id, { notice: "invited", skills, scout: true, hash: "scout" }));
}

// ---------- Withdraw an invite (its sender, or the owner) ----------
export async function withdrawCollabInvite(formData: FormData) {
  const { supabase, user } = await signedIn();
  const id = projectId(formData);
  const invite = parseCollabId(String(formData.get("invite_id") ?? ""));
  const back: Back = (error) => redirect(collabHref(id, { error, hash: "invites" }));
  if (!invite) back("gone");
  await allow(perAccountBudget.collabWrite(user.id), back);

  const { data: ok, error } = await supabase.rpc("withdraw_collab_invite", { p_invite_id: invite });
  if (error || ok !== true) back("gone");
  refresh();
  redirect(collabHref(id, { notice: "withdrawn", hash: "invites" }));
}

// ---------- Answer an invite (the invitee) ----------
export async function respondCollabInvite(formData: FormData) {
  const { supabase, user } = await signedIn();
  const invite = parseCollabId(String(formData.get("invite_id") ?? ""));
  const accept = formData.get("answer") === "accept";
  const back: Back = (error) => redirect(myCollabsHref({ error }));
  if (!invite) back("gone");
  await allow(perAccountBudget.collabWrite(user.id), back);

  const { data: result, error } = await supabase.rpc("respond_collab_invite", { p_invite_id: invite, p_accept: accept });
  if (error) back(collabErrorFromDb(error.code));
  const problem = respondResultError(result);
  if (problem) back(problem);
  refresh();
  // Accepting takes you to the project you just joined; declining stays in the inbox.
  const project = parseCollabId(String(formData.get("project_id") ?? ""));
  if (accept && project) redirect(collabHref(project, { notice: "accepted" }));
  redirect(myCollabsHref({ notice: accept ? "accepted" : "declined" }));
}

// ---------- Leave (a member) / remove a member (the owner) ----------
export async function leaveCollab(formData: FormData) {
  const { supabase, user } = await signedIn();
  const id = projectId(formData);
  const back: Back = (error) => redirect(collabHref(id, { error }));
  await allow(perAccountBudget.collabWrite(user.id), back);

  const { data: ok, error } = await supabase.rpc("leave_collab", { p_project_id: id });
  if (error || ok !== true) back("not_allowed");
  refresh();
  redirect(myCollabsHref({ notice: "left" }));
}

export async function removeCollabMember(formData: FormData) {
  const { supabase, user } = await signedIn();
  const id = projectId(formData);
  const back: Back = (error) => redirect(collabHref(id, { error, hash: "members" }));
  const handle = parseHandle(formData.get("handle"));
  if (!handle) back("gone");
  await allow(perAccountBudget.collabWrite(user.id), back);

  const { data: ok, error } = await supabase.rpc("remove_collab_member", { p_project_id: id, p_handle: handle });
  if (error || ok !== true) back("not_allowed");
  refresh();
  redirect(collabHref(id, { notice: "removed", hash: "members" }));
}

// ---------- "Don't send me collab invites" ----------
export async function saveCollabInviteSetting(formData: FormData) {
  const { supabase, user } = await signedIn();
  const off = formData.get("invites_off") === "on";
  const back: Back = (error) => redirect(myCollabsHref({ error }));
  await allow(perAccountBudget.collabWrite(user.id), back);

  const { data: ok, error } = await supabase.rpc("set_my_collab_invites", { p_off: off });
  if (error || ok !== true) back("not_allowed");
  revalidatePath(myCollabsHref());
  redirect(myCollabsHref({ notice: off ? "invites_off" : "invites_on" }));
}

// ---------- The collab calendar (migration 0056) ----------
// Members add events; the person who added one, or the owner, edits or deletes it. The database
// checks all of that again (add_collab_event / update_collab_event / delete_collab_event), plus the
// language screen; these actions add the form checks, the budget and the redirect with a fixed code.

// The month the person was looking at (a hidden field), so they land back on it. Only YYYY-MM passes.
function monthFrom(formData: FormData): YearMonth | null {
  const m = /^(\d{4})-(\d{2})$/.exec(String(formData.get("month") ?? ""));
  if (!m) return null;
  const month = Number(m[2]);
  return month >= 1 && month <= 12 ? { year: Number(m[1]), month } : null;
}

export async function addCollabEvent(formData: FormData) {
  const { supabase, user } = await signedIn();
  const id = projectId(formData);
  const month = monthFrom(formData);
  const back: (error: EventErrorCode) => never = (error) => redirect(collabCalendarHref(id, { error, month }));

  const parsed = parseEventForm((name) => formData.get(name), new Date());
  if (!parsed.ok) back(parsed.error);
  if (!(await takeBudget(perAccountBudget.collabEvent(user.id)))) back("rate_limited");

  const { title, startsAt, endsAt, location, details } = parsed.value;
  const { data: eventId, error } = await supabase.rpc("add_collab_event", {
    p_project_id: id,
    p_title: title,
    p_starts_at: startsAt,
    p_ends_at: endsAt,
    p_location: location,
    p_details: details,
  });
  if (error) {
    await logRefusal(user.id, "add_collab_event", error.code);
    back(eventErrorFromDb(error.code));
  }
  if (typeof eventId !== "string") {
    // No error and no id: the language screen refused the text (it recorded the attempt).
    await logSecurityEvent({ type: "collab.blocked", actorId: user.id, details: { kind: "event" } });
    back("blocked");
  }
  refresh();
  redirect(collabCalendarHref(id, { notice: "added", month: monthOfInstant(startsAt) }));
}

export async function updateCollabEvent(formData: FormData) {
  const { supabase, user } = await signedIn();
  const id = projectId(formData);
  const eventId = parseCollabId(String(formData.get("event_id") ?? ""));
  if (!eventId) redirect(collabCalendarHref(id, { error: "gone" }));
  const back: (error: EventErrorCode) => never = (error) => redirect(editEventHref(id, eventId, error));

  // The current start (read again from the database, never from the form) may be in the past; it is
  // accepted unchanged, so notes on an event that already started can still be fixed.
  const { data: rows } = await supabase.rpc("get_collab_event_for_edit", { p_event_id: eventId });
  const current = ((rows ?? []) as { starts_at: string }[])[0];
  if (!current) redirect(collabCalendarHref(id, { error: "not_allowed" }));

  const parsed = parseEventForm((name) => formData.get(name), new Date(), current.starts_at);
  if (!parsed.ok) back(parsed.error);
  if (!(await takeBudget(perAccountBudget.collabEvent(user.id)))) back("rate_limited");

  const { title, startsAt, endsAt, location, details } = parsed.value;
  const { data: ok, error } = await supabase.rpc("update_collab_event", {
    p_event_id: eventId,
    p_title: title,
    p_starts_at: startsAt,
    p_ends_at: endsAt,
    p_location: location,
    p_details: details,
  });
  if (error) back(eventErrorFromDb(error.code));
  if (ok === null) {
    await logSecurityEvent({ type: "collab.blocked", actorId: user.id, details: { kind: "event" } });
    back("blocked");
  }
  if (ok !== true) back("not_allowed");
  refresh();
  redirect(collabCalendarHref(id, { notice: "saved", month: monthOfInstant(startsAt) }));
}

export async function deleteCollabEvent(formData: FormData) {
  const { supabase, user } = await signedIn();
  const id = projectId(formData);
  const month = monthFrom(formData);
  const eventId = parseCollabId(String(formData.get("event_id") ?? ""));
  if (!eventId) redirect(collabCalendarHref(id, { error: "gone", month }));
  if (!(await takeBudget(perAccountBudget.collabEvent(user.id)))) redirect(collabCalendarHref(id, { error: "rate_limited", month }));

  const { data: ok, error } = await supabase.rpc("delete_collab_event", { p_event_id: eventId });
  if (error || ok !== true) redirect(collabCalendarHref(id, { error: "not_allowed", month }));
  refresh();
  redirect(collabCalendarHref(id, { notice: "deleted", month }));
}

// "Email me reminders about my collab events" (email topic 'collab_reminders', opt-in). Uses the
// existing owner-only set_my_email_preference (migration 0035), which writes for auth.uid() alone.
export async function saveCollabReminderSetting(formData: FormData) {
  const { supabase, user } = await signedIn();
  const on = formData.get("collab_reminders") === "on";
  if (!(await takeBudget(perAccountBudget.collabEvent(user.id)))) redirect(myCollabsHref({ error: "rate_limited" }));
  const { error } = await supabase.rpc("set_my_email_preference", { p_topic: "collab_reminders", p_subscribed: on });
  if (error) redirect(myCollabsHref({ error: "failed" }));
  revalidatePath(myCollabsHref());
  redirect(`${myCollabsHref()}?event_notice=${on ? "reminders_on" : "reminders_off"}#reminders`);
}
