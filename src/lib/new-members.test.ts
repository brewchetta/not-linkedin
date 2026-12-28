// Tests for new-members.ts (the "New members" strip, migrations 0065 and 0066), including drift tests that read
// the migrations so the window and the limit here can't slip away from the database's own, and that the privacy
// rules stay in the SQL. 0065 holds the opt-in and the created_at fix; 0066 replaced get_new_members() so it
// returns names only, so the rules INSIDE the function are checked against 0066 (the version that is live once
// both are applied).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { MAX_NEW_MEMBERS, NEW_MEMBER_WINDOW_DAYS, newMembersCopy, parseNewMembers } from "./new-members.ts";

// The SQL without its comments, so a rule mentioned only in a comment can't make a test pass.
const readSql = (file: string) =>
  readFileSync(new URL(`../../supabase/migrations/${file}`, import.meta.url), "utf8").replace(/--[^\n]*/g, "");
const code = readSql("0065_new_members.sql");
const names = readSql("0066_new_members_names_only.sql");
// Just the body of the live get_new_members() (0066), for the rules that must live inside it.
const strip = names.slice(names.indexOf("create function public.get_new_members"), names.indexOf("revoke execute"));

// Well-formed rows as the RPC sends them (snake_case columns).
const company = { handle: "acme-tools", display_name: "Acme Tools" };
const person = { handle: "sam-lee", display_name: "Sam Lee" };

describe("policy numbers", () => {
  it("are 14 days and 8 entries (the owner's choice, Dec 23 2026)", () => {
    assert.equal(NEW_MEMBER_WINDOW_DAYS, 14);
    assert.equal(MAX_NEW_MEMBERS, 8);
  });

  it("match the live migration (0066): the 14-day window and the 1..8 clamp with 8 as the default", () => {
    assert.match(strip, new RegExp(`a\\.created_at > now\\(\\) - interval '${NEW_MEMBER_WINDOW_DAYS} days'`));
    assert.match(strip, new RegExp(`limit greatest\\(1, least\\(coalesce\\(p_limit, ${MAX_NEW_MEMBERS}\\), ${MAX_NEW_MEMBERS}\\)\\)`));
    assert.match(names, new RegExp(`get_new_members\\(p_limit integer default ${MAX_NEW_MEMBERS}\\)`));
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

  it("returns only the handle and the name (no id, date, photo, type or industry), in a daily shuffle", () => {
    assert.match(names, /drop function public\.get_new_members\(integer\);/);
    assert.match(strip, /returns table \(handle text, display_name text\)\n/);
    assert.match(strip, /return query\s+select a\.handle, a\.display_name\s+from/);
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

  it("0066 keeps the replaced function security definer, signed-in only, and closed to anon", () => {
    assert.match(strip, /language plpgsql stable security definer set search_path = '' as/);
    assert.match(names, /revoke execute on function public\.get_new_members\(integer\) from public, anon;/);
    assert.match(names, /grant execute on function public\.get_new_members\(integer\) to authenticated;/);
  });
});

describe("parseNewMembers", () => {
  it("turns good rows into entries (hand-written expectations)", () => {
    assert.deepEqual(parseNewMembers([company, person]), [
      { handle: "acme-tools", displayName: "Acme Tools" },
      { handle: "sam-lee", displayName: "Sam Lee" },
    ]);
  });

  it("keeps only the handle and the name, even if a row carries more columns", () => {
    const extra = { ...company, account_type: "company", avatar_url: "https://x.example/a.png", industry: "Hardware", id: "x" };
    assert.deepEqual(parseNewMembers([extra]), [{ handle: "acme-tools", displayName: "Acme Tools" }]);
  });

  it("gives nothing for anything that isn't an array", () => {
    for (const bad of [null, undefined, "rows", 3, { handle: "acme-tools" }]) assert.deepEqual(parseNewMembers(bad), []);
  });

  it("skips non-objects and rows without a valid handle or a name", () => {
    const rows = [
      null,
      "acme",
      { ...company, handle: "Acme" }, // capitals: not a real handle
      { ...company, handle: "a" }, // too short (the CHECK needs 2+)
      { ...company, handle: 42 },
      { ...company, display_name: "   " },
      { ...company, display_name: null },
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

  it("trims the name", () => {
    assert.equal(parseNewMembers([{ ...company, display_name: "  Acme Tools " }])[0].displayName, "Acme Tools");
  });

  it("shows a handle only once", () => {
    assert.equal(parseNewMembers([company, { ...company, display_name: "Copy" }]).length, 1);
  });

  it("stops at 8 entries: 8 rows give 8, 9 rows give 8", () => {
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
