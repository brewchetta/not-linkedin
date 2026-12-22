// Tests for collab.ts (collab projects, migration 0055), including drift tests that read the
// migration so the limits here can't slip away from the database's own, and that the privacy rules
// (RLS on, no grants, the language screen, people-only callers) stay in the SQL.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  COLLAB_ALIAS_NOTE,
  COLLAB_DESCRIPTION_TEMPLATE,
  COLLAB_ERRORS,
  COLLAB_HOME,
  COLLAB_NOTICES,
  COLLABS_CATEGORY_HREF,
  COLLABS_ON_CATEGORY_PAGE,
  INVITE_COOLDOWN_DAYS,
  MAX_COLLAB_DESCRIPTION,
  MAX_COLLAB_SKILLS,
  MAX_COLLAB_TITLE,
  MAX_INVITE_NOTE,
  MAX_PENDING_INVITES,
  MAX_SCOUT_ROWS,
  MIN_COLLAB_DESCRIPTION,
  MIN_COLLAB_TITLE,
  MY_COLLABS_HREF,
  NEW_COLLAB_HREF,
  SCOUT_PAGE_SIZE,
  collabError,
  collabErrorFromDb,
  collabHref,
  collabNotice,
  editCollabHref,
  inviteResultError,
  memberCountLabel,
  myCollabsHref,
  newCollabHref,
  parseCollabForm,
  parseCollabId,
  parseCollabSkills,
  parseHandle,
  parseInviteNote,
  respondResultError,
  scoutSkillsFromQuery,
  scoutSummary,
} from "./collab.ts";
import { validateDescription } from "./rich-text.ts";

const sql = readFileSync(new URL("../../supabase/migrations/0055_collab_projects.sql", import.meta.url), "utf8");
// The SQL without its "--" comments, for checks that must only look at real statements.
const code = sql.replace(/--[^\n]*/g, "");

// A form getter from a plain object, like `(name) => formData.get(name)`.
const form = (fields: Record<string, string>) => (name: string) => fields[name] ?? null;
// A description of exactly n characters (each "a" is one character).
const desc = (n: number) => "a".repeat(n);
const ID = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";

describe("limits match migration 0055", () => {
  it("are pinned as literals", () => {
    assert.equal(MIN_COLLAB_TITLE, 3);
    assert.equal(MAX_COLLAB_TITLE, 120);
    assert.equal(MIN_COLLAB_DESCRIPTION, 50);
    assert.equal(MAX_COLLAB_DESCRIPTION, 5000);
    assert.equal(MAX_COLLAB_SKILLS, 8);
    assert.equal(MAX_INVITE_NOTE, 300);
    assert.equal(MAX_PENDING_INVITES, 25);
    assert.equal(INVITE_COOLDOWN_DAYS, 30);
    assert.equal(MAX_SCOUT_ROWS, 50);
    assert.equal(SCOUT_PAGE_SIZE, 30);
    assert.equal(COLLABS_ON_CATEGORY_PAGE, 6);
  });

  it("equal the numbers in the SQL", () => {
    assert.match(sql, /char_length\(title\) between 3 and 120/);
    assert.match(sql, /char_length\(description\) between 50 and 5000/);
    assert.match(sql, /char_length\(v_title\) not between 3 and 120 or char_length\(v_description\) not between 50 and 5000/);
    assert.match(sql, /char_length\(note\) between 1 and 300/);
    assert.match(sql, /char_length\(v_note\) > 300/);
    assert.match(sql, /cardinality\(v_out\) > 8/);
    assert.match(sql, /status = 'pending'\) >= 25 then/);
    assert.match(sql, /responded_at > now\(\) - interval '30 days'/);
    assert.match(sql, /least\(greatest\(coalesce\(p_limit, 30\), 1\), 50\)/);
  });

  it("uses the same skill-name rule as the calendar (no LIKE wildcards)", () => {
    assert.ok(sql.includes(`'^[A-Za-z0-9][A-Za-z0-9 .+#/&()''-]{1,39}$'`));
  });
});

describe("privacy rules stay in migration 0055", () => {
  it("every new table has RLS on and no grants for users", () => {
    for (const t of ["collab_projects", "collab_members", "collab_skills", "collab_invites"]) {
      assert.match(sql, new RegExp(`alter table ${t} enable row level security`), t);
    }
    assert.match(sql, /revoke all on collab_projects, collab_members, collab_skills, collab_invites from anon, authenticated/);
    assert.doesNotMatch(code, /grant (select|insert|update|delete)/i);
  });

  it("the invite opt-out has no column grant", () => {
    assert.match(sql, /add column collab_invites_off boolean not null default false/);
    assert.doesNotMatch(code, /grant[^;]*collab_invites_off/i);
  });

  it("internal helpers are closed to every API role", () => {
    for (const fn of ["collab_log", "collab_caller_ok", "collab_is_member", "collab_clean_skills", "collab_new_skill_text", "collab_store_skills", "collab_thread_body"]) {
      assert.match(sql, new RegExp(`revoke execute on function ${fn}\\([^)]*\\) from public, anon, authenticated`), fn);
      assert.doesNotMatch(sql, new RegExp(`grant execute on function ${fn}\\(`), fn);
    }
  });

  it("every public function is closed to anon and opened to signed-in users only", () => {
    const publicFns = [...sql.matchAll(/^create function (\w+)\(/gm)].map((m) => m[1]).filter((n) => !n.startsWith("collab_") || n === "collab_scout");
    assert.equal(publicFns.length, 17);
    for (const fn of publicFns) {
      assert.match(sql, new RegExp(`revoke execute on function ${fn}\\([^)]*\\) from public, anon;`), fn);
      assert.match(sql, new RegExp(`grant execute on function ${fn}\\([^)]*\\) to authenticated;`), fn);
    }
  });

  it("every writing function checks the caller inside Postgres", () => {
    for (const fn of ["update_collab", "set_collab_status", "collab_scout", "send_collab_invite", "respond_collab_invite", "withdraw_collab_invite", "remove_collab_member"]) {
      assert.ok(sql.includes(`collab_caller_ok('${fn}')`), fn);
    }
    // create_collab also goes through board_check_writer (signed in, not banned).
    assert.match(sql, /v_uid uuid := board_check_writer\(false\);[\s\S]*collab_caller_ok\('create_collab'\)/);
  });

  it("screens the title, description, new skill names and the invite note", () => {
    assert.equal((sql.match(/v_text := v_title \|\| E'\\n' \|\| v_description \|\| E'\\n' \|\| collab_new_skill_text\(v_skills\);/g) ?? []).length, 2);
    assert.match(sql, /v_blocked := screen_text\(v_note\);/);
    assert.match(sql, /check \(kind in \('thread', 'post', 'story_post', 'chat', 'collab'\)\)/);
  });

  it("never returns a person's id from scouting and answers 'unknown' for opted-out people", () => {
    const scout = sql.slice(sql.indexOf("create function collab_scout"), sql.indexOf("-- ---------- 6. Invites"));
    assert.match(scout, /returns table \(handle text, display_name text, avatar_url text, headline text, skills text\[\], invited boolean\)/);
    assert.match(scout, /not p\.collab_invites_off/);
    const invite = sql.slice(sql.indexOf("create function send_collab_invite"), sql.indexOf("create function get_my_collab_invites"));
    assert.match(invite, /and not p\.collab_invites_off[\s\S]*if v_target is null then return 'unknown'; end if;/);
  });

  it("logs no text: only fixed words and counts", () => {
    for (const m of sql.matchAll(/collab_log\('([a-z_.]+)', '(info|warn)', '[a-z_]+', ([^;]+)\);/g)) {
      assert.doesNotMatch(m[3], /title|description|note|v_name|handle/, m[1]);
    }
  });
});

describe("error and notice codes", () => {
  it("looks up only our own codes", () => {
    assert.equal(collabError("pending"), COLLAB_ERRORS.pending);
    assert.equal(collabError("constructor"), null);
    assert.equal(collabError("__proto__"), null);
    assert.equal(collabError(42), null);
    assert.equal(collabNotice("invited"), COLLAB_NOTICES.invited);
    assert.equal(collabNotice("toString"), null);
    assert.equal(collabNotice(undefined), null);
  });

  it("says the numbers in the messages", () => {
    assert.match(COLLAB_ERRORS.title, /3 to 120 characters/);
    assert.match(COLLAB_ERRORS.description_short, /at least 50 characters/);
    assert.match(COLLAB_ERRORS.description_long, /at most 5,000 characters/);
    assert.match(COLLAB_ERRORS.too_many_skills, /at most 8 skills/);
    assert.match(COLLAB_ERRORS.note_long, /at most 300 characters/);
    assert.match(COLLAB_ERRORS.cooldown, /30 days/);
    assert.match(COLLAB_ERRORS.limit, /25 invites/);
  });

  it("maps database error codes", () => {
    assert.equal(collabErrorFromDb("NL001"), "banned");
    assert.equal(collabErrorFromDb("42501"), "not_allowed");
    assert.equal(collabErrorFromDb("23514"), "title");
    assert.equal(collabErrorFromDb("P0002"), "gone");
    assert.equal(collabErrorFromDb("22P02"), "gone");
    assert.equal(collabErrorFromDb("XX000"), "failed");
    assert.equal(collabErrorFromDb(undefined), "failed");
  });

  it("maps every send_collab_invite answer", () => {
    assert.equal(inviteResultError("ok"), null);
    for (const code of ["unknown", "member", "pending", "cooldown", "limit", "blocked"] as const) {
      assert.equal(inviteResultError(code), code);
    }
    assert.equal(inviteResultError("invalid"), "note_long");
    assert.equal(inviteResultError("denied"), "not_allowed");
    assert.equal(inviteResultError(null), "failed");
    assert.equal(inviteResultError("something else"), "failed");
  });

  it("maps every respond_collab_invite answer", () => {
    assert.equal(respondResultError("ok"), null);
    assert.equal(respondResultError("closed"), "closed");
    assert.equal(respondResultError("gone"), "gone");
    assert.equal(respondResultError("denied"), "not_allowed");
    assert.equal(respondResultError(undefined), "failed");
  });
});

describe("parseCollabForm", () => {
  const ok = { title: "Zine about bikes", description: desc(50), skills: "Illustration, Copywriting" };

  it("accepts a good form and cleans it", () => {
    const r = parseCollabForm(form({ ...ok, title: "  Zine   about bikes  ", skills: "Illustration, copywriting , ILLUSTRATION," }));
    assert.deepEqual(r, { ok: true, value: { title: "Zine about bikes", description: desc(50), skills: ["Illustration", "copywriting"] } });
  });

  it("title: 3 and 120 characters pass, 2 and 121 fail", () => {
    assert.equal(parseCollabForm(form({ ...ok, title: "abc" })).ok, true);
    assert.equal(parseCollabForm(form({ ...ok, title: "x".repeat(120) })).ok, true);
    assert.deepEqual(parseCollabForm(form({ ...ok, title: "ab" })), { ok: false, error: "title" });
    assert.deepEqual(parseCollabForm(form({ ...ok, title: "x".repeat(121) })), { ok: false, error: "title" });
    assert.deepEqual(parseCollabForm(form({ ...ok, title: "" })), { ok: false, error: "title" });
  });

  it("counts an emoji as one character, like char_length", () => {
    assert.equal(parseCollabForm(form({ ...ok, title: "🚲🚲🚲" })).ok, true);
    assert.equal(parseCollabForm(form({ ...ok, description: "🚲".repeat(50) })).ok, true);
    assert.deepEqual(parseCollabForm(form({ ...ok, description: "🚲".repeat(49) })), { ok: false, error: "description_short" });
  });

  it("description: 50 and 5000 characters pass, 49 and 5001 fail", () => {
    assert.equal(parseCollabForm(form({ ...ok, description: desc(5000) })).ok, true);
    assert.deepEqual(parseCollabForm(form({ ...ok, description: desc(49) })), { ok: false, error: "description_short" });
    assert.deepEqual(parseCollabForm(form({ ...ok, description: desc(5001) })), { ok: false, error: "description_long" });
    // Over the job-posting limit of 10,000 too: still the collab wording.
    assert.deepEqual(parseCollabForm(form({ ...ok, description: desc(10001) })), { ok: false, error: "description_long" });
    assert.deepEqual(parseCollabForm(form({ ...ok, description: "   " })), { ok: false, error: "description_short" });
    assert.deepEqual(parseCollabForm(form({ title: ok.title })), { ok: false, error: "description_short" });
  });

  it("keeps the rich-text rules and their reasons", () => {
    const pad = desc(60);
    assert.deepEqual(parseCollabForm(form({ ...ok, description: `${pad} <b>hi</b>` })), { ok: false, error: "html" });
    assert.deepEqual(parseCollabForm(form({ ...ok, description: `${pad} ![x](https://a.example/x.png)` })), { ok: false, error: "image" });
    assert.deepEqual(parseCollabForm(form({ ...ok, description: `${pad} [docs](http://a.example)` })), { ok: false, error: "bad_link" });
    assert.deepEqual(
      parseCollabForm(form({ ...ok, description: `${pad} [https://good.example](https://evil.example)` })),
      { ok: false, error: "misleading_link" },
    );
    const links = Array.from({ length: 21 }, (_, i) => `[link ${i}](https://a.example/${i})`).join(" ");
    assert.deepEqual(parseCollabForm(form({ ...ok, description: `${pad} ${links}` })), { ok: false, error: "too_many_links" });
  });

  it("stores the description as the job-posting validator cleans it", () => {
    const raw = `## Plan\r\n\r\n\r\n\r\n${desc(60)}   `;
    const r = parseCollabForm(form({ ...ok, description: raw }));
    assert.ok(r.ok);
    assert.equal(r.value.description, `## Plan\n\n${desc(60)}`);
    assert.deepEqual(validateDescription(raw), { ok: true, value: r.value.description });
  });

  it("skills: none is fine, 8 pass, 9 fail, a bad name fails", () => {
    assert.deepEqual(parseCollabForm(form({ ...ok, skills: "" })), { ok: true, value: { title: ok.title, description: ok.description, skills: [] } });
    const eight = "a1,a2,a3,a4,a5,a6,a7,a8";
    assert.equal(parseCollabForm(form({ ...ok, skills: eight })).ok, true);
    assert.deepEqual(parseCollabForm(form({ ...ok, skills: `${eight},a9` })), { ok: false, error: "too_many_skills" });
    assert.deepEqual(parseCollabForm(form({ ...ok, skills: "100%" })), { ok: false, error: "bad_skill" });
    assert.deepEqual(parseCollabForm(form({ ...ok, skills: "under_score" })), { ok: false, error: "bad_skill" });
  });
});

describe("parseCollabSkills", () => {
  it("treats anything that isn't text as no skills", () => {
    assert.deepEqual(parseCollabSkills(null), { ok: true, value: [] });
    assert.deepEqual(parseCollabSkills("C++, C#"), { ok: true, value: ["C++", "C#"] });
  });
});

describe("parseInviteNote", () => {
  it("is optional, trimmed, and at most 300 characters", () => {
    assert.deepEqual(parseInviteNote(""), { ok: true, value: null });
    assert.deepEqual(parseInviteNote(null), { ok: true, value: null });
    assert.deepEqual(parseInviteNote("  Hi   there  "), { ok: true, value: "Hi there" });
    assert.deepEqual(parseInviteNote("x".repeat(300)), { ok: true, value: "x".repeat(300) });
    assert.deepEqual(parseInviteNote("x".repeat(301)), { ok: false, error: "note_long" });
  });
});

describe("parseHandle and parseCollabId", () => {
  it("accepts only the accounts.handle shape", () => {
    assert.equal(parseHandle("ada-lovelace"), "ada-lovelace");
    assert.equal(parseHandle("a1"), "a1");
    assert.equal(parseHandle("a"), null); // 2 characters minimum
    assert.equal(parseHandle("x".repeat(39)), "x".repeat(39));
    assert.equal(parseHandle("x".repeat(40)), null);
    assert.equal(parseHandle("Ada"), null);
    assert.equal(parseHandle("-ada"), null);
    assert.equal(parseHandle("ada_l"), null);
    assert.equal(parseHandle("ada%"), null);
    assert.equal(parseHandle(null), null);
  });

  it("accepts a uuid, lower-cased, and nothing else", () => {
    assert.equal(parseCollabId(ID.toUpperCase()), ID);
    assert.equal(parseCollabId("not-a-uuid"), null);
    assert.equal(parseCollabId(undefined), null);
  });
});

describe("links", () => {
  it("are fixed paths under /happy-hour", () => {
    assert.equal(COLLAB_HOME, "/happy-hour/collab");
    assert.equal(NEW_COLLAB_HREF, "/happy-hour/collab/new");
    assert.equal(MY_COLLABS_HREF, "/happy-hour/collab/mine");
    assert.equal(COLLABS_CATEGORY_HREF, "/happy-hour/collabs");
  });

  it("build the project page with a scout search, codes and a section", () => {
    assert.equal(collabHref(ID), `/happy-hour/collab/${ID}`);
    assert.equal(
      collabHref(ID, { scout: true, skills: ["C++", "Go"], notice: "invited", hash: "scout" }),
      `/happy-hour/collab/${ID}?scout=1&skills=C%2B%2B%2CGo&notice=invited#scout`,
    );
    assert.equal(collabHref(ID, { error: "pending" }), `/happy-hour/collab/${ID}?error=pending`);
    assert.equal(collabHref(ID, { skills: [] }), `/happy-hour/collab/${ID}`);
    assert.equal(editCollabHref(ID, { error: "title" }), `/happy-hour/collab/${ID}/edit?error=title`);
    assert.equal(newCollabHref(), "/happy-hour/collab/new");
    assert.equal(newCollabHref({ error: "blocked" }), "/happy-hour/collab/new?error=blocked");
    assert.equal(myCollabsHref({ notice: "declined" }), "/happy-hour/collab/mine?notice=declined");
  });
});

describe("scoutSkillsFromQuery", () => {
  it("keeps valid names, drops bad ones and repeats, stops at 8", () => {
    assert.deepEqual(scoutSkillsFromQuery("React, 100%, react ,Go,,"), ["React", "Go"]);
    assert.deepEqual(scoutSkillsFromQuery(["SQL,Python", "Ignored"]), ["SQL", "Python"]);
    assert.deepEqual(scoutSkillsFromQuery("a1,a2,a3,a4,a5,a6,a7,a8,a9"), ["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"]);
    assert.deepEqual(scoutSkillsFromQuery(undefined), []);
  });
});

describe("words on the page", () => {
  it("member counts", () => {
    assert.equal(memberCountLabel(1), "1 member");
    assert.equal(memberCountLabel(0), "0 members");
    assert.equal(memberCountLabel(3), "3 members");
  });

  it("scout summary", () => {
    assert.equal(scoutSummary([], true), "");
    assert.equal(scoutSummary(["Go"], false), "People with Go.");
    assert.equal(scoutSummary(["Go", "SQL", "React"], true), "People with Go, SQL or React (the skills this collab is looking for).");
  });

  it("the template passes the description rules and the alias note says names are shown", () => {
    const r = validateDescription(COLLAB_DESCRIPTION_TEMPLATE);
    assert.ok(r.ok);
    assert.ok(Array.from(r.value).length >= MIN_COLLAB_DESCRIPTION);
    assert.match(COLLAB_ALIAS_NOTE, /listed by name/);
  });
});
