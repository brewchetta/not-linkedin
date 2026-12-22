// Shared rules for the calendar inside a collab project (migration 0056): members add events, the
// person who added one (or the project's owner) changes or deletes it, members see upcoming events
// in a side panel, and a daily morning run emails a reminder (opt-in, and only to the test allowlist
// for now, see collab-reminders-run.ts).
//
// Plain TypeScript with no `@/` or `server-only` imports (like collab.ts and calendar.ts), so the
// Server Actions, the pages and `npm test` all use the SAME rules. collab-calendar.test.ts reads
// migration 0056 to check the limits below equal the database's own. The database is the real
// gatekeeper (members only, who may edit, the language screen); this file gives friendly early
// answers, fixed messages, links, and the reminder email.
import { COLLAB_HOME } from "./collab.ts";
import { CALENDAR_TIME_ZONE, MAX_START_AHEAD_MS, START_SLACK_MS, dateKeyInZone, easternLocalToIso, formatEventWhen, type YearMonth } from "./calendar.ts";
import { cleanLine, cleanParagraphs } from "./clean-text.ts";
import { escapeHtml, safeHttpsUrl } from "./job-digest-email.ts";

// ---------- Limits (each equals a number in migration 0056) ----------
export const MIN_EVENT_TITLE = 3;
export const MAX_EVENT_TITLE = 80;
export const MAX_EVENT_LOCATION = 200;
export const MAX_EVENT_DETAILS = 1000;
export const MAX_EVENT_DAYS = 14; // an event may last at most two weeks
export const MAX_UPCOMING_EVENTS = 100; // add_collab_event answers 54000 at this many upcoming events
export const MAX_WINDOW_DAYS = 100; // get_collab_events refuses a longer window
// The in-app reminder: the side panel lists my collab events of the next week.
export const UPCOMING_PANEL_DAYS = 7;
// The agenda under the month grid (and the only view on phones): the next 60 days.
export const AGENDA_DAYS = 60;
// The reminder email: the run is once a day at 7:00 AM Eastern (vercel.json; the Hobby plan allows at
// most daily schedules), and lists events starting in the next 36 hours, so an event is reminded about
// the morning before it or, for one that starts before 7 PM, the same morning at the latest.
export const REMINDER_LEAD_HOURS = 36;

const DAY_MS = 24 * 60 * 60 * 1000;

// ---------- Fixed error and notice codes (travel in the URL; never free text) ----------
export const EVENT_ERRORS = {
  title: `Give the event a title of ${MIN_EVENT_TITLE} to ${MAX_EVENT_TITLE} characters.`,
  start: "Pick a start date and time (Eastern time) that is not in the past and at most two years ahead.",
  end: `The end must be after the start, and an event can last at most ${MAX_EVENT_DAYS} days.`,
  location: `The place can be at most ${MAX_EVENT_LOCATION} characters.`,
  details: `The details can be at most ${MAX_EVENT_DETAILS.toLocaleString("en-US")} characters.`,
  too_many: `This collab already has ${MAX_UPCOMING_EVENTS} upcoming events. Delete some before adding more.`,
  blocked:
    "That wasn't saved: it contains language that isn't allowed here. Please rewrite it. We keep a record of blocked attempts, and repeated attempts are reported to the site admins.",
  not_allowed: "Only members can add events, and only the person who added an event (or the collab's owner) can change or delete it.",
  rate_limited: "Too many changes just now. Please wait a little and try again.",
  gone: "That event is no longer available.",
  failed: "Sorry, something went wrong. Please try again.",
} as const;
export type EventErrorCode = keyof typeof EVENT_ERRORS;

export const EVENT_NOTICES = {
  added: "Event added to the collab calendar.",
  saved: "Event saved.",
  deleted: "Event deleted.",
  reminders_on: "Collab reminder emails are on.",
  reminders_off: "Collab reminder emails are off.",
} as const;
export type EventNotice = keyof typeof EVENT_NOTICES;

export function eventError(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(EVENT_ERRORS, code) ? EVENT_ERRORS[code as EventErrorCode] : null;
}
export function eventNotice(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(EVENT_NOTICES, code) ? EVENT_NOTICES[code as EventNotice] : null;
}

// A database error code (see the functions in migration 0056) as one of ours.
export function eventErrorFromDb(dbCode: string | undefined): EventErrorCode {
  switch (dbCode) {
    case "42501":
      return "not_allowed";
    case "23514":
      return "start"; // a time or length rule; our own checks run first, so this is a backstop
    case "54000":
      return "too_many";
    case "22P02":
      return "gone";
    default:
      return "failed";
  }
}

// What the reminder email setting says in the page, so nobody expects mail that won't come.
export const REMINDER_EMAIL_NOTE =
  "Reminder emails are in a private test: for now they only go to site staff, even if you switch them on.";

// ---------- Reading the add / edit form ----------
type FormGetter = (name: string) => FormDataEntryValue | null;

export type EventInput = { title: string; startsAt: string; endsAt: string | null; location: string | null; details: string | null };
export type EventParsed = { ok: true; value: EventInput } | { ok: false; error: EventErrorCode };

// Checks the form in the order a person reads it. `now` is a parameter so tests can fix the time.
// `keepStart` (editing): the event's current start, which may already be in the past; it is accepted
// unchanged, so notes on a past event can still be fixed. A NEW start must be in the allowed range.
export function parseEventForm(get: FormGetter, now: Date, keepStart?: string | null): EventParsed {
  const title = cleanLine(get("title"));
  const titleLength = Array.from(title).length;
  if (titleLength < MIN_EVENT_TITLE || titleLength > MAX_EVENT_TITLE) return { ok: false, error: "title" };

  const startsAt = easternLocalToIso(get("starts_at"));
  if (!startsAt) return { ok: false, error: "start" };
  const start = Date.parse(startsAt);
  const unchanged = typeof keepStart === "string" && Date.parse(keepStart) === start;
  if (!unchanged && (start < now.getTime() - START_SLACK_MS || start > now.getTime() + MAX_START_AHEAD_MS)) {
    return { ok: false, error: "start" };
  }

  // The end is optional: an empty box means "no end time".
  const endRaw = get("ends_at");
  let endsAt: string | null = null;
  if (typeof endRaw === "string" && endRaw.trim() !== "") {
    endsAt = easternLocalToIso(endRaw.trim());
    if (!endsAt) return { ok: false, error: "end" };
    const end = Date.parse(endsAt);
    if (end <= start || end > start + MAX_EVENT_DAYS * DAY_MS) return { ok: false, error: "end" };
  }

  const location = cleanLine(get("location"));
  if (Array.from(location).length > MAX_EVENT_LOCATION) return { ok: false, error: "location" };
  const details = cleanParagraphs(get("details"));
  if (Array.from(details).length > MAX_EVENT_DETAILS) return { ok: false, error: "details" };

  return { ok: true, value: { title, startsAt, endsAt, location: location || null, details: details || null } };
}

// The value an <input type="datetime-local"> needs to show an instant in Eastern time:
// "YYYY-MM-DDTHH:MM". The reverse of easternLocalToIso. "" for an unreadable time.
const localFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: CALENDAR_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
export function isoToEasternLocal(iso: string | null | undefined): string {
  const ms = typeof iso === "string" ? Date.parse(iso) : NaN;
  if (Number.isNaN(ms)) return "";
  const parts = localFormat.formatToParts(new Date(ms));
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}T${pick("hour")}:${pick("minute")}`;
}

// ---------- Links ----------
type CalendarLinkOpts = { month?: YearMonth | null; error?: EventErrorCode; notice?: EventNotice };

// The project page, opened at its calendar (optionally on a month, with a message). The codes use
// their own names (`event_error`, `event_notice`) so they never clash with the project page's own.
export function collabCalendarHref(projectId: string, opts: CalendarLinkOpts = {}): string {
  const q = new URLSearchParams();
  if (opts.month) q.set("month", `${opts.month.year}-${String(opts.month.month).padStart(2, "0")}`);
  if (opts.error) q.set("event_error", opts.error);
  if (opts.notice) q.set("event_notice", opts.notice);
  const s = q.toString();
  return `${COLLAB_HOME}/${projectId}${s ? `?${s}` : ""}#calendar`;
}

// One event's card in the project page's agenda (used by the side panel's links).
export function collabEventHref(projectId: string, eventId: string): string {
  return `${COLLAB_HOME}/${projectId}#collab-event-${eventId}`;
}

export function editEventHref(projectId: string, eventId: string, error?: EventErrorCode): string {
  return `${COLLAB_HOME}/${projectId}/events/${eventId}/edit${error ? `?event_error=${error}` : ""}`;
}

// ---------- Windows of time to ask the database for ----------
// The agenda: from an hour ago (an event that just started still shows) to AGENDA_DAYS ahead.
export function agendaWindow(now: Date): { from: string; to: string } {
  return {
    from: new Date(now.getTime() - 60 * 60 * 1000).toISOString(),
    to: new Date(now.getTime() + AGENDA_DAYS * DAY_MS).toISOString(),
  };
}

// The reminder run's window: events starting from now up to REMINDER_LEAD_HOURS ahead. An event is
// reminded about once (collab_reminder_sends), so the daily run sends each reminder the first morning
// the event falls inside the window.
export function reminderWindow(now: Date): { from: string; to: string } {
  return { from: now.toISOString(), to: new Date(now.getTime() + REMINDER_LEAD_HOURS * 60 * 60 * 1000).toISOString() };
}

// ---------- Rows the database returns ----------
export type CollabEventRow = {
  id: string;
  title: string;
  starts_at: string;
  ends_at: string | null;
  location: string | null;
  details: string | null;
  created_by_name: string | null;
  updated_by_name: string | null;
  updated_at: string;
  can_edit: boolean;
};
export type UpcomingCollabEvent = {
  event_id: string;
  project_id: string;
  project_title: string;
  title: string;
  starts_at: string;
  ends_at: string | null;
  location: string | null;
};

// Puts rows into Eastern-time days (by their start), keeping their order. A null-prototype object,
// so a day key can never collide with something inherited.
export function eventsByDay<T extends { starts_at: string }>(rows: T[]): Record<string, T[]> {
  const days: Record<string, T[]> = Object.create(null);
  for (const row of rows) {
    const key = dateKeyInZone(row.starts_at);
    if (key) (days[key] ??= []).push(row);
  }
  return days;
}

// "Added by Ada · changed by Ben" (only the parts we know; a changer equal to the adder is not repeated).
export function eventByline(row: Pick<CollabEventRow, "created_by_name" | "updated_by_name">): string {
  const parts: string[] = [];
  if (row.created_by_name) parts.push(`Added by ${row.created_by_name}`);
  if (row.updated_by_name && row.updated_by_name !== row.created_by_name) parts.push(`changed by ${row.updated_by_name}`);
  return parts.join(" · ");
}

// ---------- The reminder email ----------
export const REMINDER_SUBJECT = "Coming up in your collabs";

export type ReminderEmailInput = {
  displayName: string | null;
  events: Pick<UpcomingCollabEvent, "project_id" | "project_title" | "title" | "starts_at" | "ends_at" | "location">[];
  siteUrl: string | null | undefined;
  unsubscribeUrl: string;
  postalAddress: string | null;
};

// Subject, HTML and plain text. Every member-written value (titles, places, the name) goes through
// escapeHtml, and links are https only (safeHttpsUrl), so an event title can't inject markup or a link.
export function buildCollabReminderEmail(input: ReminderEmailInput): { subject: string; html: string; text: string } {
  const site = safeHttpsUrl(input.siteUrl ?? null);
  const unsubscribe = safeHttpsUrl(input.unsubscribeUrl);
  const hello = input.displayName ? `Hi ${input.displayName},` : "Hi,";
  const count = input.events.length;
  const intro = count === 1 ? "One of your collabs has an event coming up:" : `Your collabs have ${count} events coming up:`;

  const textLines = [hello, "", intro, ""];
  const items: string[] = [];
  for (const e of input.events) {
    const when = formatEventWhen(e.starts_at, e.ends_at);
    const link = site ? new URL(`${COLLAB_HOME}/${e.project_id}#calendar`, site).href : null;
    textLines.push(`- ${e.title} (${e.project_title})`, `  ${when}${e.location ? ` · ${e.location}` : ""}`);
    if (link) textLines.push(`  ${link}`);
    items.push(
      `<li style="margin:0 0 16px 0">` +
        `<strong>${escapeHtml(e.title)}</strong> <span style="color:#555">(${escapeHtml(e.project_title)})</span><br>` +
        `${escapeHtml(when)}${e.location ? ` &middot; ${escapeHtml(e.location)}` : ""}` +
        (link ? `<br><a href="${escapeHtml(link)}">Open the collab calendar</a>` : "") +
        `</li>`,
    );
  }
  textLines.push("", "You get this because you switched on collab reminder emails.");
  if (unsubscribe) textLines.push(`Stop these emails: ${unsubscribe}`);
  if (input.postalAddress) textLines.push(input.postalAddress);

  const html =
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#0B0B0B">` +
    `<p>${escapeHtml(hello)}</p><p>${escapeHtml(intro)}</p><ul style="padding-left:20px">${items.join("")}</ul>` +
    `<p style="font-size:14px;color:#555">You get this because you switched on collab reminder emails.` +
    (unsubscribe ? ` <a href="${escapeHtml(unsubscribe)}">Stop these emails</a>.` : "") +
    `</p>` +
    (input.postalAddress ? `<p style="font-size:14px;color:#555">${escapeHtml(input.postalAddress)}</p>` : "") +
    `</div>`;

  return { subject: REMINDER_SUBJECT, html, text: textLines.join("\n") };
}
