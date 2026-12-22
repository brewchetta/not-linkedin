// Integration tests for migration 0055: collab projects (create with a detailed description, scout
// for people by skill, invite, answer, withdraw, leave, remove, close).
// Run with `npm run test:integration -- collab` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. The collab tables, the opt-out column and the internal helpers are closed to users; strangers
//      (anon) can call nothing.
//   2. Only PEOPLE take part: a company can't start, scout or invite (refused and logged).
//   3. Starting a collab makes its Collabs thread (attributed, never an alias), the owner membership
//      and the wanted skills in one go; the language screen blocks offensive text and saves nothing.
//   4. Only MEMBERS of an OPEN project scout and invite. Scouting finds people by skill, best overlap
//      first, and leaves out members, the caller, disabled accounts and people with invites off. It
//      never returns an id.
//   5. Every invite rule answers with its own code, and an opted-out person answers like an unknown one.
//   6. Accepting makes the invitee a member; declining blocks a new invite for 30 days.
//   7. Withdraw (sender or owner), leave (not the owner), remove (owner only), close (withdraws invites).
//   8. The database writes `collab.*` events with no text in them.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

const RUN = randomBytes(3).toString("hex");
// Skill names unique to this run (letters and digits only, so they pass the skill-name rule), so
// other data can never match a scout here.
const sDraw = `Zq${RUN}draw`;
const sCode = `Zq${RUN}code`;
const sSing = `Zq${RUN}sing`;
const DESCRIPTION = "We are making a short comic zine about bike repair, with a launch party in spring.";
const threadIds: string[] = [];

after(async () => {
  // Users first: projects (owner), members, invites and skill links cascade away. Then the threads
  // (the projects that pointed at them are gone) and the skills these tests made.
  await cleanupUsers();
  const admin = adminClient();
  if (threadIds.length > 0) {
    await admin.from("board_posts").delete().in("thread_id", threadIds);
    await admin.from("board_threads").delete().in("id", threadIds);
  }
  // ilike: one test spells a skill in capitals to check that names match ignoring case.
  await admin.from("skills").delete().ilike("name", `zq${RUN}%`);
});

type Project = {
  id: string; title: string; description: string; status: string; thread_id: string | null;
  owner_handle: string; skills: string[]; members: { handle: string; role: string }[]; is_member: boolean; is_owner: boolean;
};
type Scouted = { handle: string; display_name: string; avatar_url: string | null; headline: string | null; skills: string[]; invited: boolean };

async function give(who: TestUser, ...names: string[]) {
  const admin = adminClient();
  for (const name of names) {
    await admin.from("skills").upsert({ name }, { onConflict: "name" });
    const { data } = await admin.from("skills").select("id").eq("name", name).single();
    await admin.from("person_skills").upsert({ person_id: who.id, skill_id: data!.id });
  }
}
async function start(owner: TestUser, skills: string[] = [sDraw, sCode], title = `Bike zine ${RUN}`): Promise<string> {
  const id = assertOk<string>(
    await owner.client.rpc("create_collab", { p_title: title, p_description: DESCRIPTION, p_skill_names: skills }),
    `${owner.handle} starts a collab`,
  );
  assert.equal(typeof id, "string");
  const p = await read(owner, id);
  if (p.thread_id) threadIds.push(p.thread_id);
  return id;
}
const read = async (who: TestUser, id: string) =>
  assertOk<Project[]>(await who.client.rpc("get_collab", { p_project_id: id }), `${who.handle} reads ${id}`)[0];
const scout = async (who: TestUser, id: string, skills: string[] = []) =>
  assertOk<Scouted[]>(await who.client.rpc("collab_scout", { p_project_id: id, p_skill_names: skills, p_limit: 30, p_offset: 0 }), `${who.handle} scouts`);
const invite = async (who: TestUser, id: string, target: string, note: string | null = null) =>
  assertOk<string>(await who.client.rpc("send_collab_invite", { p_project_id: id, p_handle: target, p_note: note }), `${who.handle} invites ${target}`);
const inbox = async (who: TestUser) =>
  assertOk<{ invite_id: string; project_id: string; note: string | null; inviter_handle: string }[]>(await who.client.rpc("get_my_collab_invites"), `${who.handle} inbox`);
const answer = async (who: TestUser, inviteId: string, accept: boolean) =>
  assertOk<string>(await who.client.rpc("respond_collab_invite", { p_invite_id: inviteId, p_accept: accept }), `${who.handle} answers`);
// Accepts the one invite to this project in the person's inbox.
async function join(who: TestUser, id: string) {
  const row = (await inbox(who)).find((i) => i.project_id === id);
  assert.ok(row, `${who.handle} has an invite to ${id}`);
  assert.equal(await answer(who, row.invite_id, true), "ok");
}
const eventCount = async (who: TestUser, type: string) => {
  const { count } = await adminClient().from("security_events").select("id", { count: "exact", head: true }).eq("actor_id", who.id).eq("event_type", type);
  return count ?? 0;
};

describe("closed to everyone but the public functions", () => {
  it("users cannot read or write the collab tables or the opt-out column", async () => {
    const ana = await createPerson();
    for (const table of ["collab_projects", "collab_members", "collab_skills", "collab_invites"]) {
      assertNoPrivilege(await ana.client.from(table).select("*").limit(1), `ana reads ${table}`);
    }
    assertNoPrivilege(await ana.client.from("collab_members").insert({ project_id: "00000000-0000-0000-0000-000000000000", person_id: ana.id, role: "owner" }), "ana writes a membership");
    assertNoPrivilege(await ana.client.from("people").select("collab_invites_off").eq("account_id", ana.id), "ana reads the opt-out column");
    assertNoPrivilege(await ana.client.from("people").update({ collab_invites_off: true }).eq("account_id", ana.id), "ana sets the opt-out column");
  });

  it("internal helpers are not callable, and anon can call none of the public functions", async () => {
    const ana = await createPerson();
    assertNoPrivilege(await ana.client.rpc("collab_log", { p_type: "collab.created", p_severity: "info", p_subject: "x", p_details: {} }), "collab_log");
    assertNoPrivilege(await ana.client.rpc("collab_caller_ok", { p_fn: "x" }), "collab_caller_ok");
    assertNoPrivilege(await ana.client.rpc("collab_store_skills", { p_project: "00000000-0000-0000-0000-000000000000", p_names: [] }), "collab_store_skills");
    const z = "00000000-0000-0000-0000-000000000000";
    const anon = anonClient();
    const calls: [string, Record<string, unknown>][] = [
      ["create_collab", { p_title: "x", p_description: "y", p_skill_names: [] }],
      ["update_collab", { p_project_id: z, p_title: "x", p_description: "y", p_skill_names: [] }],
      ["set_collab_status", { p_project_id: z, p_status: "closed" }],
      ["get_collab", { p_project_id: z }],
      ["list_collabs", { p_skill: null }],
      ["get_my_collabs", {}],
      ["get_collab_for_thread", { p_thread_id: z }],
      ["collab_scout", { p_project_id: z, p_skill_names: [] }],
      ["send_collab_invite", { p_project_id: z, p_handle: "x", p_note: null }],
      ["get_my_collab_invites", {}],
      ["get_collab_invites", { p_project_id: z }],
      ["respond_collab_invite", { p_invite_id: z, p_accept: true }],
      ["withdraw_collab_invite", { p_invite_id: z }],
      ["leave_collab", { p_project_id: z }],
      ["remove_collab_member", { p_project_id: z, p_handle: "x" }],
      ["get_my_collab_settings", {}],
      ["set_my_collab_invites", { p_off: true }],
    ];
    for (const [fn, args] of calls) assertNoPrivilege(await anon.rpc(fn, args), `anon calls ${fn}`);
  });
});

describe("starting a collab", () => {
  it("makes the thread, the owner membership and the skills, readable by any signed-in account", async () => {
    const ana = await createPerson();
    const id = await start(ana, [sDraw, sCode.toUpperCase(), sDraw]);
    const p = await read(ana, id);
    assert.equal(p.status, "open");
    assert.equal(p.description, DESCRIPTION);
    assert.deepEqual(p.skills.map((s) => s.toLowerCase()).sort(), [sCode.toLowerCase(), sDraw.toLowerCase()].sort());
    assert.deepEqual(p.members.map((m) => [m.handle, m.role]), [[ana.handle, "owner"]]);
    assert.equal(p.is_owner, true);
    assert.ok(p.thread_id);

    // The thread lives in Collabs, its opening post is under ana's real name and names the project.
    const thread = assertOk<{ category_slug: string; title: string }[]>(await ana.client.rpc("get_board_thread", { p_thread_id: p.thread_id }), "thread")[0];
    assert.equal(thread.category_slug, "collabs");
    assert.equal(thread.title, `Bike zine ${RUN}`);
    const posts = assertOk<{ is_anonymous: boolean; author_handle: string; body: string }[]>(
      await ana.client.rpc("get_board_posts", { p_thread_id: p.thread_id, p_limit: 5, p_offset: 0 }), "posts");
    assert.equal(posts.length, 1);
    assert.equal(posts[0].is_anonymous, false);
    assert.equal(posts[0].author_handle, ana.handle);
    assert.match(posts[0].body, new RegExp(`collab project "Bike zine ${RUN}"`));

    // The thread page can link back; a company can read the project but isn't a member.
    assert.deepEqual(assertOk(await ana.client.rpc("get_collab_for_thread", { p_thread_id: p.thread_id }), "for thread"), [{ id, title: `Bike zine ${RUN}` }]);
    const acme = await createCompany();
    const seen = await read(acme, id);
    assert.equal(seen.is_member, false);
    assert.equal(seen.is_owner, false);
    // It is listed (open projects, filtered by a wanted skill, ignoring case).
    const listed = assertOk<{ id: string }[]>(await acme.client.rpc("list_collabs", { p_skill: sDraw.toUpperCase(), p_limit: 50, p_offset: 0 }), "list");
    assert.deepEqual(listed.map((r) => r.id), [id]);
    assert.equal(await eventCount(ana, "collab.created"), 1);
  });

  it("a company can't start one; the refusal is a privilege error", async () => {
    const acme = await createCompany();
    assertDbError(await acme.client.rpc("create_collab", { p_title: "Company collab", p_description: DESCRIPTION, p_skill_names: [] }), "42501", "company starts a collab");
  });

  it("refuses a short description, a bad skill name and a ninth skill", async () => {
    const ana = await createPerson();
    const go = (title: string, description: string, skills: string[]) =>
      ana.client.rpc("create_collab", { p_title: title, p_description: description, p_skill_names: skills });
    assertDbError(await go("Fine title", "d".repeat(49), []), "23514", "49-character description");
    assertDbError(await go("ab", DESCRIPTION, []), "23514", "2-character title");
    assertDbError(await go("Fine title", DESCRIPTION, ["100%"]), "23514", "wildcard skill name");
    const nine = Array.from({ length: 9 }, (_, i) => `Zq${RUN}n${i}`);
    assertDbError(await go("Fine title", DESCRIPTION, nine), "23514", "nine skills");
    // The edges pass: 50 characters, 3-character title, 8 skills.
    const r = assertOk<string>(await go("abc", "d".repeat(50), nine.slice(0, 8)), "edges");
    threadIds.push((await read(ana, r)).thread_id!);
  });

  it("the language screen blocks offensive text, saves nothing and records the attempt", async () => {
    const ana = await createPerson();
    const r = await ana.client.rpc("create_collab", { p_title: `Fuck this ${RUN}`, p_description: DESCRIPTION, p_skill_names: [] });
    assert.equal(r.error, null);
    assert.equal(r.data, null);
    assert.deepEqual(assertOk(await ana.client.rpc("get_my_collabs"), "mine"), []);
    const attempts = assertOk<{ kind: string }[]>(await adminClient().from("board_blocked_attempts").select("kind").eq("account_id", ana.id), "attempts");
    assert.deepEqual(attempts.map((a) => a.kind), ["collab"]);
  });
});

describe("scouting", () => {
  it("members only; best overlap first; no members, opted-out, disabled or company accounts", async () => {
    const owner = await createPerson();
    const both = await createPerson();
    const one = await createPerson();
    const none = await createPerson();
    const off = await createPerson();
    const gone = await createPerson();
    const stranger = await createPerson();
    await give(both, sDraw, sCode, sSing);
    await give(one, sCode);
    await give(none, sSing);
    await give(off, sDraw);
    await give(gone, sDraw);
    await give(owner, sDraw);
    assert.equal(assertOk(await off.client.rpc("set_my_collab_invites", { p_off: true }), "off"), true);
    const admin = adminClient();
    assertOk(await admin.from("account_disables").insert({ account_id: gone.id, reason: "test", disabled_by: owner.id }), "disable");
    const id = await start(owner);

    // Not a member: nothing, and logged.
    assert.deepEqual(await scout(stranger, id), []);
    const acme = await createCompany();
    assert.deepEqual(await scout(acme, id), []);
    assert.ok((await adminClient().from("security_events").select("id", { count: "exact", head: true }).eq("actor_id", stranger.id).eq("subject", "collab_scout")).count! >= 1);

    // The project's own skills (draw, code): both (2) before one (1); none, off, gone and owner left out.
    const rows = await scout(owner, id);
    assert.deepEqual(rows.map((r) => r.handle), [both.handle, one.handle]);
    assert.deepEqual(rows[0].skills, [sCode, sDraw]); // only the matching skills, never sing
    assert.equal(rows[0].invited, false);
    assert.deepEqual(Object.keys(rows[0]).sort(), ["avatar_url", "display_name", "handle", "headline", "invited", "skills"]);

    // Typed skills replace the project's (case doesn't matter).
    assert.deepEqual((await scout(owner, id, [sSing.toUpperCase()])).map((r) => r.handle).sort(), [both.handle, none.handle].sort());

    // An invite shows as `invited`; once someone joins they drop out of the results.
    assert.equal(await invite(owner, id, one.handle), "ok");
    assert.equal((await scout(owner, id)).find((r) => r.handle === one.handle)?.invited, true);
    await join(one, id);
    assert.deepEqual((await scout(one, id)).map((r) => r.handle), [both.handle], "a new member scouts too, and isn't listed");
    assert.ok((await eventCount(owner, "collab.scouted")) >= 1);
  });

  it("a closed project can't be scouted", async () => {
    const owner = await createPerson();
    const id = await start(owner);
    assert.equal(assertOk(await owner.client.rpc("set_collab_status", { p_project_id: id, p_status: "closed" }), "close"), true);
    assert.deepEqual(await scout(owner, id), []);
  });
});

describe("invites", () => {
  it("answers each rule with its own code", async () => {
    const owner = await createPerson();
    const ben = await createPerson();
    const off = await createPerson();
    const outsider = await createPerson();
    const acme = await createCompany();
    assertOk(await off.client.rpc("set_my_collab_invites", { p_off: true }), "off");
    const id = await start(owner);

    assert.equal(await invite(outsider, id, ben.handle), "denied", "not a member");
    assert.equal(await invite(acme, id, ben.handle), "denied", "a company");
    assert.equal(await invite(owner, id, "no-such-handle-here"), "unknown");
    assert.equal(await invite(owner, id, off.handle), "unknown", "opted out looks like unknown");
    assert.equal(await invite(owner, id, acme.handle), "unknown", "companies can't be invited");
    assert.equal(await invite(owner, id, owner.handle), "unknown", "not yourself");
    assert.equal(await invite(owner, id, ben.handle, "x".repeat(301)), "invalid");
    assert.equal(await invite(owner, id, ben.handle, `Fuck yes ${RUN}`), "blocked");
    assert.equal(await invite(owner, id, ben.handle, "x".repeat(300)), "ok", "a 300-character note is fine");
    assert.equal(await invite(owner, id, ben.handle), "pending");

    // The invitee sees it with the note and who sent it; nobody else's inbox has it.
    const row = (await inbox(ben))[0];
    assert.equal(row.project_id, id);
    assert.equal(row.note, "x".repeat(300));
    assert.equal(row.inviter_handle, owner.handle);
    assert.deepEqual(await inbox(outsider), []);

    // Declining starts a 30-day cooldown; backdated 31 days, the project may ask again.
    assert.equal(await answer(ben, row.invite_id, false), "ok");
    assert.equal(await invite(owner, id, ben.handle), "cooldown");
    const admin = adminClient();
    assertOk(await admin.from("collab_invites").update({ responded_at: new Date(Date.now() - 31 * 86_400_000).toISOString() }).eq("id", row.invite_id), "backdate");
    assert.equal(await invite(owner, id, ben.handle), "ok");

    // Accepting makes ben a member; then 'member'.
    await join(ben, id);
    assert.equal(await invite(owner, id, ben.handle), "member");
    assert.equal(await answer(ben, row.invite_id, true), "gone", "an answered invite can't be answered again");
    assert.equal(await eventCount(owner, "collab.invited"), 2);
  });

  it("any member can invite, and a project holds at most 25 waiting invites", async () => {
    const owner = await createPerson();
    const member = await createPerson();
    const id = await start(owner);
    assert.equal(await invite(owner, id, member.handle), "ok");
    await join(member, id);

    // 25 waiting invites, made directly as fixtures (the rule under test is the 26th).
    const people = await Promise.all(Array.from({ length: 26 }, () => createPerson()));
    const admin = adminClient();
    assertOk(await admin.from("collab_invites").insert(people.slice(0, 25).map((p) => ({ project_id: id, invitee_id: p.id, inviter_id: owner.id }))), "25 invites");
    assert.equal(await invite(member, id, people[25].handle), "limit");
    // Withdrawing one makes room, and the member (not only the owner) can send it.
    const waiting = assertOk<{ invite_id: string }[]>(await owner.client.rpc("get_collab_invites", { p_project_id: id }), "owner sees all");
    assert.equal(waiting.length, 25);
    assert.equal(assertOk(await owner.client.rpc("withdraw_collab_invite", { p_invite_id: waiting[0].invite_id }), "withdraw"), true);
    assert.equal(await invite(member, id, people[25].handle), "ok");
  });

  it("the sender or the owner may withdraw; other members see only their own invites", async () => {
    const owner = await createPerson();
    const m1 = await createPerson();
    const m2 = await createPerson();
    const target = await createPerson();
    const id = await start(owner);
    for (const m of [m1, m2]) {
      assert.equal(await invite(owner, id, m.handle), "ok");
      await join(m, id);
    }
    assert.equal(await invite(m1, id, target.handle), "ok");
    const forM2 = assertOk<{ invite_id: string }[]>(await m2.client.rpc("get_collab_invites", { p_project_id: id }), "m2 list");
    assert.deepEqual(forM2, [], "m2 didn't send it");
    const forM1 = assertOk<{ invite_id: string; handle: string }[]>(await m1.client.rpc("get_collab_invites", { p_project_id: id }), "m1 list");
    assert.deepEqual(forM1.map((r) => r.handle), [target.handle]);
    assert.equal(assertOk(await m2.client.rpc("withdraw_collab_invite", { p_invite_id: forM1[0].invite_id }), "m2 withdraws"), false);
    assert.equal(assertOk(await m1.client.rpc("withdraw_collab_invite", { p_invite_id: forM1[0].invite_id }), "m1 withdraws"), true);
    assert.deepEqual(await inbox(target), []);
  });

  it("closing withdraws waiting invites, refuses new ones, and an old invite can't be accepted", async () => {
    const owner = await createPerson();
    const ben = await createPerson();
    const cy = await createPerson();
    const id = await start(owner);
    assert.equal(await invite(owner, id, ben.handle), "ok");
    const benRow = (await inbox(ben))[0];
    assert.equal(assertOk(await owner.client.rpc("set_collab_status", { p_project_id: id, p_status: "closed" }), "close"), true);
    assert.deepEqual(await inbox(ben), [], "the invite is gone from the inbox");
    assert.equal(await answer(ben, benRow.invite_id, true), "gone");
    assert.equal(await invite(owner, id, cy.handle), "denied");
    assert.equal(assertOk(await ben.client.rpc("set_collab_status", { p_project_id: id, p_status: "open" }), "non-owner reopens"), false);
    assert.equal(assertOk(await owner.client.rpc("set_collab_status", { p_project_id: id, p_status: "open" }), "reopen"), true);
    assert.equal(await invite(owner, id, cy.handle), "ok");
  });
});

describe("membership and editing", () => {
  it("a member can leave, the owner can't; only the owner removes members and edits", async () => {
    const owner = await createPerson();
    const ben = await createPerson();
    const cy = await createPerson();
    const id = await start(owner);
    for (const m of [ben, cy]) {
      assert.equal(await invite(owner, id, m.handle), "ok");
      await join(m, id);
    }
    assert.equal(assertOk(await owner.client.rpc("leave_collab", { p_project_id: id }), "owner leaves"), false);
    assert.equal(assertOk(await ben.client.rpc("remove_collab_member", { p_project_id: id, p_handle: cy.handle }), "ben removes cy"), false);
    assert.equal(assertOk(await owner.client.rpc("remove_collab_member", { p_project_id: id, p_handle: owner.handle }), "owner removes self"), false);
    assert.equal(assertOk(await owner.client.rpc("remove_collab_member", { p_project_id: id, p_handle: cy.handle }), "owner removes cy"), true);
    assert.equal(assertOk(await ben.client.rpc("leave_collab", { p_project_id: id }), "ben leaves"), true);
    assert.deepEqual((await read(owner, id)).members.map((m) => m.handle), [owner.handle]);

    // Editing: owner only; the thread title follows; a blocked edit saves nothing.
    const edit = (who: TestUser, title: string) =>
      who.client.rpc("update_collab", { p_project_id: id, p_title: title, p_description: `${DESCRIPTION} Updated.`, p_skill_names: [sSing] });
    assert.equal(assertOk(await edit(ben, "Hijacked"), "ben edits"), false);
    assert.equal(assertOk(await edit(owner, `Fuck ${RUN}`), "blocked edit"), null);
    assert.equal(assertOk(await edit(owner, `Renamed ${RUN}`), "owner edits"), true);
    const p = await read(owner, id);
    assert.equal(p.title, `Renamed ${RUN}`);
    assert.deepEqual(p.skills, [sSing]);
    const thread = assertOk<{ title: string }[]>(await owner.client.rpc("get_board_thread", { p_thread_id: p.thread_id }), "thread")[0];
    assert.equal(thread.title, `Renamed ${RUN}`);
  });

  it("my collabs lists role, members and (for owners) waiting invites", async () => {
    const owner = await createPerson();
    const ben = await createPerson();
    const cy = await createPerson();
    const id = await start(owner);
    assert.equal(await invite(owner, id, ben.handle), "ok");
    await join(ben, id);
    assert.equal(await invite(ben, id, cy.handle), "ok");
    const mine = assertOk<{ id: string; role: string; member_count: number; pending_invites: number }[]>(await owner.client.rpc("get_my_collabs"), "owner");
    assert.deepEqual(mine.map((r) => [r.id, r.role, r.member_count, r.pending_invites]), [[id, "owner", 2, 1]]);
    const bens = assertOk<{ role: string; pending_invites: number }[]>(await ben.client.rpc("get_my_collabs"), "ben");
    assert.deepEqual(bens.map((r) => [r.role, r.pending_invites]), [["member", 0]]);
  });
});

describe("the security log", () => {
  it("collab events carry no text", async () => {
    const owner = await createPerson();
    const ben = await createPerson();
    const id = await start(owner);
    assert.equal(await invite(owner, id, ben.handle, `Secret note ${RUN}`), "ok");
    const { data } = await adminClient().from("security_events").select("event_type, subject, details").in("actor_id", [owner.id, ben.id]).like("event_type", "collab.%");
    assert.ok((data ?? []).length >= 2);
    for (const row of data ?? []) {
      const text = JSON.stringify(row);
      assert.doesNotMatch(text, new RegExp(RUN), `${row.event_type} has no title, note or skill`);
      assert.doesNotMatch(text, new RegExp(ben.handle), `${row.event_type} doesn't name who was invited`);
    }
  });
});
