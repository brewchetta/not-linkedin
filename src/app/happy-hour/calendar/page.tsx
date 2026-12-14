// The Happy Hour community calendar: a month grid of events (workshops, volunteering, office hours,
// collabs, career events), with filters by type, industry and skill.
//
// A Server Component. Everything is in the address (`?month=2026-12&type=workshop&skill=SQL`), so
// it works without JavaScript, the back button works and a filtered view can be bookmarked. The
// filter form is a plain GET form for the same reason.
//
// Data comes from get_calendar_events (migration 0032): it only returns events whose discussion
// thread is visible, and tells each viewer only their OWN reminder state (never who else follows an event).
import Link from "next/link";
import { threadHref } from "@/lib/board";
import {
  EVENT_TYPES,
  EVENT_TYPE_KEYS,
  MAX_FILTER_LENGTH,
  NEW_EVENT_HREF,
  SKILL_ALERT_NOTE,
  WEEKDAY_NAMES,
  buildMonthGrid,
  calendarErrorMessage,
  calendarHref,
  calendarNoticeMessage,
  formatEventWhen,
  formatTime,
  groupByDay,
  isEventType,
  monthKey,
  monthTitle,
  monthWindow,
  parseFilters,
  parseMonthParam,
  shiftMonth,
  typesParam,
  type CalendarEvent,
} from "@/lib/calendar";
import { saveSkillAlertOptIn } from "../../calendar-actions";
import { getViewer } from "../shared";

// How many events one day box lists before saying "+N more" (the full list is under the grid).
const EVENTS_PER_DAY_BOX = 3;

const typeLabel = (type: string) => (isEventType(type) ? EVENT_TYPES[type].label : "Event");

export default async function CalendarPage({ searchParams }: PageProps<"/happy-hour/calendar">) {
  const query = await searchParams;
  const { supabase, isCompany } = await getViewer();

  const now = new Date();
  const month = parseMonthParam(query.month, now);
  const filters = parseFilters(query);
  const window = monthWindow(month);

  const { data } = await supabase.rpc("get_calendar_events", {
    p_from: window.from,
    p_to: window.to,
    p_types: typesParam(filters),
    p_industry: filters.industry || null,
    p_skill: filters.skill || null,
    p_thread_id: null,
  });
  const events = (data ?? []) as CalendarEvent[];
  const byDay = groupByDay(events);
  const weeks = buildMonthGrid(month);
  const thisMonthKey = monthKey(month);
  // The list under the grid shows just this month's events (the grid also shows a few days of the
  // neighbouring months, which are greyed).
  const monthEvents = Object.keys(byDay)
    .filter((key) => key.startsWith(thisMonthKey))
    .sort()
    .flatMap((key) => byDay[key]);

  // The private skill-alert opt-in is for people only (companies have no people row). Read through the owner-only RPC.
  let skillAlerts = false;
  if (!isCompany) {
    const { data: flag } = await supabase.rpc("get_my_notify_skill_events");
    skillAlerts = flag === true;
  }

  const error = calendarErrorMessage(typeof query.error === "string" ? query.error : undefined);
  const notice = calendarNoticeMessage(typeof query.notice === "string" ? query.notice : undefined);
  const hasFilters = filters.types.length > 0 || filters.industry !== "" || filters.skill !== "";

  return (
    <>
      <p className="relative z-10 m-0">
        <Link href="/happy-hour">Happy Hour</Link> / Calendar
      </p>
      <h1 className="mt-4">Community calendar</h1>
      <p className="max-w-2xl">
        Workshops, volunteering, office hours and more. Every event has its own discussion thread on the board. Times are US Eastern.
      </p>
      <p className="m-0">
        <Link href={NEW_EVENT_HREF} className="btn-punk">Add an event</Link>
      </p>

      {error && <p role="alert" className="alert-punk mt-6">{error}</p>}
      {notice && <p role="status" className="tag mt-6">{notice}</p>}

      {/* Filters: a plain GET form, so it works without JavaScript. The month is kept in a hidden field. */}
      <form method="get" action="/happy-hour/calendar" className="panel mt-8 space-y-4 p-5" aria-label="Filter events">
        <input type="hidden" name="month" value={thisMonthKey} />
        <fieldset className="m-0 border-0 p-0">
          <legend className="label-mono mb-2 text-muted">Type of event</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {EVENT_TYPE_KEYS.map((key) => (
              <label key={key} className="flex items-center gap-2">
                <input type="checkbox" name="type" value={key} defaultChecked={filters.types.includes(key)} /> {EVENT_TYPES[key].label}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="cal-industry" className="label-mono block text-muted">Industry</label>
            <input id="cal-industry" name="industry" type="search" maxLength={MAX_FILTER_LENGTH} defaultValue={filters.industry} placeholder="e.g. Healthcare" className="w-full" />
          </div>
          <div>
            <label htmlFor="cal-skill" className="label-mono block text-muted">Skill</label>
            <input id="cal-skill" name="skill" type="search" maxLength={MAX_FILTER_LENGTH} defaultValue={filters.skill} placeholder="e.g. SQL" className="w-full" />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <button type="submit" className="btn-punk">Filter</button>
          {hasFilters && <Link href={calendarHref(month)}>Clear filters</Link>}
        </div>
      </form>

      <nav aria-label="Month" className="mt-8 flex flex-wrap items-center gap-4">
        <Link href={calendarHref(shiftMonth(month, -1), filters)} aria-label="Previous month">← Previous</Link>
        <h2 className="m-0 text-3xl">{monthTitle(month)}</h2>
        <Link href={calendarHref(shiftMonth(month, 1), filters)} aria-label="Next month">Next →</Link>
        <Link href={calendarHref(null, filters)} className="ml-auto">Today</Link>
      </nav>

      {/* The grid is for wide screens; on a phone seven columns would be unreadable, so the list below does the work. */}
      <div className="mt-4 hidden overflow-x-auto sm:block" role="table" aria-label={`${monthTitle(month)} calendar`}>
        <div role="row" className="grid grid-cols-7">
          {WEEKDAY_NAMES.map((name) => (
            <div key={name} role="columnheader" className="label-mono border border-bone/30 p-2 text-muted">
              {name.slice(0, 3)}
            </div>
          ))}
        </div>
        {weeks.map((week, i) => (
          <div key={i} role="row" className="grid grid-cols-7">
            {week.map((cell) => {
              const dayEvents = byDay[cell.key] ?? [];
              return (
                <div key={cell.key} role="cell" className={`min-h-28 border border-bone/30 p-1.5 ${cell.inMonth ? "" : "opacity-50"}`}>
                  <p className="label-mono m-0 text-muted">{cell.day}</p>
                  <ul className="m-0 mt-1 list-none space-y-1 p-0">
                    {dayEvents.slice(0, EVENTS_PER_DAY_BOX).map((e) => (
                      <li key={e.event_id} className="m-0 text-xs leading-tight">
                        <Link href={threadHref(e.thread_id)} className="break-words">
                          <span className="font-mono">{formatTime(e.starts_at)}</span> {e.title}
                        </Link>
                        <span className="block text-muted">{typeLabel(e.event_type)}</span>
                      </li>
                    ))}
                    {dayEvents.length > EVENTS_PER_DAY_BOX && (
                      <li className="m-0 text-xs text-muted">+{dayEvents.length - EVENTS_PER_DAY_BOX} more (see list)</li>
                    )}
                  </ul>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <h2 className="mt-10 text-3xl">Events in {monthTitle(month)}</h2>
      {monthEvents.length === 0 ? (
        <p>{hasFilters ? "No events match these filters this month." : "No events this month yet."}</p>
      ) : (
        <ul className="m-0 list-none space-y-4 p-0">
          {monthEvents.map((e) => (
            <li key={e.event_id} className="panel p-4">
              <p className="label-mono m-0 text-muted">
                <span className="tag mr-2">{typeLabel(e.event_type)}</span>
                {formatEventWhen(e.starts_at, e.ends_at)}
                {e.i_am_subscribed && <span className="tag-quiet ml-2 px-1">reminder on</span>}
              </p>
              <h3 className="m-0 mt-1 text-2xl">
                <Link href={threadHref(e.thread_id)}>{e.title}</Link>
              </h3>
              <p className="m-0 mt-1 text-sm text-muted">
                {[e.location ?? (e.is_online ? "Online" : null), e.industry, e.skills.length ? e.skills.join(", ") : null, e.organizer_name]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </li>
          ))}
        </ul>
      )}

      {/* The private opt-in. People only: only they have skills to match. */}
      {!isCompany && (
        <form action={saveSkillAlertOptIn} className="panel mt-10 max-w-2xl space-y-2 p-5">
          <h2 className="m-0 text-2xl">Events that match your skills</h2>
          <label className="flex items-center gap-2">
            <input type="checkbox" name="notify_skill_events" defaultChecked={skillAlerts} /> Tell me about new events that match my skills
          </label>
          <p className="m-0 text-sm text-muted">{SKILL_ALERT_NOTE}</p>
          <button type="submit" className="btn-punk">Save</button>
        </form>
      )}
    </>
  );
}
