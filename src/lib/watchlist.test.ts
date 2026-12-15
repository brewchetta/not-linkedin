// Tests for src/lib/watchlist.ts: the rules for the company watchlist. Run with `npm test`.
//
// The note limit and the cap must agree with migration 0031; the drift tests read that file.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MAX_JOBS_SHOWN,
  MAX_NOTE_LENGTH,
  MAX_WATCHED,
  TOP_COUNT,
  WATCHLIST_ERRORS,
  WATCHLIST_NOTICES,
  cleanNote,
  describeLatestJob,
  groupJobsByCompany,
  parseNote,
  parseNoteForm,
  safeBackPath,
  splitTopTen,
  watchlistErrorFromDb,
  watchlistErrorMessage,
  watchlistNoticeMessage,
  withCode,
} from "./watchlist.ts";

const readProjectFile = (relativePath: string) => readFileSync(new URL(`../../${relativePath}`, import.meta.url), "utf8");

describe("policy numbers", () => {
  it("pins the limits with literals, so a wrong change can't just be followed by the tests", () => {
    assert.equal(MAX_NOTE_LENGTH, 2000);
    assert.equal(MAX_WATCHED, 100);
    assert.equal(TOP_COUNT, 10);
  });
});

describe("cleanNote", () => {
  it("turns anything that is not a string into an empty note", () => {
    for (const value of [null, undefined, 5, {}, ["a"]]) assert.equal(cleanNote(value), "", `value ${JSON.stringify(value)}`);
  });
  it("keeps line breaks (a note is multi-line) and turns Windows and old-Mac breaks into \\n", () => {
    assert.equal(cleanNote("a\r\nb\rc\nd"), "a\nb\nc\nd");
  });
  it("removes control characters but keeps the line feed and the tab-free text around them", () => {
    assert.equal(cleanNote("a\u0000b\u0007c\td\u007fe"), "abcde");
  });
  it("removes direction-override characters", () => {
    assert.equal(cleanNote("ab‮cd⁦e"), "abcde");
  });
  it("drops spaces at line ends, shrinks 3+ blank lines to one and trims", () => {
    assert.equal(cleanNote("  hi  \nthere \n\n\n\nbye\n\n"), "hi\nthere\n\nbye");
  });
  it("shrinks exactly three line breaks (two blank lines) to one blank line, but not two", () => {
    assert.equal(cleanNote("a\n\n\nb"), "a\n\nb");
    assert.equal(cleanNote("a\n\nb"), "a\n\nb");
  });
  it("leaves exactly one blank line alone", () => {
    assert.equal(cleanNote("a\n\nb"), "a\n\nb");
  });
});

describe("parseNote", () => {
  it("accepts a normal note", () => {
    assert.deepEqual(parseNote("Ask about the Denver team"), { ok: true, note: "Ask about the Denver team" });
  });
  it("treats blank, whitespace-only and non-text input as 'no note' (null)", () => {
    for (const value of ["", "   \n\t ", null, undefined]) assert.deepEqual(parseNote(value), { ok: true, note: null }, JSON.stringify(value));
  });
  it("accepts exactly 2000 characters and refuses 2001 (note_long)", () => {
    assert.deepEqual(parseNote("a".repeat(2000)), { ok: true, note: "a".repeat(2000) });
    assert.deepEqual(parseNote("a".repeat(2001)), { ok: false, error: "note_long" });
  });
  it("counts whole characters, so 2000 emoji are accepted and 2001 are not", () => {
    // Each emoji is 2 UTF-16 code units; a string-length check would refuse the first case.
    assert.equal(parseNote("😀".repeat(2000)).ok, true);
    assert.equal(parseNote("😀".repeat(2001)).ok, false);
  });
  it("measures the CLEANED note (surrounding spaces don't count towards the limit)", () => {
    assert.equal(parseNote(`  ${"a".repeat(2000)}  `).ok, true);
  });
});

describe("parseNoteForm", () => {
  it("reads the 'note' field", () => {
    const form = new FormData();
    form.set("note", "  hello ");
    assert.deepEqual(parseNoteForm(form), { ok: true, note: "hello" });
  });
  it("a missing field means no note", () => {
    assert.deepEqual(parseNoteForm(new FormData()), { ok: true, note: null });
  });
});

describe("messages", () => {
  it("looks codes up safely (a prototype key is not a code)", () => {
    for (const bad of ["constructor", "__proto__", "toString", "hasOwnProperty", "nope", undefined]) {
      assert.equal(watchlistErrorMessage(bad), undefined, String(bad));
      assert.equal(watchlistNoticeMessage(bad), undefined, String(bad));
    }
  });
  it("every error and notice code has a message", () => {
    for (const code of Object.keys(WATCHLIST_ERRORS)) assert.ok(watchlistErrorMessage(code), code);
    for (const code of Object.keys(WATCHLIST_NOTICES)) assert.ok(watchlistNoticeMessage(code), code);
  });
  it("says 'remove', never 'delete' (the project avoids promising a deletion)", () => {
    const all = [...Object.values(WATCHLIST_ERRORS), ...Object.values(WATCHLIST_NOTICES)].join(" ").toLowerCase();
    assert.ok(!all.includes("delete"));
  });
});

describe("watchlistErrorFromDb", () => {
  it("maps each database code to its fixed code", () => {
    assert.equal(watchlistErrorFromDb("23505"), "already_watched");
    assert.equal(watchlistErrorFromDb("23503"), "not_a_company");
    assert.equal(watchlistErrorFromDb("54000"), "full");
    assert.equal(watchlistErrorFromDb("23514"), "note_long");
  });
  it("anything else is a generic save failure", () => {
    for (const code of ["42501", "PGRST202", "", undefined]) assert.equal(watchlistErrorFromDb(code), "save_failed", String(code));
  });
});

describe("splitTopTen", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => i);
  it("puts everything in the top block when there are 10 or fewer", () => {
    assert.deepEqual(splitTopTen(rows(10)), { top: rows(10), rest: [] });
    assert.deepEqual(splitTopTen(rows(0)), { top: [], rest: [] });
  });
  it("splits at exactly ten, keeping the order", () => {
    const { top, rest } = splitTopTen(rows(11));
    assert.deepEqual(top, rows(10));
    assert.deepEqual(rest, [10]);
  });
});

describe("groupJobsByCompany", () => {
  const job = (id: string, company_id: string, created_at: string) => ({ id, company_id, title: `Job ${id}`, created_at });
  it("groups by company and sorts each group newest first", () => {
    const grouped = groupJobsByCompany([
      job("a", "c1", "2026-01-01T00:00:00Z"),
      job("b", "c2", "2026-03-01T00:00:00Z"),
      job("c", "c1", "2026-02-01T00:00:00Z"),
      job("d", "c1", "2025-12-31T23:59:59Z"),
    ]);
    // c1: Feb 1 (c), Jan 1 (a), Dec 31 (d). c2: just b.
    assert.deepEqual(grouped.get("c1")?.map((j) => j.id), ["c", "a", "d"]);
    assert.deepEqual(grouped.get("c2")?.map((j) => j.id), ["b"]);
    assert.equal(grouped.size, 2);
  });
  it("keeps input order for jobs posted at the same moment", () => {
    const grouped = groupJobsByCompany([job("x", "c1", "2026-01-01T00:00:00Z"), job("y", "c1", "2026-01-01T00:00:00Z")]);
    assert.deepEqual(grouped.get("c1")?.map((j) => j.id), ["x", "y"]);
  });
  it("returns an empty map for no jobs and has no entry for a company without jobs", () => {
    assert.equal(groupJobsByCompany([]).size, 0);
    assert.equal(groupJobsByCompany([job("a", "c1", "2026-01-01T00:00:00Z")]).get("c2"), undefined);
  });
  it("keeps only the newest five jobs per company", () => {
    assert.equal(MAX_JOBS_SHOWN, 5); // pinned policy number
    // Seven jobs, one per day, Jan 1..Jan 7: the newest five are 7, 6, 5, 4, 3.
    const seven = Array.from({ length: 7 }, (_, i) => job(`j${i + 1}`, "c1", `2026-01-0${i + 1}T00:00:00Z`));
    assert.deepEqual(groupJobsByCompany(seven).get("c1")?.map((j) => j.id), ["j7", "j6", "j5", "j4", "j3"]);
    // Exactly five: nothing cut.
    assert.equal(groupJobsByCompany(seven.slice(0, 5)).get("c1")?.length, 5);
    // The cap is per company, not overall.
    const two = [...seven, ...seven.map((j) => ({ ...j, id: `k${j.id}`, company_id: "c2" }))];
    assert.equal(groupJobsByCompany(two).get("c2")?.length, 5);
  });
  it("handles an odd company id like __proto__", () => {
    const grouped = groupJobsByCompany([job("a", "__proto__", "2026-01-01T00:00:00Z")]);
    assert.deepEqual(grouped.get("__proto__")?.map((j) => j.id), ["a"]);
  });
});

describe("describeLatestJob", () => {
  // Fixed 'now'. Hand-computed: 2026-12-14T12:00Z minus 2026-12-09T12:00Z = exactly 5 days.
  const now = new Date("2026-12-14T12:00:00Z");
  it("says 'No open jobs' for a company with none", () => {
    assert.equal(describeLatestJob(null, 0, now), "No open jobs");
    assert.equal(describeLatestJob("2026-12-10T00:00:00Z", 0, now), "No open jobs");
    assert.equal(describeLatestJob(null, 3, now), "No open jobs");
  });
  it("counts whole days, rounding down, and uses 'today' / 'yesterday'", () => {
    assert.equal(describeLatestJob("2026-12-14T00:00:00Z", 2, now), "2 open jobs, newest posted today");
    assert.equal(describeLatestJob("2026-12-13T12:00:00Z", 1, now), "1 open job, newest posted yesterday");
    // 23h59m ago is still today; exactly 24h ago is yesterday; 47h ago is still yesterday; 48h is 2 days.
    assert.match(describeLatestJob("2026-12-13T12:00:01Z", 1, now), /today$/);
    assert.match(describeLatestJob("2026-12-12T12:00:01Z", 1, now), /yesterday$/);
    assert.match(describeLatestJob("2026-12-12T12:00:00Z", 1, now), /2 days ago$/);
    assert.equal(describeLatestJob("2026-12-09T12:00:00Z", 4, now), "4 open jobs, newest posted 5 days ago");
  });
  it("never shows a negative number when the clock is slightly behind", () => {
    assert.match(describeLatestJob("2026-12-14T12:05:00Z", 1, now), /today$/);
  });
});

describe("safeBackPath and withCode", () => {
  it("allows our own paths only", () => {
    assert.equal(safeBackPath("/p/acme-co"), "/p/acme-co");
    assert.equal(safeBackPath("/watchlist"), "/watchlist");
  });
  it("falls back to /watchlist for anything that could leave the site or isn't a path", () => {
    for (const bad of ["//evil", "//evil.test", "https://evil.test", "/\\evil", "p/acme", "/p/a?x=1", "/p/a#x", "", null, undefined, 5]) {
      assert.equal(safeBackPath(bad), "/watchlist", JSON.stringify(bad));
    }
  });
  it("builds the redirect with a fixed code, encoded", () => {
    assert.equal(withCode("/watchlist", "error", "full"), "/watchlist?error=full");
    assert.equal(withCode("/p/x", "notice", "a b"), "/p/x?notice=a%20b");
  });
});

describe("drift against migration 0031", () => {
  const sql = readProjectFile("supabase/migrations/0031_company_watchlist.sql");
  it("the note limit is the same number", () => {
    assert.ok(sql.includes(`char_length(note) between 1 and ${MAX_NOTE_LENGTH}`));
  });
  it("the cap is the same number", () => {
    assert.ok(sql.includes(`>= ${MAX_WATCHED} then`));
  });
  it("the table is private: RLS on, no anon grant, only an owner policy and no 'read everyone' policy", () => {
    assert.ok(sql.includes("alter table watchlist_entries enable row level security"));
    assert.ok(sql.includes("revoke all on watchlist_entries from anon, authenticated"));
    assert.ok(!/grant[^;]*watchlist_entries[^;]*to anon/.test(sql));
    assert.ok(sql.includes("using (account_id = auth.uid()) with check (account_id = auth.uid())"));
    assert.ok(!/using \(true\)/.test(sql), "no policy may let everyone read");
  });
  it("the ranking function runs with the caller's rights and is not callable by anon", () => {
    assert.ok(sql.includes("security invoker"));
    assert.ok(sql.includes("revoke execute on function get_my_watchlist() from public, anon"));
  });
  it("the cap trigger pins its search_path and cannot be called directly", () => {
    assert.ok(/watchlist_enforce_cap\(\)[\s\S]*security definer set search_path = public/.test(sql));
    assert.ok(sql.includes("revoke execute on function watchlist_enforce_cap() from public, anon, authenticated"));
  });
});
