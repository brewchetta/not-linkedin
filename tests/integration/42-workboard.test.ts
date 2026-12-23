// Integration tests for migration 0059: "My board" (`workboards`, `workboard_columns`, `workboard_cards`,
// `workboard_notes` and the `*_workboard*` functions).
// Run with `npm run test:integration -- workboard` (needs the local Supabase stack, see CLAUDE.md "Testing").
// NEVER run against the hosted project: dev and production share one hosted database.
//
// THE PROMISES TESTED HERE
//   1. A person AND a company each have full CRUD on their own board, with their own session (no admin client in
//      the app): set up (default columns, once), add / rename / move / delete columns, add / edit / move / delete
//      cards, add / delete notes. Positions stay 0..n after every move and delete.
//   2. A board is PRIVATE: another account reads nothing, and every function answers "not yours" (false / null) for
//      the owner's ids, including moving the stranger's OWN card into the owner's column. Nothing of the owner's
//      changes. A visitor who is not signed in has no privilege at all.
//   3. Nobody can INSERT, UPDATE or DELETE a table directly (no grant), and the internal `*_as` functions, which
//      trust the owner they are given, can't be called by anyone.
//   4. The caps (54000): 12 columns, 300 cards, 50 notes per card, also when several requests arrive at once.
//   5. The table's own rules (CHECKs, 23514) refuse bad shapes even when the function is called by hand.
//   6. Deleting an account deletes its whole board.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertNoRows, assertOk } from "./helpers/expect.ts";

after(cleanupUsers);

type Column = { id: string; title: string; position: number };
type Card = { id: string; column_id: string; title: string; position: number };

// The service role reads the truth, whatever RLS would show a user.
const columnsOf = async (ownerId: string): Promise<Column[]> =>
  assertOk<Column[]>(await adminClient().from("workboard_columns").select("id, title, position").eq("owner_id", ownerId).order("position"), "read columns");
const cardsIn = async (columnId: string): Promise<Card[]> =>
  assertOk<Card[]>(await adminClient().from("workboard_cards").select("id, column_id, title, position").eq("column_id", columnId).order("position"), "read cards");

const addCard = (client: SupabaseClient, column: string, title: string, over: Record<string, unknown> = {}) =>
  client.rpc("add_workboard_card", { p_column: column, p_title: title, p_description: "", p_priority: "medium", p_due: null, p_link: null, ...over });

// A user with a board set up, and its default columns.
async function withBoard(user: TestUser): Promise<Column[]> {
  assert.equal(assertOk<boolean>(await user.client.rpc("setup_workboard"), "setup"), true);
  return columnsOf(user.id);
}

describe("the owner", () => {
  it("sets up a board once, with the default columns in order", async () => {
    const person = await createPerson();
    const columns = await withBoard(person);
    assert.deepEqual(columns.map((c) => [c.title, c.position]), [["To do", 0], ["In progress", 1], ["Waiting", 2], ["Done", 3]]);
    // A second press changes nothing (false), even after the owner deleted every column.
    for (const c of columns) assertOk(await person.client.rpc("delete_workboard_column", { p_id: c.id }), "delete column");
    assert.equal(assertOk<boolean>(await person.client.rpc("setup_workboard"), "setup again"), false);
    assert.equal((await columnsOf(person.id)).length, 0);
  });

  it("a person and a company each manage columns: add at the end, rename, move, delete with renumbering", async () => {
    for (const user of [await createPerson(), await createCompany()]) {
      await withBoard(user);
      const added = assertOk<string>(await user.client.rpc("add_workboard_column", { p_title: "Interviewing" }), "add column");
      assert.deepEqual((await columnsOf(user.id)).map((c) => c.title), ["To do", "In progress", "Waiting", "Done", "Interviewing"]);
      assert.equal(assertOk<boolean>(await user.client.rpc("rename_workboard_column", { p_id: added, p_title: "Interviews" }), "rename"), true);
      assert.equal(assertOk<boolean>(await user.client.rpc("move_workboard_column", { p_id: added, p_index: 1 }), "move"), true);
      assert.deepEqual((await columnsOf(user.id)).map((c) => `${c.position}:${c.title}`), ["0:To do", "1:Interviews", "2:In progress", "3:Waiting", "4:Done"]);
      // An index past the end means "last".
      assertOk(await user.client.rpc("move_workboard_column", { p_id: added, p_index: 99 }), "move to end");
      assert.deepEqual((await columnsOf(user.id)).map((c) => c.title), ["To do", "In progress", "Waiting", "Done", "Interviews"]);
      const waiting = (await columnsOf(user.id))[2];
      assert.equal(assertOk<boolean>(await user.client.rpc("delete_workboard_column", { p_id: waiting.id }), "delete"), true);
      assert.deepEqual((await columnsOf(user.id)).map((c) => `${c.position}:${c.title}`), ["0:To do", "1:In progress", "2:Done", "3:Interviews"]);
    }
  });

  it("adds, edits, moves and deletes cards, reading them back through RLS with the note count", async () => {
    const person = await createPerson();
    const [todo, doing] = await withBoard(person);
    const a = assertOk<string>(await addCard(person.client, todo.id, "A"), "add A");
    const b = assertOk<string>(await addCard(person.client, todo.id, "B", { p_description: "Line 1\nLine 2", p_priority: "high", p_due: "2027-01-15", p_link: "https://acme.example/jobs/1" }), "add B");
    const c = assertOk<string>(await addCard(person.client, todo.id, "C"), "add C");
    assert.deepEqual((await cardsIn(todo.id)).map((k) => `${k.position}:${k.title}`), ["0:A", "1:B", "2:C"]);

    // Same column: C to the top. Across columns: A to In progress.
    assert.equal(assertOk<boolean>(await person.client.rpc("move_workboard_card", { p_id: c, p_column: todo.id, p_index: 0 }), "move C up"), true);
    assert.deepEqual((await cardsIn(todo.id)).map((k) => `${k.position}:${k.title}`), ["0:C", "1:A", "2:B"]);
    assertOk(await person.client.rpc("move_workboard_card", { p_id: a, p_column: doing.id, p_index: 5 }), "move A across");
    assert.deepEqual((await cardsIn(todo.id)).map((k) => `${k.position}:${k.title}`), ["0:C", "1:B"]);
    assert.deepEqual((await cardsIn(doing.id)).map((k) => `${k.position}:${k.title}`), ["0:A"]);

    assert.equal(
      assertOk<boolean>(await person.client.rpc("update_workboard_card", { p_id: b, p_title: "B2", p_description: "", p_priority: "low", p_due: null, p_link: null }), "edit B"),
      true,
    );
    const note = assertOk<string>(await person.client.rpc("add_workboard_note", { p_card: b, p_body: "Called\nNo answer" }), "add note");
    assertOk(await person.client.rpc("add_workboard_note", { p_card: b, p_body: "Second" }), "add note 2");

    // What the page's loader reads, with the person's own session.
    const mine = assertOk<{ title: string; priority: string; link: string | null; workboard_notes: { count: number }[] }[]>(
      await person.client.from("workboard_cards").select("title, priority, link, workboard_notes(count)").eq("id", b),
      "read own card",
    );
    assert.deepEqual(mine, [{ title: "B2", priority: "low", link: null, workboard_notes: [{ count: 2 }] }]);

    assert.equal(assertOk<boolean>(await person.client.rpc("delete_workboard_note", { p_id: note }), "delete note"), true);
    assert.equal(assertOk<boolean>(await person.client.rpc("delete_workboard_card", { p_id: c }), "delete C"), true);
    assert.deepEqual((await cardsIn(todo.id)).map((k) => `${k.position}:${k.title}`), ["0:B2"]);

    // Deleting a column deletes its cards and their notes.
    assertOk(await person.client.rpc("delete_workboard_column", { p_id: todo.id }), "delete column with a card");
    assertNoRows(await adminClient().from("workboard_cards").select("id").eq("id", b), "the card went with its column");
    assertNoRows(await adminClient().from("workboard_notes").select("id").eq("card_id", b), "its notes went too");
  });
});

describe("privacy", () => {
  it("a stranger can't read or change anything on another account's board", async () => {
    const owner = await createPerson();
    const stranger = await createCompany();
    const [todo] = await withBoard(owner);
    const [strangerTodo] = await withBoard(stranger);
    const card = assertOk<string>(await addCard(owner.client, todo.id, "Private plan"), "owner adds a card");
    const note = assertOk<string>(await owner.client.rpc("add_workboard_note", { p_card: card, p_body: "Secret" }), "owner adds a note");
    const strangerCard = assertOk<string>(await addCard(stranger.client, strangerTodo.id, "Mine"), "stranger adds own card");

    // Reads: RLS hides every row (an empty answer, not an error).
    assertNoRows(await stranger.client.from("workboards").select("owner_id").eq("owner_id", owner.id), "read board");
    assertNoRows(await stranger.client.from("workboard_columns").select("id").eq("id", todo.id), "read column");
    assertNoRows(await stranger.client.from("workboard_cards").select("id").eq("id", card), "read card");
    assertNoRows(await stranger.client.from("workboard_notes").select("id").eq("id", note), "read note");

    // Writes: every function answers "not yours", whatever the id.
    const refused: [string, Record<string, unknown>][] = [
      ["rename_workboard_column", { p_id: todo.id, p_title: "Mine now" }],
      ["move_workboard_column", { p_id: todo.id, p_index: 3 }],
      ["delete_workboard_column", { p_id: todo.id }],
      ["update_workboard_card", { p_id: card, p_title: "Mine now", p_description: "", p_priority: "low", p_due: null, p_link: null }],
      ["move_workboard_card", { p_id: card, p_column: strangerTodo.id, p_index: 0 }],
      // The stranger's OWN card into the owner's column: refused too.
      ["move_workboard_card", { p_id: strangerCard, p_column: todo.id, p_index: 0 }],
      ["delete_workboard_card", { p_id: card }],
      ["delete_workboard_note", { p_id: note }],
    ];
    for (const [fn, args] of refused) {
      assert.equal(assertOk<boolean>(await stranger.client.rpc(fn, args), fn), false, fn);
    }
    assert.equal(assertOk<string | null>(await addCard(stranger.client, todo.id, "Planted"), "add card to owner's column"), null);
    assert.equal(assertOk<string | null>(await stranger.client.rpc("add_workboard_note", { p_card: card, p_body: "Planted" }), "add note to owner's card"), null);

    // Nothing of the owner's changed.
    assert.deepEqual((await columnsOf(owner.id)).map((c) => c.title), ["To do", "In progress", "Waiting", "Done"]);
    assert.deepEqual((await cardsIn(todo.id)).map((k) => k.title), ["Private plan"]);
    assert.equal((await adminClient().from("workboard_notes").select("id").eq("card_id", card)).data?.length, 1);
  });

  it("a visitor who is not signed in has no privilege on the tables or the functions", async () => {
    const anon = anonClient();
    for (const table of ["workboards", "workboard_columns", "workboard_cards", "workboard_notes"]) {
      assertNoPrivilege(await anon.from(table).select("owner_id"), `anon reads ${table}`);
    }
    assertNoPrivilege(await anon.rpc("setup_workboard"), "anon sets up a board");
    assertNoPrivilege(await anon.rpc("add_workboard_column", { p_title: "x" }), "anon adds a column");
  });
});

describe("closed doors", () => {
  it("nobody can write the tables directly, even the owner", async () => {
    const person = await createPerson();
    const [todo] = await withBoard(person);
    const card = assertOk<string>(await addCard(person.client, todo.id, "Card"), "add");
    assertNoPrivilege(await person.client.from("workboard_columns").insert({ owner_id: person.id, title: "Direct", position: 9 }), "insert column");
    assertNoPrivilege(await person.client.from("workboard_columns").update({ title: "Direct" }).eq("id", todo.id), "update column");
    assertNoPrivilege(await person.client.from("workboard_columns").delete().eq("id", todo.id), "delete column");
    assertNoPrivilege(await person.client.from("workboard_cards").update({ position: 7 }).eq("id", card), "update card");
    assertNoPrivilege(await person.client.from("workboard_cards").delete().eq("id", card), "delete card");
    assertNoPrivilege(await person.client.from("workboard_notes").insert({ owner_id: person.id, card_id: card, body: "x" }), "insert note");
    assertNoPrivilege(await person.client.from("workboards").delete().eq("owner_id", person.id), "delete board");
  });

  it("the internal functions that trust their owner argument can't be called by anyone", async () => {
    const person = await createPerson();
    const victim = await createPerson();
    const [todo] = await withBoard(victim);
    assertNoPrivilege(await person.client.rpc("workboard_setup_as", { p_owner: victim.id }), "workboard_setup_as");
    assertNoPrivilege(await person.client.rpc("workboard_add_column_as", { p_owner: victim.id, p_title: "x" }), "workboard_add_column_as");
    assertNoPrivilege(await person.client.rpc("workboard_delete_column_as", { p_owner: victim.id, p_id: todo.id }), "workboard_delete_column_as");
    assertNoPrivilege(await person.client.rpc("workboard_caller"), "workboard_caller");
    assertNoPrivilege(await person.client.rpc("workboard_renumber_columns", { p_owner: victim.id }), "workboard_renumber_columns");
    assertNoPrivilege(await anonClient().rpc("workboard_setup_as", { p_owner: victim.id }), "anon workboard_setup_as");
    assert.equal((await columnsOf(victim.id)).length, 4);
  });
});

describe("caps", () => {
  it("at most 12 columns, also when three adds arrive at once", async () => {
    const person = await createPerson();
    await withBoard(person); // 4
    for (let i = 5; i <= 11; i++) assertOk(await person.client.rpc("add_workboard_column", { p_title: `C${i}` }), `column ${i}`);
    const results = await Promise.all([1, 2, 3].map((i) => person.client.rpc("add_workboard_column", { p_title: `Race ${i}` })));
    assert.equal(results.filter((r) => r.error === null).length, 1, "exactly one of three parallel adds fits");
    for (const r of results.filter((r) => r.error)) assertDbError(r, "54000", "a parallel add over the cap");
    assert.equal((await columnsOf(person.id)).length, 12);
    assertDbError(await person.client.rpc("add_workboard_column", { p_title: "Thirteenth" }), "54000", "the 13th column");
  });

  it("at most 300 cards per account, also when three adds arrive at once", async () => {
    const person = await createPerson();
    const [todo] = await withBoard(person);
    // Fixture: 299 cards written by the service role (the admin client is for fixtures only, never for a permission).
    const rows = Array.from({ length: 299 }, (_, i) => ({ owner_id: person.id, column_id: todo.id, title: `Card ${i}`, position: i }));
    assertOk(await adminClient().from("workboard_cards").insert(rows), "insert 299 cards");
    const results = await Promise.all([1, 2, 3].map((i) => addCard(person.client, todo.id, `Race ${i}`)));
    assert.equal(results.filter((r) => r.error === null).length, 1, "exactly one of three parallel adds fits");
    for (const r of results.filter((r) => r.error)) assertDbError(r, "54000", "a parallel add over the cap");
    assertDbError(await addCard(person.client, todo.id, "301st"), "54000", "the 301st card");
  });

  it("at most 50 notes per card", async () => {
    const person = await createPerson();
    const [todo] = await withBoard(person);
    const card = assertOk<string>(await addCard(person.client, todo.id, "Busy card"), "add");
    const notes = Array.from({ length: 49 }, (_, i) => ({ owner_id: person.id, card_id: card, body: `Note ${i}` }));
    assertOk(await adminClient().from("workboard_notes").insert(notes), "insert 49 notes");
    assertOk(await person.client.rpc("add_workboard_note", { p_card: card, p_body: "Fiftieth" }), "the 50th note");
    assertDbError(await person.client.rpc("add_workboard_note", { p_card: card, p_body: "Fifty-first" }), "54000", "the 51st note");
  });
});

describe("the table's own rules", () => {
  it("refuses bad shapes even when the function is called by hand, on both sides of each limit", async () => {
    const person = await createPerson();
    const [todo] = await withBoard(person);
    const col = (title: string) => person.client.rpc("add_workboard_column", { p_title: title });
    assertOk(await col("x".repeat(40)), "a 40-character column name");
    assertDbError(await col("x".repeat(41)), "23514", "a 41-character column name");
    assertDbError(await col(" padded"), "23514", "an untrimmed column name");
    assertDbError(await col("two\nlines"), "23514", "a column name with a line break");

    assertOk(await addCard(person.client, todo.id, "t".repeat(120)), "a 120-character title");
    assertDbError(await addCard(person.client, todo.id, "t".repeat(121)), "23514", "a 121-character title");
    assertOk(await addCard(person.client, todo.id, "ok", { p_description: "d".repeat(2000) }), "a 2000-character description");
    assertDbError(await addCard(person.client, todo.id, "ok", { p_description: "d".repeat(2001) }), "23514", "a 2001-character description");
    assertDbError(await addCard(person.client, todo.id, "ok", { p_description: "bell\u0007" }), "23514", "a control character in the description");
    assertDbError(await addCard(person.client, todo.id, "ok", { p_priority: "urgent" }), "23514", "an unknown priority");
    assertOk(await addCard(person.client, todo.id, "ok", { p_due: "2100-12-31" }), "the last allowed due date");
    assertDbError(await addCard(person.client, todo.id, "ok", { p_due: "2101-01-01" }), "23514", "a due date past the range");
    for (const bad of ["http://acme.example", "javascript:alert(1)", "https://bank.example@evil.example/", "https://acme.example/a b"]) {
      assertDbError(await addCard(person.client, todo.id, "ok", { p_link: bad }), "23514", `the link ${bad}`);
    }
    assertOk(await addCard(person.client, todo.id, "ok", { p_link: "https://medium.com/@someone" }), "an @ after the host");
    assertOk(await addCard(person.client, todo.id, "ok", { p_link: "https://acme.example/" + "a".repeat(479) }), "a 500-character link"); // the prefix is 21
    assertDbError(await addCard(person.client, todo.id, "ok", { p_link: "https://acme.example/" + "a".repeat(480) }), "23514", "a 501-character link");

    const card = assertOk<string>(await addCard(person.client, todo.id, "notes"), "add");
    assertOk(await person.client.rpc("add_workboard_note", { p_card: card, p_body: "n".repeat(1000) }), "a 1000-character note");
    assertDbError(await person.client.rpc("add_workboard_note", { p_card: card, p_body: "n".repeat(1001) }), "23514", "a 1001-character note");
    assertDbError(await person.client.rpc("add_workboard_note", { p_card: card, p_body: "" }), "23514", "an empty note");
  });
});

describe("account deletion", () => {
  it("deleting an account deletes its whole board", async () => {
    const leaving = await createPerson();
    const [todo] = await withBoard(leaving);
    const card = assertOk<string>(await addCard(leaving.client, todo.id, "Card"), "add");
    assertOk(await leaving.client.rpc("add_workboard_note", { p_card: card, p_body: "Note" }), "note");
    assertOk(await adminClient().auth.admin.deleteUser(leaving.id), "delete the account");
    for (const table of ["workboards", "workboard_columns", "workboard_cards", "workboard_notes"]) {
      assertNoRows(await adminClient().from(table).select("owner_id").eq("owner_id", leaving.id), `${table} is empty`);
    }
  });
});
