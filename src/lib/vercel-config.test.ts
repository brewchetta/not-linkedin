// Drift tests for vercel.json (the Vercel Schedules that send the job-match email). They read the
// file and the route files as text and check the promises that, if broken, would fail silently in
// production (a schedule that points at a route that doesn't exist just shows a red run; a leftover
// `crons` entry would run the job twice). Run with `npm test`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { DIGEST_TIME_ZONE } from "./job-digest.ts";

const projectUrl = (relativePath: string) => new URL(`../../${relativePath}`, import.meta.url);
const readProjectFile = (relativePath: string) => readFileSync(projectUrl(relativePath), "utf8");

type Schedule = { schedule: string; timezone?: string; path?: string; requestMethod?: string; function?: string; topic?: string };
const config = JSON.parse(readProjectFile("vercel.json")) as { crons?: unknown; schedules?: Record<string, Schedule> };
const schedules = config.schedules ?? {};

// Minutes after midnight for a fixed daily time like "30 13 * * *" (minute 30, hour 13), or null
// if the expression is anything but "this minute of this hour, every day".
function dailyMinuteOfDay(cron: string): number | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
  if (!/^\d{1,2}$/.test(minute) || !/^\d{1,2}$/.test(hour)) return null;
  if (dayOfMonth !== "*" || month !== "*" || dayOfWeek !== "*") return null;
  return Number(hour) * 60 + Number(minute);
}

describe("vercel.json schedules", () => {
  it("has exactly the two job-match schedules and the collab reminders (names are pinned: renaming one resets its history on Vercel)", () => {
    assert.deepEqual(Object.keys(schedules).sort(), ["collab-event-reminders", "job-match-digest", "job-match-digest-test"]);
  });

  it("has no legacy `crons` entry: with both, the route would run twice for every occurrence", () => {
    assert.equal("crons" in config, false);
  });

  it("pins the times: 1:00 PM and 1:30 PM for the digest, 7:00 AM for collab reminders, all in America/New_York", () => {
    assert.equal(schedules["job-match-digest"].schedule, "0 13 * * *");
    assert.equal(schedules["job-match-digest-test"].schedule, "30 13 * * *");
    // Collab reminders (migration 0056): every morning at 7:00, with a 36-hour look-ahead (collab-calendar.ts).
    assert.equal(schedules["collab-event-reminders"].schedule, "0 7 * * *");
    for (const [name, entry] of Object.entries(schedules)) {
      assert.equal(entry.timezone, "America/New_York", `${name}: timezone`);
      assert.equal(entry.timezone, DIGEST_TIME_ZONE, `${name}: must equal DIGEST_TIME_ZONE, which decides what 'once a day' means`);
    }
  });

  it("the time zone is one this runtime knows", () => {
    assert.doesNotThrow(() => new Intl.DateTimeFormat("en", { timeZone: DIGEST_TIME_ZONE }));
  });

  it("each schedule is a once-a-day fixed time (Hobby allows at most daily precision... and the claim table counts days)", () => {
    for (const [name, entry] of Object.entries(schedules)) {
      assert.notEqual(dailyMinuteOfDay(entry.schedule), null, `${name}: '${entry.schedule}' must be 'minute hour * * *'`);
    }
  });

  it("the test run is later than the real run by at least Hobby's 15-minute jitter window, so they can't swap order", () => {
    const real = dailyMinuteOfDay(schedules["job-match-digest"].schedule);
    const test = dailyMinuteOfDay(schedules["job-match-digest-test"].schedule);
    assert.ok(real !== null && test !== null, "both must be fixed daily times");
    assert.ok(test - real >= 15, `gap is ${test - real} minutes`);
  });

  it("every schedule is a path target with POST (one target only), pointing at a real route that answers POST", () => {
    for (const [name, entry] of Object.entries(schedules)) {
      assert.equal(entry.requestMethod, "POST", `${name}: requestMethod`);
      assert.ok(entry.path?.startsWith("/api/cron/"), `${name}: path '${entry.path}' must live under /api/cron/, which the proxy skips`);
      assert.equal(entry.function, undefined, `${name}: exactly one target (path)`);
      assert.equal(entry.topic, undefined, `${name}: exactly one target (path)`);
      const routeFile = `src/app${entry.path}/route.ts`;
      assert.ok(existsSync(projectUrl(routeFile)), `${name}: ${routeFile} does not exist`);
      const source = readProjectFile(routeFile);
      assert.match(source, /export async function POST\(/, `${name}: the route must export POST`);
      assert.match(source, /export const maxDuration = \d+;/, `${name}: maxDuration must be a literal number in the route file`);
    }
  });

  it("the two schedules call two different routes, and the test route runs the 'test' kind", () => {
    assert.notEqual(schedules["job-match-digest"].path, schedules["job-match-digest-test"].path);
    assert.match(readProjectFile("src/app/api/cron/job-match-digest/route.ts"), /handleDigestRequest\(request, "daily"\)/);
    assert.match(readProjectFile("src/app/api/cron/job-match-digest-test/route.ts"), /handleDigestRequest\(request, "test"\)/);
  });

  it("the proxy leaves /api/cron/ alone (a scheduler has no login)", () => {
    assert.ok(readProjectFile("src/proxy.ts").includes("api/cron/"));
  });
});
