// The details of one calendar event, with its reminder button (and an Archive button for the
// organizer). Used on the event's discussion thread page. A Server Component: the buttons are
// plain <form>s bound to Server Actions (src/app/calendar-actions.ts), so they work without JavaScript.
import Link from "next/link";
import { ARCHIVE_NOTE } from "@/lib/board";
import {
  EVENT_TYPES,
  REMINDER_NOTE,
  calendarHref,
  capacityLabel,
  formatEventWhen,
  isEventType,
  monthOfInstant,
  type CalendarEvent,
} from "@/lib/calendar";
import { archiveEvent, setEventReminder } from "../calendar-actions";
import EventSignup from "./EventSignup";

const SMALL_BUTTON =
  "ml-0 cursor-pointer border-2 border-bone bg-transparent px-2 py-0.5 font-mono text-xs font-bold normal-case tracking-normal text-bone hover:bg-bone hover:text-ink";

export default function EventBox({
  event,
  from,
  signupError,
  signupNotice,
}: {
  event: CalendarEvent;
  from: "thread" | "calendar";
  // Fixed codes from the page's address (`signup_error` / `signup_notice`), handed to the signup box.
  signupError?: string;
  signupNotice?: string;
}) {
  const typeLabel = isEventType(event.event_type) ? EVENT_TYPES[event.event_type].label : "Event";
  const wantReminder = event.i_am_subscribed ? "off" : "on";
  return (
    <section aria-label="Event details" className="panel mb-6 max-w-3xl space-y-3 p-5">
      <p className="label-mono m-0 text-muted">
        <span className="tag mr-2">{typeLabel}</span>
        {formatEventWhen(event.starts_at, event.ends_at)}
      </p>
      <dl className="m-0 grid gap-x-6 gap-y-1 text-base sm:grid-cols-[auto_1fr]">
        <dt className="label-mono text-muted">Where</dt>
        <dd className="m-0">
          {event.location ?? (event.is_online ? "Online" : "Not given")}
          {event.location && event.is_online ? " (and online)" : ""}
        </dd>
        <dt className="label-mono text-muted">Organizer</dt>
        <dd className="m-0">
          <Link href={`/p/${event.organizer_handle}`}>{event.organizer_name}</Link>
        </dd>
        <dt className="label-mono text-muted">Places</dt>
        <dd className="m-0">{capacityLabel(event.capacity)}</dd>
        {event.industry && (
          <>
            <dt className="label-mono text-muted">Industry</dt>
            <dd className="m-0">
              <Link href={calendarHref(null, { types: [], industry: event.industry, skill: "" })}>{event.industry}</Link>
            </dd>
          </>
        )}
        {event.skills.length > 0 && (
          <>
            <dt className="label-mono text-muted">Skills</dt>
            <dd className="m-0 flex flex-wrap gap-2">
              {event.skills.map((skill) => (
                <Link key={skill} className="chip" href={calendarHref(null, { types: [], industry: "", skill })}>
                  {skill}
                </Link>
              ))}
            </dd>
          </>
        )}
      </dl>

      <div className="flex flex-wrap items-center gap-3">
        <form action={setEventReminder}>
          <input type="hidden" name="event_id" value={event.event_id} />
          <input type="hidden" name="thread_id" value={event.thread_id} />
          <input type="hidden" name="from" value={from} />
          <input type="hidden" name="want" value={wantReminder} />
          <button type="submit" className={SMALL_BUTTON}>
            {event.i_am_subscribed ? "Stop reminders for this event" : "Remind me about this event"}
          </button>
        </form>
        <Link href={calendarHref(monthOfInstant(event.starts_at))}>See it on the calendar</Link>
      </div>
      {/* One-click signup (migration 0033). It asks the database for the counts itself and draws nothing for
          event types that take no signups. Its buttons return to this thread page. */}
      <EventSignup
        eventId={event.event_id}
        eventType={event.event_type}
        startsAt={event.starts_at}
        endsAt={event.ends_at}
        back={`/happy-hour/t/${event.thread_id}`}
        error={signupError}
        notice={signupNotice}
      />
      <p className="m-0 text-sm text-muted">{REMINDER_NOTE} Only you can see which events you follow.</p>

      {event.i_am_organizer && (
        <form action={archiveEvent}>
          <input type="hidden" name="event_id" value={event.event_id} />
          <button type="submit" className={SMALL_BUTTON}>
            Archive this event
          </button>
          <span className="ml-3 text-sm text-muted">{ARCHIVE_NOTE}</span>
        </form>
      )}
    </section>
  );
}
