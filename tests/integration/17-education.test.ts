// Integration tests for migration 0026: the `education` table.
// Run with `npm run test:integration -- education` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. An owner can add, read, change and delete their own education.
//   2. Any other signed-in user (a person or a company) can READ it (it is shown on profiles) but can't add a row
//      for someone else, change it, or delete it. RLS hides rows silently on UPDATE/DELETE, so those are checked
//      by reading the truth back with the service role.
//   3. A company account can't create education for itself (the foreign key to `people` refuses it).
//   4. A signed-out visitor (the `anon` role) has no privilege at all.
//   5. Every CHECK holds at both edges (text 120, years 1950-2100, end not before start).
//   6. Deleting the person deletes their education.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk, assertRlsRejected } from "./helpers/expect.ts";

after(cleanupUsers);

const row = (personId: string, extra: Record<string, unknown> = {}) => ({ person_id: personId, school_name: "Test University", ...extra });

describe("the owner", () => {
  it("can add, read, update and delete their own education", async () => {
    const owner = await createPerson();
    const [created] = assertOk<{ id: string }[]>(
      await owner.client.from("education").insert(row(owner.id, { degree: "B.S.", field_of_study: "Physics", start_year: 2011, end_year: 2015 })).select("id"),
      "owner inserts",
    );
    const mine = assertOk<{ school_name: string; degree: string; start_year: number }[]>(
      await owner.client.from("education").select("school_name, degree, start_year").eq("person_id", owner.id),
      "owner reads",
    );
    assert.deepEqual(mine, [{ school_name: "Test University", degree: "B.S.", start_year: 2011 }]);

    assertOk(await owner.client.from("education").update({ degree: "M.S." }).eq("id", created.id), "owner updates");
    const after = assertOk<{ degree: string }[]>(await adminClient().from("education").select("degree").eq("id", created.id), "admin reads back");
    assert.deepEqual(after, [{ degree: "M.S." }]);

    const deleted = assertOk<{ id: string }[]>(await owner.client.from("education").delete().eq("id", created.id).select("id"), "owner deletes");
    assert.equal(deleted.length, 1);
  });

  it("can't create a row for someone else, nor move their row to someone else", async () => {
    const owner = await createPerson();
    const other = await createPerson();
    assertRlsRejected(await owner.client.from("education").insert(row(other.id)), "insert for another person");
    const [mine] = assertOk<{ id: string }[]>(await owner.client.from("education").insert(row(owner.id)).select("id"), "own insert");
    // Re-pointing the row at someone else would pass `using` but fail `with check`.
    assertRlsRejected(await owner.client.from("education").update({ person_id: other.id }).eq("id", mine.id), "move the row to another person");
    const stays = assertOk<{ person_id: string }[]>(await adminClient().from("education").select("person_id").eq("id", mine.id), "admin reads back");
    assert.deepEqual(stays, [{ person_id: owner.id }]);
  });
});

describe("everyone else who is signed in", () => {
  it("can read the education (it is shown on profiles) but can't change or delete it", async () => {
    const owner = await createPerson();
    const stranger = await createPerson();
    const company = await createCompany();
    const [created] = assertOk<{ id: string }[]>(await owner.client.from("education").insert(row(owner.id, { school_name: "Readable U" })).select("id"), "owner inserts");

    for (const [who, client] of [["a person", stranger.client], ["a company", company.client]] as const) {
      const seen = assertOk<{ school_name: string }[]>(await client.from("education").select("school_name").eq("person_id", owner.id), `${who} reads`);
      assert.deepEqual(seen, [{ school_name: "Readable U" }], `${who} should see the row`);

      // RLS hides the row from UPDATE and DELETE: no error, but zero rows are touched.
      const updated = assertOk<unknown[]>(await client.from("education").update({ school_name: "Defaced" }).eq("id", created.id).select("id"), `${who} update`);
      assert.equal(updated.length, 0, `${who} must not update`);
      const deleted = assertOk<unknown[]>(await client.from("education").delete().eq("id", created.id).select("id"), `${who} delete`);
      assert.equal(deleted.length, 0, `${who} must not delete`);
    }
    const truth = assertOk<{ school_name: string }[]>(await adminClient().from("education").select("school_name").eq("id", created.id), "admin reads back");
    assert.deepEqual(truth, [{ school_name: "Readable U" }], "the row must be untouched");
  });

  it("a company can't create education even for itself (the foreign key to `people` refuses it)", async () => {
    const company = await createCompany();
    // The RLS check (person_id = auth.uid()) passes, but a company has no `people` row.
    assertDbError(await company.client.from("education").insert(row(company.id)), "23503", "company inserts");
  });
});

describe("a signed-out visitor", () => {
  it("has no privilege on the table at all", async () => {
    const owner = await createPerson();
    const anon = anonClient();
    assertNoPrivilege(await anon.from("education").select("school_name").eq("person_id", owner.id), "anon select");
    assertNoPrivilege(await anon.from("education").insert(row(owner.id)), "anon insert");
    assertNoPrivilege(await anon.from("education").delete().eq("person_id", owner.id), "anon delete");
  });
});

describe("the CHECK constraints", () => {
  it("text: 120 characters accepted, 121 refused, for the school, degree and field", async () => {
    const owner = await createPerson();
    const text = (n: number) => "t".repeat(n);
    assertOk(await owner.client.from("education").insert(row(owner.id, { school_name: text(120), degree: text(120), field_of_study: text(120) })), "120 each");
    assertDbError(await owner.client.from("education").insert(row(owner.id, { school_name: text(121) })), "23514", "school 121");
    assertDbError(await owner.client.from("education").insert(row(owner.id, { degree: text(121) })), "23514", "degree 121");
    assertDbError(await owner.client.from("education").insert(row(owner.id, { field_of_study: text(121) })), "23514", "field 121");
    assertDbError(await owner.client.from("education").insert(row(owner.id, { school_name: "" })), "23514", "empty school");
    assertDbError(await owner.client.from("education").insert(row(owner.id, { degree: "" })), "23514", "empty (not null) degree");
  });

  it("years: 1950 and 2100 accepted, 1949 and 2101 refused (start and end)", async () => {
    const owner = await createPerson();
    assertOk(await owner.client.from("education").insert(row(owner.id, { start_year: 1950, end_year: 2100 })), "1950 to 2100");
    assertDbError(await owner.client.from("education").insert(row(owner.id, { start_year: 1949 })), "23514", "start 1949");
    assertDbError(await owner.client.from("education").insert(row(owner.id, { end_year: 2101 })), "23514", "end 2101");
  });

  it("the end year may equal the start year but not be before it; either alone is fine", async () => {
    const owner = await createPerson();
    assertOk(await owner.client.from("education").insert(row(owner.id, { start_year: 2015, end_year: 2015 })), "equal years");
    assertDbError(await owner.client.from("education").insert(row(owner.id, { start_year: 2015, end_year: 2014 })), "23514", "end before start");
    assertOk(await owner.client.from("education").insert(row(owner.id, { start_year: 2015 })), "start only");
    assertOk(await owner.client.from("education").insert(row(owner.id, { end_year: 2015 })), "end only");
  });
});

describe("deleting the person", () => {
  it("deletes their education too", async () => {
    const owner = await createPerson();
    assertOk(await owner.client.from("education").insert(row(owner.id)), "owner inserts");
    assertOk(await adminClient().auth.admin.deleteUser(owner.id), "delete the person");
    const left = assertOk<unknown[]>(await adminClient().from("education").select("id").eq("person_id", owner.id), "admin reads");
    assert.equal(left.length, 0);
  });
});
