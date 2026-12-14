"use server";

// Server Actions for the Happy Hour community calendar (migration 0032): add an event, switch an
// event reminder on or off, archive your own event, and the private "tell me about events that
// match my skills" opt-in.
//
// Why Server Actions and plain <form>s? The project's convention (see CLAUDE.md): data changes go
// through Server Actions and the forms work without JavaScript. After an action we redirect, and a
// problem is reported with a fixed `?error=<code>` that the page turns into words (the words live in
// src/lib/calendar.ts), never with free text in the address.
//
// Where the rules live: the DATABASE decides who may do what (banned accounts, the language screen,
// which events are visible, whose subscription is whose). The actions add friendly early validation,
// per-account rate limits and security logging.
//
// NO EMAIL IS SENT from here: reminder subscriptions and the skill opt-in only save a choice.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget, type BudgetSpec } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { annotateGoing } from "./signup-data";
import { BOARD_HOME, parseBoardId, threadHref } from "@/lib/board";
import {
  CALENDAR_HOME,
  calendarErrorFromDb,
  calendarHref,
  calendarQueryArgs,
  parseEventForm,
  parseEventId,
  parseFilters,
  parseMonthParam,
  type CalendarEvent,
  type CalendarErrorCode,
  type CalendarNoticeCode,
} from "@/lib/calendar";

// Everything every action needs first: a signed-in caller. The user id comes from the SESSION,
// never from the form.
async function signedIn() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect("/login");
  return { supabase, user: data.user };
}

// Every Happy Hour page may now show different data (the calendar, the thread's event box).
function refresh() {
  revalidatePath(BOARD_HOME, "layout");
}

const str = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim();

// A refused write worth a log line: a banned account trying again, or a request the form can't make.
async function logRefusal(userId: string, subject: string, dbCode: string | undefined) {
  if (dbCode === "NL001" || dbCode === "42501") {
    await logSecurityEvent({ type: "access.denied", actorId: userId, subject, details: { code: dbCode } });
  }
}

type Back = (error: CalendarErrorCode) => never;

async function allow(spec: BudgetSpec, back: Back) {
  if (!(await takeBudget(spec))) back("rate_limited");
}

// ---------- Add an event ----------
// One database function makes the board thread, its first post, the event and its skills in ONE
// transaction (create_event). It also runs the language screen and returns NULL when it blocks.
export async function createEvent(formData: FormData) {
  const { supabase, user } = await signedIn();
  // Explicit `never` type so TypeScript knows the code after `if (!ok) back(...)` only runs on success.
  const back: Back = (error) => redirect(`${CALENDAR_HOME}/new?error=${error}`);

  const parsed = parseEventForm((name) => formData.get(name), new Date());
  if (!parsed.ok) back(parsed.error);
  const e = parsed.value;

  // Checked BEFORE the database call, so a refused event costs nothing (and spam is slowed).
  await allow(perAccountBudget.eventCreate(user.id), back);

  const { data: eventId, error } = await supabase.rpc("create_event", {
    p_event_type: e.eventType,
    p_title: e.title,
    p_description: e.description,
    p_starts_at: e.startsAt,
    p_ends_at: e.endsAt,
    p_location: e.location,
    p_is_online: e.isOnline,
    p_industry: e.industry,
    p_skill_names: e.skillNames,
    p_capacity: e.capacity,
  });
  if (error || typeof eventId !== "string") {
    await logRefusal(user.id, "create_event", error?.code);
    // No error but no id: the language screen refused the text (migration 0029). Nothing was saved.
    if (!error) await logSecurityEvent({ type: "board.post_blocked", actorId: user.id, details: { kind: "thread" } });
    back(error ? calendarErrorFromDb(error.code) : "blocked");
  }
  // The actor and the type only: never the title, text, skills or place.
  await logSecurityEvent({ type: "calendar.event_created", actorId: user.id, details: { type: e.eventType } });
  refresh();

  // Send the person to the new event's discussion page (it shows the event box). We only have the
  // event id, so ask for events starting at exactly that minute (a narrow query) to find its thread.
  const { data: rows } = await supabase.rpc("get_calendar_events", {
    p_from: e.startsAt,
    p_to: new Date(Date.parse(e.startsAt) + 60_000).toISOString(),
    p_types: null, p_industry: null, p_skill: null, p_thread_id: null,
  });
  const created = ((rows ?? []) as { event_id: string; thread_id: string }[]).find((r) => r.event_id === eventId);
  redirect(created ? threadHref(created.thread_id) : CALENDAR_HOME);
}

// ---------- Reminder on / off ----------
// `want` is "on" or anything else (= off). The database function is idempotent, so a double click
// is harmless. `from` says where to go back to: "calendar" or the event's thread page.
export async function setEventReminder(formData: FormData) {
  const { supabase, user } = await signedIn();
  const eventId = parseEventId(str(formData, "event_id"));
  if (!eventId) redirect(CALENDAR_HOME);
  const threadId = parseBoardId(str(formData, "thread_id"));
  const want = str(formData, "want") === "on";

  // Where to return: the thread page when the form came from there, else the calendar. The path is
  // built here from a validated uuid, never copied from the form.
  const go: (extra: { error?: CalendarErrorCode; notice?: CalendarNoticeCode }) => never = (extra) => {
    if (threadId && str(formData, "from") === "thread") {
      const qs = extra.error ? `calendar_error=${extra.error}` : `calendar_notice=${extra.notice}`;
      redirect(`${threadHref(threadId)}?${qs}`);
    }
    redirect(calendarHref(null, undefined, extra));
  };

  if (!(await takeBudget(perAccountBudget.eventReminder(user.id)))) go({ error: "rate_limited" });

  const { error } = await supabase.rpc("set_event_reminder", { p_event_id: eventId, p_subscribe: want });
  if (error) {
    await logRefusal(user.id, "set_event_reminder", error.code);
    go({ error: calendarErrorFromDb(error.code) });
  }
  // Deliberately NOT logged: who follows what is private.
  refresh();
  go({ notice: want ? "reminder_on" : "reminder_off" });
}

// ---------- Archive your own event ----------
export async function archiveEvent(formData: FormData) {
  const { supabase, user } = await signedIn();
  const eventId = parseEventId(str(formData, "event_id"));
  if (!eventId) redirect(CALENDAR_HOME);

  const { error } = await supabase.rpc("archive_my_event", { p_event_id: eventId });
  if (error) {
    await logRefusal(user.id, "archive_my_event", error.code);
    redirect(calendarHref(null, undefined, { error: calendarErrorFromDb(error.code) }));
  }
  await logSecurityEvent({ type: "calendar.event_archived", actorId: user.id });
  refresh();
  redirect(calendarHref(null, undefined, { notice: "archived" }));
}

// ---------- "Tell me about events that match my skills" (private opt-in) ----------
// Saves the flag with the owner-only RPC (people.notify_skill_events has no column grant, so there
// is no other way to write or read it). The checkbox sends "on" when ticked. NOT logged: like
// is_job_seeking, this choice is private. A company's call changes nothing (no people row).
export async function saveSkillAlertOptIn(formData: FormData) {
  const { supabase } = await signedIn();
  const optIn = formData.get("notify_skill_events") === "on";
  const { error } = await supabase.rpc("set_my_notify_skill_events", { opt_in: optIn });
  if (error) redirect(calendarHref(null, undefined, { error: "failed" }));
  refresh();
  redirect(calendarHref(null, undefined, { notice: optIn ? "alerts_on" : "alerts_off" }));
}

// ---------- Switch month without reloading the page ----------
// Called by the calendar page's client component (src/app/_components/CalendarBoard.tsx) when someone
// clicks Previous / Next / Today: it fetches ONE month and returns the events, and the page redraws
// the grid in place. A Server Action rather than a fetch from the browser, so the database is still only
// reached from our server with the person's own session (the RPC returns nothing to a signed-out caller).
//
// Everything arrives from the browser, so it is untrusted: the month text and the filters go through
// the same parsers as an address typed by hand (a bad month becomes "this month", unknown types are
// ignored, text is cleaned and cut). This is a READ, so it is not budgeted or logged.
export async function loadCalendarMonth(
  monthValue: unknown,
  filterInput: { types?: unknown; industry?: unknown; skill?: unknown },
): Promise<{ ok: true; events: CalendarEvent[] } | { ok: false }> {
  const { supabase } = await signedIn();
  const month = parseMonthParam(monthValue, new Date());
  const filters = parseFilters({
    type: Array.isArray(filterInput?.types) ? filterInput.types.filter((t): t is string => typeof t === "string") : [],
    industry: typeof filterInput?.industry === "string" ? filterInput.industry : undefined,
    skill: typeof filterInput?.skill === "string" ? filterInput.skill : undefined,
  });
  const { data, error } = await supabase.rpc("get_calendar_events", calendarQueryArgs(month, filters));
  if (error) return { ok: false };
  // Mark the viewer's own signups (one query) so the in-place month switch highlights them too.
  return { ok: true, events: await annotateGoing((data ?? []) as CalendarEvent[]) };
}
