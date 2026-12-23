// Tests for workboard.ts ("My board", migration 0059): the field rules on both sides of every limit,
// hostile links, the optimistic move helpers against hand-worked boards, and drift tests that read the
// migration so the limits here can't slip away from the database's own and the privacy rules (RLS,
// select-only grants, internal functions nobody can call) stay in the SQL.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  DEFAULT_COLUMNS,
  MAX_CARD_DESCRIPTION,
  MAX_CARD_TITLE,
  MAX_CARDS,
  MAX_COLUMN_TITLE,
  MAX_COLUMNS,
  MAX_DUE_DATE,
  MAX_LINK,
  MAX_NOTE,
  MAX_NOTES_PER_CARD,
  MIN_DUE_DATE,
  PRIORITIES,
  PRIORITY_LABELS,
  SOURCE_KINDS,
  SOURCE_LABELS,
  WORKBOARD_ERRORS,
  dropTarget,
  findCard,
  formatDueDate,
  isPriority,
  isSourceKind,
  isSourcePath,
  moveCard,
  moveColumn,
  notesFromRows,
  parseCardForm,
  parseColumnTitle,
  parseDueDate,
  parseId,
  parseIndex,
  parseLink,
  parseNote,
  workboardError,
  workboardErrorFromDb,
  workboardFromRows,
  type Workboard,
  type WorkboardCard,
} from "./workboard.ts";

const sql = readFileSync(new URL("../../supabase/migrations/0059_workboard.sql", import.meta.url), "utf8");
// The SQL without its comments, so a word in a comment can't make a test pass.
const code = sql.replace(/--[^\n]*/g, "");
// Migration 0060: the cards the site adds by itself.
const autoSql = readFileSync(new URL("../../supabase/migrations/0060_workboard_auto_cards.sql", import.meta.url), "utf8");
const autoCode = autoSql.replace(/--[^\n]*/g, "");

// A form getter stub: reads from a plain object, missing fields are null like FormData.get.
const form = (fields: Record<string, unknown>) => (name: string) => fields[name] ?? null;
const goodCard = { title: "Apply to Acme", description: "", priority: "medium", due_date: "", link: "" };

describe("policy numbers", () => {
  it("pins every limit as a literal", () => {
    assert.equal(MAX_COLUMN_TITLE, 40);
    assert.equal(MAX_CARD_TITLE, 120);
    assert.equal(MAX_CARD_DESCRIPTION, 2000);
    assert.equal(MAX_NOTE, 1000);
    assert.equal(MAX_LINK, 500);
    assert.equal(MAX_COLUMNS, 12);
    assert.equal(MAX_CARDS, 300);
    assert.equal(MAX_NOTES_PER_CARD, 50);
    assert.equal(MIN_DUE_DATE, "2000-01-01");
    assert.equal(MAX_DUE_DATE, "2100-12-31");
    assert.deepEqual([...DEFAULT_COLUMNS], ["To do", "In progress", "Waiting", "Done"]);
    assert.deepEqual([...PRIORITIES], ["low", "medium", "high"]);
    assert.deepEqual(PRIORITY_LABELS, { low: "Low", medium: "Medium", high: "High" });
  });
});

describe("drift: migration 0059 matches this file", () => {
  it("uses the same length limits in its CHECKs", () => {
    assert.match(code, /title text not null check \(char_length\(title\) between 1 and 40 /);
    assert.match(code, /title text not null check \(char_length\(title\) between 1 and 120 /);
    assert.match(code, /char_length\(description\) <= 2000/);
    assert.match(code, /char_length\(body\) between 1 and 1000/);
    assert.match(code, /char_length\(link\) <= 500 and link ~ '\^https:\/\//);
    assert.match(code, /priority in \('low', 'medium', 'high'\)/);
    assert.match(code, /due_date between date '2000-01-01' and date '2100-12-31'/);
  });

  it("uses the same caps", () => {
    assert.match(code, /from workboard_columns where owner_id = p_owner;\s+if v_count >= 12 then/);
    assert.match(code, /from workboard_cards where owner_id = p_owner\) >= 300 then/);
    assert.match(code, /from workboard_notes where card_id = p_card\) >= 50 then/);
    // Each cap is the 54000 code the actions map to a message.
    assert.equal(code.match(/using errcode = '54000'/g)?.length, 3);
  });

  it("creates the same default columns, in order", () => {
    const values = DEFAULT_COLUMNS.map((t, i) => `\\(p_owner, '${t}', ${i}\\)`).join(", ");
    assert.match(code, new RegExp(values));
  });

  it("lets signed-in users only READ, and only their own rows", () => {
    const tables = ["workboards", "workboard_columns", "workboard_cards", "workboard_notes"];
    assert.match(code, new RegExp(`revoke all on ${tables.join(", ")} from anon, authenticated;`));
    assert.match(code, new RegExp(`grant select on ${tables.join(", ")} to authenticated;`));
    // A table privilege list ("grant select, update on ...") never names a write. (`grant execute on
    // function update_workboard_card` is a function, so the list part stops at "execute".)
    assert.doesNotMatch(code, /grant\s+[a-z, ]*\b(insert|update|delete|all)\b[a-z, ]*\s+on\s+(?!function)/i);
    for (const table of tables) {
      assert.match(code, new RegExp(`alter table ${table} enable row level security;`), table);
      assert.match(code, new RegExp(`on ${table} for select to authenticated using \\(owner_id = auth\\.uid\\(\\)\\);`), table);
    }
    // Exactly the four read policies: no write policy that a later grant could switch on.
    assert.equal(code.match(/create policy/g)?.length, 4);
  });

  it("locks every internal helper and _as function away from every role", () => {
    const internals = [...code.matchAll(/create function (workboard_[a-z_]+)\(/g)].map((m) => m[1]);
    assert.ok(internals.length >= 15, "found the internal functions");
    for (const fn of internals) {
      assert.match(code, new RegExp(`revoke execute on function ${fn}\\([^)]*\\) from public, anon, authenticated;`), fn);
      assert.doesNotMatch(code, new RegExp(`grant execute on function ${fn}\\(`), fn);
    }
  });

  it("gives every public function to signed-in users only, and each one passes workboard_caller()", () => {
    const publics = [...code.matchAll(/create function ((?:setup|add|rename|move|update|delete)_workboard[a-z_]*)\(/g)].map((m) => m[1]);
    assert.equal(publics.length, 11);
    for (const fn of publics) {
      assert.match(code, new RegExp(`revoke execute on function ${fn}\\([^)]*\\) from public, anon;`), fn);
      assert.match(code, new RegExp(`grant execute on function ${fn}\\([^)]*\\) to authenticated;`), fn);
      // The body starts with the caller, so the owner can never come from the caller's arguments.
      assert.match(code, new RegExp(`create function ${fn}\\([^$]*\\$\\$\\s*select workboard_[a-z_]+_as\\(workboard_caller\\(\\)`), fn);
    }
  });

  it("runs every function with a fixed search path", () => {
    const all = code.match(/create function/g)?.length ?? 0;
    assert.equal(code.match(/set search_path = public as \$\$/g)?.length, all);
  });
});

describe("drift: migration 0060 (automatic cards) matches this file", () => {
  it("allows exactly the source kinds this file knows", () => {
    const check = /source_kind text check \(source_kind in \(([^)]*)\)\)/.exec(autoCode);
    assert.ok(check, "found the CHECK");
    const kinds = [...check[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    assert.deepEqual(kinds, [...SOURCE_KINDS]);
    // Every kind is used by at least one trigger (no dead kind), quoted as a value.
    for (const kind of SOURCE_KINDS) {
      assert.ok((autoCode.match(new RegExp(`'${kind}'`, "g"))?.length ?? 0) >= 2, kind);
    }
  });

  it("keeps one automatic card per owner, kind and source, and both source columns together", () => {
    assert.match(autoCode, /create unique index workboard_cards_source on workboard_cards \(owner_id, source_kind, source_id\)\s+where source_kind is not null;/);
    assert.match(autoCode, /check \(\(source_kind is null\) = \(source_id is null\)\)/);
  });

  it("uses 0059's caps and is on by default", () => {
    assert.match(autoCode, /from workboard_cards where owner_id = p_owner\) >= 300 then\s+return 'full';/);
    assert.match(autoCode, /from workboard_notes where card_id = v_card\) >= 50 then/);
    assert.match(autoCode, /add column auto_add boolean not null default true;/);
    // It never raises a cap error into the action that triggered it.
    assert.doesNotMatch(autoCode, /errcode/);
  });

  it("adds no grant to any table, and no policy", () => {
    assert.doesNotMatch(autoCode, /grant\s+[a-z, ]*\b(select|insert|update|delete|all)\b[a-z, ]*\s+on\s+(?!function)/i);
    assert.doesNotMatch(autoCode, /create policy/);
  });

  it("never lets a board failure break the action: every trigger function and card/note helper catches errors", () => {
    const bodies = [...autoCode.matchAll(/create function (workboard_(?:on_[a-z_]+|auto_card|auto_note))\(([\s\S]*?)\n\$\$;/g)];
    assert.ok(bodies.length >= 14, "found the trigger functions");
    for (const [, name, body] of bodies) {
      assert.match(body, /exception when others then\s+raise warning/, name);
    }
    // Every trigger function is attached to a trigger, and every trigger runs AFTER the row is written.
    const triggerFns = [...autoCode.matchAll(/create function (workboard_on_[a-z_]+)\(\)/g)].map((m) => m[1]);
    for (const fn of triggerFns) assert.match(autoCode, new RegExp(`execute function ${fn}\\(\\);`), fn);
    assert.equal(autoCode.match(/before (insert|update|delete)/g), null);
  });

  it("locks every internal function away from every role", () => {
    const internals = [...autoCode.matchAll(/create function (workboard_[a-z_]+)\(/g)].map((m) => m[1]);
    assert.ok(internals.length >= 25, "found the internal functions");
    for (const fn of internals) {
      assert.match(autoCode, new RegExp(`revoke execute on function ${fn}\\([^)]*\\) from public, anon, authenticated;`), fn);
      assert.doesNotMatch(autoCode, new RegExp(`grant execute on function ${fn}\\(`), fn);
    }
  });

  it("gives its two public functions to signed-in users only, each answering for the caller alone", () => {
    for (const fn of ["set_workboard_auto_add", "get_my_workboard_links"]) {
      assert.match(autoCode, new RegExp(`revoke execute on function ${fn}\\([^)]*\\) from public, anon;`), fn);
      assert.match(autoCode, new RegExp(`grant execute on function ${fn}\\([^)]*\\) to authenticated;`), fn);
    }
    assert.match(autoCode, /select workboard_set_auto_add_as\(workboard_caller\(\), p_on\)/);
    assert.match(autoCode, /from workboard_cards c\s+where c\.owner_id = auth\.uid\(\) and c\.source_kind is not null/);
  });

  it("only builds link paths the page's allowlist accepts", () => {
    const fake = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const links = /create function get_my_workboard_links\(\)([\s\S]*?)\n\$\$;/.exec(autoCode)?.[1] ?? "";
    const paths = [...links.matchAll(/'(\/[a-z/-]*)'( \|\| [a-z_.]+)?/g)].map((m) => (m[2] ? m[1] + (m[2].includes("handle") ? "acme" : fake) : m[1]));
    assert.ok(paths.length >= 10, "found the paths");
    for (const path of paths) assert.ok(isSourcePath(path), path);
  });

  it("runs every function with a fixed search path", () => {
    const all = autoCode.match(/create function/g)?.length ?? 0;
    assert.equal(autoCode.match(/set search_path = public as \$\$/g)?.length, all);
  });
});

describe("source kinds and paths", () => {
  it("labels every kind", () => {
    assert.deepEqual(Object.keys(SOURCE_LABELS), [...SOURCE_KINDS]);
    assert.deepEqual(SOURCE_LABELS.watch, { from: "From your watchlist", open: "Open company" });
    assert.deepEqual(SOURCE_LABELS.event_attend, { from: "From the calendar", open: "Open event" });
  });

  it("knows the kinds and nothing else", () => {
    assert.equal(isSourceKind("barter"), true);
    assert.equal(isSourceKind("same_day_shift"), true);
    for (const bad of ["Barter", "invite", "", null, 7, ["barter"]]) assert.equal(isSourceKind(bad), false, String(bad));
  });

  it("accepts only the site's own pages", () => {
    const id = "0f1e2d3c-4b5a-4968-8776-655443322110";
    for (const good of [
      `/happy-hour/t/${id}`, `/happy-hour/collab/${id}`, "/happy-hour/barter", "/p/acme", "/p/a1-b2",
      `/jobs/${id}`, "/same-day", `/same-day/${id}`, "/shortlist",
    ]) {
      assert.equal(isSourcePath(good), true, good);
    }
    for (const bad of [
      "//evil.example/p/acme", "https://evil.example", "javascript:alert(1)", "/p/Acme", "/p/a", "/p/-acme",
      `/jobs/${id}/interview`, "/jobs/123", `/happy-hour/x/${id}`, "/shortlist?x=1", "/p/acme/", " /shortlist",
      `/jobs/${id.toUpperCase()}`, "", null, 5,
    ]) {
      assert.equal(isSourcePath(bad), false, String(bad));
    }
  });
});

describe("workboardError / workboardErrorFromDb", () => {
  it("looks up known codes and refuses everything else", () => {
    assert.equal(workboardError("card_title"), WORKBOARD_ERRORS.card_title);
    assert.equal(workboardError("constructor"), null);
    assert.equal(workboardError("__proto__"), null);
    assert.equal(workboardError(42), null);
    assert.equal(workboardError(undefined), null);
  });

  it("maps database codes, with the cap chosen by the caller", () => {
    assert.equal(workboardErrorFromDb("42501"), "not_allowed");
    assert.equal(workboardErrorFromDb("54000", "too_many_cards"), "too_many_cards");
    assert.equal(workboardErrorFromDb("54000"), "failed");
    assert.equal(workboardErrorFromDb("22P02"), "gone");
    assert.equal(workboardErrorFromDb("23514"), "failed");
    assert.equal(workboardErrorFromDb(undefined), "failed");
  });
});

describe("parseId / parseIndex / isPriority", () => {
  it("accepts a uuid in either case and nothing else", () => {
    assert.equal(parseId("0D3B1F5E-1111-4222-8333-444455556666"), "0d3b1f5e-1111-4222-8333-444455556666");
    assert.equal(parseId("0d3b1f5e-1111-4222-8333-44445555666"), null);
    assert.equal(parseId("0d3b1f5e-1111-4222-8333-444455556666 "), null);
    assert.equal(parseId(null), null);
    assert.equal(parseId(7), null);
  });

  it("accepts whole numbers 0-999", () => {
    assert.equal(parseIndex(0), 0);
    assert.equal(parseIndex(999), 999);
    assert.equal(parseIndex(1000), null);
    assert.equal(parseIndex(-1), null);
    assert.equal(parseIndex(1.5), null);
    assert.equal(parseIndex("2"), null);
  });

  it("knows the three priorities", () => {
    assert.equal(isPriority("high"), true);
    assert.equal(isPriority("High"), false);
    assert.equal(isPriority("urgent"), false);
    assert.equal(isPriority(null), false);
  });
});

describe("parseColumnTitle", () => {
  it("cleans to one line and keeps 1-40 characters", () => {
    assert.deepEqual(parseColumnTitle("  Applied \n soon "), { ok: true, value: "Applied soon" });
    assert.deepEqual(parseColumnTitle("x".repeat(40)), { ok: true, value: "x".repeat(40) });
    assert.deepEqual(parseColumnTitle("x".repeat(41)), { ok: false, error: "column_title" });
    assert.deepEqual(parseColumnTitle("   "), { ok: false, error: "column_title" });
    assert.deepEqual(parseColumnTitle(undefined), { ok: false, error: "column_title" });
  });

  it("counts an emoji as one character, like Postgres", () => {
    assert.deepEqual(parseColumnTitle("🚀".repeat(40)), { ok: true, value: "🚀".repeat(40) });
    assert.deepEqual(parseColumnTitle("🚀".repeat(41)), { ok: false, error: "column_title" });
  });
});

describe("parseNote", () => {
  it("keeps line breaks and 1-1000 characters", () => {
    assert.deepEqual(parseNote(" Called them\r\nNo answer "), { ok: true, value: "Called them\nNo answer" });
    assert.deepEqual(parseNote("n".repeat(1000)), { ok: true, value: "n".repeat(1000) });
    assert.deepEqual(parseNote("n".repeat(1001)), { ok: false, error: "note_long" });
    assert.deepEqual(parseNote(" \n "), { ok: false, error: "note_empty" });
    assert.deepEqual(parseNote(null), { ok: false, error: "note_empty" });
  });
});

describe("parseDueDate", () => {
  it("treats empty as no date", () => {
    assert.deepEqual(parseDueDate(""), { ok: true, value: null });
    assert.deepEqual(parseDueDate(null), { ok: true, value: null });
  });

  it("accepts real days inside the range, including both ends", () => {
    assert.deepEqual(parseDueDate("2000-01-01"), { ok: true, value: "2000-01-01" });
    assert.deepEqual(parseDueDate("2100-12-31"), { ok: true, value: "2100-12-31" });
    assert.deepEqual(parseDueDate("2028-02-29"), { ok: true, value: "2028-02-29" }); // a leap day
  });

  it("refuses days outside the range, days that don't exist, and other formats", () => {
    for (const bad of ["1999-12-31", "2101-01-01", "2027-02-29", "2026-13-01", "2026-00-10", "2026-04-31", "2026-05-00", "12/24/2026", "2026-1-5", "tomorrow"]) {
      assert.deepEqual(parseDueDate(bad), { ok: false, error: "due_date" }, bad);
    }
  });
});

describe("parseLink", () => {
  it("treats empty as no link", () => {
    assert.deepEqual(parseLink("   "), { ok: true, value: null });
  });

  it("stores the parser's normal form of an https address", () => {
    assert.deepEqual(parseLink("https://Example.com"), { ok: true, value: "https://example.com/" });
    assert.deepEqual(parseLink("https://jobs.example.com/a b?x=1#top"), { ok: true, value: "https://jobs.example.com/a%20b?x=1#top" });
    // An @ AFTER the host is fine (it is part of the path).
    assert.deepEqual(parseLink("https://medium.com/@someone"), { ok: true, value: "https://medium.com/@someone" });
  });

  it("adds https:// to a bare address", () => {
    assert.deepEqual(parseLink("example.com/jobs"), { ok: true, value: "https://example.com/jobs" });
  });

  it("refuses every other scheme and look-alike tricks", () => {
    for (const bad of [
      "http://example.com",
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "mailto:a@example.com",
      "https://bank.example@evil.example",
      "https://user:pass@example.com",
      "https://localhost",
      "https://",
      "not a link",
    ]) {
      assert.deepEqual(parseLink(bad), { ok: false, error: "link" }, bad);
    }
  });

  it("keeps the link at most 500 characters after normalising", () => {
    const base = "https://example.com/"; // 20 characters
    assert.deepEqual(parseLink(base + "a".repeat(480)), { ok: true, value: base + "a".repeat(480) });
    assert.deepEqual(parseLink(base + "a".repeat(481)), { ok: false, error: "link" });
    // A space grows to %20 (3 characters), so 478 + one space = 501 after normalising.
    assert.deepEqual(parseLink(base + "a".repeat(478) + " b"), { ok: false, error: "link" });
  });
});

describe("parseCardForm", () => {
  it("returns clean fields", () => {
    assert.deepEqual(
      parseCardForm(form({ title: " Apply ", description: "Line 1\r\n\r\n\r\nLine 2", priority: "high", due_date: "2027-01-15", link: "acme.example/jobs/1" })),
      { ok: true, value: { title: "Apply", description: "Line 1\n\nLine 2", priority: "high", dueDate: "2027-01-15", link: "https://acme.example/jobs/1" } },
    );
    assert.deepEqual(parseCardForm(form(goodCard)), {
      ok: true,
      value: { title: "Apply to Acme", description: "", priority: "medium", dueDate: null, link: null },
    });
  });

  it("checks the title on both sides of its limit", () => {
    assert.equal(parseCardForm(form({ ...goodCard, title: "t".repeat(120) })).ok, true);
    assert.deepEqual(parseCardForm(form({ ...goodCard, title: "t".repeat(121) })), { ok: false, error: "card_title" });
    assert.deepEqual(parseCardForm(form({ ...goodCard, title: "" })), { ok: false, error: "card_title" });
  });

  it("checks the description on both sides of its limit", () => {
    assert.equal(parseCardForm(form({ ...goodCard, description: "d".repeat(2000) })).ok, true);
    assert.deepEqual(parseCardForm(form({ ...goodCard, description: "d".repeat(2001) })), { ok: false, error: "description_long" });
  });

  it("gives the reason for each other rejection", () => {
    assert.deepEqual(parseCardForm(form({ ...goodCard, priority: "urgent" })), { ok: false, error: "priority" });
    assert.deepEqual(parseCardForm(form({ ...goodCard, priority: null })), { ok: false, error: "priority" });
    assert.deepEqual(parseCardForm(form({ ...goodCard, due_date: "2026-02-30" })), { ok: false, error: "due_date" });
    assert.deepEqual(parseCardForm(form({ ...goodCard, link: "javascript:alert(1)" })), { ok: false, error: "link" });
  });
});

// ---------- Moving ----------
const card = (id: string, columnId: string): WorkboardCard => ({
  id, columnId, title: id, description: "", priority: "medium", dueDate: null, link: null, noteCount: 0, source: null,
});
// To do: a b c | Doing: d | Done: (empty)
const board = (): Workboard => ({
  columns: [
    { id: "todo", title: "To do", cards: [card("a", "todo"), card("b", "todo"), card("c", "todo")] },
    { id: "doing", title: "Doing", cards: [card("d", "doing")] },
    { id: "done", title: "Done", cards: [] },
  ],
});
// The board as lists of card ids per column, and the column each card says it is in.
const shape = (b: Workboard) => b.columns.map((c) => `${c.id}:${c.cards.map((k) => k.id).join("")}`).join(" ");
const homes = (b: Workboard) => b.columns.every((c) => c.cards.every((k) => k.columnId === c.id));

describe("moveCard", () => {
  it("moves down and up inside one column", () => {
    assert.equal(shape(moveCard(board(), "a", "todo", 2)), "todo:bca doing:d done:");
    assert.equal(shape(moveCard(board(), "c", "todo", 0)), "todo:cab doing:d done:");
    assert.equal(shape(moveCard(board(), "a", "todo", 1)), "todo:bac doing:d done:");
  });

  it("moves across columns and updates the card's column", () => {
    const moved = moveCard(board(), "b", "doing", 0);
    assert.equal(shape(moved), "todo:ac doing:bd done:");
    assert.equal(homes(moved), true);
  });

  it("puts a card at the end for an index past the end, and into an empty column", () => {
    assert.equal(shape(moveCard(board(), "a", "doing", 99)), "todo:bc doing:da done:");
    assert.equal(shape(moveCard(board(), "d", "done", 0)), "todo:abc doing: done:d");
  });

  it("leaves the board alone for an unknown card or column", () => {
    const b = board();
    assert.equal(moveCard(b, "zzz", "done", 0), b);
    assert.equal(moveCard(b, "a", "nowhere", 0), b);
  });

  it("does not change the board it was given", () => {
    const b = board();
    moveCard(b, "a", "done", 0);
    assert.equal(shape(b), "todo:abc doing:d done:");
  });
});

describe("moveColumn", () => {
  it("moves a column left, right and to the end", () => {
    assert.equal(shape(moveColumn(board(), "done", 0)), "done: todo:abc doing:d");
    assert.equal(shape(moveColumn(board(), "todo", 1)), "doing:d todo:abc done:");
    assert.equal(shape(moveColumn(board(), "todo", 50)), "doing:d done: todo:abc");
  });

  it("leaves the board alone for an unknown column", () => {
    const b = board();
    assert.equal(moveColumn(b, "nowhere", 0), b);
  });
});

describe("findCard", () => {
  it("finds a card's column and index", () => {
    assert.deepEqual(findCard(board(), "c"), { columnId: "todo", index: 2 });
    assert.deepEqual(findCard(board(), "d"), { columnId: "doing", index: 0 });
    assert.equal(findCard(board(), "zzz"), null);
  });
});

// ---------- Reading rows ----------
const C1 = "11111111-1111-4111-8111-111111111111";
const C2 = "22222222-2222-4222-8222-222222222222";
const K1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const K2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const K3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const N1 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const N2 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const cardRow = (id: string, column_id: string, position: number, extra: Record<string, unknown> = {}) => ({
  id, column_id, title: `Card ${position}`, description: "", priority: "low", due_date: null, link: null, position,
  workboard_notes: [{ count: 0 }], ...extra,
});

describe("workboardFromRows", () => {
  it("orders columns and cards by position and groups cards under their column", () => {
    const b = workboardFromRows(
      [{ id: C2, title: "Done", position: 1 }, { id: C1, title: "To do", position: 0 }],
      [cardRow(K2, C1, 1), cardRow(K3, C2, 0), cardRow(K1, C1, 0)],
    );
    assert.deepEqual(b.columns.map((c) => [c.title, c.cards.map((k) => k.id)]), [["To do", [K1, K2]], ["Done", [K3]]]);
    assert.equal(b.columns[1].cards[0].columnId, C2);
  });

  it("keeps the fields and the note count", () => {
    const b = workboardFromRows([{ id: C1, title: "To do", position: 0 }], [
      cardRow(K1, C1, 0, { description: "Ask about pay", priority: "high", due_date: "2027-03-01", link: "https://acme.example/jobs", workboard_notes: [{ count: 4 }] }),
    ]);
    assert.deepEqual(b.columns[0].cards[0], {
      id: K1, columnId: C1, title: "Card 0", description: "Ask about pay", priority: "high",
      dueDate: "2027-03-01", link: "https://acme.example/jobs", noteCount: 4, source: null,
    });
  });

  it("drops malformed rows and orphan cards", () => {
    const b = workboardFromRows(
      [{ id: C1, title: "To do", position: 0 }, { id: "nope", title: "Bad", position: 1 }, { id: C2, position: 2 }, null, "x"],
      [cardRow(K1, C1, 0), cardRow(K2, "nope", 0), cardRow(K3, C2, 0), { id: N1, column_id: C1 }, null],
    );
    assert.deepEqual(b.columns.map((c) => [c.id, c.cards.map((k) => k.id)]), [[C1, [K1]]]);
  });

  it("never draws a bad link, due date or priority, and counts missing notes as 0", () => {
    const b = workboardFromRows([{ id: C1, title: "To do", position: 0 }], [
      cardRow(K1, C1, 0, { link: "javascript:alert(1)", due_date: "2026-02-30", priority: "urgent", description: 7, workboard_notes: null }),
      cardRow(K2, C1, 1, { link: "http://acme.example", workboard_notes: [{ count: -1 }] }),
    ]);
    const [one, two] = b.columns[0].cards;
    assert.deepEqual([one.link, one.dueDate, one.priority, one.description, one.noteCount], [null, null, "medium", "", 0]);
    assert.deepEqual([two.link, two.noteCount], [null, 0]);
  });

  it("marks automatic cards with their kind and a checked link", () => {
    const b = workboardFromRows(
      [{ id: C1, title: "To do", position: 0 }],
      [
        cardRow(K1, C1, 0, { source_kind: "watch" }),
        cardRow(K2, C1, 1, { source_kind: "event_attend" }),
        cardRow(K3, C1, 2, { source_kind: "shortlist" }),
        cardRow(N1, C1, 3, { source_kind: "mystery" }),
        cardRow(N2, C1, 4),
      ],
      [
        { card_id: K1, path: "/p/acme" },
        // A path outside the allowlist is dropped, so the card has no link.
        { card_id: K2, path: "//evil.example" },
        { card_id: "nope", path: "/shortlist" },
        null,
      ],
    );
    assert.deepEqual(b.columns[0].cards.map((c) => c.source), [
      { kind: "watch", path: "/p/acme" },
      { kind: "event_attend", path: null },
      { kind: "shortlist", path: null },
      null,
      null,
    ]);
    // Link rows that aren't a list are ignored.
    assert.equal(workboardFromRows([{ id: C1, title: "To do", position: 0 }], [cardRow(K1, C1, 0, { source_kind: "watch" })], "x").columns[0].cards[0].source?.path, null);
  });

  it("puts rows with no position last, and treats non-arrays as empty", () => {
    const b = workboardFromRows([{ id: C2, title: "Later", position: null }, { id: C1, title: "First", position: 0 }], "rows");
    assert.deepEqual(b.columns.map((c) => c.title), ["First", "Later"]);
    assert.deepEqual(workboardFromRows(null, null), { columns: [] });
  });
});

describe("notesFromRows", () => {
  it("lists notes newest first and drops malformed rows", () => {
    const notes = notesFromRows([
      { id: N1, body: "older", created_at: "2026-12-01T10:00:00Z" },
      { id: N2, body: "newer", created_at: "2026-12-02T10:00:00Z" },
      { id: K1, body: "same time", created_at: "2026-12-01T10:00:00Z" },
      { id: "bad", body: "x", created_at: "2026-12-03T10:00:00Z" },
      { id: K2, created_at: "2026-12-03T10:00:00Z" },
      null,
    ]);
    assert.deepEqual(notes.map((n) => n.body), ["newer", "older", "same time"]);
    assert.deepEqual(notes[0], { id: N2, body: "newer", createdAt: "2026-12-02T10:00:00Z" });
    assert.deepEqual(notesFromRows(undefined), []);
  });
});

describe("dropTarget", () => {
  it("takes the place of the card it is dropped on, in the same column", () => {
    assert.deepEqual(dropTarget(board(), "a", { kind: "card", id: "c" }), { columnId: "todo", index: 2 });
    assert.deepEqual(dropTarget(board(), "c", { kind: "card", id: "a" }), { columnId: "todo", index: 0 });
    // Applying it gives the order a sortable list shows while dragging.
    assert.equal(shape(moveCard(board(), "a", "todo", 2)), "todo:bca doing:d done:");
  });

  it("takes the place of a card in another column", () => {
    assert.deepEqual(dropTarget(board(), "b", { kind: "card", id: "d" }), { columnId: "doing", index: 0 });
  });

  it("goes to the bottom of a column dropped on its empty space", () => {
    assert.deepEqual(dropTarget(board(), "a", { kind: "column", id: "doing" }), { columnId: "doing", index: 1 });
    assert.deepEqual(dropTarget(board(), "a", { kind: "column", id: "done" }), { columnId: "done", index: 0 });
    assert.deepEqual(dropTarget(board(), "a", { kind: "column", id: "todo" }), { columnId: "todo", index: 2 });
  });

  it("does nothing when the card would stay where it is", () => {
    assert.equal(dropTarget(board(), "c", { kind: "column", id: "todo" }), null);
    assert.equal(dropTarget(board(), "d", { kind: "column", id: "doing" }), null);
    assert.equal(dropTarget(board(), "a", { kind: "card", id: "a" }), null);
  });

  it("does nothing for an unknown card, target card or column", () => {
    assert.equal(dropTarget(board(), "zzz", { kind: "column", id: "done" }), null);
    assert.equal(dropTarget(board(), "a", { kind: "card", id: "zzz" }), null);
    assert.equal(dropTarget(board(), "a", { kind: "column", id: "nowhere" }), null);
  });
});

describe("formatDueDate", () => {
  it("writes the date out without time zones", () => {
    assert.equal(formatDueDate("2027-01-15"), "Jan 15, 2027");
    assert.equal(formatDueDate("2026-12-01"), "Dec 1, 2026");
  });

  it("returns anything else unchanged", () => {
    assert.equal(formatDueDate("2026-13-01"), "2026-13-01");
    assert.equal(formatDueDate("2026-00-01"), "2026-00-01");
    assert.equal(formatDueDate("soon"), "soon");
  });
});
