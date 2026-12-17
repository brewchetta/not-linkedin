// Tests for src/lib/going.ts. Expected orders are worked out by hand; both sides of every boundary
// (the 10-item cap: 9, 10, 11) are tested.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GOING_TAG, MY_EVENTS_PANEL_LIMIT, goingFirst, goingIdSet, markGoing, panelEvents, panelWhen, seeAllLabel, soonestFirst, type SignupRow } from "./going.ts";

const ev = (event_id: string, starts_at: string, i_am_going?: boolean) => ({ event_id, starts_at, i_am_going });
const ids = (list: { event_id: string }[]) => list.map((e) => e.event_id);

describe("policy numbers", () => {
  it("shows 10 events and says 'You're going'", () => {
    assert.equal(MY_EVENTS_PANEL_LIMIT, 10);
    assert.equal(GOING_TAG, "You're going");
  });
});

describe("goingIdSet / markGoing", () => {
  it("collects ids and marks events true/false without changing the input", () => {
    const set = goingIdSet([{ event_id: "a" }, { event_id: "c" }, { event_id: "a" }]);
    assert.equal(set.size, 2); // the repeat collapses
    const input = [ev("a", "2026-12-23T10:00:00Z"), ev("b", "2026-12-23T11:00:00Z")];
    const out = markGoing(input, set);
    assert.deepEqual(out.map((e) => e.i_am_going), [true, false]);
    assert.equal(input[0].i_am_going, undefined, "the input is untouched");
  });
  it("marks nothing for an empty set", () => {
    assert.deepEqual(markGoing([ev("a", "2026-12-23T10:00:00Z")], new Set()).map((e) => e.i_am_going), [false]);
  });
});

describe("goingFirst", () => {
  it("puts mine first (soonest first), then the rest (soonest first)", () => {
    // by time: a 08:00 (not going), b 09:00 (going), c 10:00 (not going), d 11:00 (going), e 07:00 (going)
    const list = [
      ev("a", "2026-12-23T08:00:00Z", false),
      ev("b", "2026-12-23T09:00:00Z", true),
      ev("c", "2026-12-23T10:00:00Z", false),
      ev("d", "2026-12-23T11:00:00Z", true),
      ev("e", "2026-12-23T07:00:00Z", true),
    ];
    // going: e 07, b 09, d 11; then rest: a 08, c 10.
    assert.deepEqual(ids(goingFirst(list)), ["e", "b", "d", "a", "c"]);
  });
  it("sorts a not-going list by time and treats a missing flag as not going", () => {
    const list = [ev("late", "2026-12-23T12:00:00Z"), ev("early", "2026-12-23T06:00:00Z")];
    assert.deepEqual(ids(goingFirst(list)), ["early", "late"]);
  });
  it("keeps input order for events at the same moment, inside each group", () => {
    const t = "2026-12-23T09:00:00Z";
    assert.deepEqual(ids(goingFirst([ev("n1", t, false), ev("g1", t, true), ev("n2", t, false), ev("g2", t, true)])), ["g1", "g2", "n1", "n2"]);
  });
  it("puts an unreadable time last in its group and never throws", () => {
    const list = [ev("bad", "not a date", true), ev("ok", "2026-12-23T09:00:00Z", true), ev("badn", "nope", false), ev("okn", "2026-12-24T09:00:00Z", false)];
    assert.deepEqual(ids(goingFirst(list)), ["ok", "bad", "okn", "badn"]);
  });
  it("is empty for an empty list and does not change the input", () => {
    assert.deepEqual(goingFirst([]), []);
    const input = [ev("b", "2026-12-23T10:00:00Z", false), ev("a", "2026-12-23T09:00:00Z", true)];
    goingFirst(input);
    assert.deepEqual(ids(input), ["b", "a"]);
  });
  it("only a true flag counts (not just any truthy value)", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const odd = { event_id: "odd", starts_at: "2026-12-23T05:00:00Z", i_am_going: "yes" as any };
    assert.deepEqual(ids(goingFirst([ev("a", "2026-12-23T09:00:00Z", true), odd])), ["a", "odd"]);
  });
});

describe("soonestFirst (the agenda under the calendar)", () => {
  it("orders by date and time only: events I am going to stay where their date puts them", () => {
    // by time: e 07 (going), a 08, b 09 (going), c 10, d 11 (going). goingFirst would give e, b, d, a, c.
    const list = [
      ev("a", "2026-12-23T08:00:00Z", false),
      ev("b", "2026-12-23T09:00:00Z", true),
      ev("c", "2026-12-23T10:00:00Z", false),
      ev("d", "2026-12-23T11:00:00Z", true),
      ev("e", "2026-12-23T07:00:00Z", true),
    ];
    assert.deepEqual(ids(soonestFirst(list)), ["e", "a", "b", "c", "d"]);
  });
  it("orders across days and months by the real moment, not by text", () => {
    const list = [ev("jan", "2027-01-02T09:00:00Z"), ev("dec30", "2026-12-30T09:00:00Z"), ev("dec3", "2026-12-03T09:00:00Z")];
    assert.deepEqual(ids(soonestFirst(list)), ["dec3", "dec30", "jan"]);
  });
  it("keeps input order for events at the same moment, puts an unreadable time last and never throws", () => {
    const t = "2026-12-23T09:00:00Z";
    assert.deepEqual(ids(soonestFirst([ev("x", t), ev("bad", "not a date"), ev("y", t), ev("early", "2026-12-23T08:00:00Z")])), ["early", "x", "y", "bad"]);
  });
  it("is empty for an empty list and does not change the input", () => {
    assert.deepEqual(soonestFirst([]), []);
    const input = [ev("b", "2026-12-23T10:00:00Z"), ev("a", "2026-12-23T09:00:00Z")];
    soonestFirst(input);
    assert.deepEqual(ids(input), ["b", "a"]);
  });
});

describe("panelEvents", () => {
  const row = (n: number): SignupRow => ({
    event_id: `e${n}`, event_type: "workshop", title: `T${n}`,
    // n = 1..12 -> 2026-12-{n padded} at noon UTC, so a bigger n is later
    starts_at: `2026-12-${String(n).padStart(2, "0")}T12:00:00Z`, ends_at: null,
  });
  const rows = (count: number) => Array.from({ length: count }, (_, i) => row(count - i)); // newest first on purpose

  it("9 rows: all shown, no 'more'", () => {
    const r = panelEvents(rows(9));
    assert.equal(r.shown.length, 9);
    assert.equal(r.total, 9);
    assert.equal(r.hasMore, false);
  });
  it("exactly 10 rows: all shown, still no 'more'", () => {
    const r = panelEvents(rows(10));
    assert.equal(r.shown.length, 10);
    assert.equal(r.hasMore, false);
  });
  it("11 rows: the 10 SOONEST are shown and there is 'more'", () => {
    const r = panelEvents(rows(11));
    assert.deepEqual(r.shown.map((x) => x.event_id), ["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8", "e9", "e10"]);
    assert.equal(r.total, 11);
    assert.equal(r.hasMore, true);
  });
  it("is empty for no rows and honours another limit", () => {
    assert.deepEqual(panelEvents([]), { shown: [], total: 0, hasMore: false });
    assert.equal(panelEvents(rows(5), 2).shown.length, 2);
    assert.equal(panelEvents(rows(5), 2).hasMore, true);
  });
});

describe("labels", () => {
  it("writes the panel date in Eastern time", () => {
    // 2026-12-23T13:00Z = 8:00 AM EST (UTC-5); Dec 23 2026 is a Wednesday.
    assert.equal(panelWhen("2026-12-23T13:00:00Z"), "Wed, Dec 23, 8:00 AM ET");
  });
  it("words the see-all link with the total", () => assert.equal(seeAllLabel(12), "See all 12 signups"));
});
