// Tests for same-day-rules.ts: the posting form's checks that run in the BROWSER as well as on the
// server, and its default shift times. Expected values are written out by hand. The limits themselves
// (and their match with migration 0058) are pinned in same-day.test.ts, which imports them through
// same-day.ts's re-export.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  JOB_FORM_FIELDS,
  checkJobForm,
  defaultShiftTimes,
  easternLocal,
  endAnHourAfter,
  jobFormProblems,
  zipShape,
} from "./same-day-rules.ts";
import { parseZip } from "./zip-lookup.ts";

const form = (fields: Record<string, string>) => (name: string) => fields[name] ?? null;
// Tue Dec 22 2026, 10:00 AM Eastern (15:00 UTC; Eastern is UTC-5 in December).
const NOW = Date.parse("2026-12-22T15:00:00Z");
const good = {
  title: "Event setup crew",
  description: "Set up chairs and tables for an evening event.",
  rate: "25",
  slots: "3",
  starts_at: "2026-12-22T14:00",
  ends_at: "2026-12-22T18:30",
  expires_minutes: "60",
  skills: "Event setup, Lifting",
  work_mode: "remote",
};

describe("the browser-safe file stays browser-safe", () => {
  it("never imports the ZIP table or anything server-only", () => {
    const source = readFileSync(new URL("./same-day-rules.ts", import.meta.url), "utf8");
    const imports = [...source.matchAll(/^import .* from "([^"]+)";/gm)].map((m) => m[1]);
    assert.deepEqual(imports, ["./calendar.ts", "./clean-text.ts", "./geo.ts"]);
  });

  it("the posting form imports its rules from here, never from same-day.ts", () => {
    const component = readFileSync(new URL("../app/_components/SameDayJobForm.tsx", import.meta.url), "utf8");
    assert.match(component, /from "@\/lib\/same-day-rules"/);
    assert.doesNotMatch(component, /from "@\/lib\/same-day"/);
    assert.doesNotMatch(component, /zip-lookup|zip-data/);
  });
});

describe("default shift times", () => {
  it("start at the top of the NEXT hour (Eastern) and end an hour later", () => {
    // 10:00 exactly -> 11:00 (a job can't start "now").
    assert.deepEqual(defaultShiftTimes(NOW), { start: "2026-12-22T11:00", end: "2026-12-22T12:00" });
    // 10:59:59 -> 11:00.
    assert.deepEqual(defaultShiftTimes(NOW + 59 * 60_000 + 59_000), { start: "2026-12-22T11:00", end: "2026-12-22T12:00" });
    // 10:00:01 -> 11:00.
    assert.deepEqual(defaultShiftTimes(NOW + 1000), { start: "2026-12-22T11:00", end: "2026-12-22T12:00" });
  });

  it("roll over midnight into the next day", () => {
    // 11:30 PM Eastern on Dec 22 is 04:30 UTC on Dec 23.
    assert.deepEqual(defaultShiftTimes(Date.parse("2026-12-23T04:30:00Z")), { start: "2026-12-23T00:00", end: "2026-12-23T01:00" });
  });

  it("are always accepted by the form's own start and end checks", () => {
    const { start, end } = defaultShiftTimes(NOW);
    assert.deepEqual(jobFormProblems(form({ ...good, starts_at: start, ends_at: end }), NOW), {});
  });

  it("formats an instant as Eastern wall-clock time, in summer too", () => {
    assert.equal(easternLocal(NOW), "2026-12-22T10:00");
    // July: Eastern is UTC-4.
    assert.equal(easternLocal(Date.parse("2026-07-04T16:05:00Z")), "2026-07-04T12:05");
  });

  it("the end follows the start by an hour, and leaves an unreadable start alone", () => {
    assert.equal(endAnHourAfter("2026-12-22T14:30"), "2026-12-22T15:30");
    assert.equal(endAnHourAfter("2026-12-22T23:30"), "2026-12-23T00:30");
    assert.equal(endAnHourAfter(""), null);
    assert.equal(endAnHourAfter("tomorrow"), null);
  });
});

describe("every problem at once (the browser's check)", () => {
  it("a good form has none", () => {
    assert.deepEqual(jobFormProblems(form(good), NOW), {});
    assert.deepEqual(jobFormProblems(form({ ...good, work_mode: "onsite", site_zip: "25301", radius_mi: "25" }), NOW), {});
  });

  it("marks every bad field, each with its own code", () => {
    const problems = jobFormProblems(
      form({ title: "ab", description: "short", rate: "7", slots: "0", starts_at: "2026-12-22T09:00", ends_at: "x", expires_minutes: "45", skills: "", work_mode: "" }),
      NOW,
    );
    assert.deepEqual(problems, {
      title: "title",
      description: "description",
      rate: "rate",
      slots: "slots",
      starts_at: "start",
      ends_at: "end",
      expires_minutes: "expiry",
      skills: "no_skills",
      work_mode: "work_mode",
    });
  });

  it("only compares the end with a start that is itself fine", () => {
    // A bad start and an end BEFORE it: only the start is reported (the end can't be judged yet).
    assert.deepEqual(jobFormProblems(form({ ...good, starts_at: "2026-12-22T09:00", ends_at: "2026-12-22T08:00" }), NOW), { starts_at: "start" });
    // A good start and an end before it: the end is reported.
    assert.deepEqual(jobFormProblems(form({ ...good, ends_at: "2026-12-22T13:00" }), NOW), { ends_at: "end" });
  });

  it("on site: checks the ZIP's shape and the radius, each on its own", () => {
    const onsite = { ...good, work_mode: "onsite" };
    assert.deepEqual(jobFormProblems(form({ ...onsite, site_zip: "", radius_mi: "25" }), NOW), { site_zip: "site_zip" });
    assert.deepEqual(jobFormProblems(form({ ...onsite, site_zip: "25301", radius_mi: "7" }), NOW), { radius_mi: "radius" });
    assert.deepEqual(jobFormProblems(form({ ...onsite, site_zip: "2530", radius_mi: "" }), NOW), { site_zip: "site_zip", radius_mi: "radius" });
    // Remote: a stray ZIP or radius is ignored.
    assert.deepEqual(jobFormProblems(form({ ...good, site_zip: "nope", radius_mi: "7" }), NOW), {});
  });

  it("reports skill-list problems with their own codes", () => {
    assert.deepEqual(jobFormProblems(form({ ...good, skills: "50%" }), NOW), { skills: "bad_skill" });
    assert.deepEqual(jobFormProblems(form({ ...good, skills: "a1,b2,c3,d4,e5,f6,g7,h8,i9" }), NOW), { skills: "too_many_skills" });
  });
});

describe("the first problem in the server's order", () => {
  it("names both the error code and the field", () => {
    assert.deepEqual(checkJobForm(form({ ...good, rate: "7", title: "ab" }), NOW), { ok: false, error: "title", field: "title" });
    // Skills come after the times on the server, even though they're near the top of the page.
    assert.deepEqual(checkJobForm(form({ ...good, skills: "", starts_at: "2026-12-22T09:00" }), NOW), { ok: false, error: "start", field: "starts_at" });
    assert.deepEqual(checkJobForm(form({ ...good, work_mode: "onsite", site_zip: "25301", radius_mi: "8" }), NOW), {
      ok: false,
      error: "radius",
      field: "radius_mi",
    });
  });

  it("returns the cleaned values, with an on-site ZIP and radius but no point (the server adds that)", () => {
    const r = checkJobForm(form({ ...good, title: "  Event   setup crew ", work_mode: "onsite", site_zip: "25301-0001", radius_mi: "10" }), NOW);
    assert.ok(r.ok);
    assert.equal(r.value.title, "Event setup crew");
    assert.deepEqual(r.value.site, { zip: "25301", radiusMi: 10 });
    assert.equal(r.value.startsAt, "2026-12-22T19:00:00.000Z");
  });
});

describe("fields and ZIP shape", () => {
  it("lists the form's fields in page order", () => {
    assert.deepEqual([...JOB_FORM_FIELDS], [
      "title",
      "skills",
      "description",
      "rate",
      "slots",
      "expires_minutes",
      "starts_at",
      "ends_at",
      "work_mode",
      "site_zip",
      "radius_mi",
    ]);
  });

  it("reads a ZIP's shape exactly like zip-lookup.ts does", () => {
    for (const raw of ["25301", " 25301 ", "25301-1234", "2530", "253011", "25301-12", "abcde", "", 25301, null]) {
      assert.equal(zipShape(raw), parseZip(raw), String(raw));
    }
  });
});
