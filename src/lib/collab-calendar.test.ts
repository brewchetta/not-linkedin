// Tests for collab-calendar.ts (the calendar inside a collab, migration 0056), including drift tests
// that read the migration so the limits and privacy rules here can't slip away from the database's.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  AGENDA_DAYS,
  EVENT_ERRORS,
  EVENT_NOTICES,
  MAX_EVENT_DAYS,
  MAX_EVENT_DETAILS,
  MAX_EVENT_LOCATION,
  MAX_EVENT_TITLE,
  MAX_UPCOMING_EVENTS,
  MAX_WINDOW_DAYS,
  MIN_EVENT_TITLE,
  REMINDER_EMAIL_NOTE,
  REMINDER_LEAD_HOURS,
  REMINDER_SUBJECT,
  UPCOMING_PANEL_DAYS,
  agendaWindow,
  buildCollabReminderEmail,
  collabCalendarHref,
  collabEventHref,
  editEventHref,
  eventByline,
  eventError,
  eventErrorFromDb,
  eventNotice,
  eventsByDay,
  isoToEasternLocal,
  parseEventForm,
  reminderWindow,
} from "./collab-calendar.ts";

const sql = readFileSync(new URL("../../supabase/migrations/0056_collab_calendar.sql", import.meta.url), "utf8");
const code = sql.replace(/--[^\n]*/g, "");
const vercel = JSON.parse(readFileSync(new URL("../../vercel.json", import.meta.url), "utf8")) as { schedules: Record<string, { schedule: string; path: string }> };

const P = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";
const E = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
// Noon Eastern on Dec 22 2026 (winter: UTC-5), so 17:00 UTC.
const NOW = new Date("2026-12-22T17:00:00Z");
const form = (fields: Record<string, string>) => (name: string) => fields[name] ?? null;
const ok = { title: "Sketch review", starts_at: "2026-12-23T18:30", ends_at: "", location: "", details: "" };

describe("limits match migration 0056", () => {
  it("are pinned as literals", () => {
    assert.equal(MIN_EVENT_TITLE, 3);
    assert.equal(MAX_EVENT_TITLE, 80);
    assert.equal(MAX_EVENT_LOCATION, 200);
    assert.equal(MAX_EVENT_DETAILS, 1000);
    assert.equal(MAX_EVENT_DAYS, 14);
    assert.equal(MAX_UPCOMING_EVENTS, 100);
    assert.equal(MAX_WINDOW_DAYS, 100);
    assert.equal(UPCOMING_PANEL_DAYS, 7);
    assert.equal(AGENDA_DAYS, 60);
    assert.equal(REMINDER_LEAD_HOURS, 36);
  });

  it("equal the numbers in the SQL", () => {
    assert.match(sql, /char_length\(title\) between 3 and 80/);
    assert.match(sql, /ends_at <= starts_at \+ interval '14 days'/);
    assert.match(sql, /char_length\(location\) between 1 and 200/);
    assert.match(sql, /char_length\(details\) between 1 and 1000/);
    assert.match(sql, /starts_at >= now\(\)\) >= 100 then/);
    assert.match(sql, /p_to > p_from \+ interval '100 days'/);
    assert.match(sql, /p_starts_at < now\(\) - interval '1 hour' or p_starts_at > now\(\) \+ interval '2 years'/);
  });

  it("the reminder run is daily at 7:00 AM and its route exists", () => {
    assert.equal(vercel.schedules["collab-event-reminders"].schedule, "0 7 * * *");
    assert.equal(vercel.schedules["collab-event-reminders"].path, "/api/cron/collab-event-reminders");
  });
});

describe("privacy rules stay in migration 0056", () => {
  it("both tables have RLS on and no user grants; the claim table is for the service role only", () => {
    assert.match(sql, /alter table collab_events enable row level security/);
    assert.match(sql, /alter table collab_reminder_sends enable row level security/);
    assert.match(sql, /revoke all on collab_events, collab_reminder_sends from anon, authenticated/);
    assert.match(code, /grant select, insert, delete on collab_reminder_sends to service_role;/);
    assert.doesNotMatch(code, /grant [a-z, ]+ on collab_events/i);
    assert.doesNotMatch(code, /grant [a-z, ]+ on [a-z_, ]*\bto (anon|authenticated)/i);
  });

  it("user functions are closed to anon and open to signed-in users; the run's function only to the service role", () => {
    for (const fn of ["add_collab_event", "update_collab_event", "delete_collab_event", "get_collab_events", "get_collab_event_for_edit", "get_my_upcoming_collab_events"]) {
      assert.match(sql, new RegExp(`revoke execute on function ${fn}\\([^)]*\\) from public, anon;`), fn);
      assert.match(sql, new RegExp(`grant execute on function ${fn}\\([^)]*\\) to authenticated;`), fn);
    }
    assert.match(sql, /revoke execute on function collab_reminders_due\(uuid, timestamptz, timestamptz\) from public, anon, authenticated;/);
    assert.match(sql, /grant execute on function collab_reminders_due\(uuid, timestamptz, timestamptz\) to service_role;/);
    assert.doesNotMatch(code, /grant execute on function collab_reminders_due[^;]*authenticated/);
    assert.match(sql, /revoke execute on function collab_event_check\([^)]*\) from public, anon, authenticated;/);
  });

  it("reading is for members only, and editing for the adder (still a member) or the owner", () => {
    const read = sql.slice(sql.indexOf("create function get_collab_events"), sql.indexOf("create function get_collab_event_for_edit"));
    assert.match(read, /not collab_is_member\(p_project_id, auth\.uid\(\)\) then return; end if;/);
    const editRule = /c\.owner_id = auth\.uid\(\) or \(e\.created_by = auth\.uid\(\) and collab_is_member\(c\.id, auth\.uid\(\)\)\)/g;
    assert.equal((sql.match(editRule) ?? []).length, 3, "update, delete and the edit page use the same rule");
    assert.match(sql, /not collab_caller_ok\('add_collab_event'\) or not collab_is_member\(p_project_id, auth\.uid\(\)\)/);
  });

  it("screens the title, place and details on add and update", () => {
    assert.equal((sql.match(/v_text := v_title \|\| E'\\n' \|\| coalesce\(v_location, ''\) \|\| E'\\n' \|\| coalesce\(v_details, ''\);/g) ?? []).length, 2);
    assert.equal((sql.match(/record_blocked_attempt\(auth\.uid\(\), 'collab', v_blocked, v_text\)/g) ?? []).length, 2);
  });

  it("reminders only cover open projects the person is a member of, once per event", () => {
    const due = sql.slice(sql.indexOf("create function collab_reminders_due"));
    assert.match(due, /join collab_projects c on c\.id = m\.project_id and c\.status = 'open'/);
    assert.match(due, /where m\.person_id = p_person/);
    assert.match(due, /not exists \(select 1 from collab_reminder_sends s where s\.event_id = e\.id and s\.person_id = p_person\)/);
    assert.match(sql, /primary key \(event_id, person_id\)/);
  });
});

describe("codes", () => {
  it("looks up only our own codes", () => {
    assert.equal(eventError("too_many"), EVENT_ERRORS.too_many);
    assert.equal(eventError("constructor"), null);
    assert.equal(eventError(1), null);
    assert.equal(eventNotice("added"), EVENT_NOTICES.added);
    assert.equal(eventNotice("__proto__"), null);
  });

  it("says the numbers and maps database codes", () => {
    assert.match(EVENT_ERRORS.title, /3 to 80 characters/);
    assert.match(EVENT_ERRORS.end, /14 days/);
    assert.match(EVENT_ERRORS.details, /1,000 characters/);
    assert.match(EVENT_ERRORS.too_many, /100 upcoming events/);
    assert.equal(eventErrorFromDb("42501"), "not_allowed");
    assert.equal(eventErrorFromDb("23514"), "start");
    assert.equal(eventErrorFromDb("54000"), "too_many");
    assert.equal(eventErrorFromDb("22P02"), "gone");
    assert.equal(eventErrorFromDb(undefined), "failed");
    assert.match(REMINDER_EMAIL_NOTE, /only go to site staff/);
  });
});

describe("parseEventForm", () => {
  it("accepts a good form and turns Eastern wall time into UTC", () => {
    const r = parseEventForm(form({ ...ok, ends_at: "2026-12-23T19:30", location: "  Video   call ", details: "Line 1\r\n\r\n\r\nLine 2" }), NOW);
    assert.deepEqual(r, {
      ok: true,
      value: { title: "Sketch review", startsAt: "2026-12-23T23:30:00.000Z", endsAt: "2026-12-24T00:30:00.000Z", location: "Video call", details: "Line 1\n\nLine 2" },
    });
  });

  it("empty optional fields become null", () => {
    const r = parseEventForm(form(ok), NOW);
    assert.ok(r.ok);
    assert.equal(r.value.endsAt, null);
    assert.equal(r.value.location, null);
    assert.equal(r.value.details, null);
  });

  it("title: 3 and 80 pass, 2 and 81 fail", () => {
    assert.equal(parseEventForm(form({ ...ok, title: "abc" }), NOW).ok, true);
    assert.equal(parseEventForm(form({ ...ok, title: "x".repeat(80) }), NOW).ok, true);
    assert.deepEqual(parseEventForm(form({ ...ok, title: "ab" }), NOW), { ok: false, error: "title" });
    assert.deepEqual(parseEventForm(form({ ...ok, title: "x".repeat(81) }), NOW), { ok: false, error: "title" });
  });

  it("start: an hour ago passes, just over an hour ago fails; two years ahead passes, more fails; junk fails", () => {
    // NOW is 12:00 ET: 11:00 is exactly an hour ago.
    assert.equal(parseEventForm(form({ ...ok, starts_at: "2026-12-22T11:00" }), NOW).ok, true);
    assert.deepEqual(parseEventForm(form({ ...ok, starts_at: "2026-12-22T10:59" }), NOW), { ok: false, error: "start" });
    // 2 * 365 days after Dec 22 2026 12:00 ET is Dec 21 2028 12:00 ET (2028 is a leap year).
    assert.equal(parseEventForm(form({ ...ok, starts_at: "2028-12-21T12:00" }), NOW).ok, true);
    assert.deepEqual(parseEventForm(form({ ...ok, starts_at: "2028-12-21T12:01" }), NOW), { ok: false, error: "start" });
    assert.deepEqual(parseEventForm(form({ ...ok, starts_at: "tomorrow" }), NOW), { ok: false, error: "start" });
    assert.deepEqual(parseEventForm(form({ title: ok.title }), NOW), { ok: false, error: "start" });
  });

  it("editing keeps an unchanged past start, but a changed one must be in range", () => {
    const past = "2026-12-01T23:00:00.000Z"; // Dec 1, 6:00 PM ET
    assert.equal(parseEventForm(form({ ...ok, starts_at: "2026-12-01T18:00" }), NOW, past).ok, true);
    assert.deepEqual(parseEventForm(form({ ...ok, starts_at: "2026-12-01T18:05" }), NOW, past), { ok: false, error: "start" });
    assert.deepEqual(parseEventForm(form({ ...ok, starts_at: "2026-12-01T18:00" }), NOW, null), { ok: false, error: "start" });
  });

  it("end: after the start and at most 14 days later", () => {
    assert.deepEqual(parseEventForm(form({ ...ok, ends_at: "2026-12-23T18:30" }), NOW), { ok: false, error: "end" });
    assert.deepEqual(parseEventForm(form({ ...ok, ends_at: "2026-12-23T18:00" }), NOW), { ok: false, error: "end" });
    assert.equal(parseEventForm(form({ ...ok, ends_at: "2027-01-06T18:30" }), NOW).ok, true);
    assert.deepEqual(parseEventForm(form({ ...ok, ends_at: "2027-01-06T18:31" }), NOW), { ok: false, error: "end" });
    assert.deepEqual(parseEventForm(form({ ...ok, ends_at: "nope" }), NOW), { ok: false, error: "end" });
  });

  it("place at most 200 and details at most 1000 characters", () => {
    assert.equal(parseEventForm(form({ ...ok, location: "x".repeat(200), details: "y".repeat(1000) }), NOW).ok, true);
    assert.deepEqual(parseEventForm(form({ ...ok, location: "x".repeat(201) }), NOW), { ok: false, error: "location" });
    assert.deepEqual(parseEventForm(form({ ...ok, details: "y".repeat(1001) }), NOW), { ok: false, error: "details" });
  });
});

describe("isoToEasternLocal", () => {
  it("is the reverse of the form's parsing, in winter and summer", () => {
    assert.equal(isoToEasternLocal("2026-12-23T23:30:00.000Z"), "2026-12-23T18:30");
    assert.equal(isoToEasternLocal("2026-07-04T16:05:00Z"), "2026-07-04T12:05"); // summer: UTC-4
    assert.equal(isoToEasternLocal("2026-12-23T05:00:00Z"), "2026-12-23T00:00"); // midnight is 00, not 24
    assert.equal(isoToEasternLocal(null), "");
    assert.equal(isoToEasternLocal("junk"), "");
  });
});

describe("links and windows", () => {
  it("build the calendar, event and edit addresses", () => {
    assert.equal(collabCalendarHref(P), `/happy-hour/collab/${P}#calendar`);
    assert.equal(
      collabCalendarHref(P, { month: { year: 2027, month: 3 }, notice: "added" }),
      `/happy-hour/collab/${P}?month=2027-03&event_notice=added#calendar`,
    );
    assert.equal(collabCalendarHref(P, { error: "blocked", month: null }), `/happy-hour/collab/${P}?event_error=blocked#calendar`);
    assert.equal(collabEventHref(P, E), `/happy-hour/collab/${P}#collab-event-${E}`);
    assert.equal(editEventHref(P, E), `/happy-hour/collab/${P}/events/${E}/edit`);
    assert.equal(editEventHref(P, E, "end"), `/happy-hour/collab/${P}/events/${E}/edit?event_error=end`);
  });

  it("the agenda runs from an hour ago to 60 days ahead; the reminder window is the next 36 hours", () => {
    assert.deepEqual(agendaWindow(NOW), { from: "2026-12-22T16:00:00.000Z", to: "2027-02-20T17:00:00.000Z" });
    assert.deepEqual(reminderWindow(NOW), { from: "2026-12-22T17:00:00.000Z", to: "2026-12-24T05:00:00.000Z" });
  });
});

describe("grouping and labels", () => {
  it("groups by Eastern day, keeping order, and drops unreadable times", () => {
    const rows = [
      { id: "a", starts_at: "2026-12-23T04:30:00Z" }, // Dec 22, 11:30 PM ET
      { id: "b", starts_at: "2026-12-23T05:30:00Z" }, // Dec 23, 12:30 AM ET
      { id: "c", starts_at: "2026-12-23T20:00:00Z" },
      { id: "d", starts_at: "bad" },
    ];
    const days = eventsByDay(rows);
    assert.deepEqual(Object.keys(days), ["2026-12-22", "2026-12-23"]);
    assert.deepEqual(days["2026-12-23"].map((r) => r.id), ["b", "c"]);
    assert.equal(Object.getPrototypeOf(days), null);
  });

  it("the byline names the adder and a different changer", () => {
    assert.equal(eventByline({ created_by_name: "Ada", updated_by_name: "Ada" }), "Added by Ada");
    assert.equal(eventByline({ created_by_name: "Ada", updated_by_name: "Ben" }), "Added by Ada · changed by Ben");
    assert.equal(eventByline({ created_by_name: null, updated_by_name: "Ben" }), "changed by Ben");
    assert.equal(eventByline({ created_by_name: null, updated_by_name: null }), "");
  });
});

describe("buildCollabReminderEmail", () => {
  const event = { project_id: P, project_title: "Zine <b>", title: `Review "<script>"`, starts_at: "2026-12-23T23:30:00Z", ends_at: null, location: "Café & bar" };

  it("escapes every member-written value and links to the calendar over https", () => {
    const mail = buildCollabReminderEmail({ displayName: "Ada <i>", events: [event], siteUrl: "https://notlinkedin.example", unsubscribeUrl: "https://notlinkedin.example/unsubscribe?x=1", postalAddress: "1 Main St" });
    assert.equal(mail.subject, REMINDER_SUBJECT);
    assert.doesNotMatch(mail.html, /<script>|<b>|<i>/);
    assert.match(mail.html, /Review &quot;&lt;script&gt;&quot;/);
    assert.match(mail.html, /Café &amp; bar/);
    assert.match(mail.html, /Hi Ada &lt;i&gt;,/);
    assert.match(mail.html, new RegExp(`href="https://notlinkedin.example/happy-hour/collab/${P}#calendar"`));
    assert.match(mail.html, /One of your collabs has an event coming up/);
    assert.match(mail.html, /Stop these emails/);
    assert.match(mail.html, /1 Main St/);
    assert.match(mail.text, /- Review "<script>" \(Zine <b>\)/);
    assert.match(mail.text, /Wed, Dec 23, 6:30 PM ET · Café & bar/);
    assert.match(mail.text, /Stop these emails: https:\/\/notlinkedin\.example\/unsubscribe\?x=1/);
  });

  it("leaves out links that aren't https, and counts several events", () => {
    const mail = buildCollabReminderEmail({ displayName: null, events: [event, { ...event, location: null }], siteUrl: "http://plain.example", unsubscribeUrl: "javascript:alert(1)", postalAddress: null });
    assert.match(mail.html, /^<div[^>]*><p>Hi,<\/p>/);
    assert.match(mail.html, /Your collabs have 2 events coming up/);
    assert.doesNotMatch(mail.html, /href=/);
    assert.doesNotMatch(mail.text, /javascript:|http:\/\//);
    assert.doesNotMatch(mail.text, /Stop these emails/);
  });
});
