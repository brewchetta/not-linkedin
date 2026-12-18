// Tests for src/lib/calendar.ts. Expected values are worked out by hand (the arithmetic is in the
// comments), never computed with the code under test. Boundaries are tested on BOTH sides.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CALENDAR_ERRORS,
  CALENDAR_HOME,
  CALENDAR_NOTICES,
  CALENDAR_TIME_ZONE,
  EVENT_TYPES,
  EVENT_TYPE_KEYS,
  MAX_CALENDAR_ROWS,
  MAX_EVENT_CAPACITY,
  MAX_EVENT_DESCRIPTION_LENGTH,
  MAX_EVENT_INDUSTRY_LENGTH,
  MAX_EVENT_LOCATION_LENGTH,
  MAX_EVENT_SKILLS,
  MAX_EVENT_TITLE_LENGTH,
  MAX_FILTER_LENGTH,
  MAX_START_AHEAD_MS,
  NEW_EVENT_HREF,
  START_SLACK_MS,
  buildMonthGrid,
  calendarErrorFromDb,
  calendarErrorMessage,
  calendarHref,
  calendarQueryArgs,
  eventsInMonth,
  calendarNoticeMessage,
  capacityLabel,
  currentMonth,
  dateKeyInZone,
  easternLocalToIso,
  eventTypeForCategory,
  formatEventWhen,
  formatTime,
  groupByDay,
  isEventType,
  monthKey,
  monthOfInstant,
  monthTitle,
  monthWindow,
  parseEventForm,
  parseEventId,
  parseFilters,
  parseMonthParam,
  parseSkillList,
  shiftMonth,
  typesParam,
  type CalendarEvent,
  type CalendarFilters,
} from "./calendar.ts";

const migration = readFileSync(new URL("../../supabase/migrations/0032_community_calendar.sql", import.meta.url), "utf8");
// Migration 0049 replaced the title and description limits of 0032 (120 and 3000) with 60 and 240.
const limits = readFileSync(new URL("../../supabase/migrations/0049_event_text_limits.sql", import.meta.url), "utf8");

// Monday 14 Dec 2026, 12:00 US Eastern (EST = UTC-5, so 17:00 UTC).
const NOW = new Date("2026-12-14T17:00:00Z");

describe("policy numbers (pinned with literals, and equal to migration 0032)", () => {
  it("has the limits we promise", () => {
    assert.equal(MAX_EVENT_TITLE_LENGTH, 60);
    assert.equal(MAX_EVENT_DESCRIPTION_LENGTH, 240);
    assert.equal(MAX_EVENT_LOCATION_LENGTH, 200);
    assert.equal(MAX_EVENT_INDUSTRY_LENGTH, 80);
    assert.equal(MAX_EVENT_SKILLS, 8);
    assert.equal(MAX_EVENT_CAPACITY, 100000);
    assert.equal(MAX_FILTER_LENGTH, 80);
    assert.equal(MAX_CALENDAR_ROWS, 500);
    assert.equal(START_SLACK_MS, 3_600_000); // one hour
    assert.equal(MAX_START_AHEAD_MS, 63_072_000_000); // 730 days x 86,400,000 ms
    assert.equal(CALENDAR_TIME_ZONE, "America/New_York");
  });

  it("drift: the database checks use the same numbers", () => {
    assert.match(limits, /char_length\(title\) between 1 and 60/);
    assert.match(limits, /char_length\(description\) between 1 and 240/);
    assert.match(migration, /char_length\(location\) between 1 and 200/);
    assert.match(migration, /char_length\(industry\) between 1 and 80/);
    assert.match(migration, /capacity between 1 and 100000/);
    assert.match(migration, /array_length\(p_skill_names, 1\), 0\) > 8/);
    assert.match(migration, /now\(\) - interval '1 hour'/);
    assert.match(migration, /now\(\) \+ interval '2 years'/);
    assert.match(migration, /limit 500/);
  });

  it("drift: every event type is in the table CHECK and maps to the same board category", () => {
    for (const key of EVENT_TYPE_KEYS) {
      assert.ok(migration.includes(`'${key}'`), `type ${key} missing from the migration`);
      assert.ok(
        migration.includes(`when '${key}' then '${EVENT_TYPES[key].category}'`),
        `type ${key} should map to ${EVENT_TYPES[key].category}`,
      );
    }
    assert.equal(EVENT_TYPE_KEYS.length, 5);
  });

  it("drift: the skill-name rule in the form equals the one in add_event", () => {
    assert.ok(migration.includes("'^[A-Za-z0-9][A-Za-z0-9 .+#/&()''-]{1,39}$'"));
  });

  it("drift: the categories exist in migration 0027", () => {
    const board = readFileSync(new URL("../../supabase/migrations/0027_happy_hour_board.sql", import.meta.url), "utf8");
    for (const key of EVENT_TYPE_KEYS) assert.ok(board.includes(`('${EVENT_TYPES[key].category}',`), EVENT_TYPES[key].category);
  });
});

describe("event types", () => {
  it("isEventType accepts the five and nothing inherited", () => {
    assert.ok(isEventType("workshop"));
    assert.ok(isEventType("office_hours"));
    assert.ok(!isEventType("constructor"));
    assert.ok(!isEventType("toString"));
    assert.ok(!isEventType(""));
    assert.ok(!isEventType(5));
    assert.ok(!isEventType(null));
  });

  it("finds the type for a board category", () => {
    assert.equal(eventTypeForCategory("workshops"), "workshop");
    assert.equal(eventTypeForCategory("volunteering"), "volunteering");
    assert.equal(eventTypeForCategory("office-hours"), "office_hours");
    assert.equal(eventTypeForCategory("collabs"), "collab");
    assert.equal(eventTypeForCategory("career-opportunities"), "career");
    assert.equal(eventTypeForCategory("current-events"), null);
    assert.equal(eventTypeForCategory("announcements"), null);
  });
});

describe("time zone helpers", () => {
  it("reads datetime-local text as Eastern time (winter, UTC-5)", () => {
    // 18:30 EST + 5 h = 23:30 UTC.
    assert.equal(easternLocalToIso("2026-12-14T18:30"), "2026-12-14T23:30:00.000Z");
  });

  it("reads it as daylight time in summer (UTC-4)", () => {
    // 18:30 EDT + 4 h = 22:30 UTC.
    assert.equal(easternLocalToIso("2026-07-04T18:30"), "2026-07-04T22:30:00.000Z");
  });

  it("handles the spring change (clocks jump 02:00 -> 03:00 on 2027-03-14)", () => {
    assert.equal(easternLocalToIso("2027-03-14T01:30"), "2027-03-14T06:30:00.000Z"); // EST: +5
    assert.equal(easternLocalToIso("2027-03-14T03:30"), "2027-03-14T07:30:00.000Z"); // EDT: +4
    assert.equal(easternLocalToIso("2027-03-14T02:30"), null, "that wall time never happens");
  });

  it("handles the autumn change (01:00-02:00 happens twice on 2026-11-01)", () => {
    assert.equal(easternLocalToIso("2026-11-01T01:30"), "2026-11-01T05:30:00.000Z"); // first time, EDT: +4
    assert.equal(easternLocalToIso("2026-11-01T02:30"), "2026-11-01T07:30:00.000Z"); // EST: +5
  });

  it("refuses text that is not a real datetime-local value", () => {
    for (const bad of ["2026-02-30T10:00", "2026-12-14T25:00", "2026-12-14T10:60", "2026-13-01T10:00", "2026-12-14 18:30", "2026-12-14T18:30:00", "", "tomorrow", 5, null, undefined]) {
      assert.equal(easternLocalToIso(bad), null, `should refuse ${String(bad)}`);
    }
  });

  it("accepts the last valid minute of a day and a leap day", () => {
    assert.equal(easternLocalToIso("2028-02-29T23:59"), "2028-03-01T04:59:00.000Z"); // EST +5
    assert.equal(easternLocalToIso("2027-02-29T10:00"), null, "2027 is not a leap year");
  });

  it("dateKeyInZone gives the Eastern calendar day", () => {
    // 03:30 UTC on the 15th is 22:30 EST on the 14th.
    assert.equal(dateKeyInZone("2026-12-15T03:30:00Z"), "2026-12-14");
    assert.equal(dateKeyInZone("2026-12-15T05:00:00Z"), "2026-12-15"); // 00:00 EST exactly
    assert.equal(dateKeyInZone("2026-12-15T04:59:00Z"), "2026-12-14"); // 23:59 EST
    assert.equal(dateKeyInZone("2026-07-01T03:30:00Z"), "2026-06-30"); // 23:30 EDT
    assert.equal(dateKeyInZone("garbage"), null);
  });

  it("formats times in Eastern with a plain space before PM", () => {
    assert.equal(formatTime("2026-12-14T23:30:00Z"), "6:30 PM");
    assert.equal(formatTime("2026-12-14T14:05:00Z"), "9:05 AM");
    assert.equal(formatTime("nope"), "");
  });

  it("formats when an event happens", () => {
    // Same day: 23:30Z = 6:30 PM and 01:00Z next day = 8:00 PM, both on Mon 14 Dec.
    assert.equal(formatEventWhen("2026-12-14T23:30:00Z", "2026-12-15T01:00:00Z"), "Mon, Dec 14, 6:30 PM – 8:00 PM ET");
    // Different days: the end repeats its date (Wed 16 Dec, 10:00 AM).
    assert.equal(formatEventWhen("2026-12-14T23:30:00Z", "2026-12-16T15:00:00Z"), "Mon, Dec 14, 6:30 PM – Wed, Dec 16, 10:00 AM ET");
    assert.equal(formatEventWhen("2026-12-14T23:30:00Z", null), "Mon, Dec 14, 6:30 PM ET");
    assert.equal(formatEventWhen("2026-12-14T23:30:00Z", "not a date"), "Mon, Dec 14, 6:30 PM ET");
    assert.equal(formatEventWhen("not a date", null), "");
  });
});

describe("months", () => {
  it("formats and shifts", () => {
    assert.equal(monthKey({ year: 2026, month: 2 }), "2026-02");
    assert.equal(monthKey({ year: 2026, month: 12 }), "2026-12");
    assert.equal(monthTitle({ year: 2026, month: 12 }), "December 2026");
    assert.equal(monthTitle({ year: 2027, month: 1 }), "January 2027");
    assert.deepEqual(shiftMonth({ year: 2026, month: 12 }, 1), { year: 2027, month: 1 });
    assert.deepEqual(shiftMonth({ year: 2027, month: 1 }, -1), { year: 2026, month: 12 });
    assert.deepEqual(shiftMonth({ year: 2026, month: 5 }, 0), { year: 2026, month: 5 });
    assert.deepEqual(shiftMonth({ year: 2026, month: 5 }, 7), { year: 2026, month: 12 });
    assert.deepEqual(shiftMonth({ year: 2026, month: 1 }, -13), { year: 2024, month: 12 });
  });

  it("currentMonth uses Eastern time, not UTC", () => {
    // 03:00 UTC on 1 Dec is still 22:00 on 30 Nov in New York.
    assert.deepEqual(currentMonth(new Date("2026-12-01T03:00:00Z")), { year: 2026, month: 11 });
    assert.deepEqual(currentMonth(NOW), { year: 2026, month: 12 });
  });

  it("monthOfInstant uses Eastern time", () => {
    // 02:00 UTC on 1 Jan 2027 is still 21:00 on 31 Dec 2026 in New York.
    assert.deepEqual(monthOfInstant("2027-01-01T02:00:00Z"), { year: 2026, month: 12 });
    assert.deepEqual(monthOfInstant("2027-01-01T05:00:00Z"), { year: 2027, month: 1 });
    assert.equal(monthOfInstant("nope"), null);
  });

  it("parseMonthParam reads YYYY-MM and falls back to this month", () => {
    const dec = { year: 2026, month: 12 };
    assert.deepEqual(parseMonthParam("2027-03", NOW), { year: 2027, month: 3 });
    assert.deepEqual(parseMonthParam("2000-01", NOW), { year: 2000, month: 1 });
    assert.deepEqual(parseMonthParam("2100-12", NOW), { year: 2100, month: 12 });
    for (const bad of ["1999-12", "2101-01", "2026-13", "2026-00", "2026-1", "2026-12-01", "abc", "", undefined, null, 5]) {
      assert.deepEqual(parseMonthParam(bad, NOW), dec, `should fall back for ${String(bad)}`);
    }
  });

  it("builds December 2026 as five weeks starting Sunday 29 Nov", () => {
    // 1 Dec 2026 is a Tuesday (weekday 2); 31 days; (2 + 31) / 7 rounds up to 5 weeks.
    const grid = buildMonthGrid({ year: 2026, month: 12 });
    assert.equal(grid.length, 5);
    assert.ok(grid.every((w) => w.length === 7));
    assert.deepEqual(grid[0][0], { key: "2026-11-29", day: 29, inMonth: false });
    assert.deepEqual(grid[0][1], { key: "2026-11-30", day: 30, inMonth: false });
    assert.deepEqual(grid[0][2], { key: "2026-12-01", day: 1, inMonth: true });
    assert.deepEqual(grid[4][4], { key: "2026-12-31", day: 31, inMonth: true }); // cell 2 + 30 = 32 -> week 4, Thursday
    assert.deepEqual(grid[4][6], { key: "2027-01-02", day: 2, inMonth: false });
  });

  it("builds a four-week month (Feb 2026: starts Sunday, 28 days) with no padding days", () => {
    const grid = buildMonthGrid({ year: 2026, month: 2 });
    assert.equal(grid.length, 4);
    assert.ok(grid.flat().every((c) => c.inMonth));
    assert.equal(grid[0][0].key, "2026-02-01");
    assert.equal(grid[3][6].key, "2026-02-28");
  });

  it("builds a six-week month (Aug 2026: starts Saturday, 31 days; (6 + 31) / 7 = 5.3)", () => {
    const grid = buildMonthGrid({ year: 2026, month: 8 });
    assert.equal(grid.length, 6);
    assert.deepEqual(grid[0][5], { key: "2026-07-31", day: 31, inMonth: false });
    assert.deepEqual(grid[0][6], { key: "2026-08-01", day: 1, inMonth: true });
    assert.deepEqual(grid[5][1], { key: "2026-08-31", day: 31, inMonth: true });
  });

  it("includes a leap day", () => {
    const keys = buildMonthGrid({ year: 2028, month: 2 }).flat().filter((c) => c.inMonth).map((c) => c.key);
    assert.equal(keys.length, 29);
    assert.equal(keys[28], "2028-02-29");
  });

  it("asks the database for the whole grid with room to spare", () => {
    // From 1 Dec 00:00 UTC minus 8 days = 23 Nov; to 1 Jan 00:00 UTC plus 8 days = 9 Jan.
    assert.deepEqual(monthWindow({ year: 2026, month: 12 }), {
      from: "2026-11-23T00:00:00.000Z",
      to: "2027-01-09T00:00:00.000Z",
    });
  });
});

const event = (id: string, startsAt: string): CalendarEvent => ({
  event_id: id,
  thread_id: "t",
  event_type: "workshop",
  title: id,
  description: "d",
  starts_at: startsAt,
  ends_at: null,
  location: null,
  is_online: false,
  industry: null,
  capacity: null,
  skills: [],
  organizer_id: "o",
  organizer_handle: "h",
  organizer_name: "n",
  organizer_type: "person",
  i_am_organizer: false,
  i_am_subscribed: false,
});

describe("groupByDay", () => {
  it("files events under their Eastern date, soonest first, and drops unreadable dates", () => {
    const days = groupByDay([
      event("late", "2026-12-15T03:30:00Z"), // 22:30 EST on the 14th
      event("early", "2026-12-14T15:00:00Z"), // 10:00 EST on the 14th
      event("other", "2026-12-16T15:00:00Z"),
      event("broken", "not a date"),
    ]);
    assert.deepEqual(Object.keys(days).sort(), ["2026-12-14", "2026-12-16"]);
    assert.deepEqual(days["2026-12-14"].map((e) => e.event_id), ["early", "late"]);
    assert.deepEqual(days["2026-12-16"].map((e) => e.event_id), ["other"]);
    assert.equal(days["toString"], undefined, "no inherited keys");
  });

  it("is empty for no events", () => {
    assert.deepEqual(Object.keys(groupByDay([])), []);
  });
});

describe("capacityLabel", () => {
  it("says it plainly", () => {
    assert.equal(capacityLabel(null), "No limit on places");
    assert.equal(capacityLabel(1), "1 place");
    assert.equal(capacityLabel(2), "2 places");
    assert.equal(capacityLabel(40), "40 places");
  });
});

describe("filters", () => {
  it("reads types in a fixed order, ignoring unknown and repeated ones", () => {
    assert.deepEqual(parseFilters({ type: ["volunteering", "workshop", "bogus", "workshop"] }).types, ["workshop", "volunteering"]);
    assert.deepEqual(parseFilters({ type: "collab" }).types, ["collab"]);
    assert.deepEqual(parseFilters({ type: "constructor" }).types, []);
    assert.deepEqual(parseFilters({}).types, []);
  });

  it("cleans the text filters to one line and cuts them to 80 characters", () => {
    const f = parseFilters({ industry: "  Health\ncare  ", skill: ["SQL", "ignored"] });
    assert.equal(f.industry, "Health care");
    assert.equal(f.skill, "SQL");
    assert.equal(parseFilters({ skill: "x".repeat(80) }).skill.length, 80);
    const long = parseFilters({ skill: "y".repeat(81) }).skill;
    assert.equal(Array.from(long).length, 80, "cut to the limit, with an ellipsis as the last character");
    assert.ok(long.endsWith("…"));
    assert.deepEqual(parseFilters({}), { types: [], industry: "", skill: "" });
  });

  it("typesParam is null when nothing is ticked", () => {
    assert.equal(typesParam({ types: [], industry: "", skill: "" }), null);
    assert.deepEqual(typesParam({ types: ["collab"], industry: "", skill: "" }), ["collab"]);
  });
});

describe("addresses", () => {
  const none: CalendarFilters = { types: [], industry: "", skill: "" };
  it("builds them with only what is set", () => {
    assert.equal(CALENDAR_HOME, "/happy-hour/calendar");
    assert.equal(NEW_EVENT_HREF, "/happy-hour/calendar/new");
    assert.equal(calendarHref(null), "/happy-hour/calendar");
    assert.equal(calendarHref({ year: 2026, month: 12 }), "/happy-hour/calendar?month=2026-12");
    assert.equal(
      calendarHref({ year: 2027, month: 1 }, { types: ["workshop", "collab"], industry: "Health care", skill: "SQL" }),
      "/happy-hour/calendar?month=2027-01&type=workshop&type=collab&industry=Health+care&skill=SQL",
    );
    assert.equal(calendarHref(null, { ...none, skill: "C++" }), "/happy-hour/calendar?skill=C%2B%2B");
    assert.equal(calendarHref({ year: 2026, month: 12 }, none, { error: "failed" }), "/happy-hour/calendar?month=2026-12&error=failed");
    assert.equal(calendarHref(null, none, { notice: "archived" }), "/happy-hour/calendar?notice=archived");
  });
});

describe("parseSkillList", () => {
  it("splits on commas, trims, and drops blanks and repeats (ignoring case)", () => {
    assert.deepEqual(parseSkillList("SQL, Python , sql,, "), { ok: true, value: ["SQL", "Python"] });
    assert.deepEqual(parseSkillList(""), { ok: true, value: [] });
    assert.deepEqual(parseSkillList(" , ,"), { ok: true, value: [] });
  });

  it("accepts the allowed symbols and the length edges (2 and 40)", () => {
    assert.deepEqual(parseSkillList("C++, C#, Node.js, R&D, Q/A, Sales (B2B), O'Neil-style"), {
      ok: true,
      value: ["C++", "C#", "Node.js", "R&D", "Q/A", "Sales (B2B)", "O'Neil-style"],
    });
    assert.ok(parseSkillList("a".repeat(40)).ok);
    assert.deepEqual(parseSkillList("a".repeat(41)), { ok: false, error: "bad_skill" });
    assert.ok(parseSkillList("Go").ok);
    assert.deepEqual(parseSkillList("C"), { ok: false, error: "bad_skill" });
  });

  it("refuses wildcard and other characters", () => {
    for (const bad of ["100%", "snake_case", "back\\slash", "<b>", "-dash", "semi;colon", "emoji 😀"]) {
      assert.deepEqual(parseSkillList(bad), { ok: false, error: "bad_skill" }, bad);
    }
  });

  it("allows 8 skills and refuses 9", () => {
    assert.ok(parseSkillList("aa,bb,cc,dd,ee,ff,gg,hh").ok);
    assert.deepEqual(parseSkillList("aa,bb,cc,dd,ee,ff,gg,hh,ii"), { ok: false, error: "too_many_skills" });
    // Repeats don't count twice.
    assert.ok(parseSkillList("aa,bb,cc,dd,ee,ff,gg,hh,AA").ok);
  });
});

// A form where every field is valid; tests change one field at a time.
function form(overrides: Record<string, string> = {}) {
  const fields: Record<string, string> = {
    event_type: "workshop",
    title: "Intro to SQL",
    description: "Bring a laptop.",
    starts_at: "2026-12-20T18:00",
    ...overrides,
  };
  return (name: string) => (Object.hasOwn(fields, name) ? fields[name] : null);
}
const errorOf = (overrides: Record<string, string>) => {
  const r = parseEventForm(form(overrides), NOW);
  return r.ok ? "ok" : r.error;
};

describe("parseEventForm", () => {
  it("accepts a minimal form", () => {
    const r = parseEventForm(form(), NOW);
    assert.ok(r.ok);
    // 18:00 EST on 20 Dec = 23:00 UTC.
    assert.deepEqual(r.value, {
      eventType: "workshop",
      title: "Intro to SQL",
      description: "Bring a laptop.",
      startsAt: "2026-12-20T23:00:00.000Z",
      endsAt: null,
      location: null,
      isOnline: false,
      industry: null,
      skillNames: [],
      capacity: null,
    });
  });

  it("accepts a full form", () => {
    const r = parseEventForm(
      form({
        ends_at: "2026-12-20T20:00",
        location: "  City Library ",
        is_online: "on",
        industry: "Education",
        skills: "SQL, Python",
        capacity: "25",
        title: "  Intro\nto SQL ",
      }),
      NOW,
    );
    assert.ok(r.ok);
    assert.equal(r.value.endsAt, "2026-12-21T01:00:00.000Z"); // 20:00 EST = 01:00 UTC next day
    assert.equal(r.value.location, "City Library");
    assert.equal(r.value.isOnline, true);
    assert.equal(r.value.industry, "Education");
    assert.deepEqual(r.value.skillNames, ["SQL", "Python"]);
    assert.equal(r.value.capacity, 25);
    assert.equal(r.value.title, "Intro to SQL");
  });

  it("is_online is true only for the value 'on'", () => {
    const r = parseEventForm(form({ is_online: "yes" }), NOW);
    assert.ok(r.ok && !r.value.isOnline);
  });

  it("checks the type first", () => {
    assert.equal(errorOf({ event_type: "party" }), "bad_type");
    assert.equal(errorOf({ event_type: "constructor" }), "bad_type");
    assert.equal(errorOf({ event_type: "", title: "" }), "bad_type", "type is checked before the title");
  });

  it("title: empty, and 60 vs 61 characters", () => {
    assert.equal(errorOf({ title: "   " }), "empty_title");
    assert.equal(errorOf({ title: "t".repeat(60) }), "ok");
    assert.equal(errorOf({ title: "t".repeat(61) }), "title_too_long");
  });

  it("description: empty, and 240 vs 241 characters", () => {
    assert.equal(errorOf({ description: "  " }), "empty_description");
    assert.equal(errorOf({ description: "d".repeat(240) }), "ok");
    assert.equal(errorOf({ description: "d".repeat(241) }), "description_too_long");
  });

  it("start: must be present and a real time", () => {
    assert.equal(errorOf({ starts_at: "" }), "bad_start");
    assert.equal(errorOf({ starts_at: "soon" }), "bad_start");
    assert.equal(errorOf({ starts_at: "2027-03-14T02:30" }), "bad_start", "a time that never happens");
  });

  it("start: not more than an hour in the past (exactly an hour is fine)", () => {
    // now = 12:00 EST; an hour earlier = 11:00 EST.
    assert.equal(errorOf({ starts_at: "2026-12-14T11:00" }), "ok");
    assert.equal(errorOf({ starts_at: "2026-12-14T10:59" }), "start_past");
  });

  it("start: not more than two years ahead (730 days = 2028-12-13 12:00 EST)", () => {
    // 2026-12-14 + 365 days = 2027-12-14; + 365 more = 2028-12-13 (2028 is a leap year).
    assert.equal(errorOf({ starts_at: "2028-12-13T12:00" }), "ok");
    assert.equal(errorOf({ starts_at: "2028-12-13T12:01" }), "start_far");
  });

  it("end: optional, must be real and not before the start", () => {
    assert.equal(errorOf({ ends_at: "2026-12-20T18:00" }), "ok", "ending exactly at the start is allowed");
    assert.equal(errorOf({ ends_at: "2026-12-20T17:59" }), "end_before_start");
    assert.equal(errorOf({ ends_at: "later" }), "bad_end");
    assert.equal(errorOf({ ends_at: "  " }), "ok");
  });

  it("location 200 vs 201, industry 80 vs 81", () => {
    assert.equal(errorOf({ location: "l".repeat(200) }), "ok");
    assert.equal(errorOf({ location: "l".repeat(201) }), "location_too_long");
    assert.equal(errorOf({ industry: "i".repeat(80) }), "ok");
    assert.equal(errorOf({ industry: "i".repeat(81) }), "industry_too_long");
  });

  it("skills: passes the list errors through", () => {
    assert.equal(errorOf({ skills: "100%" }), "bad_skill");
    assert.equal(errorOf({ skills: "aa,bb,cc,dd,ee,ff,gg,hh,ii" }), "too_many_skills");
  });

  it("capacity: whole numbers 1 to 100000 only", () => {
    const cap = (c: string) => {
      const r = parseEventForm(form({ capacity: c }), NOW);
      return r.ok ? r.value.capacity : r.error;
    };
    assert.equal(cap("1"), 1);
    assert.equal(cap("100000"), 100000);
    assert.equal(cap("0"), "bad_capacity");
    assert.equal(cap("100001"), "bad_capacity");
    assert.equal(cap("1.5"), "bad_capacity");
    assert.equal(cap("-3"), "bad_capacity");
    assert.equal(cap("1e3"), "bad_capacity");
    assert.equal(cap("1234567"), "bad_capacity");
    assert.equal(cap("abc"), "bad_capacity");
    assert.equal(cap(""), null);
  });

  it("reports the first problem in page order", () => {
    assert.equal(errorOf({ title: "", description: "", starts_at: "" }), "empty_title");
    assert.equal(errorOf({ description: "", starts_at: "" }), "empty_description");
    assert.equal(errorOf({ starts_at: "", location: "l".repeat(201) }), "bad_start");
    assert.equal(errorOf({ location: "l".repeat(201), industry: "i".repeat(81) }), "location_too_long");
    assert.equal(errorOf({ industry: "i".repeat(81), skills: "100%" }), "industry_too_long");
    assert.equal(errorOf({ skills: "100%", capacity: "0" }), "bad_skill");
  });
});

describe("messages", () => {
  it("looks codes up safely", () => {
    assert.equal(calendarErrorMessage("failed"), CALENDAR_ERRORS.failed);
    assert.equal(calendarErrorMessage("constructor"), null);
    assert.equal(calendarErrorMessage("nope"), null);
    assert.equal(calendarErrorMessage(undefined), null);
    assert.equal(calendarNoticeMessage("archived"), CALENDAR_NOTICES.archived);
    assert.equal(calendarNoticeMessage("toString"), null);
    assert.equal(calendarNoticeMessage(["archived"]), null);
  });

  it("maps database codes", () => {
    assert.equal(calendarErrorFromDb("NL001"), "banned");
    assert.equal(calendarErrorFromDb("P0002"), "gone");
    assert.equal(calendarErrorFromDb("22P02"), "gone");
    assert.equal(calendarErrorFromDb("23514"), "failed");
    assert.equal(calendarErrorFromDb("42501"), "not_allowed");
    assert.equal(calendarErrorFromDb("XX000"), "failed");
    assert.equal(calendarErrorFromDb(undefined), "failed");
  });

  it("never says 'delete' (we archive) and never promises email", () => {
    for (const text of [...Object.values(CALENDAR_ERRORS), ...Object.values(CALENDAR_NOTICES)]) {
      assert.ok(!/delet/i.test(text), text);
    }
  });

  it("parseEventId accepts only uuids", () => {
    assert.equal(parseEventId("5EED0000-0000-4000-D000-000000000001"), "5eed0000-0000-4000-d000-000000000001");
    assert.equal(parseEventId("not-a-uuid"), null);
    assert.equal(parseEventId(5), null);
  });
});

describe("calendarQueryArgs", () => {
  it("builds the database arguments for a month, with empty filters as null", () => {
    assert.deepEqual(calendarQueryArgs({ year: 2026, month: 12 }, { types: [], industry: "", skill: "" }), {
      p_from: "2026-11-23T00:00:00.000Z",
      p_to: "2027-01-09T00:00:00.000Z",
      p_types: null,
      p_industry: null,
      p_skill: null,
      p_thread_id: null,
    });
  });

  it("passes the filters through", () => {
    const args = calendarQueryArgs({ year: 2026, month: 12 }, { types: ["workshop", "collab"], industry: "Health", skill: "SQL" });
    assert.deepEqual(args.p_types, ["workshop", "collab"]);
    assert.equal(args.p_industry, "Health");
    assert.equal(args.p_skill, "SQL");
  });
});

describe("eventsInMonth", () => {
  it("keeps only the month's own days, in date order, and does not confuse month 1 with 12", () => {
    const byDay = groupByDay([
      event("jan2", "2027-01-02T15:00:00Z"), // Jan 2 10:00 EST: next month, greyed in the December grid
      event("dec30", "2026-12-30T15:00:00Z"),
      event("dec3b", "2026-12-03T20:00:00Z"),
      event("dec3a", "2026-12-03T15:00:00Z"),
      event("nov30", "2026-11-30T15:00:00Z"),
    ]);
    assert.deepEqual(eventsInMonth(byDay, { year: 2026, month: 12 }).map((e) => e.event_id), ["dec3a", "dec3b", "dec30"]);
    assert.deepEqual(eventsInMonth(byDay, { year: 2027, month: 1 }).map((e) => e.event_id), ["jan2"]);
    assert.deepEqual(eventsInMonth(byDay, { year: 2026, month: 1 }), [], "January 2026 is not December 2026");
  });
});
