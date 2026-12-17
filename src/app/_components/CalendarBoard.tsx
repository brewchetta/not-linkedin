"use client";

// The calendar's filter form, month switcher, month grid and event list, as one Client Component.
//
// WHY a client component? The project's default is Server Components, but the owner asked that
// clicking Previous / Next does NOT reload the page. So this component keeps the current month in
// state; on a click it asks the `loadCalendarMonth` Server Action for that month's events and redraws
// the grid in place (the rest of the page, the nav bar and the scroll position stay put).
//
// It still works WITHOUT JavaScript: Previous / Next / Today are real links (`href`) to the same page
// with `?month=...`, and the filter box is a plain GET form. The click handler only steps in when
// JavaScript is running, and leaves ctrl/cmd/middle-clicks (open in a new tab) alone.
//
// The address bar is kept up to date with history.pushState, so a month can be bookmarked and the
// browser's Back button walks back through the months (the popstate listener below).
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useTransition, type MouseEvent } from "react";
import { threadHref } from "@/lib/board";
import {
  EVENT_TYPES,
  EVENT_TYPE_KEYS,
  MAX_FILTER_LENGTH,
  WEEKDAY_NAMES,
  buildMonthGrid,
  calendarHref,
  currentMonth,
  dateKeyInZone,
  eventsInMonth,
  formatEventWhen,
  formatTime,
  groupByDay,
  isEventType,
  monthKey,
  monthTitle,
  parseMonthParam,
  shiftMonth,
  type CalendarEvent,
  type CalendarFilters,
  type YearMonth,
} from "@/lib/calendar";
import { dayHref } from "@/lib/calendar-day";
import { GOING_TAG, goingFirst, soonestFirst } from "@/lib/going";
import { loadCalendarMonth } from "../calendar-actions";

// How many events one day box lists before saying "+N more" (the full list is under the grid).
const EVENTS_PER_DAY_BOX = 3;

const typeLabel = (type: string) => (isEventType(type) ? EVENT_TYPES[type].label : "Event");

export default function CalendarBoard({
  initialMonth,
  initialEvents,
  filters,
}: {
  initialMonth: YearMonth;
  initialEvents: CalendarEvent[];
  filters: CalendarFilters;
}) {
  const [month, setMonth] = useState(initialMonth);
  const [events, setEvents] = useState(initialEvents);
  const [failed, setFailed] = useState(false);
  // `pending` is true while a month is being fetched (the grid is dimmed, not replaced by a spinner,
  // so the page doesn't jump).
  const [pending, startTransition] = useTransition();

  // Months already fetched, so going back to one is instant. The page's own first month is in it.
  // (A month someone else adds an event to won't show until a reload: the price of not refetching.)
  const cache = useRef(new Map<string, CalendarEvent[]>([[monthKey(initialMonth), initialEvents]]));
  // Only the LATEST click may update the screen: if you click Next twice quickly, the first answer
  // arriving late must not overwrite the second.
  const latest = useRef(0);

  const goTo = useCallback(
    (target: YearMonth, push: boolean) => {
      const key = monthKey(target);
      const ticket = ++latest.current;
      setFailed(false);
      if (push) window.history.pushState(null, "", calendarHref(target, filters));
      const cached = cache.current.get(key);
      if (cached) {
        setMonth(target);
        setEvents(cached);
        return;
      }
      startTransition(async () => {
        const result = await loadCalendarMonth(key, { types: filters.types, industry: filters.industry, skill: filters.skill });
        if (ticket !== latest.current) return; // a newer click took over
        if (result.ok) {
          cache.current.set(key, result.events);
          setMonth(target);
          setEvents(result.events);
        } else {
          // Keep showing the old month and say so; the Previous / Next links still work as plain links.
          setFailed(true);
        }
      });
    },
    [filters],
  );

  // The browser's Back / Forward buttons: read the month from the address and show it.
  useEffect(() => {
    const onPop = () => {
      const params = new URLSearchParams(window.location.search);
      goTo(parseMonthParam(params.get("month"), new Date()), false);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [goTo]);

  // A click on a month link: do it in place, unless the person wants a new tab / window.
  const onNavClick = (target: YearMonth) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    goTo(target, true);
  };

  const byDay = groupByDay(events);
  const weeks = buildMonthGrid(month);
  // The list under the grid is a plain agenda, soonest first by DATE AND TIME (owner, Dec 17 2026): events I signed
  // up for are marked "You're going" but are not moved to the top. (The grid boxes and the day view still put them first.)
  const monthEvents = soonestFirst(eventsInMonth(byDay, month));
  const hasFilters = filters.types.length > 0 || filters.industry !== "" || filters.skill !== "";
  const today = currentMonth(new Date());

  return (
    <>
      {/* Filters: a plain GET form, so it works without JavaScript. It sends the month being viewed. */}
      <form method="get" action="/happy-hour/calendar" className="card mt-8 space-y-4 p-5" aria-label="Filter events">
        <input type="hidden" name="month" value={monthKey(month)} />
        <fieldset className="m-0 border-0 p-0">
          <legend className="eyebrow mb-2 text-muted">Type of event</legend>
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
            <label htmlFor="cal-industry" className="eyebrow block text-muted">Industry</label>
            <input id="cal-industry" name="industry" type="search" maxLength={MAX_FILTER_LENGTH} defaultValue={filters.industry} placeholder="e.g. Healthcare" className="search-field w-full" />
          </div>
          <div>
            <label htmlFor="cal-skill" className="eyebrow block text-muted">Skill</label>
            <input id="cal-skill" name="skill" type="search" maxLength={MAX_FILTER_LENGTH} defaultValue={filters.skill} placeholder="e.g. SQL" className="search-field w-full" />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <button type="submit" className="btn">Filter</button>
          {hasFilters && <Link href={calendarHref(month)}>Clear filters</Link>}
        </div>
      </form>

      <nav aria-label="Month" className="mt-8 flex flex-wrap items-center gap-4">
        <Link href={calendarHref(shiftMonth(month, -1), filters)} onClick={onNavClick(shiftMonth(month, -1))} aria-label="Previous month">← Previous</Link>
        {/* aria-live: a screen reader hears the new month when it changes. */}
        <h2 className="m-0 text-3xl" aria-live="polite">{monthTitle(month)}</h2>
        <Link href={calendarHref(shiftMonth(month, 1), filters)} onClick={onNavClick(shiftMonth(month, 1))} aria-label="Next month">Next →</Link>
        <Link href={calendarHref(today, filters)} onClick={onNavClick(today)} className="ml-auto">Today</Link>
      </nav>
      {failed && <p role="alert" className="alert mt-4">Couldn&apos;t load that month. Please try again.</p>}

      {/* Dimmed while the next month loads. */}
      <div className={pending ? "opacity-60 transition-opacity" : "transition-opacity"} aria-busy={pending}>
        {/* The grid is for wide screens; on a phone seven columns would be unreadable, so the list below does the work. */}
        <div className="mt-4 hidden overflow-x-auto sm:block" role="table" aria-label={`${monthTitle(month)} calendar`}>
          <div role="row" className="grid grid-cols-7">
            {WEEKDAY_NAMES.map((name) => (
              <div key={name} role="columnheader" className="eyebrow border border-line/30 p-2 text-muted">
                {name.slice(0, 3)}
              </div>
            ))}
          </div>
          {weeks.map((week, i) => (
            <div key={i} role="row" className="grid grid-cols-7">
              {week.map((cell) => {
                // Inside a day box my own events come first, so the "+N more" cut never hides them.
                const dayEvents = goingFirst(byDay[cell.key] ?? []);
                return (
                  <div key={cell.key} role="cell" className={`min-h-28 border border-line/30 p-1.5 ${cell.inMonth ? "" : "opacity-50"}`}>
                    {/* The date opens that day's full list (the day view). aria-label says which day. */}
                    <p className="eyebrow m-0">
                      <Link href={dayHref(cell.key, filters)} aria-label={`Open ${cell.key}`} className="text-muted">
                        {cell.day}
                      </Link>
                    </p>
                    <ul className="m-0 mt-1 list-none space-y-1 p-0">
                      {dayEvents.slice(0, EVENTS_PER_DAY_BOX).map((e) => (
                        // An event I signed up for: a marker-highlighted block with main-colour text, the words
                        // "You're going" and a thick left edge, so it is obvious without relying on colour.
                        <li
                          key={e.event_id}
                          className={`m-0 text-xs leading-tight ${e.i_am_going ? "border-l-4 border-line bg-highlight p-1 text-fg" : ""}`}
                        >
                          {e.i_am_going && <span className="block font-mono font-bold uppercase">{GOING_TAG}</span>}
                          <Link href={threadHref(e.thread_id)} className={`break-words ${e.i_am_going ? "text-fg hover:text-fg" : ""}`}>
                            <span className="font-mono">{formatTime(e.starts_at)}</span> {e.title}
                          </Link>
                          <span className={`block ${e.i_am_going ? "text-fg" : "text-muted"}`}>{typeLabel(e.event_type)}</span>
                        </li>
                      ))}
                      {dayEvents.length > EVENTS_PER_DAY_BOX && (
                        <li className="m-0 text-xs">
                          <Link href={dayHref(cell.key, filters)}>+{dayEvents.length - EVENTS_PER_DAY_BOX} more (open the day)</Link>
                        </li>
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
              <li key={e.event_id} className={`card p-4 ${e.i_am_going ? "" : ""}`}>
                <p className="eyebrow m-0 text-muted">
                  {e.i_am_going && <span className="tag mr-2">{GOING_TAG}</span>}
                  <span className={e.i_am_going ? "tag-quiet mr-2 px-1" : "tag mr-2"}>{typeLabel(e.event_type)}</span>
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
                {/* The day view shows this event with all its details and the signup button. */}
                <p className="m-0 mt-2 text-sm">
                  <Link href={`${dayHref(dateKeyInZone(e.starts_at) ?? "", filters)}#event-${e.event_id}`}>See this day</Link>
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
