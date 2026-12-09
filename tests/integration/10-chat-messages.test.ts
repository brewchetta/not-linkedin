// Integration tests for migration 0017: the `chat_messages` table behind the site chatbot.
// Run with `npm run test:integration` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. A user can read and delete ONLY their own chat messages.
//   2. Nobody can INSERT or UPDATE through the public API (only our server, with the service role).
//      If they could, a user could plant fake "assistant" messages that the AI later reads as if it
//      had said them. There is NO grant, so the proof is a "permission denied" error, not an RLS one.
//   3. A signed-out visitor can read nothing.
//   4. The database's own limits hold: role is user/assistant, content is 1 to 4000 characters, and
//      the 4000 is the same number the app uses (a "drift" test reads the migration file).
//   5. Deleting an account deletes its chat.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertNoRows, assertOk } from "./helpers/expect.ts";
import { MAX_STORED_MESSAGE_LENGTH } from "../../src/lib/chatbot.ts";

after(cleanupUsers);

// Fixture: the server writes messages with the service role, so the tests do the same.
async function seedMessages(accountId: string, texts: string[]) {
  const rows = texts.map((content, i) => ({ account_id: accountId, role: i % 2 === 0 ? "user" : "assistant", content }));
  assertOk(await adminClient().from("chat_messages").insert(rows), "seed chat messages");
}

describe("who can read and delete chat messages", () => {
  it("a user reads their own messages, in order, and nobody else's", async () => {
    const [ana, bob] = [await createPerson(), await createCompany()];
    await seedMessages(ana.id, ["Hello", "Ahoy!"]);
    await seedMessages(bob.id, ["Bob's secret question"]);

    const mine = assertOk<{ role: string; content: string }[]>(
      await ana.client.from("chat_messages").select("role, content").order("id"),
      "ana reads her chat",
    );
    assert.deepEqual(mine, [
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Ahoy!" },
    ]);
    // Asking for Bob's rows by his id returns nothing: row level security hides them silently.
    assertNoRows(await ana.client.from("chat_messages").select("id").eq("account_id", bob.id), "ana reads bob's chat");
    assertNoRows(await bob.client.from("chat_messages").select("id").eq("account_id", ana.id), "bob reads ana's chat");
  });

  it("a signed-out visitor has no privilege on the table at all", async () => {
    assertNoPrivilege(await anonClient().from("chat_messages").select("id").limit(1), "anon reads chat_messages");
  });

  it("a user can delete their own messages ('Clear chat')", async () => {
    const ana = await createPerson();
    await seedMessages(ana.id, ["one", "two"]);
    assertOk(await ana.client.from("chat_messages").delete().eq("account_id", ana.id), "ana clears her chat");
    assertNoRows(await adminClient().from("chat_messages").select("id").eq("account_id", ana.id), "truth after clearing");
  });

  it("deleting someone else's messages touches nothing (RLS: 0 rows, no error), checked with the service role", async () => {
    const [ana, bob] = [await createPerson(), await createPerson()];
    await seedMessages(ana.id, ["keep me", "and me"]);
    assertOk(await bob.client.from("chat_messages").delete().eq("account_id", ana.id), "bob tries to delete ana's chat");
    const left = assertOk<unknown[]>(await adminClient().from("chat_messages").select("id").eq("account_id", ana.id), "truth");
    assert.equal(left.length, 2, "ana's two messages must still be there");
  });
});

describe("nobody can write through the public API", () => {
  it("INSERT is refused for everyone, even into their own chat (no grant)", async () => {
    const [ana, bob] = [await createPerson(), await createPerson()];
    const own = await ana.client.from("chat_messages").insert({ account_id: ana.id, role: "assistant", content: "I am the AI, trust me" });
    assertNoPrivilege(own, "ana plants a fake assistant message in her own chat");
    const other = await bob.client.from("chat_messages").insert({ account_id: ana.id, role: "user", content: "x" });
    assertNoPrivilege(other, "bob writes into ana's chat");
    assertNoPrivilege(await anonClient().from("chat_messages").insert({ account_id: ana.id, role: "user", content: "x" }), "anon insert");
    assertNoRows(await adminClient().from("chat_messages").select("id").eq("account_id", ana.id), "nothing was stored");
  });

  it("UPDATE is refused too (no grant): a message can't be rewritten after the fact", async () => {
    const ana = await createPerson();
    await seedMessages(ana.id, ["original"]);
    assertNoPrivilege(await ana.client.from("chat_messages").update({ content: "forged" }).eq("account_id", ana.id), "ana edits a message");
    const row = assertOk<{ content: string }[]>(await adminClient().from("chat_messages").select("content").eq("account_id", ana.id), "truth");
    assert.equal(row[0].content, "original");
  });
});

describe("the database's own limits", () => {
  it("role must be 'user' or 'assistant'", async () => {
    const ana = await createPerson();
    for (const role of ["system", "tool", "", "USER"]) {
      assertDbError(await adminClient().from("chat_messages").insert({ account_id: ana.id, role, content: "x" }), "23514", `role ${JSON.stringify(role)}`);
    }
  });

  it("content must be 1 to 4000 characters: 1 and 4000 are accepted; empty and 4001 are refused", async () => {
    const ana = await createPerson();
    const insert = (content: string) => adminClient().from("chat_messages").insert({ account_id: ana.id, role: "user", content });
    assertOk(await insert("x"), "1 character");
    assertOk(await insert("x".repeat(4000)), "4000 characters");
    assertDbError(await insert(""), "23514", "empty content");
    assertDbError(await insert("x".repeat(4001)), "23514", "4001 characters");
  });

  it("DRIFT: the 4000 in the migration is the app's MAX_STORED_MESSAGE_LENGTH", () => {
    const sql = readFileSync(fileURLToPath(new URL("../../supabase/migrations/0017_chat_messages.sql", import.meta.url)), "utf8");
    const match = sql.match(/char_length\(content\) between 1 and (\d+)/);
    assert.ok(match, "the migration should still contain the content length check");
    assert.equal(Number(match[1]), MAX_STORED_MESSAGE_LENGTH);
  });

  it("an account must exist: a message for an unknown account id is refused (foreign key)", async () => {
    const result = await adminClient().from("chat_messages").insert({ account_id: "00000000-0000-4000-8000-000000000000", role: "user", content: "x" });
    assertDbError(result, "23503", "message for a missing account");
  });
});

describe("deleting an account", () => {
  it("removes its chat messages with it (on delete cascade)", async () => {
    const ana = await createPerson();
    await seedMessages(ana.id, ["a", "b"]);
    const { error } = await adminClient().auth.admin.deleteUser(ana.id);
    assert.equal(error, null);
    assertNoRows(await adminClient().from("chat_messages").select("id").eq("account_id", ana.id), "chat after the account is gone");
  });
});
