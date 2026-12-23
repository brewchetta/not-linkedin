// Tests for new-members.ts (the "New members" strip, migration 0065), including drift tests that read the
// migration so the window and the card limit here can't slip away from the database's own, and that the
// privacy rules (private opt-in, people only for company viewers, no id or date returned, created_at no
// longer readable) stay in the SQL.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { MAX_NEW_MEMBERS, NEW_MEMBER_WINDOW_DAYS, newMembersCopy, parseNewMembers } from "./new-members.ts";

const sql = readFileSync(new URL("../../supabase/migrations/0065_new_members.sql", import.meta.url), "utf8");
// The SQL without its comments, so a rule mentioned only in a comment can't make a test pass.
const code = sql.replace(/--[^\n]*/g, "");
// Just the body of get_new_members(), for the rules that must live inside it.
const strip = code.slice(code.indexOf("create function public.get_new_members"), code.indexOf("revoke select on public.accounts"));

// A well-formed row as the RPC sends it (snake_case columns).
const company = { handle: "acme-tools", display_name: "Acme Tools", account_type: "company", avatar_url: "https://x.example/a.png", industry: "Hardware" };
const person = { handle: "sam-lee", display_name: "Sam Lee", account_type: "person", avatar_url: null, industry: null };

describe("policy numbers", () => {
  it("are 14 days and 8 cards (the owner's choice, Dec 23 2026)", () => {
    assert.equal(NEW_MEMBER_WINDOW_DAYS, 14);
    assert.equal(MAX_NEW_MEMBERS, 8);
  });

  it("match the migration: the 14-day window and the 1..8 clamp with 8 as the default", () => {
    assert.match(strip, new RegExp(`a\\.created_at > now\\(\\) - interval '${NEW_MEMBER_WINDOW_DAYS} days'`));
    assert.match(strip, new RegExp(`limit greatest\\(1, least\\(coalesce\\(p_limit, ${MAX_NEW_MEMBERS}\\), ${MAX_NEW_MEMBERS}\\)\\)`));
    assert.match(code, new RegExp(`get_new_members\\(p_limit integer default ${MAX_NEW_MEMBERS}\\)`));
  });
});

describe("the migration keeps its privacy rules", () => {
  it("the opt-in is off by default and never granted to users", () => {
    assert.match(code, /add column spotlight_opt_in boolean not null default false/);
    assert.doesNotMatch(code, /grant[^;]*spotlight_opt_in/i);
  });

  it("people appear only when opted in AND the viewer is a company; companies need a companies row", () => {
    assert.match(strip, /a\.account_type = 'person' and v_me = 'company' and p\.spotlight_opt_in/);
    assert.match(strip, /a\.account_type = 'company' and c\.account_id is not null/);
  });

  it("leaves out yourself and disabled accounts, and answers nothing to a disabled or unknown caller", () => {
    assert.match(strip, /a\.id <> auth\.uid\(\)/);
    assert.match(strip, /not exists \(select 1 from public\.account_disables d where d\.account_id = a\.id and d\.enabled_at is null\)/);
    assert.match(strip, /if v_me is null then return; end if;/);
    assert.match(strip, /d\.account_id = auth\.uid\(\) and d\.enabled_at is null\) then\s+return;/);
  });

  it("returns no id and no date, in a daily shuffle (never newest first)", () => {
    assert.match(code, /returns table \(handle text, display_name text, account_type text, avatar_url text, industry text\)/);
    assert.match(strip, /order by md5\(a\.id::text \|\| current_date::text\)/);
    assert.doesNotMatch(strip, /order by[^;]*created_at/);
  });

  it("stops users reading accounts.created_at: the table grant is replaced by a column grant without it", () => {
    assert.match(code, /revoke select on public\.accounts from authenticated;/);
    const grant = /grant select \(([^)]*)\) on public\.accounts to authenticated;/.exec(code);
    assert.ok(grant, "a column grant on accounts");
    assert.deepEqual(grant[1].split(",").map((c) => c.trim()), ["id", "account_type", "handle", "display_name", "avatar_url"]);
  });

  it("every function is security definer with a fixed search_path, and closed to anon", () => {
    for (const fn of ["get_my_spotlight()", "set_my_spotlight(boolean)", "get_new_members(integer)"]) {
      assert.match(code, new RegExp(`revoke execute on function public\\.${fn.replace(/[()]/g, "\\$&")} from public, anon;`), fn);
    }
    assert.equal(code.match(/security definer set search_path = ''/g)?.length, 3);
  });
});

describe("parseNewMembers", () => {
  it("turns good rows into cards (hand-written expectations)", () => {
    assert.deepEqual(parseNewMembers([company, person]), [
      { handle: "acme-tools", displayName: "Acme Tools", accountType: "company", avatarUrl: "https://x.example/a.png", industry: "Hardware" },
      { handle: "sam-lee", displayName: "Sam Lee", accountType: "person", avatarUrl: null, industry: null },
    ]);
  });

  it("gives no cards for anything that isn't an array", () => {
    for (const bad of [null, undefined, "rows", 3, { handle: "acme-tools" }]) assert.deepEqual(parseNewMembers(bad), []);
  });

  it("skips non-objects and rows without a valid handle, a name or a known type", () => {
    const rows = [
      null,
      "acme",
      { ...company, handle: "Acme" }, // capitals: not a real handle
      { ...company, handle: "a" }, // too short (the CHECK needs 2+)
      { ...company, handle: 42 },
      { ...company, display_name: "   " },
      { ...company, display_name: null },
      { ...company, account_type: "admin" },
      person,
    ];
    assert.deepEqual(parseNewMembers(rows).map((m) => m.handle), ["sam-lee"]);
  });

  it("accepts the shortest and longest handles the database allows, and not one longer", () => {
    const short = "ab";
    const long = "a" + "b".repeat(38); // 39 characters, the CHECK's maximum
    const tooLong = long + "c";
    const got = parseNewMembers([short, long, tooLong].map((h) => ({ ...company, handle: h })));
    assert.deepEqual(got.map((m) => m.handle), [short, long]);
  });

  it("trims text, turns blank photo and industry into null, and never shows an industry for a person", () => {
    const [c, p] = parseNewMembers([
      { ...company, display_name: "  Acme Tools ", avatar_url: " ", industry: "  " },
      { ...person, industry: "Hardware" },
    ]);
    assert.equal(c.displayName, "Acme Tools");
    assert.equal(c.avatarUrl, null);
    assert.equal(c.industry, null);
    assert.equal(p.industry, null);
  });

  it("shows a handle only once", () => {
    assert.equal(parseNewMembers([company, { ...company, display_name: "Copy" }]).length, 1);
  });

  it("stops at 8 cards: 8 rows give 8, 9 rows give 8", () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ ...company, handle: `co-${i}` }));
    assert.equal(parseNewMembers(rows(8)).length, 8);
    assert.deepEqual(parseNewMembers(rows(9)).map((m) => m.handle), ["co-0", "co-1", "co-2", "co-3", "co-4", "co-5", "co-6", "co-7"]);
  });
});

describe("newMembersCopy", () => {
  it("a company viewer is told about people and companies", () => {
    assert.deepEqual(newMembersCopy("company"), { heading: "New members", blurb: "People and companies who joined in the last two weeks." });
  });

  it("a person, or anything that isn't exactly 'company', is told about companies only", () => {
    for (const viewer of ["person", "Company", null, undefined]) {
      assert.deepEqual(newMembersCopy(viewer), { heading: "New companies", blurb: "Companies that joined in the last two weeks." }, String(viewer));
    }
  });

  it("'two weeks' in the wording matches the 14-day window", () => {
    assert.equal(NEW_MEMBER_WINDOW_DAYS / 7, 2);
  });
});
