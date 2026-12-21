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
import { useCallback, useEffect, useRef, useState, useTransition, type FormEvent, type MouseEvent } from "react";
import { LIVE_SEARCH_DEBOUNCE_MS } from "@/lib/live-search";
import { threadHref } from "@/lib/board";
import {
  EVENT_TYPES,
  EVENT_TYPE_KEYS,
  MAX_FILTER_LENGTH,
  WEEKDAY_NAMES,
  buildMonthGrid,
  calendarHref,
  parseFilters,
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
import { dayHref, dayTitle, shiftDay } from "@/lib/calendar-day";
import { eventsInWindow, windowLabel, windowMonths, WINDOW_DAYS } from "@/lib/calendar-window";
import { GOING_TAG, goingFirst, soonestFirst } from "@/lib/going";
import { loadCalendarMonth } from "../calendar-actions";

// How many events one day box lists before saying "+N more" (the full list is under the grid).
const EVENTS_PER_DAY_BOX = 3;

const typeLabel = (type: string) => (isEventType(type) ? EVENT_TYPES[type].label : "Event");

export default function CalendarBoard({
  initialMonth,
  initialEvents,
  filters: initialFilters,
}: {
  initialMonth: YearMonth;
  initialEvents: CalendarEvent[];
  filters: CalendarFilters;
}) {
  // The filters are STATE, not just a prop (live search): changing a box refetches in place, with no page
  // reload. The server gave us the first set (from the address); after that the form owns them.
  const [filters, setFilters] = useState(initialFilters);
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
  // Bumped whenever the filters change: an answer that was asked for under OLD filters must be thrown away.
  const epoch = useRef(0);
  // The latest month, for the debounced filter handler below (a timer closure would otherwise see an old one).
  const monthRef = useRef(month);
  useEffect(() => {
    monthRef.current = month;
  }, [month]);

  // ---------- Phone view: a 14-day window (owner, Dec 18 2026) ----------
  // On a phone the list shows two weeks at a time instead of a whole month, and the arrows step 14 days. `start`
  // is the window's first day ("YYYY-MM-DD"): today when today is in the month the page opened on, else that
  // month's first day. A window can touch two months, so the months it needs are fetched (once each) into the same
  // `cache` the month view uses; `tick` only exists to redraw when one arrives. Desktop never uses any of this.
  const [start, setStart] = useState(() => {
    const todayKey = dateKeyInZone(new Date().toISOString()) ?? `${monthKey(initialMonth)}-01`;
    return todayKey.startsWith(monthKey(initialMonth)) ? todayKey : `${monthKey(initialMonth)}-01`;
  });
  // The months the phone list can draw from, kept in state (not read from the `cache` ref) so React redraws when one arrives.
  const [phoneMonths, setPhoneMonths] = useState<Record<string, CalendarEvent[]>>({ [monthKey(initialMonth)]: initialEvents });
  // Months already asked for (so the effect never asks twice); the first month came with the page.
  const loadedKeys = useRef(new Set<string>([monthKey(initialMonth)]));
  const needed = windowMonths(start);
  const neededKey = needed.map(monthKey).join(",");
  useEffect(() => {
    for (const key of neededKey.split(",")) {
      if (loadedKeys.current.has(key)) continue;
      loadedKeys.current.add(key);
      const asked = epoch.current;
      startTransition(async () => {
        const result = await loadCalendarMonth(key, { types: filters.types, industry: filters.industry, skill: filters.skill });
        if (asked !== epoch.current) return; // the filters changed meanwhile: this answer is for the old ones
        if (result.ok) {
          cache.current.set(key, result.events);
          setPhoneMonths((m) => ({ ...m, [key]: result.events }));
        } else {
          loadedKeys.current.delete(key); // allow another try
          setFailed(true);
        }
      });
    }
  }, [neededKey, filters]);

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
      const asked = epoch.current;
      startTransition(async () => {
        const result = await loadCalendarMonth(key, { types: filters.types, industry: filters.industry, skill: filters.skill });
        if (ticket !== latest.current || asked !== epoch.current) return; // a newer click / filter change took over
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

  // ---------- Live filters ----------
  // Reads the filter form, and if the filters really changed: forget every cached month (they were fetched
  // under the old filters), refetch the month on screen, and update the address with `replaceState` (so the
  // filtered view can still be bookmarked, without one history entry per keystroke). The same
  // `parseFilters` the page uses cleans the values, so the browser and the server always agree.
  const formRef = useRef<HTMLFormElement>(null);
  const filterTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(filterTimer.current), []);
  const applyFilters = (next: CalendarFilters) => {
    if (JSON.stringify(next) === JSON.stringify(filters)) return;
    const asked = ++epoch.current;
    const ticket = ++latest.current;
    cache.current.clear();
    loadedKeys.current.clear();
    setPhoneMonths({}); // the phone effect refetches the months its window needs, under the new filters
    setFailed(false);
    setFilters(next);
    const target = monthRef.current;
    window.history.replaceState(null, "", calendarHref(target, next));
    startTransition(async () => {
      const result = await loadCalendarMonth(monthKey(target), { types: next.types, industry: next.industry, skill: next.skill });
      if (ticket !== latest.current || asked !== epoch.current) return;
      if (result.ok) {
        cache.current.set(monthKey(target), result.events);
        setEvents(result.events);
      } else {
        setFailed(true);
      }
    });
  };
  const readFilters = (): CalendarFilters => {
    const data = new FormData(formRef.current!);
    return parseFilters({
      type: data.getAll("type").filter((v): v is string => typeof v === "string"),
      industry: String(data.get("industry") ?? ""),
      skill: String(data.get("skill") ?? ""),
    });
  };
  const onFilterChange = (e: FormEvent<HTMLFormElement>) => {
    if ((e.nativeEvent as InputEvent).isComposing) return; // half-typed input-method text
    clearTimeout(filterTimer.current);
    // Ticking a box is one decision: apply at once. Typing waits for a pause.
    const instant = e.target instanceof HTMLInputElement && e.target.type === "checkbox";
    filterTimer.current = setTimeout(() => applyFilters(readFilters()), instant ? 0 : LIVE_SEARCH_DEBOUNCE_MS);
  };
  // The "Clear filters" button: empty the boxes, then apply.
  const clearFilters = () => {
    for (const el of Array.from(formRef.current!.elements)) {
      if (el instanceof HTMLInputElement && el.type === "checkbox") el.checked = false;
      else if (el instanceof HTMLInputElement && el.type === "search") el.value = "";
    }
    applyFilters(readFilters());
  };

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
  // The phone list: every cached month the window needs, cut down to the 14 days. `windowReady` is false while one
  // of its months is still on the way (the list is dimmed meanwhile, like the month view).
  const windowReady = needed.every((m) => monthKey(m) in phoneMonths);
  const windowEvents = eventsInWindow(needed.flatMap((m) => phoneMonths[monthKey(m)] ?? []), start);
  const todayKey = dateKeyInZone(new Date().toISOString()) ?? start;

  // One event card, shared by the month list (desktop) and the 14-day list (phones).
  const eventCard = (e: CalendarEvent) => (
    // Phones (owner, Dec 18 2026): the card's content is stacked (tags, time, title, details, link, one under the
    // other) and centred, and the card is about 50% taller than its text needs (`min-h-[52svh]`, ~420px on an 812px phone, with the
    // parts spread evenly down it, as on the watchlist cards); from `sm` up it is left-aligned running text as before.
    <li key={e.event_id} className="card flex min-h-[52svh] flex-col justify-evenly p-4 text-center sm:block sm:min-h-0 sm:text-left">
      <p className="eyebrow m-0 flex flex-col items-center gap-2 text-muted sm:block">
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
  );

  return (
    <>
      {/* Filters: a GET form, so it still works without JavaScript (it sends the month being viewed). With
          JavaScript the events update live as you tick or type (see applyFilters), with no page reload. */}
      <form
        ref={formRef}
        method="get"
        action="/happy-hour/calendar"
        className="card mt-8 space-y-4 p-5"
        aria-label="Filter events"
        onChange={onFilterChange}
        onSubmit={(e) => {
          e.preventDefault();
          clearTimeout(filterTimer.current);
          applyFilters(readFilters());
        }}
      >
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
          {hasFilters && <button type="button" className="btn-quiet" onClick={clearFilters}>Clear filters</button>}
        </div>
      </form>

      {/* Month switcher: tablets and desktops (from `sm`). Phones use the 14-day window nav further down. */}
      <nav aria-label="Month" className="mt-8 hidden flex-wrap items-center gap-4 sm:flex">
        <Link href={calendarHref(shiftMonth(month, -1), filters)} onClick={onNavClick(shiftMonth(month, -1))} aria-label="Previous month">← Previous</Link>
        {/* aria-live: a screen reader hears the new month when it changes. */}
        <h2 className="m-0 text-3xl" aria-live="polite">{monthTitle(month)}</h2>
        <Link href={calendarHref(shiftMonth(month, 1), filters)} onClick={onNavClick(shiftMonth(month, 1))} aria-label="Next month">Next →</Link>
        <Link href={calendarHref(today, filters)} onClick={onNavClick(today)} className="ml-auto">Today</Link>
      </nav>

      {/* Phones only: the 14-day window. The two arrows and the date range sit on ONE line that never wraps (the arrows
          are the visible text; their meaning is in `aria-label`), and "Today" is on its own line under it. */}
      <section aria-label="Next two weeks" className="sm:hidden">
        <div className="mt-8 flex items-center justify-between gap-2">
          <button type="button" aria-label="Previous 14 days" onClick={() => setStart(shiftDay(start, -WINDOW_DAYS))} className="h-11 w-11 flex-none p-0 text-xl">←</button>
          <h2 className="m-0 min-w-0 text-center text-xl" aria-live="polite">{windowLabel(start)}</h2>
          <button type="button" aria-label="Next 14 days" onClick={() => setStart(shiftDay(start, WINDOW_DAYS))} className="h-11 w-11 flex-none p-0 text-xl">→</button>
        </div>
        <p className="m-0 mt-3 text-center">
          <button type="button" onClick={() => setStart(todayKey)} className="btn-quiet">Today</button>
        </p>
        <div className={!windowReady || pending ? "opacity-60 transition-opacity" : "transition-opacity"} aria-busy={!windowReady || pending}>
          {windowEvents.length === 0 ? (
            <p className="text-center">{!windowReady ? "Loading…" : hasFilters ? "No events match these filters in these 14 days." : "No events in these 14 days."}</p>
          ) : (
            <ul className="m-0 mt-6 list-none space-y-4 p-0">{windowEvents.map(eventCard)}</ul>
          )}
        </div>
      </section>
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
                  <div key={cell.key} role="cell" className={`min-h-28 border border-line/30 p-1.5 ${cell.inMonth ? "" : "bg-fg/5"}`}>
                    {/* Days outside this month are told apart by a grey background, NOT by fading the cell: `opacity-50`
                        dropped the day link and the events to 2.13:1 contrast, below the 4.5:1 the site requires
                        (WCAG 1.4.3). The sr-only words say it in text too, so it is not colour alone (1.4.1). */}
                    {!cell.inMonth && <span className="sr-only">Outside this month: </span>}
                    {/* The date opens that day's full list (the day view). The accessible name is a full date
                        ("Open Wednesday, December 23, 2026") because the number alone means nothing to a screen reader;
                        it contains the visible number, as speech-control users need (WCAG 2.5.3). `min-h-6 min-w-6`
                        makes the target at least 24px square (WCAG 2.5.8). */}
                    <p className="eyebrow m-0">
                      <Link href={dayHref(cell.key, filters)} aria-label={`Open ${dayTitle(cell.key)}`} className="inline-flex min-h-6 min-w-6 items-center justify-center text-muted">
                        {cell.day}
                      </Link>
                    </p>
                    <ul className="m-0 mt-1 list-none space-y-1 p-0">
                      {dayEvents.slice(0, EVENTS_PER_DAY_BOX).map((e) => (
                        // An event I signed up for: a marker-highlighted block with main-colour text, the words
                        // "You're going" and a thick left edge, so it is obvious without relying on colour.
                        <li
                          key={e.event_id}
                          className={`m-0 text-sm leading-tight ${e.i_am_going ? "border-l-4 border-line bg-highlight p-1 text-fg" : ""}`}
                        >
                          {e.i_am_going && <span className="block font-mono font-bold uppercase">{GOING_TAG}</span>}
                          <Link href={threadHref(e.thread_id)} className={`inline-block py-0.5 break-words ${e.i_am_going ? "text-fg hover:text-fg" : ""}`}>
                            <span className="font-mono">{formatTime(e.starts_at)}</span> {e.title}
                          </Link>
                          <span className={`block ${e.i_am_going ? "text-fg" : "text-muted"}`}>{typeLabel(e.event_type)}</span>
                        </li>
                      ))}
                      {dayEvents.length > EVENTS_PER_DAY_BOX && (
                        <li className="m-0 text-sm">
                          <Link href={dayHref(cell.key, filters)} className="inline-block py-0.5">+{dayEvents.length - EVENTS_PER_DAY_BOX} more (open the day)</Link>
                        </li>
                      )}
                    </ul>
                  </div>
                );
              })}
            </div>
          ))}
        </div>

        {/* The month's list is for tablets and desktops; phones have the 14-day list above. */}
        <div className="hidden sm:block">
          <h2 className="mt-10 text-3xl">Events in {monthTitle(month)}</h2>
          {monthEvents.length === 0 ? (
            <p>{hasFilters ? "No events match these filters this month." : "No events this month yet."}</p>
          ) : (
            <ul className="m-0 list-none space-y-4 p-0">{monthEvents.map(eventCard)}</ul>
          )}
        </div>
      </div>
    </>
  );
}
