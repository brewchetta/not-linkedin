// Tests for src/lib/hosting.ts. Expected values are worked out by hand; both sides of every boundary
// (the 10-item cap: 9, 10, 11; full at capacity - 1 and at capacity) are tested.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { HOSTED_PANEL_LIMIT, hostedPanel, hostedStatus, seeAllHostedLabel, type HostedRow } from "./hosting.ts";

const row = (n: number, extra: Partial<HostedRow> = {}): HostedRow => ({
  event_id: `e${n}`, event_type: "workshop", title: `T${n}`,
  starts_at: `2026-12-${String(n).padStart(2, "0")}T12:00:00Z`, ends_at: null,
  signup_count: 0, capacity: null, closed: false, ...extra,
});
const rows = (count: number) => Array.from({ length: count }, (_, i) => row(count - i)); // latest first on purpose

describe("policy", () => {
  it("shows 10", () => assert.equal(HOSTED_PANEL_LIMIT, 10));
});

describe("hostedPanel", () => {
  it("9 rows: all shown, no more", () => {
    const r = hostedPanel(rows(9));
    assert.deepEqual([r.shown.length, r.total, r.hasMore], [9, 9, false]);
  });
  it("10 rows: all shown, still no more", () => {
    const r = hostedPanel(rows(10));
    assert.deepEqual([r.shown.length, r.total, r.hasMore], [10, 10, false]);
  });
  it("11 rows: the 10 soonest, and more", () => {
    const r = hostedPanel(rows(11));
    assert.deepEqual(r.shown.map((x) => x.event_id), ["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8", "e9", "e10"]);
    assert.deepEqual([r.total, r.hasMore], [11, true]);
  });
  it("is empty for nothing, honours another limit, keeps ties in input order and sinks bad dates", () => {
    assert.deepEqual(hostedPanel([]), { shown: [], total: 0, hasMore: false });
    assert.equal(hostedPanel(rows(5), 2).shown.length, 2);
    const t = "2026-12-20T12:00:00Z";
    const tie = hostedPanel([row(1, { event_id: "a", starts_at: t }), row(2, { event_id: "b", starts_at: t })]);
    assert.deepEqual(tie.shown.map((x) => x.event_id), ["a", "b"]);
    const bad = hostedPanel([row(1, { event_id: "bad", starts_at: "nope" }), row(2, { event_id: "ok" })]);
    assert.deepEqual(bad.shown.map((x) => x.event_id), ["ok", "bad"]);
  });
  it("does not change its input", () => {
    const input = rows(3);
    hostedPanel(input);
    assert.deepEqual(input.map((x) => x.event_id), ["e3", "e2", "e1"]);
  });
});

describe("hostedStatus", () => {
  it("unlimited events show the count only", () => {
    assert.equal(hostedStatus(row(1, { signup_count: 12 })), "12 signed up");
    assert.equal(hostedStatus(row(1, { signup_count: 0 })), "0 signed up");
    assert.equal(hostedStatus(row(1, { signup_count: 1 })), "1 signed up");
  });
  it("adds 'closed' when signups are closed", () => {
    assert.equal(hostedStatus(row(1, { signup_count: 3, closed: true })), "3 signed up · closed");
    assert.equal(hostedStatus(row(1, { signup_count: 3, capacity: 10, closed: true })), "3 / 10 signed up · closed");
  });
  it("shows count / capacity, and says 'full' exactly at capacity", () => {
    assert.equal(hostedStatus(row(1, { signup_count: 19, capacity: 20 })), "19 / 20 signed up"); // one below: not full
    assert.equal(hostedStatus(row(1, { signup_count: 20, capacity: 20 })), "20 / 20 signed up · full");
    assert.equal(hostedStatus(row(1, { signup_count: 21, capacity: 20 })), "21 / 20 signed up · full"); // capacity lowered later
  });
  it("'full' wins over 'closed' when both are true", () => {
    assert.equal(hostedStatus(row(1, { signup_count: 5, capacity: 5, closed: true })), "5 / 5 signed up · full");
  });
  it("has no line for event types that take no signups", () => {
    assert.equal(hostedStatus(row(1, { event_type: "career", signup_count: 0 })), null);
    for (const t of ["volunteering", "office_hours", "collab"]) assert.ok(hostedStatus(row(1, { event_type: t })), t);
  });
});

describe("labels", () => {
  it("words the see-all link", () => assert.equal(seeAllHostedLabel(12), "See all 12 hosted events"));
});
