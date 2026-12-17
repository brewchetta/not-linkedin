// The calendar's DAY view: every event on one day (Eastern time), each with far more detail than
// the month grid shows: the full description, the time span and length, where, who organizes it,
// industry and skills, how many places are left with the one-click signup, and a link to its
// discussion thread.
//
// A Server Component, like the month page: the day is in the address (`/day/2026-12-23`, plus the
// same `?type=&industry=&skill=` filters the month uses), so it works without JavaScript, the back
// button works and a day can be bookmarked or shared. Data comes from get_calendar_events
// (migration 0032), asked for exactly this day's window; the database only returns events whose
// thread is visible and tells the viewer only their OWN reminder state.
import Link from "next/link";
import { notFound } from "next/navigation";
import { threadHref } from "@/lib/board";
import {
  CALENDAR_HOME,
  EVENT_TYPES,
  capacityLabel,
  calendarHref,
  dateKeyInZone,
  formatEventWhen,
  isEventType,
  parseFilters,
  type CalendarEvent,
} from "@/lib/calendar";
import { dayHref, dayQueryArgs, dayTitle, durationLabel, eventCountLabel, eventsOnDay, monthOfDay, parseDayParam, shiftDay } from "@/lib/calendar-day";
import { GOING_TAG, goingFirst } from "@/lib/going";
import { annotateGoing } from "../../../../signup-data";
import EventSignup from "../../../../_components/EventSignup";
import { firstParam, getViewer } from "../../../shared";
import HappyHourColumns from "@/app/_components/HappyHourColumns";

const typeLabel = (type: string) => (isEventType(type) ? EVENT_TYPES[type].label : "Event");

export default async function CalendarDayPage({ params, searchParams }: PageProps<"/happy-hour/calendar/day/[date]">) {
  const { date } = await params;
  // A made-up or impossible date (2026-02-30) is a plain 404; nothing reaches the database.
  const key = parseDayParam(date);
  if (!key) notFound();
  const query = await searchParams;
  const filters = parseFilters(query);
  const args = dayQueryArgs(key, filters);
  if (!args) notFound();
  const { supabase } = await getViewer();
  const { data } = await supabase.rpc("get_calendar_events", args);
  // Mark my signups (one query), then put them first: my events, then the rest, each soonest first.
  const events = goingFirst(eventsOnDay(await annotateGoing((data ?? []) as CalendarEvent[]), key));

  const month = monthOfDay(key);
  const todayKey = dateKeyInZone(new Date().toISOString());
  const here = dayHref(key, filters); // the signup buttons return here
  const signupError = firstParam(query.signup_error);
  const signupNotice = firstParam(query.signup_notice);

  return (
    <HappyHourColumns>
      <p className="relative z-10 m-0">
        <Link href="/happy-hour">Happy Hour</Link> / <Link href={CALENDAR_HOME}>Calendar</Link> / {key}
      </p>
      <h1 className="mt-4">{dayTitle(key)}</h1>
      <p className="m-0 text-muted">
        {eventCountLabel(events.length)}. Times are US Eastern.
      </p>

      <nav aria-label="Day" className="mt-6 flex flex-wrap items-center gap-4">
        <Link href={dayHref(shiftDay(key, -1), filters)} aria-label="Previous day">← Previous day</Link>
        <Link href={dayHref(shiftDay(key, 1), filters)} aria-label="Next day">Next day →</Link>
        {todayKey && todayKey !== key && <Link href={dayHref(todayKey, filters)}>Today</Link>}
        <Link href={calendarHref(month, filters)} className="ml-auto">
          Back to the month
        </Link>
      </nav>

      {events.length === 0 ? (
        <p className="mt-8">
          Nothing is scheduled for this day{filters.types.length || filters.industry || filters.skill ? " with these filters" : ""}.{" "}
          <Link href={CALENDAR_HOME + "/new"}>Add an event</Link>.
        </p>
      ) : (
        <ol className="m-0 mt-8 list-none space-y-6 p-0">
          {events.map((e) => {
            const length = durationLabel(e.starts_at, e.ends_at);
            return (
              // An event I signed up for gets a thick inner outline AND the words "You're going", so it
              // never relies on colour alone. (An outline drawn inside the card, because the worker card's
              // torn edge is cut with clip-path, which would cut off anything drawn outside it.)
              <li
                key={e.event_id}
                id={`event-${e.event_id}`}
                className={`card m-0 max-w-3xl space-y-3 p-5 ${e.i_am_going ? "outline-[3px] outline-offset-[-9px] outline-line outline-solid" : ""}`}
              >
                <p className="eyebrow m-0 text-muted">
                  {e.i_am_going && <span className="tag mr-2">{GOING_TAG}</span>}
                  <span className={e.i_am_going ? "tag-quiet mr-2 px-1" : "tag mr-2"}>{typeLabel(e.event_type)}</span>
                  {formatEventWhen(e.starts_at, e.ends_at)}
                  {length && ` (${length})`}
                  {e.i_am_subscribed && <span className="tag-quiet ml-2 px-1">reminder on</span>}
                </p>
                <h2 className="m-0 text-3xl">
                  <Link href={threadHref(e.thread_id)}>{e.title}</Link>
                </h2>
                {/* The whole description, with the organizer's line breaks kept. React escapes it, so it is plain text. */}
                <p className="m-0 max-w-prose whitespace-pre-line">{e.description}</p>
                <dl className="m-0 grid gap-x-6 gap-y-1 text-base sm:grid-cols-[auto_1fr]">
                  <dt className="eyebrow text-muted">Where</dt>
                  <dd className="m-0">
                    {e.location ?? (e.is_online ? "Online" : "Not given")}
                    {e.location && e.is_online ? " (and online)" : ""}
                  </dd>
                  <dt className="eyebrow text-muted">Organizer</dt>
                  <dd className="m-0">
                    <Link href={`/p/${e.organizer_handle}`}>{e.organizer_name}</Link>
                  </dd>
                  <dt className="eyebrow text-muted">Places</dt>
                  <dd className="m-0">{capacityLabel(e.capacity)}</dd>
                  {e.industry && (
                    <>
                      <dt className="eyebrow text-muted">Industry</dt>
                      <dd className="m-0">{e.industry}</dd>
                    </>
                  )}
                  {e.skills.length > 0 && (
                    <>
                      <dt className="eyebrow text-muted">Skills</dt>
                      <dd className="m-0 flex flex-wrap gap-2">
                        {e.skills.map((skill) => (
                          <Link key={skill} className="chip" href={calendarHref(month, { types: [], industry: "", skill })}>
                            {skill}
                          </Link>
                        ))}
                      </dd>
                    </>
                  )}
                </dl>

                {/* One-click signup (migration 0033). It draws nothing for event types that take no signups. */}
                <EventSignup
                  eventId={e.event_id}
                  eventType={e.event_type}
                  startsAt={e.starts_at}
                  endsAt={e.ends_at}
                  back={`${here}#event-${e.event_id}`}
                  error={signupError}
                  notice={signupNotice}
                />

                <p className="m-0">
                  <Link href={threadHref(e.thread_id)}>Open the discussion thread →</Link>
                </p>
              </li>
            );
          })}
        </ol>
      )}
    </HappyHourColumns>
  );
}
