// Tests for src/lib/calendar-day.ts. Expected values are worked out by hand (arithmetic in the
// comments), never computed with the code under test; both sides of every boundary are tested.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  dayHref,
  dayQueryArgs,
  dayTitle,
  dayWindow,
  durationLabel,
  eventCountLabel,
  eventsOnDay,
  monthOfDay,
  parseDayParam,
  shiftDay,
} from "./calendar-day.ts";
import type { CalendarEvent } from "./calendar.ts";

const ev = (id: string, starts_at: string): CalendarEvent => ({
  event_id: id, thread_id: "t" + id, event_type: "workshop", title: id, description: "d", starts_at, ends_at: null,
  location: null, is_online: false, industry: null, capacity: null, skills: [], organizer_id: "o", organizer_handle: "h",
  organizer_name: "n", organizer_type: "company", i_am_organizer: false, i_am_subscribed: false,
});

describe("parseDayParam", () => {
  it("accepts real dates", () => {
    assert.equal(parseDayParam("2026-12-23"), "2026-12-23");
    assert.equal(parseDayParam("2028-02-29"), "2028-02-29"); // 2028 is a leap year
  });
  it("refuses dates that do not exist", () => {
    assert.equal(parseDayParam("2026-02-29"), null); // 2026 is not a leap year
    assert.equal(parseDayParam("2026-02-30"), null);
    assert.equal(parseDayParam("2026-04-31"), null);
    assert.equal(parseDayParam("2026-13-01"), null);
    assert.equal(parseDayParam("2026-00-10"), null);
    assert.equal(parseDayParam("2026-12-00"), null);
    assert.equal(parseDayParam("2026-12-32"), null);
  });
  it("accepts years 2000 and 2100 but not 1999 or 2101", () => {
    assert.equal(parseDayParam("2000-01-01"), "2000-01-01");
    assert.equal(parseDayParam("2100-12-31"), "2100-12-31");
    assert.equal(parseDayParam("1999-12-31"), null);
    assert.equal(parseDayParam("2101-01-01"), null);
  });
  it("refuses other shapes and types", () => {
    for (const bad of [undefined, null, 5, "", "2026-12-3", "2026-1-23", "20261223", "2026-12-23x", " 2026-12-23", "2026-12-23T00:00", ["2026-12-23"]]) {
      assert.equal(parseDayParam(bad), null, String(bad));
    }
  });
});

describe("shiftDay / monthOfDay", () => {
  it("moves across month and year ends", () => {
    assert.equal(shiftDay("2026-12-31", 1), "2027-01-01");
    assert.equal(shiftDay("2027-01-01", -1), "2026-12-31");
    assert.equal(shiftDay("2026-03-01", -1), "2026-02-28");
    assert.equal(shiftDay("2028-03-01", -1), "2028-02-29");
    assert.equal(shiftDay("2026-12-23", 0), "2026-12-23");
    assert.equal(shiftDay("2026-12-23", 7), "2026-12-30");
  });
  it("names the month of a day", () => {
    assert.deepEqual(monthOfDay("2026-12-23"), { year: 2026, month: 12 });
  });
});

describe("dayWindow", () => {
  it("is midnight to midnight Eastern: winter = UTC-5", () => {
    // 2026-12-23 00:00 EST = 05:00 UTC; the next midnight is 2026-12-24 05:00 UTC.
    assert.deepEqual(dayWindow("2026-12-23"), { from: "2026-12-23T05:00:00.000Z", to: "2026-12-24T05:00:00.000Z" });
  });
  it("summer = UTC-4", () => {
    // 2026-07-04 00:00 EDT = 04:00 UTC.
    assert.deepEqual(dayWindow("2026-07-04"), { from: "2026-07-04T04:00:00.000Z", to: "2026-07-05T04:00:00.000Z" });
  });
  it("is 23 hours long when clocks spring forward (2026-03-08)", () => {
    // 03-08 00:00 EST = 05:00 UTC; 03-09 00:00 EDT = 04:00 UTC; 23 hours apart.
    assert.deepEqual(dayWindow("2026-03-08"), { from: "2026-03-08T05:00:00.000Z", to: "2026-03-09T04:00:00.000Z" });
  });
  it("is 25 hours long when clocks fall back (2026-11-01)", () => {
    // 11-01 00:00 EDT = 04:00 UTC; 11-02 00:00 EST = 05:00 UTC; 25 hours apart.
    assert.deepEqual(dayWindow("2026-11-01"), { from: "2026-11-01T04:00:00.000Z", to: "2026-11-02T05:00:00.000Z" });
  });
  it("rolls over the end of a year", () => {
    assert.deepEqual(dayWindow("2026-12-31"), { from: "2026-12-31T05:00:00.000Z", to: "2027-01-01T05:00:00.000Z" });
  });
});

describe("dayQueryArgs", () => {
  it("turns empty filters into nulls and passes the window", () => {
    assert.deepEqual(dayQueryArgs("2026-12-23", { types: [], industry: "", skill: "" }), {
      p_from: "2026-12-23T05:00:00.000Z", p_to: "2026-12-24T05:00:00.000Z",
      p_types: null, p_industry: null, p_skill: null, p_thread_id: null,
    });
  });
  it("passes filters through", () => {
    const args = dayQueryArgs("2026-12-23", { types: ["workshop"], industry: "Health", skill: "SQL" });
    assert.deepEqual(args?.p_types, ["workshop"]);
    assert.equal(args?.p_industry, "Health");
    assert.equal(args?.p_skill, "SQL");
  });
});

describe("eventsOnDay", () => {
  it("keeps only that Eastern day, soonest first", () => {
    // 2026-12-24T04:59Z = 11:59 PM EST on the 23rd (in); 05:00Z = midnight on the 24th (out);
    // 2026-12-23T04:59Z = 11:59 PM EST on the 22nd (out); 05:00Z = midnight on the 23rd (in).
    const events = [
      ev("late", "2026-12-24T04:59:00Z"), ev("next", "2026-12-24T05:00:00Z"),
      ev("prev", "2026-12-23T04:59:00Z"), ev("first", "2026-12-23T05:00:00Z"), ev("noon", "2026-12-23T17:00:00Z"),
    ];
    assert.deepEqual(eventsOnDay(events, "2026-12-23").map((e) => e.event_id), ["first", "noon", "late"]);
  });
  it("keeps input order for events at the same moment", () => {
    const events = [ev("a", "2026-12-23T17:00:00Z"), ev("b", "2026-12-23T17:00:00Z")];
    assert.deepEqual(eventsOnDay(events, "2026-12-23").map((e) => e.event_id), ["a", "b"]);
  });
  it("is empty when nothing matches", () => assert.deepEqual(eventsOnDay([ev("a", "2026-12-23T17:00:00Z")], "2026-12-25"), []));
});

describe("labels", () => {
  it("writes the day in words", () => {
    // 2026-12-23: Dec 25 2026 is a Friday, so Dec 23 is a Wednesday.
    assert.equal(dayTitle("2026-12-23"), "Wednesday, December 23, 2026");
    assert.equal(dayTitle("2028-02-29"), "Tuesday, February 29, 2028"); // 2028-02-29 is a Tuesday
  });
  it("counts events", () => {
    assert.equal(eventCountLabel(0), "No events");
    assert.equal(eventCountLabel(-3), "No events");
    assert.equal(eventCountLabel(1), "1 event");
    assert.equal(eventCountLabel(2), "2 events");
  });
  it("describes durations", () => {
    const s = "2026-12-23T17:00:00Z";
    assert.equal(durationLabel(s, null), null);
    assert.equal(durationLabel(s, s), null); // zero length
    assert.equal(durationLabel(s, "2026-12-23T16:00:00Z"), null); // ends before it starts
    assert.equal(durationLabel(s, "2026-12-23T17:00:59Z"), null); // under a minute
    assert.equal(durationLabel(s, "2026-12-23T17:01:00Z"), "1 min");
    assert.equal(durationLabel(s, "2026-12-23T17:59:00Z"), "59 min");
    assert.equal(durationLabel(s, "2026-12-23T18:00:00Z"), "1 hour");
    assert.equal(durationLabel(s, "2026-12-23T19:00:00Z"), "2 hours");
    assert.equal(durationLabel(s, "2026-12-23T18:30:00Z"), "1 hr 30 min");
    assert.equal(durationLabel(s, "2026-12-24T16:59:00Z"), "23 hr 59 min");
    assert.equal(durationLabel(s, "2026-12-24T17:00:00Z"), "1 day");
    assert.equal(durationLabel(s, "2026-12-25T17:00:00Z"), "2 days");
    assert.equal(durationLabel(s, "2026-12-24T18:00:00Z"), "25 hours"); // not a whole number of days
    assert.equal(durationLabel("garbage", s), null);
    assert.equal(durationLabel(s, "garbage"), null);
  });
});

describe("dayHref", () => {
  it("is a clean path without filters", () => assert.equal(dayHref("2026-12-23"), "/happy-hour/calendar/day/2026-12-23"));
  it("keeps the filters", () => {
    assert.equal(
      dayHref("2026-12-23", { types: ["workshop", "collab"], industry: "Health care", skill: "SQL" }),
      "/happy-hour/calendar/day/2026-12-23?type=workshop&type=collab&industry=Health+care&skill=SQL",
    );
  });
});
