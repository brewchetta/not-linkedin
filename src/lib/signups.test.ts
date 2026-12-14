// Tests for src/lib/signups.ts. Run with `npm test`.
//
// Numbers are written out by hand on purpose; the "matches the database" tests at the bottom read
// migration 0033 so a change on only one side fails.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  HOSTED_HREF,
  MAX_EVENTS_PER_LOOKUP,
  MY_SIGNUPS_HREF,
  MAX_UPCOMING_SIGNUPS,
  NOTE_FOR_REASON,
  SIGNUP_ERRORS,
  SIGNUP_EVENT_TYPES,
  SIGNUP_NOTICES,
  describeSpots,
  hasEnded,
  parseEventId,
  rosterHref,
  safeBackPath,
  signupAction,
  signupErrorFromDb,
  signupErrorMessage,
  signupNoticeMessage,
  signupWords,
  spotsLeft,
  takesSignups,
  withSignupResult,
  type SignupInfo,
} from "./signups.ts";

const UUID = "5eed0000-0000-4000-d000-000000000001";
const base: SignupInfo = { capacity: 10, signupCount: 3, closed: false, signedUp: false, isOrganizer: false, ended: false };

describe("event types", () => {
  it("lists exactly four types that take signups, and not career", () => {
    assert.deepEqual([...SIGNUP_EVENT_TYPES], ["workshop", "volunteering", "office_hours", "collab"]);
    assert.equal(takesSignups("career"), false);
    for (const t of SIGNUP_EVENT_TYPES) assert.equal(takesSignups(t), true, t);
  });
  it("rejects non-strings and look-alikes", () => {
    assert.equal(takesSignups(undefined), false);
    assert.equal(takesSignups("Workshop"), false);
    assert.equal(takesSignups("constructor"), false);
  });
  it("pins the policy numbers", () => {
    assert.equal(MAX_EVENTS_PER_LOOKUP, 50);
    assert.equal(MAX_UPCOMING_SIGNUPS, 50);
  });
});

describe("parseEventId", () => {
  it("accepts a uuid and lower-cases it", () => {
    assert.equal(parseEventId(UUID.toUpperCase()), UUID);
  });
  it("refuses everything else", () => {
    for (const bad of [undefined, null, 5, "", "abc", UUID + "x", `${UUID}'; drop`]) {
      assert.equal(parseEventId(bad), null, String(bad));
    }
  });
});

describe("messages", () => {
  it("looks codes up safely", () => {
    assert.equal(signupErrorMessage("full"), SIGNUP_ERRORS.full);
    assert.equal(signupErrorMessage("constructor"), null);
    assert.equal(signupErrorMessage(42), null);
    assert.equal(signupNoticeMessage("cancelled"), SIGNUP_NOTICES.cancelled);
    assert.equal(signupNoticeMessage("toString"), null);
  });
  it("maps every database code to the right reason", () => {
    const cases: Record<string, string> = {
      NL001: "banned", NL002: "closed", NL003: "full", NL004: "ended", NL005: "too_many",
      P0002: "gone", "22P02": "gone", "42501": "not_allowed", XX000: "failed",
    };
    for (const [db, want] of Object.entries(cases)) assert.equal(signupErrorFromDb(db), want, db);
    assert.equal(signupErrorFromDb(undefined), "failed");
  });
  it("names the per-account limit in the too_many message", () => {
    assert.match(SIGNUP_ERRORS.too_many, /50 upcoming/);
  });
  it("never tells people a signup was 'deleted'", () => {
    for (const m of Object.values(SIGNUP_NOTICES)) assert.doesNotMatch(m, /delet/i);
  });
});

describe("spots", () => {
  it("is null when unlimited", () => assert.equal(spotsLeft(null, 99), null));
  it("subtracts, and never goes below zero", () => {
    assert.equal(spotsLeft(10, 3), 7);
    assert.equal(spotsLeft(10, 10), 0);
    assert.equal(spotsLeft(10, 11), 0); // capacity lowered after people joined
  });
  it("describes the three situations", () => {
    assert.equal(describeSpots("workshop", null, 12), "12 signed up");
    assert.equal(describeSpots("workshop", 10, 3), "7 of 10 spots left");
    assert.equal(describeSpots("volunteering", 10, 10), "Full (10 of 10 interested)");
    assert.equal(describeSpots("volunteering", 10, 9), "1 of 10 spots left"); // one below the limit is NOT full
  });
  it("has wording for every type", () => {
    for (const t of SIGNUP_EVENT_TYPES) {
      const w = signupWords(t);
      assert.ok(w.join && w.leave && w.going && w.people, t);
    }
    assert.equal(signupWords("volunteering").join, "I'm interested");
  });
});

describe("addresses", () => {
  it("has the pages the panels link to", () => {
    assert.equal(MY_SIGNUPS_HREF, "/happy-hour/signups");
    assert.equal(HOSTED_HREF, "/happy-hour/hosted");
    assert.equal(rosterHref(UUID), `/happy-hour/signups/${UUID}`);
  });
});

describe("hasEnded", () => {
  const now = new Date("2026-12-20T12:00:00Z");
  it("uses the end time when there is one", () => {
    assert.equal(hasEnded("2026-12-20T09:00:00Z", "2026-12-20T13:00:00Z", now), false);
    assert.equal(hasEnded("2026-12-20T09:00:00Z", "2026-12-20T11:00:00Z", now), true);
  });
  it("falls back to the start time", () => {
    assert.equal(hasEnded("2026-12-20T11:59:59Z", null, now), true);
    assert.equal(hasEnded("2026-12-20T12:00:01Z", null, now), false);
  });
  it("is not over at exactly the end moment", () => {
    assert.equal(hasEnded("2026-12-20T09:00:00Z", "2026-12-20T12:00:00Z", now), false);
  });
});

describe("signupAction", () => {
  it("offers sign up to a normal viewer", () => assert.deepEqual(signupAction(base), { kind: "signup" }));
  it("offers cancel to someone who is in", () =>
    assert.deepEqual(signupAction({ ...base, signedUp: true }), { kind: "cancel" }));
  it("lets a person who is in cancel even when closed, full or over", () => {
    for (const extra of [{ closed: true }, { ended: true }, { signupCount: 10 }]) {
      assert.deepEqual(signupAction({ ...base, signedUp: true, ...extra }), { kind: "cancel" });
    }
  });
  it("shows only a note to the organizer, whatever else is true", () => {
    assert.deepEqual(signupAction({ ...base, isOrganizer: true, signedUp: true }), { kind: "none", reason: "organizer" });
  });
  it("refuses over / closed / full in that order", () => {
    assert.deepEqual(signupAction({ ...base, ended: true, closed: true, signupCount: 10 }), { kind: "none", reason: "ended" });
    assert.deepEqual(signupAction({ ...base, closed: true, signupCount: 10 }), { kind: "none", reason: "closed" });
    assert.deepEqual(signupAction({ ...base, signupCount: 10 }), { kind: "none", reason: "full" });
  });
  it("treats capacity - 1 as open, capacity as full, and null as unlimited", () => {
    assert.deepEqual(signupAction({ ...base, signupCount: 9 }), { kind: "signup" });
    assert.deepEqual(signupAction({ ...base, signupCount: 10 }), { kind: "none", reason: "full" });
    assert.deepEqual(signupAction({ ...base, capacity: null, signupCount: 100000 }), { kind: "signup" });
  });
  it("has a note for each refusal reason", () => {
    for (const r of ["organizer", "ended", "closed", "full"] as const) assert.ok(NOTE_FOR_REASON[r], r);
  });
});

describe("safeBackPath", () => {
  it("keeps our own paths", () => {
    assert.equal(safeBackPath("/happy-hour/t/abc?page=2#x", "/f"), "/happy-hour/t/abc?page=2#x");
  });
  it("falls back for anything that could leave the site or break a header", () => {
    for (const bad of ["", "//evil.test", "https://evil.test", "/\\evil", "/a\nb", "/a//b://c", "relative", 5, null, "/" + "a".repeat(300)]) {
      assert.equal(safeBackPath(bad, "/f"), "/f", String(bad));
    }
  });
  it("accepts a path of exactly 300 characters but not 301", () => {
    assert.equal(safeBackPath("/" + "a".repeat(299), "/f").length, 300);
    assert.equal(safeBackPath("/" + "a".repeat(300), "/f"), "/f");
  });
});

describe("withSignupResult", () => {
  it("adds an error, replacing an old result and keeping other params and the hash", () => {
    assert.equal(
      withSignupResult("/happy-hour/calendar?type=workshop&signup_notice=signed_up#e1", { error: "full" }),
      "/happy-hour/calendar?type=workshop&signup_error=full#e1",
    );
  });
  it("adds a notice to a bare path, and nothing when there is no result", () => {
    assert.equal(withSignupResult("/x", { notice: "cancelled" }), "/x?signup_notice=cancelled");
    assert.equal(withSignupResult("/x?signup_error=full", {}), "/x");
  });
});

describe("matches migration 0033", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0033_event_signups.sql", import.meta.url), "utf8");
  it("lists the same event types", () => {
    const m = sql.match(/select p_type in \(([^)]*)\)/);
    assert.ok(m, "event_type_takes_signups not found");
    const types = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    assert.deepEqual(types, [...SIGNUP_EVENT_TYPES]);
  });
  it("has the same caps", () => {
    assert.match(sql, new RegExp(`p_event_ids\\[1:${MAX_EVENTS_PER_LOOKUP}\\]`));
    assert.match(sql, new RegExp(`\\) >= ${MAX_UPCOMING_SIGNUPS} then`));
  });
  it("raises each custom code the app maps", () => {
    for (const code of ["NL002", "NL003", "NL004", "NL005"]) assert.ok(sql.includes(`'${code}'`), code);
  });
  it("has RLS on both tables and no grants to users", () => {
    assert.match(sql, /alter table event_signups enable row level security/);
    assert.match(sql, /alter table event_signup_closures enable row level security/);
    assert.match(sql, /revoke all on event_signups from anon, authenticated/);
    assert.match(sql, /revoke all on event_signup_closures from anon, authenticated/);
    assert.doesNotMatch(sql, /grant (select|insert|update|delete|all)[^;]* on event_signups/);
  });
  it("pins search_path on every function and keeps the internal helper closed", () => {
    const fns = sql.match(/create function [^$]*?\$\$/g) ?? [];
    assert.equal(fns.length, 7);
    for (const f of fns) assert.match(f, /set search_path = public/, f.slice(0, 60));
    assert.match(sql, /revoke execute on function event_type_takes_signups\(text\) from public, anon, authenticated/);
  });
});
