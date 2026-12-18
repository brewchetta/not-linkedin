// Rules and helpers for the Happy Hour community calendar (migration 0032).
//
// Why a separate file with no `@/` or `server-only` imports? Like board.ts and reviews.ts:
//   1. The month page, the "add an event" form, the Server Actions and the thread page all need
//      the SAME rules (limits, labels, month maths); one source of truth can't drift.
//   2. Plain TypeScript can be unit-tested with Node's built-in runner (`npm test`), see
//      calendar.test.ts. Drift tests there read migration 0032 to check that the numbers below
//      equal the database's own CHECKs.
//
// The DATABASE is the real gatekeeper (banned accounts, who may see an event, who may subscribe).
// This file gives friendly early answers and does the date arithmetic the page needs.
import { cleanLine, truncateText } from "./clean-text.ts";
import { isUuid } from "./security-log.ts";

// ---------- Limits (each equals a number in migration 0032) ----------
export const MAX_EVENT_TITLE_LENGTH = 60; // events.title check (migration 0049)
export const MAX_EVENT_DESCRIPTION_LENGTH = 240; // events.description check (migration 0049)
export const MAX_EVENT_LOCATION_LENGTH = 200; // events.location check
export const MAX_EVENT_INDUSTRY_LENGTH = 80; // events.industry check (same cap as companies.industry)
export const MAX_EVENT_SKILLS = 8; // add_event refuses more
export const MAX_EVENT_CAPACITY = 100000; // events.capacity check (1..100000)
// The filter boxes on the calendar: how much typed text we keep.
export const MAX_FILTER_LENGTH = 80;
// create_event refuses a start time earlier than now minus this, or later than now plus two years.
export const START_SLACK_MS = 60 * 60 * 1000;
export const MAX_START_AHEAD_MS = 2 * 365 * 24 * 60 * 60 * 1000;
// get_calendar_events returns at most this many rows per call.
export const MAX_CALENDAR_ROWS = 500;

// All dates on the calendar are shown in US Eastern time (the same choice as the stock card),
// whatever the visitor's own time zone: a "6 PM" workshop must mean the same thing to everyone.
export const CALENDAR_TIME_ZONE = "America/New_York";

// ---------- Event types ----------
// Each type belongs to one board category: the event's discussion thread is created there.
// `Object.hasOwn` is used for every lookup below (a plain `in` would accept "constructor").
export const EVENT_TYPES = {
  workshop: { label: "Workshop", category: "workshops" },
  volunteering: { label: "Volunteering", category: "volunteering" },
  office_hours: { label: "Office hours", category: "office-hours" },
  collab: { label: "Collab", category: "collabs" },
  career: { label: "Career event", category: "career-opportunities" },
} as const;
export type EventType = keyof typeof EVENT_TYPES;
export const EVENT_TYPE_KEYS = Object.keys(EVENT_TYPES) as EventType[];

export function isEventType(value: unknown): value is EventType {
  return typeof value === "string" && Object.hasOwn(EVENT_TYPES, value);
}

// The event type whose thread lives in this board category, or null (e.g. "current-events").
// Used to show an "add it to the calendar" link on the new-thread page.
export function eventTypeForCategory(slug: string): EventType | null {
  for (const key of EVENT_TYPE_KEYS) if (EVENT_TYPES[key].category === slug) return key;
  return null;
}

// ---------- What the database returns ----------
// One row of get_calendar_events (migration 0032). `capacity` null = unlimited.
export type CalendarEvent = {
  event_id: string;
  thread_id: string;
  event_type: string;
  title: string;
  description: string;
  starts_at: string;
  ends_at: string | null;
  location: string | null;
  is_online: boolean;
  industry: string | null;
  capacity: number | null;
  skills: string[];
  organizer_id: string;
  organizer_handle: string;
  organizer_name: string;
  organizer_type: string;
  i_am_organizer: boolean;
  i_am_subscribed: boolean;
  // Set by the pages (not by the database row): true when the VIEWER signed up for this event (migration 0033,
  // see src/lib/going.ts). Optional because get_calendar_events does not return it.
  i_am_going?: boolean;
};

// ---------- Time zone arithmetic ----------
// What the wall clock in the calendar's zone shows at an instant: [year, month, day, hour, minute].
function zonedParts(instantMs: number): [number, number, number, number, number] {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: CALENDAR_TIME_ZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(new Date(instantMs));
  const pick = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return [pick("year"), pick("month"), pick("day"), pick("hour"), pick("minute")];
}

// "YYYY-MM-DD" of the calendar day an instant falls on in Eastern time. It is the key used to put
// an event into its day box.
export function dateKeyInZone(iso: string): string | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const [y, m, d] = zonedParts(ms);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// Turns what a <input type="datetime-local"> sends ("2026-12-14T18:30", no zone) into a UTC
// instant, reading it as Eastern wall-clock time. Returns null for text that isn't that shape, a
// date that doesn't exist (Feb 30) or a wall time the clocks skip (the hour lost in spring); the
// repeated hour in autumn resolves to its first occurrence.
//
// How: guess that the wall time IS UTC, ask what offset the zone had at that guess, shift by it,
// and repeat once (the first shift can land on the other side of a daylight-saving change).
export function easternLocalToIso(local: unknown): string | null {
  if (typeof local !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const back = new Date(wall);
  // Date.UTC rolls Feb 30 over to March 2 (a different MONTH) and hour 25 over to the next day's
  // hour 1; comparing what we get back catches both. (Checking the day too would be redundant: a
  // day that rolls over always changes the month.)
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCHours() !== h || back.getUTCMinutes() !== mi) return null;
  const offsetAt = (instant: number) => {
    const [zy, zmo, zd, zh, zmi] = zonedParts(instant);
    return Date.UTC(zy, zmo - 1, zd, zh, zmi) - instant;
  };
  let guess = wall - offsetAt(wall);
  guess = wall - offsetAt(guess);
  // If the zone's clock at that instant doesn't show the wall time we were given, the time never existed.
  const [zy, zmo, zd, zh, zmi] = zonedParts(guess);
  if (Date.UTC(zy, zmo - 1, zd, zh, zmi) !== wall) return null;
  return new Date(guess).toISOString();
}

// ---------- Months ----------
export type YearMonth = { year: number; month: number }; // month 1-12

// "YYYY-MM" for the address bar.
export function monthKey(ym: YearMonth): string {
  return `${ym.year}-${String(ym.month).padStart(2, "0")}`;
}

// The month containing `now`, in Eastern time.
export function currentMonth(now: Date): YearMonth {
  const [year, month] = zonedParts(now.getTime());
  return { year, month };
}

// The Eastern-time month an instant falls in (for a "see it on the calendar" link), or null if the
// text isn't a date.
export function monthOfInstant(iso: string): YearMonth | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const [year, month] = zonedParts(ms);
  return { year, month };
}

// Reads `?month=YYYY-MM`. Anything else (missing, garbled, month 13, a year outside 2000-2100)
// means "this month", so a bad link still shows a calendar.
export function parseMonthParam(value: unknown, now: Date): YearMonth {
  if (typeof value === "string") {
    const m = /^(\d{4})-(\d{2})$/.exec(value);
    if (m) {
      const year = Number(m[1]);
      const month = Number(m[2]);
      if (year >= 2000 && year <= 2100 && month >= 1 && month <= 12) return { year, month };
    }
  }
  return currentMonth(now);
}

// The month `delta` months away (negative = earlier), rolling over the year.
export function shiftMonth(ym: YearMonth, delta: number): YearMonth {
  const index = ym.year * 12 + (ym.month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export function monthTitle(ym: YearMonth): string {
  return `${MONTH_NAMES[ym.month - 1]} ${ym.year}`;
}

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// One box of the grid. `key` is "YYYY-MM-DD"; `inMonth` is false for the greyed days of the
// neighbouring months that fill the first and last week.
export type DayCell = { key: string; day: number; inMonth: boolean };

// The month as weeks of seven days, Sunday first, with only as many weeks as the month needs (4-6).
export function buildMonthGrid(ym: YearMonth): DayCell[][] {
  const firstWeekday = new Date(Date.UTC(ym.year, ym.month - 1, 1)).getUTCDay(); // 0 = Sunday
  const daysInMonth = new Date(Date.UTC(ym.year, ym.month, 0)).getUTCDate();
  const weekCount = Math.ceil((firstWeekday + daysInMonth) / 7);
  const weeks: DayCell[][] = [];
  for (let w = 0; w < weekCount; w++) {
    const week: DayCell[] = [];
    for (let d = 0; d < 7; d++) {
      // Day-of-month of this box; zero or negative = previous month, past the end = next month.
      // Date.UTC rolls those over correctly.
      const date = new Date(Date.UTC(ym.year, ym.month - 1, 1 - firstWeekday + w * 7 + d));
      const inMonth = date.getUTCMonth() === ym.month - 1;
      const key = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
      week.push({ key, day: date.getUTCDate(), inMonth });
    }
    weeks.push(week);
  }
  return weeks;
}

// The window to ask the database for: the whole grid (which can show up to 6 days of the
// neighbouring months), in UTC, with a little padding so that Eastern-time day boundaries can't cut
// off an event (the exact day box is decided by `dateKeyInZone` afterwards). Returns ISO strings for `p_from` / `p_to` (the end is exclusive).
export function monthWindow(ym: YearMonth): { from: string; to: string } {
  const day = 24 * 60 * 60 * 1000;
  return {
    from: new Date(Date.UTC(ym.year, ym.month - 1, 1) - 8 * day).toISOString(), // grid may start 6 days early
    to: new Date(Date.UTC(ym.year, ym.month, 1) + 8 * day).toISOString(), // and end 6 days late
  };
}

// Puts events into their day boxes (by the Eastern-time date of their start), soonest first within a
// day. Events whose date can't be read are dropped. A null-prototype object, so a key can never
// collide with something inherited.
export function groupByDay(events: CalendarEvent[]): Record<string, CalendarEvent[]> {
  const days: Record<string, CalendarEvent[]> = Object.create(null);
  for (const event of events) {
    const key = dateKeyInZone(event.starts_at);
    if (!key) continue;
    (days[key] ??= []).push(event);
  }
  for (const key of Object.keys(days)) days[key].sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
  return days;
}

// ---------- Showing times ----------
// Newer ICU versions put a "narrow no-break space" (U+202F) before AM/PM; we turn it into a plain
// space so the text is the same on every Node/browser version (and easy to test).
const plain = (s: string) => s.replace(/\u202f/g, " ");
const timeFormat = new Intl.DateTimeFormat("en-US", { timeZone: CALENDAR_TIME_ZONE, hour: "numeric", minute: "2-digit" });
const dateTimeFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: CALENDAR_TIME_ZONE,
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

// "6:30 PM" in Eastern time (for the small label inside a day box).
export function formatTime(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? "" : plain(timeFormat.format(new Date(ms)));
}

// "Mon, Dec 14, 6:30 PM – 8:00 PM ET". An end on a different day repeats the date.
export function formatEventWhen(startsAt: string, endsAt: string | null): string {
  const start = Date.parse(startsAt);
  if (Number.isNaN(start)) return "";
  let text = plain(dateTimeFormat.format(new Date(start)));
  const end = endsAt ? Date.parse(endsAt) : NaN;
  if (!Number.isNaN(end)) {
    text += " – " + plain(dateKeyInZone(startsAt) === dateKeyInZone(endsAt as string) ? timeFormat.format(new Date(end)) : dateTimeFormat.format(new Date(end)));
  }
  return `${text} ET`;
}

// "5 spots" / "Unlimited" (capacity null) wording for the event box.
export function capacityLabel(capacity: number | null): string {
  if (capacity === null) return "No limit on places";
  return capacity === 1 ? "1 place" : `${capacity} places`;
}

// ---------- Filters (the search box on the calendar) ----------
export type CalendarFilters = { types: EventType[]; industry: string; skill: string };
type Query = Record<string, string | string[] | undefined>;

const asList = (value: string | string[] | undefined): string[] => (Array.isArray(value) ? value : value === undefined ? [] : [value]);
const firstOf = (value: string | string[] | undefined): string => asList(value)[0] ?? "";

// Reads the filter part of the address: `?type=workshop&type=volunteering&industry=...&skill=...`.
// Unknown types are ignored, repeats merged, and text is made into one clean line and cut to length,
// because it goes to the database (which compares it as plain text, never as a pattern).
export function parseFilters(query: Query): CalendarFilters {
  const types = EVENT_TYPE_KEYS.filter((key) => asList(query.type).includes(key));
  return {
    types,
    industry: truncateText(cleanLine(firstOf(query.industry)), MAX_FILTER_LENGTH),
    skill: truncateText(cleanLine(firstOf(query.skill)), MAX_FILTER_LENGTH),
  };
}

// `p_types` for the database: null (no filter) when nothing is ticked.
export function typesParam(filters: CalendarFilters): EventType[] | null {
  return filters.types.length === 0 ? null : filters.types;
}

// The arguments of get_calendar_events for "this month with these filters". ONE place builds them, so
// the page's first load and the in-page month switch (the `loadCalendarMonth` Server Action) can never
// ask different questions. Empty filters become null (= no filter).
export function calendarQueryArgs(ym: YearMonth, filters: CalendarFilters) {
  const { from, to } = monthWindow(ym);
  return {
    p_from: from,
    p_to: to,
    p_types: typesParam(filters),
    p_industry: filters.industry || null,
    p_skill: filters.skill || null,
    p_thread_id: null,
  };
}

// The events of one month for the list under the grid: only days inside the month (the grid also shows
// a few greyed days of the neighbouring months), in date order, soonest first within a day.
export function eventsInMonth(byDay: Record<string, CalendarEvent[]>, ym: YearMonth): CalendarEvent[] {
  const prefix = monthKey(ym) + "-"; // "2026-12-": the dash stops "2026-1" matching "2026-12"
  return Object.keys(byDay)
    .filter((key) => key.startsWith(prefix))
    .sort()
    .flatMap((key) => byDay[key]);
}

export const CALENDAR_HOME = "/happy-hour/calendar";

// The calendar's address for a month with the filters kept (so the previous / next links and the
// "clear" link don't lose them). A notice or error code can ride along.
export function calendarHref(
  ym: YearMonth | null,
  filters: CalendarFilters = { types: [], industry: "", skill: "" },
  extra: { error?: CalendarErrorCode; notice?: CalendarNoticeCode } = {},
): string {
  const params = new URLSearchParams();
  if (ym) params.set("month", monthKey(ym));
  for (const type of filters.types) params.append("type", type);
  if (filters.industry) params.set("industry", filters.industry);
  if (filters.skill) params.set("skill", filters.skill);
  if (extra.error) params.set("error", extra.error);
  if (extra.notice) params.set("notice", extra.notice);
  const qs = params.toString();
  return qs ? `${CALENDAR_HOME}?${qs}` : CALENDAR_HOME;
}

export const NEW_EVENT_HREF = `${CALENDAR_HOME}/new`;

// ---------- Skills typed into a form ----------
// The same shape as add_event's regex: 2-40 characters, starting with a letter or digit, then letters,
// digits, space and . + # / & ( ) ' -. Never % _ or \ (they are wildcards where skill names are searched).
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9 .+#/&()'-]{1,39}$/;

// "SQL, Python , sql" -> ["SQL", "Python"]. Commas separate; blanks vanish; repeats (ignoring case)
// keep the first spelling. Returns the list or the first problem.
export function parseSkillList(raw: string): { ok: true; value: string[] } | { ok: false; error: "bad_skill" | "too_many_skills" } {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const piece of raw.split(",")) {
    const name = cleanLine(piece);
    if (name === "") continue;
    if (!SKILL_NAME.test(name)) return { ok: false, error: "bad_skill" };
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  if (names.length > MAX_EVENT_SKILLS) return { ok: false, error: "too_many_skills" };
  return { ok: true, value: names };
}

// ---------- The "add an event" form ----------
type FormGetter = (name: string) => FormDataEntryValue | null;
const text = (get: FormGetter, name: string) => String(get(name) ?? "").trim();

export type EventInput = {
  eventType: EventType;
  title: string;
  description: string;
  startsAt: string; // ISO instant
  endsAt: string | null;
  location: string | null;
  isOnline: boolean;
  industry: string | null;
  skillNames: string[];
  capacity: number | null;
};
export type ParsedEvent = { ok: true; value: EventInput } | { ok: false; error: CalendarErrorCode };

// Checks the form and returns the FIRST problem (in the order the fields appear on the page).
// `now` is passed in so tests can use a fixed clock.
export function parseEventForm(get: FormGetter, now: Date): ParsedEvent {
  const type = text(get, "event_type");
  if (!isEventType(type)) return { ok: false, error: "bad_type" };

  const title = cleanLine(get("title"));
  if (title === "") return { ok: false, error: "empty_title" };
  if (Array.from(title).length > MAX_EVENT_TITLE_LENGTH) return { ok: false, error: "title_too_long" };

  const description = text(get, "description");
  if (description === "") return { ok: false, error: "empty_description" };
  if (Array.from(description).length > MAX_EVENT_DESCRIPTION_LENGTH) return { ok: false, error: "description_too_long" };

  const startsAt = easternLocalToIso(text(get, "starts_at"));
  if (!startsAt) return { ok: false, error: "bad_start" };
  const startMs = Date.parse(startsAt);
  if (startMs < now.getTime() - START_SLACK_MS) return { ok: false, error: "start_past" };
  if (startMs > now.getTime() + MAX_START_AHEAD_MS) return { ok: false, error: "start_far" };

  let endsAt: string | null = null;
  const endRaw = text(get, "ends_at");
  if (endRaw !== "") {
    endsAt = easternLocalToIso(endRaw);
    if (!endsAt) return { ok: false, error: "bad_end" };
    if (Date.parse(endsAt) < startMs) return { ok: false, error: "end_before_start" };
  }

  const location = cleanLine(get("location"));
  if (Array.from(location).length > MAX_EVENT_LOCATION_LENGTH) return { ok: false, error: "location_too_long" };

  const industry = cleanLine(get("industry"));
  if (Array.from(industry).length > MAX_EVENT_INDUSTRY_LENGTH) return { ok: false, error: "industry_too_long" };

  const skills = parseSkillList(text(get, "skills"));
  if (!skills.ok) return { ok: false, error: skills.error };

  let capacity: number | null = null;
  const capacityRaw = text(get, "capacity");
  if (capacityRaw !== "") {
    // Whole numbers only: digits, no sign, no decimal point, no exponent.
    if (!/^\d{1,6}$/.test(capacityRaw)) return { ok: false, error: "bad_capacity" };
    capacity = Number(capacityRaw);
    if (capacity < 1 || capacity > MAX_EVENT_CAPACITY) return { ok: false, error: "bad_capacity" };
  }

  return {
    ok: true,
    value: {
      eventType: type,
      title,
      description,
      startsAt,
      endsAt,
      location: location === "" ? null : location,
      isOnline: get("is_online") === "on",
      industry: industry === "" ? null : industry,
      skillNames: skills.value,
      capacity,
    },
  };
}

// ---------- Messages ----------
// Codes travel in the address (`?error=<code>`); the words live here, so a crafted link can't make
// our page print arbitrary text.
export const CALENDAR_ERRORS = {
  bad_type: "Pick what kind of event it is.",
  empty_title: "Give the event a title.",
  title_too_long: `Titles can be at most ${MAX_EVENT_TITLE_LENGTH} characters.`,
  empty_description: "Describe the event.",
  description_too_long: `The description can be at most ${MAX_EVENT_DESCRIPTION_LENGTH} characters.`,
  bad_start: "Choose a start date and time.",
  start_past: "The start time is in the past.",
  start_far: "The start time is more than two years away.",
  bad_end: "The end date and time don't look right.",
  end_before_start: "The event can't end before it starts.",
  location_too_long: `The location can be at most ${MAX_EVENT_LOCATION_LENGTH} characters.`,
  industry_too_long: `The industry can be at most ${MAX_EVENT_INDUSTRY_LENGTH} characters.`,
  bad_skill: "A skill name can use letters, numbers, spaces and . + # / & ( ) ' - only, and must be 2 to 40 characters.",
  too_many_skills: `An event can list at most ${MAX_EVENT_SKILLS} skills.`,
  bad_capacity: `Places must be a whole number from 1 to ${MAX_EVENT_CAPACITY}, or empty for no limit.`,
  rate_limited: "You're doing that too often. Please wait a while and try again.",
  blocked: "That wasn't published: it contains language that isn't allowed here. Please rewrite it. We keep a record of blocked posts, and repeated attempts are reported to the site admins.",
  banned: "Your account can't post on the board right now.",
  gone: "That event is no longer available.",
  not_allowed: "You can't do that here.",
  failed: "Sorry, something went wrong. Please try again.",
} as const;
export type CalendarErrorCode = keyof typeof CALENDAR_ERRORS;

export function calendarErrorMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(CALENDAR_ERRORS, code) ? CALENDAR_ERRORS[code as CalendarErrorCode] : null;
}

// Turns a database error code (see migration 0032) into one of ours.
export function calendarErrorFromDb(dbCode: string | undefined): CalendarErrorCode {
  switch (dbCode) {
    case "NL001":
      return "banned";
    case "P0002":
    case "22P02": // not a valid uuid
      return "gone";
    case "23514":
      return "failed"; // a CHECK: our own checks run first, so this is only a backstop
    case "42501":
      return "not_allowed";
    default:
      return "failed";
  }
}

export const CALENDAR_NOTICES = {
  reminder_on: "Done. You're subscribed to reminders for this event.",
  reminder_off: "Done. You won't get reminders for this event.",
  archived: "Archived. Other people can no longer see it, but we keep a copy.",
  alerts_on: "Saved. You've opted in to being told about events that match your skills.",
  alerts_off: "Saved. You won't be told about events that match your skills.",
} as const;
export type CalendarNoticeCode = keyof typeof CALENDAR_NOTICES;

export function calendarNoticeMessage(code: unknown): string | null {
  return typeof code === "string" && Object.hasOwn(CALENDAR_NOTICES, code) ? CALENDAR_NOTICES[code as CalendarNoticeCode] : null;
}

// What the reminder subscription means today. We do NOT send email yet, and the page must say so
// rather than promise it.
export const REMINDER_NOTE = "Reminder emails aren't switched on yet. We're saving your choice so they work when they are.";
export const SKILL_ALERT_NOTE = "Only you can see this setting. Nobody (including event organizers) is told that you opted in. Emails aren't switched on yet.";

// A uuid from the address bar or a hidden field, lower-cased, or null.
export function parseEventId(value: unknown): string | null {
  return typeof value === "string" && isUuid(value) ? value.toLowerCase() : null;
}
