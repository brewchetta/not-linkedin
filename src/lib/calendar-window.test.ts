// Tests for src/lib/calendar-window.ts. Expected values are worked out by hand.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { eventsInWindow, windowEnd, windowLabel, windowMonths } from "./calendar-window.ts";
import type { CalendarEvent } from "./calendar.ts";

const ev = (id: string, starts_at: string): CalendarEvent => ({
  event_id: id, thread_id: "t" + id, event_type: "workshop", title: id, description: "d", starts_at, ends_at: null,
  location: null, is_online: false, industry: null, capacity: null, skills: [], organizer_id: "o", organizer_handle: "h",
  organizer_name: "n", organizer_type: "company", i_am_organizer: false, i_am_subscribed: false,
});

describe("windowEnd", () => {
  it("is 13 days after the start (14 days in all)", () => {
    assert.equal(windowEnd("2026-12-01"), "2026-12-14");
    assert.equal(windowEnd("2026-12-18"), "2026-12-31"); // 18 + 13 = 31
    assert.equal(windowEnd("2026-12-19"), "2027-01-01"); // rolls into the next year
  });
});

describe("windowLabel", () => {
  it("shows both ends without a year inside one year", () => {
    assert.equal(windowLabel("2026-12-18"), "Dec 18 – Dec 31");
    assert.equal(windowLabel("2026-03-01"), "Mar 1 – Mar 14");
  });
  it("adds the year when the window crosses New Year", () => {
    assert.equal(windowLabel("2026-12-25"), "Dec 25 – Jan 7, 2027"); // 25 + 13 = 38 = Jan 7
  });
});

describe("windowMonths", () => {
  it("is one month when the window stays inside it", () => {
    assert.deepEqual(windowMonths("2026-12-01"), [{ year: 2026, month: 12 }]);
    assert.deepEqual(windowMonths("2026-12-18"), [{ year: 2026, month: 12 }]); // ends Dec 31
  });
  it("is two months when it crosses a month end, and across a year", () => {
    assert.deepEqual(windowMonths("2026-11-25"), [{ year: 2026, month: 11 }, { year: 2026, month: 12 }]);
    assert.deepEqual(windowMonths("2026-12-19"), [{ year: 2026, month: 12 }, { year: 2027, month: 1 }]);
  });
});

describe("eventsInWindow", () => {
  // Noon UTC is 7 AM Eastern in winter, so the Eastern date equals the UTC date here.
  const e1 = ev("a", "2026-12-18T17:00:00Z");
  const e2 = ev("b", "2026-12-31T17:00:00Z");
  const before = ev("c", "2026-12-17T17:00:00Z");
  const after = ev("d", "2027-01-01T17:00:00Z");
  it("keeps the first and last day, drops the days either side (both sides of each boundary)", () => {
    const got = eventsInWindow([after, e2, before, e1], "2026-12-18").map((e) => e.event_id);
    assert.deepEqual(got, ["a", "b"]);
  });
  it("lists a repeated event once and sorts soonest first", () => {
    const got = eventsInWindow([e2, e1, e1], "2026-12-18").map((e) => e.event_id);
    assert.deepEqual(got, ["a", "b"]);
  });
  it("skips an event whose date cannot be read", () => {
    assert.deepEqual(eventsInWindow([ev("x", "not a date")], "2026-12-18"), []);
  });
});
