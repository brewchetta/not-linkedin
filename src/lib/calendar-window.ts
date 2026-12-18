// The phone calendar's 14-day window (owner, Dec 18 2026): on a phone the community calendar shows two weeks of
// events at a time instead of a whole month, so the list is not overwhelming. The arrows step the window by 14
// days. Pure functions with no `@/` imports, so Node's test runner can import them.
import { dateKeyInZone, type CalendarEvent, type YearMonth } from "./calendar.ts";
import { monthOfDay, shiftDay } from "./calendar-day.ts";

export const WINDOW_DAYS = 14;

// The last day of the window that starts on `start` ("YYYY-MM-DD"): 13 days later, so the window holds 14 days.
export function windowEnd(start: string): string {
  return shiftDay(start, WINDOW_DAYS - 1);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const short = (key: string) => {
  const [, m, d] = key.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}`;
};

// "Dec 18 – Dec 31", the heading between the arrows. When the window crosses New Year the year is added to
// the end ("Dec 25 – Jan 7, 2027") so it is never ambiguous.
export function windowLabel(start: string): string {
  const end = windowEnd(start);
  const crossesYear = start.slice(0, 4) !== end.slice(0, 4);
  return `${short(start)} – ${short(end)}${crossesYear ? `, ${end.slice(0, 4)}` : ""}`;
}

// The one or two months (as YearMonth) the window touches: its first and last day's months.
export function windowMonths(start: string): YearMonth[] {
  const a = monthOfDay(start);
  const b = monthOfDay(windowEnd(start));
  return a.year === b.year && a.month === b.month ? [a] : [a, b];
}

// The events whose Eastern-time start date falls inside the window, soonest first. The same event arriving from
// two months' fetches (a month's fetch can include a few days either side) is listed once.
export function eventsInWindow(events: CalendarEvent[], start: string): CalendarEvent[] {
  const end = windowEnd(start);
  const seen = new Set<string>();
  const out: CalendarEvent[] = [];
  for (const e of events) {
    const key = dateKeyInZone(e.starts_at);
    // Date keys are zero-padded "YYYY-MM-DD", so comparing them as text is comparing them as dates.
    if (!key || key < start || key > end || seen.has(e.event_id)) continue;
    seen.add(e.event_id);
    out.push(e);
  }
  return out.sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
}
