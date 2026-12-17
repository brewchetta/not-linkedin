// "Events I'm going to": the pure rules for putting the viewer's own signups first on the calendar and
// for the "Your upcoming events" side panel. No database, no `@/` imports, so Node's test runner can
// import it (going.test.ts).
//
// WHERE THE DATA COMES FROM (no new migration): the existing RPC `get_my_signups()` (migration 0033)
// returns the caller's OWN upcoming, visible signups (newest 100 rows cap) in ONE query. The pages
// turn its event ids into a Set and mark every event with `i_am_going`, so a whole month costs one
// extra query, not one per day or per event. Past events are not in that RPC, so they are never marked
// (the tag is about what is coming up).
//
// PRIVACY: the set only ever holds the viewer's own signups; nothing here knows about other people.
import { formatEventWhen } from "./calendar.ts";

// The side panel shows at most this many events; more than this and a "see all" link appears.
export const MY_EVENTS_PANEL_LIMIT = 10;

// The words on the tag (words, not colour alone, so it works for everyone).
export const GOING_TAG = "You're going";

// The event ids of a list of signup rows (the rows of get_my_signups()).
export function goingIdSet(rows: ReadonlyArray<{ event_id: string }>): Set<string> {
  return new Set(rows.map((r) => r.event_id));
}

// A copy of each event with `i_am_going` set true/false. Does not change the input.
export function markGoing<T extends { event_id: string }>(events: readonly T[], going: ReadonlySet<string>): (T & { i_am_going: boolean })[] {
  return events.map((e) => ({ ...e, i_am_going: going.has(e.event_id) }));
}

// Milliseconds of a start time; an unreadable one counts as "very late" so it sinks to the bottom of its
// group instead of breaking the sort (comparing NaN is never true, which makes a sort unpredictable).
const startMs = (iso: string): number => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? Number.POSITIVE_INFINITY : ms;
};
const byStart = <T extends { starts_at: string }>(a: T, b: T): number => {
  const x = startMs(a.starts_at);
  const y = startMs(b.starts_at);
  return x < y ? -1 : x > y ? 1 : 0;
};

// The viewer's own events first (soonest first among themselves), then everything else (soonest
// first). Events at the same moment keep their input order (Array.sort is stable). Returns a new
// array; the input is untouched. An event without `i_am_going` counts as "not going".
export function goingFirst<T extends { starts_at: string; i_am_going?: boolean }>(events: readonly T[]): T[] {
  const mine = events.filter((e) => e.i_am_going === true).sort(byStart);
  const rest = events.filter((e) => e.i_am_going !== true).sort(byStart);
  return [...mine, ...rest];
}

// Plain soonest-first order, with NO special place for the viewer's own events (they keep the "You're going"
// tag but stay where their date puts them). Used by the list under the calendar, which reads as a date-ordered
// agenda. Events at the same moment keep their input order (Array.sort is stable); an unreadable start sinks to
// the end. Returns a new array; the input is untouched.
export function soonestFirst<T extends { starts_at: string }>(events: readonly T[]): T[] {
  return [...events].sort(byStart);
}

// ---------- The side panel ----------
// One row of get_my_signups() (only the fields the panel needs).
export type SignupRow = { event_id: string; event_type: string; title: string; starts_at: string; ends_at: string | null };

// Soonest first, at most `limit` of them, plus how many there are in all (so the panel can say
// "See all 12"). `hasMore` is true only when there are MORE than `limit` (exactly `limit` is not "more").
export function panelEvents(rows: readonly SignupRow[], limit: number = MY_EVENTS_PANEL_LIMIT): { shown: SignupRow[]; total: number; hasMore: boolean } {
  const sorted = [...rows].sort(byStart);
  return { shown: sorted.slice(0, limit), total: sorted.length, hasMore: sorted.length > limit };
}

// The small date line under a panel entry, e.g. "Wed, Dec 23, 8:00 AM ET" (start only: the panel is a reminder, the day view has the details).
export function panelWhen(startsAt: string): string {
  return formatEventWhen(startsAt, null);
}

// "See all 12 signups" / "See all my signups" wording for the link under a full panel.
export function seeAllLabel(total: number): string {
  return `See all ${total} signups`;
}
