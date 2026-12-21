// Tests for barter.ts, including drift tests that read migration 0051 so the limits here can't
// slip away from the database's own.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  BARTER_ERRORS,
  BARTER_HOME,
  BARTER_NOTICES,
  CARDS_PER_SEARCH,
  MAX_SEARCH_ROWS,
  MAX_SKILL_LENGTH,
  MAX_WANTS,
  barterError,
  barterHref,
  barterNotice,
  joinSkills,
  matchSummary,
  parseSkillList,
  parseSkillName,
  parseView,
  wantResultError,
} from "./barter.ts";

const sql = readFileSync(new URL("../../supabase/migrations/0051_barter_matching.sql", import.meta.url), "utf8");

describe("limits match migration 0051", () => {
  it("are pinned and read from the SQL", () => {
    assert.equal(MAX_WANTS, 10);
    assert.equal(MAX_SKILL_LENGTH, 40);
    assert.equal(MAX_SEARCH_ROWS, 50);
    assert.equal(CARDS_PER_SEARCH, 30);
    assert.match(sql, /count\(\*\) from barter_wants where person_id = auth\.uid\(\)\) >= 10/);
    assert.match(sql, /char_length\(nm\) not between 1 and 40/);
    assert.match(sql, /least\(greatest\(coalesce\(max_rows, 30\), 1\), 50\)/);
  });

  it("the new tables have RLS on and no grants for users", () => {
    for (const t of ["barter_profiles", "barter_wants", "barter_swipes", "barter_matches"]) {
      assert.match(sql, new RegExp(`alter table ${t} enable row level security`), t);
    }
    assert.match(sql, /revoke all on barter_profiles, barter_wants, barter_swipes, barter_matches from anon, authenticated/);
    assert.doesNotMatch(sql, /grant (select|insert|update|delete|all)[^;]* on (table )?barter_/i);
  });

  it("no public function is executable by anon", () => {
    // Every `grant execute` line goes to authenticated only.
    for (const line of sql.split("\n").filter((l) => l.startsWith("grant execute"))) assert.match(line, /to authenticated;$/);
    assert.doesNotMatch(sql, /to anon/);
  });

  it("the opt-in column is never granted", () => {
    assert.match(sql, /alter table people add column barter_opt_in boolean not null default false/);
    // Look at the SQL without its `--` comments (they say "no column grant" in words).
    assert.doesNotMatch(sql.replace(/--.*$/gm, ""), /grant[^;]*barter_opt_in/);
  });
});

describe("error and notice lookups", () => {
  it("find known codes and refuse everything else, including prototype names", () => {
    assert.equal(barterError("zip"), BARTER_ERRORS.zip);
    assert.equal(barterNotice("on"), BARTER_NOTICES.on);
    for (const bad of ["constructor", "__proto__", "toString", "nope", "", undefined, null, 5, ["zip"]]) {
      assert.equal(barterError(bad), null, String(bad));
      assert.equal(barterNotice(bad), null, String(bad));
    }
  });
});

describe("wantResultError", () => {
  it("maps the database's short codes", () => {
    assert.equal(wantResultError("ok"), null);
    assert.equal(wantResultError("limit"), "limit");
    assert.equal(wantResultError("invalid"), "invalid");
    assert.equal(wantResultError("blocked"), "blocked");
    assert.equal(wantResultError("denied"), "not_allowed");
    assert.equal(wantResultError("surprise"), "failed");
    assert.equal(wantResultError(null), "failed");
  });
});

describe("parseSkillName", () => {
  it("trims and collapses whitespace", () => {
    assert.equal(parseSkillName("  Video   editing "), "Video editing");
  });

  it("accepts the length limits exactly", () => {
    assert.equal(parseSkillName("a"), "a");
    assert.equal(parseSkillName("x".repeat(40)), "x".repeat(40));
  });

  it("refuses empty, too long, control characters and non-strings", () => {
    assert.equal(parseSkillName(""), null);
    assert.equal(parseSkillName("   "), null);
    assert.equal(parseSkillName("x".repeat(41)), null);
    assert.equal(parseSkillName("bad\u0000name"), null);
    assert.equal(parseSkillName("bad\u007fname"), null);
    assert.equal(parseSkillName(42), null);
    assert.equal(parseSkillName(undefined), null);
  });
});

describe("parseSkillList", () => {
  it("splits on commas, cleans each, drops repeats ignoring case", () => {
    assert.deepEqual(parseSkillList("Photography, editing ,photography,,Copywriting"), ["Photography", "editing", "Copywriting"]);
  });

  it("takes the first of a repeated parameter and nothing from a non-string", () => {
    assert.deepEqual(parseSkillList(["a,b", "c"]), ["a", "b"]);
    assert.deepEqual(parseSkillList(undefined), []);
    assert.deepEqual(parseSkillList(7), []);
  });

  it("stops at 10 names and skips names that are too long", () => {
    const many = Array.from({ length: 15 }, (_, i) => `s${i}`).join(",");
    assert.equal(parseSkillList(many).length, 10);
    assert.deepEqual(parseSkillList(`${"x".repeat(41)},ok`), ["ok"]);
  });
});

describe("parseView", () => {
  it("is swipe only for exactly swipe", () => {
    assert.equal(parseView("swipe"), "swipe");
    assert.equal(parseView(["swipe"]), "swipe");
    assert.equal(parseView("list"), "list");
    assert.equal(parseView("SWIPE"), "list");
    assert.equal(parseView(undefined), "list");
  });
});

describe("barterHref", () => {
  it("is the bare page when nothing differs from the defaults", () => {
    assert.equal(BARTER_HOME, "/happy-hour/barter");
    assert.equal(barterHref(), "/happy-hour/barter");
    assert.equal(barterHref({ radius: 25, view: "list", skills: [] }), "/happy-hour/barter");
  });

  it("adds only what differs, with skills encoded", () => {
    assert.equal(barterHref({ radius: 50 }), "/happy-hour/barter?radius=50");
    assert.equal(barterHref({ skills: ["A b", "c"], view: "swipe" }), "/happy-hour/barter?skills=A+b%2Cc&view=swipe");
    assert.equal(barterHref({ error: "zip" }), "/happy-hour/barter?error=zip");
    assert.equal(barterHref({ notice: "on", radius: 10 }), "/happy-hour/barter?radius=10&notice=on");
  });

  it("an invalid radius falls back to the default and is left out", () => {
    assert.equal(barterHref({ radius: 7 }), "/happy-hour/barter");
  });
});

describe("joinSkills and matchSummary", () => {
  it("joins in plain words", () => {
    assert.equal(joinSkills([]), "");
    assert.equal(joinSkills(["A"]), "A");
    assert.equal(joinSkills(["A", "B"]), "A and B");
    assert.equal(joinSkills(["A", "B", "C"]), "A, B and C");
  });

  it("says what each side can help with", () => {
    assert.equal(
      matchSummary({ they_offer: ["Editing"], you_offer: ["Design", "Welding"] }),
      "They can help with Editing. You can help with Design and Welding.",
    );
    assert.equal(matchSummary({ they_offer: ["Editing"], you_offer: [] }), "They can help with Editing.");
    assert.equal(matchSummary({ they_offer: [], you_offer: ["Design"] }), "You can help with Design.");
    assert.match(matchSummary({ they_offer: [], you_offer: [] }), /^You both said yes/);
  });
});
