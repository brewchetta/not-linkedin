// Integration tests for migration 0061: personal access tokens that let an AI assistant manage "My board" over
// MCP (`workboard_tokens`, `create_workboard_token`, `revoke_workboard_token`, `workboard_mcp`).
// Run with `npm run test:integration -- workboard-mcp` (needs the local Supabase stack, see CLAUDE.md "Testing").
// NEVER run against the hosted project: dev and production share one hosted database.
//
// THE PROMISES TESTED HERE
//   1. The owner makes tokens with their OWN session; the token is shown once and only its hash is stored. The
//      owner reads their tokens' label, kind, dates and hint, but nobody (not even the owner) can read the hash,
//      and nobody can write the table directly. Another account sees none of them and can't revoke them.
//   2. `workboard_mcp` is the service role's alone: a signed-in user and a visitor have no privilege at all. (The
//      service role is the CALLER here, as in the app's /api/mcp route, not a fixture: that is the design. The
//      owner still comes only from the token.)
//   3. A token acts on its owner's board and nothing else: another account's ids get the same "not found" answer
//      as ids that don't exist, and nothing of theirs changes.
//   4. A read-only token can only read; a revoked or expired token, a disabled account's token, and a made-up
//      token are all "invalid token" (42501), the same answer.
//   5. update_card changes only the fields named, and refuses a patch that is not an object or names other fields.
//   6. The caps: 10 live tokens (54000); revoked ones don't count. Fixed lifetimes and label rules (22023).
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

after(cleanupUsers);

type Board = { set_up: boolean; columns?: { id: string; title: string; cards: { id: string; title: string; priority: string }[] }[] };

const makeToken = async (user: TestUser, canWrite = true, label = "Claude", days = 30): Promise<string> =>
  assertOk<string>(await user.client.rpc("create_workboard_token", { p_label: label, p_can_write: canWrite, p_days: days }), "make token");

// What /api/mcp does for every tool call.
const mcp = (token: string, op: string, args: Record<string, unknown> = {}) =>
  adminClient().rpc("workboard_mcp", { p_token: token, p_op: op, p_args: args });

const board = async (token: string): Promise<Board> => assertOk<Board>(await mcp(token, "get_board"), "get_board");

// A user with a board set up through the MCP entry point, and its first column id.
async function setUp(user: TestUser): Promise<{ token: string; column: string }> {
  const token = await makeToken(user);
  assert.deepEqual(assertOk(await mcp(token, "setup"), "setup"), { ok: true, created: true });
  return { token, column: (await board(token)).columns![0].id };
}

describe("tokens", () => {
  it("are made by the owner, shown once, and stored only as a hash the owner can't read", async () => {
    const person = await createPerson();
    const token = await makeToken(person, true, "Claude on my laptop", 7);
    assert.match(token, /^nlwb_[A-Za-z0-9_-]{43}$/);

    const rows = assertOk<Record<string, unknown>[]>(
      await person.client.from("workboard_tokens").select("label, can_write, token_hint, expires_at, revoked_at"),
      "read own tokens",
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].label, "Claude on my laptop");
    assert.equal(rows[0].can_write, true);
    assert.equal(rows[0].token_hint, token.slice(-4));
    // About 7 days from now (allowing for clock drift between the test and the database).
    const days = (Date.parse(rows[0].expires_at as string) - Date.now()) / 86_400_000;
    assert.ok(days > 6.9 && days < 7.1, `expires in ${days} days`);

    // The hash is a column privilege away, even for the owner; and the stored hash is not the token.
    assertNoPrivilege(await person.client.from("workboard_tokens").select("token_hash"), "read token_hash");
    const stored = assertOk<{ token_hash: string }[]>(await adminClient().from("workboard_tokens").select("token_hash").eq("owner_id", person.id), "admin read hash");
    assert.ok(!stored[0].token_hash.includes(token.slice(5, 20)));
  });

  it("can't be written directly, read or revoked by anyone else", async () => {
    const owner = await createPerson();
    const stranger = await createCompany();
    await makeToken(owner);
    const [{ id }] = assertOk<{ id: string }[]>(await owner.client.from("workboard_tokens").select("id"), "own token id");

    assertNoPrivilege(await owner.client.from("workboard_tokens").update({ can_write: false }).eq("id", id), "update directly");
    assertNoPrivilege(await owner.client.from("workboard_tokens").delete().eq("id", id), "delete directly");
    assertNoPrivilege(
      await owner.client.from("workboard_tokens").insert({ owner_id: owner.id, label: "x", can_write: true, token_hint: "abcd", expires_at: "2099-01-01" }),
      "insert directly",
    );
    assert.deepEqual(assertOk(await stranger.client.from("workboard_tokens").select("id"), "stranger reads"), []);
    assert.equal(assertOk<boolean>(await stranger.client.rpc("revoke_workboard_token", { p_id: id }), "stranger revokes"), false);
    assertNoPrivilege(await anonClient().from("workboard_tokens").select("id"), "visitor reads");
    assertNoPrivilege(await anonClient().rpc("create_workboard_token", { p_label: "x", p_can_write: true, p_days: 7 }), "visitor makes a token");
  });

  it("have fixed lifetimes, a 1-60 character label, and a cap of 10 live ones", async () => {
    const person = await createPerson();
    for (const days of [0, 31, 366]) {
      assertDbError(await person.client.rpc("create_workboard_token", { p_label: "x", p_can_write: true, p_days: days }), "22023", `${days} days`);
    }
    assertDbError(await person.client.rpc("create_workboard_token", { p_label: "x".repeat(61), p_can_write: true, p_days: 7 }), "22023", "61 characters");
    assertDbError(await person.client.rpc("create_workboard_token", { p_label: " x", p_can_write: true, p_days: 7 }), "22023", "untrimmed");
    await makeToken(person, true, "x".repeat(60));

    for (let i = 1; i < 10; i++) await makeToken(person, false, `t${i}`);
    assertDbError(await person.client.rpc("create_workboard_token", { p_label: "eleventh", p_can_write: true, p_days: 7 }), "54000", "11th token");
    // Revoking one makes room.
    const [{ id }] = assertOk<{ id: string }[]>(await person.client.from("workboard_tokens").select("id").limit(1), "a token id");
    assert.equal(assertOk<boolean>(await person.client.rpc("revoke_workboard_token", { p_id: id }), "revoke"), true);
    assert.equal(assertOk<boolean>(await person.client.rpc("revoke_workboard_token", { p_id: id }), "revoke again"), false);
    await makeToken(person, true, "eleventh");
  });
});

describe("the MCP entry point", () => {
  it("only the service role can call it", async () => {
    const person = await createPerson();
    const token = await makeToken(person);
    assertNoPrivilege(await person.client.rpc("workboard_mcp", { p_token: token, p_op: "get_board", p_args: {} }), "signed-in user");
    assertNoPrivilege(await anonClient().rpc("workboard_mcp", { p_token: token, p_op: "get_board", p_args: {} }), "visitor");
    assertNoPrivilege(await person.client.rpc("workboard_token_owner", { p_token: token, p_write: true }), "internal token check");
  });

  it("a read-write token manages its owner's board from start to finish", async () => {
    const person = await createPerson();
    const token = await makeToken(person);
    assert.deepEqual(assertOk(await mcp(token, "check"), "check"), { owner: person.id, can_write: true });
    assert.deepEqual(await board(token), { set_up: false });
    // Adding before set-up is "not found", like the page.
    assert.deepEqual(assertOk(await mcp(token, "add_column", { title: "Early" }), "add before setup"), { ok: false });

    assert.deepEqual(assertOk(await mcp(token, "setup"), "setup"), { ok: true, created: true });
    assert.deepEqual(assertOk(await mcp(token, "setup"), "setup again"), { ok: true, created: false });
    const [todo, doing] = (await board(token)).columns!;
    assert.equal(todo.title, "To do");

    const column = assertOk<{ ok: boolean; id: string }>(await mcp(token, "add_column", { title: "Ideas" }), "add column");
    assert.equal(column.ok, true);
    assert.deepEqual(assertOk(await mcp(token, "rename_column", { column_id: column.id, title: "Someday" }), "rename"), { ok: true });
    assert.deepEqual(assertOk(await mcp(token, "move_column", { column_id: column.id, index: 0 }), "move column"), { ok: true });
    assert.deepEqual((await board(token)).columns!.map((c) => c.title), ["Someday", "To do", "In progress", "Waiting", "Done"]);

    const card = assertOk<{ id: string }>(
      await mcp(token, "add_card", { column_id: todo.id, title: "Call Acme", description: "", priority: "medium", due_date: null, link: null }),
      "add card",
    ).id;
    assert.deepEqual(assertOk(await mcp(token, "move_card", { card_id: card, column_id: doing.id, index: null }), "move card"), { ok: true });
    const note = assertOk<{ id: string }>(await mcp(token, "add_note", { card_id: card, body: "Left a message" }), "add note").id;

    const full = assertOk<Record<string, unknown>>(await mcp(token, "get_card", { card_id: card }), "get card");
    assert.equal(full.column_id, doing.id);
    assert.equal((full.notes as { body: string }[])[0].body, "Left a message");
    assert.equal(full.source_kind, null);

    assert.deepEqual(assertOk(await mcp(token, "delete_note", { note_id: note }), "delete note"), { ok: true });
    assert.deepEqual(assertOk(await mcp(token, "delete_card", { card_id: card }), "delete card"), { ok: true });
    assert.deepEqual(assertOk(await mcp(token, "get_card", { card_id: card }), "deleted card"), { found: false });
    assert.deepEqual(assertOk(await mcp(token, "delete_column", { column_id: column.id }), "delete column"), { ok: true });
    assert.equal((await board(token)).columns!.length, 4);
  });

  it("update_card changes only the named fields; null clears; a bad patch is refused", async () => {
    const person = await createPerson();
    const { token, column } = await setUp(person);
    const card = assertOk<{ id: string }>(
      await mcp(token, "add_card", { column_id: column, title: "Apply", description: "Cover letter", priority: "low", due_date: "2027-03-01", link: "https://example.com/" }),
      "add card",
    ).id;
    const read = async () => assertOk<Record<string, unknown>>(await mcp(token, "get_card", { card_id: card }), "read card");

    assert.deepEqual(assertOk(await mcp(token, "update_card", { card_id: card, patch: { priority: "high" } }), "patch priority"), { ok: true });
    let now = await read();
    assert.deepEqual([now.title, now.description, now.priority, now.due_date, now.link], ["Apply", "Cover letter", "high", "2027-03-01", "https://example.com/"]);

    assertOk(await mcp(token, "update_card", { card_id: card, patch: { due_date: null, link: null } }), "clear");
    now = await read();
    assert.deepEqual([now.title, now.priority, now.due_date, now.link], ["Apply", "high", null, null]);

    assertDbError(await mcp(token, "update_card", { card_id: card, patch: "high" }), "22023", "string patch");
    assertDbError(await mcp(token, "update_card", { card_id: card, patch: { colour: "red" } }), "22023", "unknown field");
    assertDbError(await mcp(token, "update_card", { card_id: card }), "22023", "no patch");
    assertDbError(await mcp(token, "update_card", { card_id: card, patch: { title: null } }), "23502", "null title");
    assertDbError(await mcp(token, "update_card", { card_id: card, patch: { link: "javascript:alert(1)" } }), "23514", "bad link");
    assert.equal((await read()).title, "Apply");
  });

  it("acts on its owner's board only: another account's ids are 'not found' and nothing of theirs changes", async () => {
    const owner = await createPerson();
    const stranger = await createCompany();
    const mine = await setUp(owner);
    const card = assertOk<{ id: string }>(await mcp(mine.token, "add_card", { column_id: mine.column, title: "Private" }), "owner card").id;
    const theirs = await setUp(stranger);

    assert.deepEqual(assertOk(await mcp(theirs.token, "get_card", { card_id: card }), "read"), { found: false });
    assert.deepEqual(assertOk(await mcp(theirs.token, "update_card", { card_id: card, patch: { title: "Mine now" } }), "edit"), { ok: false });
    assert.deepEqual(assertOk(await mcp(theirs.token, "delete_card", { card_id: card }), "delete"), { ok: false });
    assert.deepEqual(assertOk(await mcp(theirs.token, "add_note", { card_id: card, body: "hi" }), "note"), { ok: false });
    assert.deepEqual(assertOk(await mcp(theirs.token, "rename_column", { column_id: mine.column, title: "x" }), "rename"), { ok: false });
    assert.deepEqual(assertOk(await mcp(theirs.token, "add_card", { column_id: mine.column, title: "x" }), "add into"), { ok: false });
    // Moving the stranger's OWN card into the owner's column is refused too.
    const own = assertOk<{ id: string }>(await mcp(theirs.token, "add_card", { column_id: theirs.column, title: "Theirs" }), "stranger card").id;
    assert.deepEqual(assertOk(await mcp(theirs.token, "move_card", { card_id: own, column_id: mine.column, index: 0 }), "move into"), { ok: false });

    const after = await board(mine.token);
    assert.deepEqual(after.columns![0].cards.map((c) => c.title), ["Private"]);
    assert.deepEqual(after.columns!.map((c) => c.title), ["To do", "In progress", "Waiting", "Done"]);
  });

  it("a read-only token reads but can't write", async () => {
    const person = await createPerson();
    await setUp(person);
    const readOnly = await makeToken(person, false);
    assert.deepEqual(assertOk(await mcp(readOnly, "check"), "check"), { owner: person.id, can_write: false });
    assert.equal((await board(readOnly)).set_up, true);
    for (const [op, args] of [["setup", {}], ["add_column", { title: "x" }]] as const) {
      const result = await mcp(readOnly, op, args);
      assertDbError(result, "42501", op);
      assert.equal(result.error?.message, "read-only token");
    }
  });

  it("revoked, expired, disabled-account and made-up tokens all get the same 'invalid token'", async () => {
    const invalid = async (token: string, what: string) => {
      const result = await mcp(token, "get_board");
      assertDbError(result, "42501", what);
      assert.equal(result.error?.message, "invalid token", what);
    };
    const person = await createPerson();
    const revoked = await makeToken(person, true, "revoked");
    const expired = await makeToken(person, true, "expired");
    const [r] = assertOk<{ id: string }[]>(await person.client.from("workboard_tokens").select("id").eq("label", "revoked"), "id");
    assertOk(await person.client.rpc("revoke_workboard_token", { p_id: r.id }), "revoke");
    // Backdate rather than wait (fixture write by the admin client).
    assertOk(await adminClient().from("workboard_tokens").update({ expires_at: "2020-01-01" }).eq("owner_id", person.id).eq("label", "expired"), "backdate");
    await invalid(revoked, "revoked");
    await invalid(expired, "expired");
    await invalid("nlwb_" + "A".repeat(43), "made up");
    await invalid("not-a-token", "junk");

    const disabled = await createPerson();
    const token = await makeToken(disabled);
    assertOk(await mcp(token, "check"), "works before");
    assertOk(await adminClient().from("account_disables").insert({ account_id: disabled.id, reason: "test" }), "disable");
    await invalid(token, "disabled account");
  });

  it("refuses an operation that isn't on the list", async () => {
    const person = await createPerson();
    const token = await makeToken(person);
    assertDbError(await mcp(token, "drop_board"), "22023", "unknown op");
  });

  it("deleting an account deletes its tokens", async () => {
    const person = await createPerson();
    await makeToken(person);
    assertOk(await adminClient().auth.admin.deleteUser(person.id), "delete user");
    assert.deepEqual(assertOk(await adminClient().from("workboard_tokens").select("id").eq("owner_id", person.id), "tokens left"), []);
  });
});
