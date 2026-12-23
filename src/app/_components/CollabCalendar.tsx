// The calendar inside a collab project's page (migration 0056), shown to MEMBERS only.
//
// Two views, like the community calendar:
//   * from the `sm` breakpoint up: a month grid (Previous / Next are plain links with `?month=`,
//     followed by the client router, so the page doesn't reload), and the agenda;
//   * on phones: ONLY the agenda (a month grid of seven columns is unreadable on a phone).
// The agenda is `CollabAgenda` below: the page places it in a row with "Scout for skills" and the
// waiting invites, so this component draws the heading, the add form and the month grid.
//
// A Server Component with plain forms bound to Server Actions, so it works without JavaScript. The
// "Add an event" form is inside a native <details>, so it takes no room until someone opens it.
import Link from "next/link";
import {
  WEEKDAY_NAMES,
  buildMonthGrid,
  dateKeyInZone,
  formatEventWhen,
  formatTime,
  monthTitle,
  shiftMonth,
  type YearMonth,
} from "@/lib/calendar";
import {
  AGENDA_DAYS,
  MAX_EVENT_DETAILS,
  MAX_EVENT_LOCATION,
  MAX_EVENT_TITLE,
  collabCalendarHref,
  editEventHref,
  eventByline,
  eventsByDay,
  type CollabEventRow,
} from "@/lib/collab-calendar";
import { addCollabEvent, deleteCollabEvent } from "../collab-actions";
import ConfirmAction from "./ConfirmAction";
import ShowToast from "@/app/_components/ShowToast";

// How many events one day box lists before saying "+N more" (the agenda has them all).
const EVENTS_PER_DAY_BOX = 3;

export default function CollabCalendar({
  projectId,
  month,
  todayKey,
  monthEvents,
  agenda,
  error,
  notice,
}: {
  projectId: string;
  month: YearMonth;
  todayKey: string;
  monthEvents: CollabEventRow[];
  agenda: CollabEventRow[];
  error: string | null;
  notice: string | null;
}) {
  const byDay = eventsByDay(monthEvents);
  const inAgenda = new Set(agenda.map((e) => e.id));
  const monthParam = `${month.year}-${String(month.month).padStart(2, "0")}`;

  return (
    <section id="calendar" aria-labelledby="calendar-heading" className="mt-10">
      {/* Centred (owner, Dec 22 2026): the heading and its note sit in the middle of the column; `mx-auto` centres the
          note's 42rem box, `text-center` its lines. */}
      <h2 id="calendar-heading" className="text-center text-2xl">Collab calendar</h2>
      <p className="mx-auto mt-0 max-w-2xl text-center text-sm text-fg-soft">
        Only members can see this calendar. Any member can add an event; the person who added it, or the collab&apos;s owner,
        can change or delete it. Times are Eastern time.
      </p>
      {/* Results of the last calendar action pop up as toasts (Toaster.tsx); each <ShowToast> removes its code. */}
      <ShowToast kind="error" text={error} clear={["event_error"]} />
      <ShowToast kind="notice" text={notice} clear={["event_notice"]} />

      <details className="card mt-4 p-4">
        <summary className="cursor-pointer font-bold">Add an event</summary>
        <EventFields action={addCollabEvent} projectId={projectId} month={monthParam} submitLabel="Add event" />
      </details>

      {/* Month grid: tablets and desktops only. */}
      <div className="hidden sm:block">
        {/* Centred (owner, Dec 22 2026): three columns, an empty one on the left the same width as the one holding
            "Today" on the right, so Previous / month / Next sit exactly in the middle of the calendar. */}
        <nav aria-label="Month" className="mt-8 grid grid-cols-[1fr_auto_1fr] items-center gap-4">
          <span aria-hidden="true" />
          <div className="flex items-center gap-4">
            <Link href={collabCalendarHref(projectId, { month: shiftMonth(month, -1) })} aria-label="Previous month" scroll={false}>
              ← Previous
            </Link>
            <h3 className="m-0 text-center text-2xl" aria-live="polite">{monthTitle(month)}</h3>
            <Link href={collabCalendarHref(projectId, { month: shiftMonth(month, 1) })} aria-label="Next month" scroll={false}>
              Next →
            </Link>
          </div>
          <Link href={collabCalendarHref(projectId)} className="justify-self-end" scroll={false}>Today</Link>
        </nav>
        <div className="mt-4 overflow-x-auto" role="table" aria-label={`${monthTitle(month)} collab calendar`}>
          <div role="row" className="grid grid-cols-7 gap-1">
            {WEEKDAY_NAMES.map((d) => (
              <span key={d} role="columnheader" className="eyebrow px-1 text-muted">{d.slice(0, 3)}</span>
            ))}
          </div>
          {buildMonthGrid(month).map((week) => (
            <div key={week[0].key} role="row" className="grid grid-cols-7 gap-1">
              {week.map((cell) => {
                const events = byDay[cell.key] ?? [];
                return (
                  <div
                    key={cell.key}
                    role="cell"
                    // One border class per state (two competing ones would leave the winner to CSS order). Today
                    // also says "(today)" in words for screen readers, so the border is never the only signal.
                    className={`min-h-24 p-1 ${cell.key === todayKey ? "border-4 border-line" : cell.inMonth ? "border-2 border-line/40" : "border-2 border-line/15 text-muted"}`}
                  >
                    <span className="block text-sm font-bold">
                      {cell.day}
                      {cell.key === todayKey && <span className="sr-only"> (today)</span>}
                    </span>
                    <ul className="m-0 list-none space-y-1 p-0">
                      {events.slice(0, EVENTS_PER_DAY_BOX).map((e) => (
                        <li key={e.id} className="m-0 text-sm leading-tight">
                          {/* In the agenda below: jump to its card. Past or far-off events aren't in the agenda, so
                              they link to their edit page where that is allowed, and are plain text otherwise. */}
                          {inAgenda.has(e.id) ? (
                            <a href={`#collab-event-${e.id}`}>{formatTime(e.starts_at)} {e.title}</a>
                          ) : e.can_edit ? (
                            <Link href={editEventHref(projectId, e.id)}>{formatTime(e.starts_at)} {e.title}</Link>
                          ) : (
                            <>{formatTime(e.starts_at)} {e.title}</>
                          )}
                        </li>
                      ))}
                    </ul>
                    {events.length > EVENTS_PER_DAY_BOX && (
                      <span className="block text-sm">+{events.length - EVENTS_PER_DAY_BOX} more</span>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// The agenda ("Coming up"): the next AGENDA_DAYS days with every detail and the Edit / Delete buttons
// (shown only where the database says `can_edit`). Every screen size shows it; on phones it is the whole
// calendar. A separate component (owner, Dec 22 2026) so the page can put it in one row with "Scout for
// skills" and the waiting invites (3 columns on desktop, 2 on tablets). The event cards keep the
// `collab-event-<id>` anchors the month grid and the side panel link to.
export function CollabAgenda({ projectId, agenda, month }: { projectId: string; agenda: CollabEventRow[]; month: YearMonth }) {
  const monthParam = `${month.year}-${String(month.month).padStart(2, "0")}`;
  return (
    <section aria-labelledby="agenda-heading" className="min-w-0">
      <h2 id="agenda-heading" className="mt-0 text-2xl">Coming up (next {AGENDA_DAYS} days)</h2>
      {agenda.length === 0 ? (
        <p>No events coming up. Add one above.</p>
      ) : (
        <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0">
          {agenda.map((e) => (
            <li key={e.id} id={`collab-event-${e.id}`} className="card m-0 grid grid-cols-1 gap-2 p-4">
              <p className="eyebrow m-0 text-muted">{formatEventWhen(e.starts_at, e.ends_at)}</p>
              <h3 className="m-0 text-xl">{e.title}</h3>
              {e.location && <p className="m-0"><span className="font-bold">Where:</span> {e.location}</p>}
              {/* Plain text with its line breaks kept; React escapes it like any text. */}
              {e.details && <p className="m-0 whitespace-pre-line">{e.details}</p>}
              {eventByline(e) && <p className="m-0 text-sm text-fg-soft">{eventByline(e)}</p>}
              {e.can_edit && (
                <div className="flex flex-wrap items-start gap-3">
                  <Link href={editEventHref(projectId, e.id)} className="btn-secondary">Edit</Link>
                  <ConfirmAction
                    action={deleteCollabEvent}
                    label="Delete"
                    warning={`"${e.title}" will be removed from the collab calendar for every member. This can't be undone.`}
                    confirmLabel="Yes, delete the event"
                  >
                    <input type="hidden" name="project_id" value={projectId} />
                    <input type="hidden" name="event_id" value={e.id} />
                    <input type="hidden" name="month" value={monthParam} />
                  </ConfirmAction>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// The fields of the add / edit form, shared by this component and the edit page. Times are typed as
// Eastern wall-clock time (datetime-local has no zone); the Server Action turns them into instants.
export function EventFields({
  action,
  projectId,
  month,
  submitLabel,
  eventId,
  initial,
}: {
  action: (formData: FormData) => void | Promise<void>;
  projectId: string;
  month?: string;
  submitLabel: string;
  eventId?: string;
  initial?: { title: string; startsAt: string; endsAt: string; location: string; details: string };
}) {
  return (
    // Centred and wide (owner, Dec 22 2026): it fills the card up to 56rem, so the two time boxes sit side by side
    // with room to spare. `w-full` + `mx-auto` keeps it centred when the card is wider than that.
    <form action={action} className="mx-auto mt-4 grid w-full max-w-4xl grid-cols-1 gap-4">
      <input type="hidden" name="project_id" value={projectId} />
      {eventId && <input type="hidden" name="event_id" value={eventId} />}
      {month && <input type="hidden" name="month" value={month} />}
      <label className="grid grid-cols-1 gap-1">
        <span className="font-bold">Title</span>
        <input name="title" required minLength={3} maxLength={MAX_EVENT_TITLE} defaultValue={initial?.title ?? ""} />
      </label>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <label className="grid grid-cols-1 gap-1">
          <span className="font-bold">Starts (Eastern time)</span>
          <input type="datetime-local" name="starts_at" required defaultValue={initial?.startsAt ?? ""} />
        </label>
        <label className="grid grid-cols-1 gap-1">
          <span className="font-bold">Ends (optional)</span>
          <input type="datetime-local" name="ends_at" defaultValue={initial?.endsAt ?? ""} />
        </label>
      </div>
      <label className="grid grid-cols-1 gap-1">
        <span className="font-bold">Where (optional)</span>
        <span className="text-sm text-fg-soft">A place, or &ldquo;Video call&rdquo;. Only members see it.</span>
        <input name="location" maxLength={MAX_EVENT_LOCATION} defaultValue={initial?.location ?? ""} />
      </label>
      <label className="grid grid-cols-1 gap-1">
        <span className="font-bold">Details (optional)</span>
        <textarea name="details" rows={4} maxLength={MAX_EVENT_DETAILS} defaultValue={initial?.details ?? ""} />
      </label>
      <div>
        <button type="submit" className="btn">{submitLabel}</button>
      </div>
    </form>
  );
}

// The Eastern date key of "now", for the "today" outline. Kept here so the page passes one value.
export function todayKeyNow(): string {
  return dateKeyInZone(new Date().toISOString()) ?? "";
}
