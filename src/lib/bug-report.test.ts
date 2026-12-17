// Tests for src/lib/bug-report.ts ("Report a bug"). Run with `npm test`.
//
// Limits and policy numbers are written out as literals on purpose, so a wrong change to the
// constants can't pass by following itself. The "matches the database" tests at the bottom read
// migration 0045 so a change on only one side fails.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ADMIN_BUG_ERRORS,
  ADMIN_BUG_TABS,
  ADMIN_SEVERITIES,
  BUG_ERRORS,
  BUG_NOTICES,
  BUG_STATUSES,
  REPORTER_SEVERITIES,
  REPORTER_STATUS_VIEW,
  adminBugErrorFromDb,
  adminBugErrorMessage,
  adminBugHref,
  adminBugNoticeMessage,
  adminBugsHref,
  bugErrorFromDb,
  bugErrorMessage,
  bugHref,
  bugNoticeMessage,
  bugsHref,
  bugsNewHref,
  classifyUserAgent,
  isAdminSeverity,
  isBugStatus,
  isOpenStatus,
  isReporterSeverity,
  normalizeRoute,
  parseAdminBugForm,
  parseBugForm,
  parseBugId,
  parseBugTab,
  reporterView,
  severityLabel,
  shortVersion,
  statusLabel,
  type ReporterViewInput,
} from "./bug-report.ts";

const form = (values: Record<string, unknown>) => (name: string) => values[name] as FormDataEntryValue | null;
const GOOD = { title: "Save button does nothing", actual: "I clicked Save and nothing happened.", severity: "annoying" };
const rep = (n: number, ch = "a") => ch.repeat(n);
const UUID = "3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b";

describe("parseBugForm", () => {
  it("accepts the smallest valid report and fills the optional parts with null / false", () => {
    const r = parseBugForm(form(GOOD));
    assert.ok(r.ok);
    assert.deepEqual(r.value, {
      title: "Save button does nothing",
      actual: "I clicked Save and nothing happened.",
      expected: null,
      steps: null,
      severity: "annoying",
      isSecurity: false,
      route: null,
    });
  });

  it("keeps line breaks in the long fields but makes the title one line", () => {
    const r = parseBugForm(form({ ...GOOD, title: "Two\nlines  here", steps: "1. Open\n2. Click", expected: "It saves" }));
    assert.ok(r.ok);
    assert.equal(r.value.title, "Two lines here");
    assert.equal(r.value.steps, "1. Open\n2. Click");
    assert.equal(r.value.expected, "It saves");
  });

  it("reads the security checkbox only when it says exactly 'on'", () => {
    const on = parseBugForm(form({ ...GOOD, is_security: "on" }));
    assert.ok(on.ok && on.value.isSecurity === true);
    for (const v of ["true", "1", "yes", "", null]) {
      const r = parseBugForm(form({ ...GOOD, is_security: v }));
      assert.ok(r.ok && r.value.isSecurity === false, String(v));
    }
  });

  it("normalises the page route from the form", () => {
    const r = parseBugForm(form({ ...GOOD, page_route: `/jobs/${UUID}?tab=1` }));
    assert.ok(r.ok);
    assert.equal(r.value.route, "/jobs/:id");
  });

  it("title: required, 120 is fine, 121 is refused (counted in whole characters)", () => {
    assert.deepEqual(parseBugForm(form({ ...GOOD, title: "   " })), { ok: false, error: "title_required" });
    assert.deepEqual(parseBugForm(form({ ...GOOD, title: undefined })), { ok: false, error: "title_required" });
    assert.ok(parseBugForm(form({ ...GOOD, title: rep(120) })).ok);
    assert.deepEqual(parseBugForm(form({ ...GOOD, title: rep(121) })), { ok: false, error: "title_too_long" });
    // 120 emoji are 120 characters even though each is two UTF-16 units.
    assert.ok(parseBugForm(form({ ...GOOD, title: "😀".repeat(120) })).ok);
    assert.deepEqual(parseBugForm(form({ ...GOOD, title: "😀".repeat(121) })), { ok: false, error: "title_too_long" });
  });

  it("what happened: required, 2000 is fine, 2001 is refused", () => {
    assert.deepEqual(parseBugForm(form({ ...GOOD, actual: "" })), { ok: false, error: "actual_required" });
    assert.ok(parseBugForm(form({ ...GOOD, actual: rep(2000) })).ok);
    assert.deepEqual(parseBugForm(form({ ...GOOD, actual: rep(2001) })), { ok: false, error: "actual_too_long" });
  });

  it("expected: 500 is fine, 501 is refused; steps: 1500 is fine, 1501 is refused", () => {
    assert.ok(parseBugForm(form({ ...GOOD, expected: rep(500) })).ok);
    assert.deepEqual(parseBugForm(form({ ...GOOD, expected: rep(501) })), { ok: false, error: "expected_too_long" });
    assert.ok(parseBugForm(form({ ...GOOD, steps: rep(1500) })).ok);
    assert.deepEqual(parseBugForm(form({ ...GOOD, steps: rep(1501) })), { ok: false, error: "steps_too_long" });
  });

  it("severity must be one of the three words (never a prototype property)", () => {
    for (const v of [undefined, "", "huge", "constructor", "toString", "__proto__"]) {
      assert.deepEqual(parseBugForm(form({ ...GOOD, severity: v })), { ok: false, error: "severity_required" }, String(v));
    }
    for (const v of ["cosmetic", "annoying", "blocked"]) assert.ok(parseBugForm(form({ ...GOOD, severity: v })).ok, v);
  });

  it("reports the FIRST problem in the form's order (title, severity, what happened, expected, steps)", () => {
    const bad = { title: "", severity: "x", actual: "", expected: rep(501), steps: rep(1501) };
    assert.deepEqual(parseBugForm(form(bad)), { ok: false, error: "title_required" });
    assert.deepEqual(parseBugForm(form({ ...bad, title: "ok" })), { ok: false, error: "severity_required" });
    assert.deepEqual(parseBugForm(form({ ...bad, title: "ok", severity: "blocked" })), { ok: false, error: "actual_required" });
    assert.deepEqual(parseBugForm(form({ ...bad, title: "ok", severity: "blocked", actual: "a" })), { ok: false, error: "expected_too_long" });
    assert.deepEqual(parseBugForm(form({ ...bad, title: "ok", severity: "blocked", actual: "a", expected: "" })), { ok: false, error: "steps_too_long" });
  });

  it("an object or number sent instead of text counts as empty, never '[object Object]'", () => {
    assert.deepEqual(parseBugForm(form({ ...GOOD, title: {} })), { ok: false, error: "title_required" });
    assert.deepEqual(parseBugForm(form({ ...GOOD, actual: 5 })), { ok: false, error: "actual_required" });
  });
});

describe("normalizeRoute", () => {
  it("drops the query string and fragment", () => {
    assert.equal(normalizeRoute("/search?q=secret+name#top"), "/search");
    assert.equal(normalizeRoute("/search#top"), "/search");
  });
  it("replaces uuids and plain numbers with :id, wherever they are", () => {
    assert.equal(normalizeRoute(`/jobs/${UUID}`), "/jobs/:id");
    assert.equal(normalizeRoute(`/jobs/${UUID.toUpperCase()}/interview`), "/jobs/:id/interview");
    assert.equal(normalizeRoute("/bugs/12"), "/bugs/:id");
    assert.equal(normalizeRoute("/happy-hour/calendar/day/2026-12-16"), "/happy-hour/calendar/day/2026-12-16");
  });
  it("replaces the handle after /p/ only", () => {
    assert.equal(normalizeRoute("/p/jane-doe"), "/p/:handle");
    assert.equal(normalizeRoute("/p/jane-doe/review"), "/p/:handle/review");
    assert.equal(normalizeRoute("/profile/edit"), "/profile/edit");
    assert.equal(normalizeRoute("/search/p"), "/search/p");
  });
  it("lower-cases words and keeps the home page as /", () => {
    assert.equal(normalizeRoute("/Happy-Hour"), "/happy-hour");
    assert.equal(normalizeRoute("/"), "/");
    assert.equal(normalizeRoute("/?x=1"), "/");
  });
  it("accepts one trailing slash but not empty segments in the middle", () => {
    assert.equal(normalizeRoute("/matches/"), "/matches");
    assert.equal(normalizeRoute("/a//b"), null);
  });
  it("refuses anything that is not one plain path on this site", () => {
    const bad = [
      "//evil.example/x", "https://evil.example/x", "javascript:alert(1)", "evil", "", "   ", "/a/../b", "/..", "/a/./b",
      "/a\\b", "/a b", "/a%20b", "/<script>", "/a;b", "/é",
    ];
    for (const v of bad) assert.equal(normalizeRoute(v), null, JSON.stringify(v));
    for (const v of [undefined, null, 5, {}, ["/x"]]) assert.equal(normalizeRoute(v), null, String(v));
  });
  it("at most 120 characters: 120 passes, 121 is refused", () => {
    const at = "/" + rep(119, "a"); // 120 characters
    assert.equal(normalizeRoute(at), at);
    assert.equal(normalizeRoute(at + "a"), null);
  });
});

describe("classifyUserAgent", () => {
  const cases: [string, string, string][] = [
    ["desktop Chrome on Windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "Chrome 131 / Windows / desktop"],
    ["Edge (also says Chrome)", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.2849.80", "Edge 130 / Windows / desktop"],
    ["Firefox on Linux", "Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0", "Firefox 132 / Linux / desktop"],
    ["Safari on a Mac", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15", "Safari 17 / macOS / desktop"],
    ["Safari on an iPhone (also says Mac OS X)", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1", "Safari 17 / iOS / mobile"],
    ["Chrome on an Android phone", "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", "Chrome 131 / Android / mobile"],
    ["Chrome on an Android tablet (no 'Mobile')", "Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36", "Chrome 129 / Android / tablet"],
    ["Safari on an iPad", "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1", "Safari 17 / iOS / tablet"],
    ["Chrome on iOS", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1", "Chrome 131 / iOS / mobile"],
    ["Opera", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 OPR/115.0.0.0", "Opera 115 / Windows / desktop"],
    ["Chrome on ChromeOS", "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "Chrome 131 / ChromeOS / desktop"],
  ];
  for (const [name, ua, want] of cases) it(name, () => assert.equal(classifyUserAgent(ua), want));

  it("a browser it doesn't know on an OS it knows, and the reverse", () => {
    assert.equal(classifyUserAgent("SomeBrowser/1.0 (Windows NT 10.0)"), "Other browser / Windows / desktop");
    assert.equal(classifyUserAgent("Chrome/120.0 (weird)"), "Chrome 120 / Other OS / desktop");
  });
  it("nothing recognisable, empty or not text gives null", () => {
    for (const v of ["curl/8.0", "", "   ", undefined, null, 5, {}]) assert.equal(classifyUserAgent(v), null, String(v));
  });
  it("never returns the raw text, and never more than 60 characters", () => {
    const out = classifyUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 " + rep(5000, "x"));
    assert.ok(out && out.length <= 60);
    assert.ok(!out.includes("Mozilla"));
  });
});

describe("shortVersion", () => {
  it("takes the first 7 characters of a commit id, lower-cased", () => {
    assert.equal(shortVersion("ABCDEF0123456789"), "abcdef0");
    assert.equal(shortVersion("1234567"), "1234567");
  });
  it("anything else is 'dev'", () => {
    for (const v of [undefined, null, "", "123456", "not-a-sha!!", "xyz1234", 5]) assert.equal(shortVersion(v), "dev", String(v));
  });
});

describe("reporterView (what a reporter is told)", () => {
  const base: ReporterViewInput = { status: "new", reporter_message: null, root_status: null, root_message: null };

  it("uses the staff message when there is one, else the fixed sentence for that status", () => {
    assert.deepEqual(reporterView(base), { label: "Received", message: REPORTER_STATUS_VIEW.new.message });
    assert.deepEqual(reporterView({ ...base, status: "fixed", reporter_message: "Fixed in today's update." }), { label: "Fixed", message: "Fixed in today's update." });
  });
  it("every status has a label and a message (nothing blank)", () => {
    for (const s of Object.keys(BUG_STATUSES)) {
      const v = REPORTER_STATUS_VIEW[s as keyof typeof REPORTER_STATUS_VIEW];
      assert.ok(v.label.length > 0 && v.message.length > 0, s);
    }
  });
  it("a duplicate shows the ROOT's message, then its own, then a sentence built from the root's status", () => {
    const dup = { ...base, status: "duplicate" };
    assert.equal(reporterView({ ...dup, root_status: "fixed", root_message: "Root message", reporter_message: "Own" }).message, "Root message");
    assert.equal(reporterView({ ...dup, root_status: "fixed", reporter_message: "Own" }).message, "Own");
    const built = reporterView({ ...dup, root_status: "fixed" });
    assert.equal(built.label, "Merged with another report");
    assert.ok(built.message.includes("Fixed"), built.message);
  });
  it("a duplicate whose root is gone still gets the plain merged sentence", () => {
    assert.equal(reporterView({ ...base, status: "duplicate" }).message, REPORTER_STATUS_VIEW.duplicate.message);
  });
  it("an unknown status (a newer database) is shown as Closed, not a crash", () => {
    assert.equal(reporterView({ ...base, status: "brand_new_status" }).label, "Closed");
  });
});

describe("tables of words", () => {
  it("the three reporter severities and four staff severities are exactly these", () => {
    assert.deepEqual(Object.keys(REPORTER_SEVERITIES), ["cosmetic", "annoying", "blocked"]);
    assert.deepEqual(Object.keys(ADMIN_SEVERITIES), ["low", "medium", "high", "critical"]);
  });
  it("the eight statuses are exactly these, in workflow order", () => {
    assert.deepEqual(Object.keys(BUG_STATUSES), ["new", "triaged", "in_progress", "fixed", "wont_fix", "cannot_reproduce", "duplicate", "spam"]);
  });
  it("open means new, triaged or in progress", () => {
    for (const s of ["new", "triaged", "in_progress"]) assert.ok(isOpenStatus(s), s);
    for (const s of ["fixed", "wont_fix", "cannot_reproduce", "duplicate", "spam", "", "constructor"]) assert.ok(!isOpenStatus(s), s);
  });
  it("type guards use own properties only", () => {
    for (const v of ["constructor", "toString", "__proto__", 5, null]) {
      assert.ok(!isBugStatus(v) && !isAdminSeverity(v) && !isReporterSeverity(v), String(v));
    }
  });
  it("labels fall back to the raw word for a value this code doesn't know", () => {
    assert.equal(statusLabel("fixed"), "Fixed");
    assert.equal(statusLabel("mystery"), "mystery");
    assert.equal(severityLabel("blocked"), "I can't do what I came to do");
    assert.equal(severityLabel("mystery"), "mystery");
  });
});

describe("error and notice words", () => {
  it("look up fixed codes only (never a prototype property or free text)", () => {
    assert.equal(bugErrorMessage("title_required"), BUG_ERRORS.title_required);
    for (const v of ["constructor", "toString", "nope", "", undefined, 5]) {
      assert.equal(bugErrorMessage(v), null, String(v));
      assert.equal(bugNoticeMessage(v), null, String(v));
      assert.equal(adminBugErrorMessage(v), null, String(v));
      assert.equal(adminBugNoticeMessage(v), null, String(v));
    }
    assert.equal(bugNoticeMessage("sent"), BUG_NOTICES.sent);
    assert.equal(adminBugNoticeMessage("saved"), "Saved.");
    assert.equal(adminBugErrorMessage("gone"), ADMIN_BUG_ERRORS.gone);
  });
  it("the limit messages carry the real numbers", () => {
    assert.match(BUG_ERRORS.title_too_long, /120/);
    assert.match(BUG_ERRORS.actual_too_long, /2000/);
    assert.match(BUG_ERRORS.expected_too_long, /500/);
    assert.match(BUG_ERRORS.steps_too_long, /1500/);
    assert.match(BUG_ERRORS.too_fast, /5 reports an hour and 15 a day/);
    assert.match(BUG_ERRORS.too_many_open, /20 open/);
    assert.match(ADMIN_BUG_ERRORS.note_too_long, /1000/);
    assert.match(ADMIN_BUG_ERRORS.message_too_long, /1000/);
  });
  it("database codes map to the right word", () => {
    assert.equal(bugErrorFromDb("NL020"), "too_fast");
    assert.equal(bugErrorFromDb("NL021"), "too_many_open");
    assert.equal(bugErrorFromDb("NL001"), "not_allowed");
    assert.equal(bugErrorFromDb("42501"), "not_allowed");
    assert.equal(bugErrorFromDb("23505"), "duplicate");
    assert.equal(bugErrorFromDb("23514"), "failed");
    assert.equal(bugErrorFromDb("XX000"), "failed");
    assert.equal(bugErrorFromDb(undefined), "failed");
    assert.equal(adminBugErrorFromDb("P0002"), "duplicate_missing");
    assert.equal(adminBugErrorFromDb("23514"), "bad_duplicate");
    assert.equal(adminBugErrorFromDb("42501"), "not_allowed");
    assert.equal(adminBugErrorFromDb("XX000"), "failed");
  });
});

describe("addresses", () => {
  it("bug ids are plain positive whole numbers of at most 16 digits", () => {
    assert.equal(parseBugId("1"), "1");
    assert.equal(parseBugId("1234567890123456"), "1234567890123456");
    for (const v of ["0", "01", "-1", "1.5", "1e3", "12345678901234567", "", " 1", "abc", undefined, 5]) assert.equal(parseBugId(v), null, String(v));
  });
  it("builds the reporter addresses and keeps defaults out of them", () => {
    assert.equal(bugsHref(), "/bugs");
    assert.equal(bugsHref({ page: 1 }), "/bugs");
    assert.equal(bugsHref({ page: 3 }), "/bugs?page=3");
    assert.equal(bugsNewHref(), "/bugs/new");
    assert.equal(bugsNewHref({ from: `/jobs/${UUID}?x=1` }), "/bugs/new?from=%2Fjobs%2F%3Aid");
    assert.equal(bugsNewHref({ from: "//evil.example" }), "/bugs/new");
    assert.equal(bugsNewHref({ from: "/search", error: "title_required" }), "/bugs/new?from=%2Fsearch&error=title_required");
    assert.equal(bugHref("12"), "/bugs/12");
    assert.equal(bugHref("12", { notice: "sent" }), "/bugs/12?notice=sent");
  });
  it("builds the staff addresses", () => {
    assert.equal(adminBugsHref(), "/admin/bugs");
    assert.equal(adminBugsHref({ tab: "open" }), "/admin/bugs");
    assert.equal(adminBugsHref({ tab: "spam", page: 2 }), "/admin/bugs?tab=spam&page=2");
    assert.equal(adminBugsHref({ notice: "saved" }), "/admin/bugs?notice=saved");
    assert.equal(adminBugHref("7"), "/admin/bugs/7");
    assert.equal(adminBugHref("7", { error: "bad_status" }), "/admin/bugs/7?error=bad_status");
  });
  it("tabs from the address fall back to open", () => {
    assert.deepEqual(Object.keys(ADMIN_BUG_TABS), ["open", "security", "closed", "spam"]);
    assert.equal(parseBugTab("spam"), "spam");
    for (const v of ["constructor", "", "x", undefined, 5]) assert.equal(parseBugTab(v), "open", String(v));
  });
});

describe("parseAdminBugForm", () => {
  const ok = { id: "7", status: "triaged" };
  it("accepts a plain status change and fills the rest with null", () => {
    const r = parseAdminBugForm(form(ok));
    assert.ok(r.ok);
    assert.deepEqual(r.value, { id: "7", status: "triaged", severity: null, note: null, message: null, duplicateOf: null, githubUrl: null });
  });
  it("needs a real report number and a known status", () => {
    assert.deepEqual(parseAdminBugForm(form({ ...ok, id: "x" })), { ok: false, error: "gone" });
    for (const s of [undefined, "", "constructor", "open"]) assert.deepEqual(parseAdminBugForm(form({ ...ok, status: s })), { ok: false, error: "bad_status" }, String(s));
  });
  it("severity: empty is fine, one of the four words is fine, anything else is refused", () => {
    assert.ok(parseAdminBugForm(form({ ...ok, severity: "" })).ok);
    const r = parseAdminBugForm(form({ ...ok, severity: "critical" }));
    assert.ok(r.ok && r.value.severity === "critical");
    assert.deepEqual(parseAdminBugForm(form({ ...ok, severity: "urgent" })), { ok: false, error: "bad_severity" });
    assert.deepEqual(parseAdminBugForm(form({ ...ok, severity: "constructor" })), { ok: false, error: "bad_severity" });
  });
  it("note and message: 1000 is fine, 1001 is refused", () => {
    assert.ok(parseAdminBugForm(form({ ...ok, note: rep(1000), message: rep(1000) })).ok);
    assert.deepEqual(parseAdminBugForm(form({ ...ok, note: rep(1001) })), { ok: false, error: "note_too_long" });
    assert.deepEqual(parseAdminBugForm(form({ ...ok, message: rep(1001) })), { ok: false, error: "message_too_long" });
  });
  it("github link must be an https issue link on github.com", () => {
    const good = "https://github.com/some-owner/some.repo/issues/123";
    const r = parseAdminBugForm(form({ ...ok, github_url: good }));
    assert.ok(r.ok && r.value.githubUrl === good);
    for (const v of ["http://github.com/a/b/issues/1", "https://github.com/a/b/pull/1", "https://evil.example/a/b/issues/1", "https://github.com.evil.example/a/b/issues/1", "https://github.com/a/b/issues/x", "javascript:alert(1)", "https://github.com/a/b/issues/1?x=1", `https://github.com/a/${rep(200)}/issues/1`]) {
      assert.deepEqual(parseAdminBugForm(form({ ...ok, github_url: v })), { ok: false, error: "bad_github_url" }, v);
    }
  });
  it("a duplicate needs a number (with or without #) that is not itself; other statuses ignore the field", () => {
    const dup = { id: "7", status: "duplicate" };
    assert.deepEqual(parseAdminBugForm(form(dup)), { ok: false, error: "needs_duplicate_of" });
    assert.deepEqual(parseAdminBugForm(form({ ...dup, duplicate_of: "abc" })), { ok: false, error: "duplicate_missing" });
    assert.deepEqual(parseAdminBugForm(form({ ...dup, duplicate_of: "7" })), { ok: false, error: "bad_duplicate" });
    for (const v of ["3", "#3", " #3 "]) {
      const r = parseAdminBugForm(form({ ...dup, duplicate_of: v }));
      assert.ok(r.ok && r.value.duplicateOf === "3", v);
    }
    const other = parseAdminBugForm(form({ ...ok, duplicate_of: "3" }));
    assert.ok(other.ok && other.value.duplicateOf === null);
  });
});

describe("matches the database (migration 0045)", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0045_bug_reports.sql", import.meta.url), "utf8");

  it("the text limits are the same numbers", () => {
    assert.match(sql, /title text not null check \(char_length\(title\) between 1 and 120\)/);
    assert.match(sql, /actual text not null check \(char_length\(actual\) between 1 and 2000\)/);
    assert.match(sql, /expected text check \(char_length\(expected\) between 1 and 500\)/);
    assert.match(sql, /steps text check \(char_length\(steps\) between 1 and 1500\)/);
    assert.match(sql, /admin_note text check \(char_length\(admin_note\) between 1 and 1000\)/);
    assert.match(sql, /reporter_message text check \(char_length\(reporter_message\) between 1 and 1000\)/);
    assert.match(sql, /char_length\(page_route\) <= 120/);
    assert.match(sql, /char_length\(app_version\) <= 40/);
    assert.match(sql, /char_length\(client_class\) <= 60/);
    assert.match(sql, /char_length\(github_issue_url\) <= 200/);
  });
  it("the function's own checks use the same limits", () => {
    assert.match(sql, /char_length\(v_title\) > 120/);
    assert.match(sql, /char_length\(v_actual\) > 2000/);
    assert.match(sql, /char_length\(coalesce\(v_expected, ''\)\) > 500/);
    assert.match(sql, /char_length\(coalesce\(v_steps, ''\)\) > 1500/);
  });
  it("the severities and statuses are the same words", () => {
    assert.match(sql, /reporter_severity in \('cosmetic', 'annoying', 'blocked'\)/);
    assert.match(sql, /admin_severity in \('low', 'medium', 'high', 'critical'\)/);
    const statuses = Object.keys(BUG_STATUSES).map((s) => `'${s}'`).join(", ");
    assert.ok(sql.includes(`(${statuses})`), statuses);
  });
  it("the rate limits are 5 an hour, 15 a day and 20 open", () => {
    assert.match(sql, /interval '1 hour'\) >= 5/);
    assert.match(sql, /interval '1 day'\) >= 15/);
    assert.match(sql, /status in \('new', 'triaged', 'in_progress'\)\) >= 20/);
    assert.match(sql, /errcode = 'NL020'/);
    assert.match(sql, /errcode = 'NL021'/);
  });
  it("the table is closed: RLS on, nothing granted to users", () => {
    assert.match(sql, /alter table bug_reports enable row level security;/);
    assert.match(sql, /revoke all on bug_reports from anon, authenticated;/);
    assert.ok(!/grant (select|insert|update|delete|all)[^;]* on bug_reports/i.test(sql));
  });
  it("every function pins its search_path and none is open to anon", () => {
    const functions = sql.match(/create function [a-z_]+\(/g) ?? [];
    assert.equal(functions.length, 8);
    assert.equal((sql.match(/set search_path = public/g) ?? []).length, 8);
    for (const name of ["create_bug_report", "get_my_bug_reports", "get_my_bug_report", "admin_get_bug_reports", "admin_get_bug_report", "admin_bug_report_counts", "admin_update_bug_report"]) {
      assert.match(sql, new RegExp(`revoke execute on function ${name}\\([^)]*\\) from public, anon;`), name);
      assert.match(sql, new RegExp(`grant execute on function ${name}\\([^)]*\\) to authenticated;`), name);
    }
    assert.match(sql, /revoke execute on function prune_bug_reports\(\) from public, anon, authenticated;/);
  });
  it("the staff writer and the staff readers check for staff inside the database", () => {
    assert.match(sql, /v_uid uuid := assert_site_admin\(\);/);
    assert.equal((sql.match(/is_site_admin\(\)/g) ?? []).length, 3); // queue, one report, counts
  });
  it("the reporter's readers never select the staff columns", () => {
    for (const fn of ["get_my_bug_reports", "get_my_bug_report"]) {
      const start = sql.indexOf(`create function ${fn}(`);
      const end = sql.indexOf("$$;", sql.indexOf("as $$", start));
      const body = sql.slice(sql.indexOf("as $$", start), end);
      assert.ok(body.length > 100, fn);
      for (const secret of ["admin_note", "admin_severity", "github_issue_url", "screen_category", "reporter_id", "duplicate_of"]) {
        assert.ok(!new RegExp(`select[^;]*\\bb\\.${secret}\\b[^;]*from`, "s").test(body), `${fn} must not select ${secret}`);
      }
    }
  });
  it("closed reports are kept 365 days, spam 30", () => {
    assert.match(sql, /resolved_at < now\(\) - interval '365 days'/);
    assert.match(sql, /resolved_at < now\(\) - interval '30 days'/);
  });
  it("the three alert rules exist", () => {
    for (const rule of ["bug_report_flood", "bug_report_source_flood", "security_bug_reported"]) assert.ok(sql.includes(`'${rule}'`), rule);
  });
});
