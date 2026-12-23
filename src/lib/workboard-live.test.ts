// Tests for workboard-live.ts (keeping "My board" up to date on screen, migration 0062): reading the
// route's answer strictly, the back-off after failures on both sides of its cap, when a refresh is due,
// and a drift test that ties the counter to the migration's trigger on all three board tables.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { MAX_POLL_MS, POLL_MS, needsRefresh, nextDelay, parseRevision } from "./workboard-live.ts";

const sql = readFileSync(new URL("../../supabase/migrations/0062_workboard_revision.sql", import.meta.url), "utf8");

describe("the polling policy", () => {
  it("asks every 5 seconds and never waits more than a minute", () => {
    assert.equal(POLL_MS, 5000);
    assert.equal(MAX_POLL_MS, 60000);
  });

  it("goes back to 5 seconds after any answer", () => {
    assert.equal(nextDelay(5000, true), 5000);
    assert.equal(nextDelay(40000, true), 5000);
  });

  it("doubles after each failure: 10s, 20s, 40s, then stays at 60s", () => {
    assert.equal(nextDelay(5000, false), 10000);
    assert.equal(nextDelay(10000, false), 20000);
    assert.equal(nextDelay(20000, false), 40000);
    assert.equal(nextDelay(40000, false), 60000);
    assert.equal(nextDelay(60000, false), 60000);
    // A delay below the interval (never set by the hook, but possible by hand) still starts from 5s.
    assert.equal(nextDelay(0, false), 10000);
  });
});

describe("reading the route's answer", () => {
  it("accepts a whole number from 0 up", () => {
    assert.equal(parseRevision({ revision: 0 }), 0);
    assert.equal(parseRevision({ revision: 42 }), 42);
    assert.equal(parseRevision({ revision: 9007199254740991 }), 9007199254740991);
  });

  it("refuses anything else", () => {
    for (const body of [null, undefined, "42", 42, [], {}, { revision: "42" }, { revision: -1 }, { revision: 1.5 }, { revision: 9007199254740992 }, { revision: NaN }, { rev: 1 }]) {
      assert.equal(parseRevision(body), null, JSON.stringify(body));
    }
  });
});

describe("when to refresh", () => {
  it("only when the database is ahead of the board on screen", () => {
    assert.equal(needsRefresh(7, 8), true);
    assert.equal(needsRefresh(7, 7), false);
    assert.equal(needsRefresh(7, 6), false);
    assert.equal(needsRefresh(7, null), false);
  });
});

describe("drift: migration 0062", () => {
  it("bumps the counter on every change to columns, cards and notes", () => {
    for (const table of ["workboard_columns", "workboard_cards", "workboard_notes"]) {
      assert.ok(sql.includes(`after insert or update or delete on ${table}\n  for each row execute function workboard_bump_revision();`), table);
    }
    assert.ok(sql.includes("update workboards set revision = revision + 1"));
  });

  it("the trigger function can't be called through the API, and no write grant is added", () => {
    assert.ok(sql.includes("revoke execute on function workboard_bump_revision() from public, anon, authenticated;"));
    assert.ok(!/\bgrant\b/i.test(sql.replace(/^--.*$/gm, "")));
  });
});
