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
import { Breadcrumb } from "../../../../_components/Breadcrumb";

const typeLabel = (type: string) => (isEventType(type) ? EVENT_TYPES[type].label : "Event");

// The tab title is the day itself (WCAG 2.4.2), e.g. "Tuesday, December 22". An impossible date gets a generic
// title, and the page 404s.
export async function generateMetadata({ params }: PageProps<"/happy-hour/calendar/day/[date]">) {
  const { date } = await params;
  const key = parseDayParam(date);
  return { title: key ? `Events on ${dayTitle(key)}` : "Calendar day" };
}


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
  const here = dayHref(key, filters); // the signup buttons return here
  const signupError = firstParam(query.signup_error);
  const signupNotice = firstParam(query.signup_notice);

  return (
    <HappyHourColumns>
      <Breadcrumb className="relative z-10 m-0" items={[{ label: "Happy Hour", href: "/happy-hour" }, { label: "Calendar", href: CALENDAR_HOME }, { label: key }]} />
      <h1 className="mt-4">{dayTitle(key)}</h1>
      <p className="m-0 text-muted">
        {eventCountLabel(events.length)}. Times are US Eastern.
      </p>

      {/* Phones (owner, Dec 18 2026): "Previous day" and "Tomorrow" share ONE line (the wrapper is a no-wrap row,
          the two links pushed to the edges); "Back to the month" moves below the event cards
          (owner, Dec 18 2026; the "Today" link was taken out). From `sm` up the wrapper is `contents` (it disappears) and the three links sit in
          one wrapping row as before, with the long name "Next day". The link's name is whichever of the two words is showing. */}
      <nav aria-label="Day" className="mt-6 flex flex-wrap items-center gap-4">
        <div className="flex w-full items-center justify-between gap-4 sm:contents">
          {/* No aria-label here: the visible words are the accessible name, so speech-control users can say what they
              see ("click Tomorrow"). An aria-label of "Next day" did not contain the visible "Tomorrow" (WCAG 2.5.3).
              The arrows are decoration (`aria-hidden`), and the links are 44px tall to tap (2.5.8). */}
          <Link href={dayHref(shiftDay(key, -1), filters)} className="inline-flex min-h-11 items-center gap-1">
            <span aria-hidden="true">←</span> Previous day
          </Link>
          <Link href={dayHref(shiftDay(key, 1), filters)} className="inline-flex min-h-11 items-center gap-1">
            <span className="sm:hidden">Tomorrow</span>
            <span className="hidden sm:inline">Next day</span> <span aria-hidden="true">→</span>
          </Link>
        </div>
        {/* On phones this link is not here but BELOW the event cards (see the end of the page). */}
        <Link href={calendarHref(month, filters)} className="hidden sm:ml-auto sm:inline">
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
              // Phones: the card content is stacked and centred (across and, with the taller card, down); `sm:` restores the left-aligned block.
              // An event I signed up for gets a thick inner outline AND the words "You're going", so it
              // never relies on colour alone. (An outline drawn inside the card, because the worker card's
              // torn edge is cut with clip-path, which would cut off anything drawn outside it.)
              <li
                key={e.event_id}
                id={`event-${e.event_id}`}
                className={`card m-0 flex max-w-3xl flex-col items-center justify-evenly gap-4 p-5 text-center max-sm:min-h-[52svh] sm:block sm:space-y-3 sm:text-left ${e.i_am_going ? "outline-[3px] outline-offset-[-9px] outline-line outline-solid" : ""}`}
              >
                <p className="eyebrow m-0 flex flex-col items-center gap-2 text-muted sm:block">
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
                {/* Phones: `mt-4` on each label (Where, Organizer, ...) puts a little air before every section; none before the first, and none from `sm` up. */}
                <dl className="m-0 grid w-full justify-items-center gap-x-6 gap-y-1 text-base sm:w-auto sm:grid-cols-[auto_1fr] sm:justify-items-start">
                  <dt className="eyebrow mt-4 text-muted first:mt-0 sm:mt-0">Where</dt>
                  <dd className="m-0">
                    {e.location ?? (e.is_online ? "Online" : "Not given")}
                    {e.location && e.is_online ? " (and online)" : ""}
                  </dd>
                  <dt className="eyebrow mt-4 text-muted first:mt-0 sm:mt-0">Organizer</dt>
                  <dd className="m-0">
                    <Link href={`/p/${e.organizer_handle}`}>{e.organizer_name}</Link>
                  </dd>
                  <dt className="eyebrow mt-4 text-muted first:mt-0 sm:mt-0">Places</dt>
                  <dd className="m-0">{capacityLabel(e.capacity)}</dd>
                  {e.industry && (
                    <>
                      <dt className="eyebrow mt-4 text-muted first:mt-0 sm:mt-0">Industry</dt>
                      <dd className="m-0">{e.industry}</dd>
                    </>
                  )}
                  {e.skills.length > 0 && (
                    <>
                      <dt className="eyebrow mt-4 text-muted first:mt-0 sm:mt-0">Skills</dt>
                      <dd className="m-0 flex flex-wrap justify-center gap-2 sm:justify-start">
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

      {/* Phones only: the way back to the month, below the events (on larger screens it is in the row at the top). */}
      <p className="mt-8 text-center sm:hidden">
        <Link href={calendarHref(month, filters)}>Back to the month</Link>
      </p>
    </HappyHourColumns>
  );
}
