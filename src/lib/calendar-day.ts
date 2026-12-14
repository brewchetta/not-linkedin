// Rules for the calendar's DAY view (/happy-hour/calendar/day/YYYY-MM-DD): which day an address
// means, the exact window of time to ask the database for, and a few labels. Pure functions, no
// `@/` or `server-only` imports, so Node's test runner can import this file (calendar-day.test.ts).
//
// It lives beside src/lib/calendar.ts (which owns the month maths and the Eastern-time helpers) and
// reuses them, so the day view and the month grid always agree on where a day starts and ends.
import {
  CALENDAR_HOME,
  type CalendarFilters,
  type CalendarEvent,
  type YearMonth,
  dateKeyInZone,
  monthKey,
  easternLocalToIso,
  typesParam,
} from "./calendar.ts";

// A day is written "YYYY-MM-DD" (the same key the month grid uses for its boxes).
// Returns it when it is a REAL date between 2000 and 2100, otherwise null (a bad address then shows
// a "not found" page). `Date.UTC` rolls Feb 30 over to March 2, so we compare what we get back.
export function parseDayParam(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (year < 2000 || year > 2100) return null;
  const back = new Date(Date.UTC(year, month - 1, day));
  if (back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day) return null;
  return value;
}

const keyOf = (date: Date) =>
  `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;

// The day `delta` days away (negative = earlier), rolling over months and years. `key` must be a
// valid day (the page checks with parseDayParam first).
export function shiftDay(key: string, delta: number): string {
  const [y, m, d] = key.split("-").map(Number);
  return keyOf(new Date(Date.UTC(y, m - 1, d + delta)));
}

// The month a day belongs to, for the "back to the month" link.
export function monthOfDay(key: string): YearMonth {
  const [year, month] = key.split("-").map(Number);
  return { year, month };
}

// The exact span to ask the database for: from midnight at the START of the day to midnight at the
// start of the NEXT day, both read as Eastern wall-clock time and turned into UTC instants (the end is
// exclusive, like `p_to` in get_calendar_events). Done with easternLocalToIso, not "+24 hours", so a
// day with a daylight-saving change (23 or 25 hours long) still gets the right window.
// Midnight always exists in Eastern time (clocks change at 2 AM), so this does not return null for a
// valid day; if it ever did we return null and the page shows "not found".
export function dayWindow(key: string): { from: string; to: string } | null {
  const from = easternLocalToIso(`${key}T00:00`);
  const to = easternLocalToIso(`${shiftDay(key, 1)}T00:00`);
  return from && to ? { from, to } : null;
}

// The arguments of get_calendar_events for one day with the filters. Empty filters become null.
export function dayQueryArgs(key: string, filters: CalendarFilters) {
  const window = dayWindow(key);
  if (!window) return null;
  return {
    p_from: window.from,
    p_to: window.to,
    p_types: typesParam(filters),
    p_industry: filters.industry || null,
    p_skill: filters.skill || null,
    p_thread_id: null,
  };
}

// The events whose Eastern-time start date is `key`, soonest first (ties keep their input order,
// since Array.sort is stable). A second check on top of the database window, so an event can never
// show under the wrong day.
export function eventsOnDay(events: CalendarEvent[], key: string): CalendarEvent[] {
  return events
    .filter((e) => dateKeyInZone(e.starts_at) === key)
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// "Wednesday, December 23, 2026". Computed from the key itself (a calendar date has no time zone).
export function dayTitle(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${WEEKDAYS[weekday]}, ${MONTH_NAMES[m - 1]} ${d}, ${y}`;
}

// "No events", "1 event", "12 events".
export function eventCountLabel(count: number): string {
  if (count <= 0) return "No events";
  return count === 1 ? "1 event" : `${count} events`;
}

// How long an event lasts, in words: "45 min", "2 hours", "1 hr 30 min", "2 days". Null without an end
// time, or when the end is not after the start. Rounded DOWN to whole minutes.
export function durationLabel(startsAt: string, endsAt: string | null): string | null {
  if (!endsAt) return null;
  const start = Date.parse(startsAt);
  const end = Date.parse(endsAt);
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return null;
  const minutes = Math.floor((end - start) / 60_000);
  if (minutes < 1) return null;
  if (minutes < 60) return `${minutes} min`;
  if (minutes >= 24 * 60 && minutes % (24 * 60) === 0) {
    const days = minutes / (24 * 60);
    return days === 1 ? "1 day" : `${days} days`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (rest === 0) return hours === 1 ? "1 hour" : `${hours} hours`;
  return `${hours} hr ${rest} min`;
}

// The day view's address, keeping the filters (so previous / next day don't lose them). A notice or
// error from the signup box rides along as `signup_error` / `signup_notice` (added by the signup actions).
export function dayHref(key: string, filters: CalendarFilters = { types: [], industry: "", skill: "" }): string {
  const params = new URLSearchParams();
  for (const type of filters.types) params.append("type", type);
  if (filters.industry) params.set("industry", filters.industry);
  if (filters.skill) params.set("skill", filters.skill);
  const qs = params.toString();
  return `${CALENDAR_HOME}/day/${key}${qs ? `?${qs}` : ""}`;
}

// Re-exported so the page needs one import for "back to the month".
export { monthKey };
