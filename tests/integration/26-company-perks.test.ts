// Integration tests for migration 0040: the `company_perks` table (benefits and perks on a company's profile).
// Run with `npm run test:integration` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. A company can add and remove ITS OWN perks with its own session (no admin client in the app), and read them.
//   2. Every signed-in account (a person, another company) can READ any company's perks; a visitor who is not signed in
//      can read nothing (no privilege at all: `assertNoPrivilege`).
//   3. Nobody else can WRITE: a person can't insert (the foreign key points at `companies`: 23503), another company
//      can't insert for this company (an RLS rejection) and can't delete its rows (0 rows touched, the row survives).
//   4. Nobody can UPDATE (there is no UPDATE grant), and no column except company_id / category / detail can be set on insert.
//   5. The table's own rules: a fixed category list (23514), 'other' needs a detail (23514), a detail of 1-200 characters,
//      one row per category per company (23505) except 'other', at most 30 per company (54000, the trigger), and the
//      cascade when the company is deleted.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertNoRows, assertOk, assertRlsRejected } from "./helpers/expect.ts";

after(cleanupUsers);

type Perk = { id: string; company_id: string; category: string; detail: string | null };

async function perksOf(companyId: string): Promise<Perk[]> {
  // The service role reads the truth, whatever RLS would show a user.
  return assertOk<Perk[]>(await adminClient().from("company_perks").select("*").eq("company_id", companyId), "read perks as the service role");
}

describe("the owning company", () => {
  it("adds, reads and removes its own perks with its own session", async () => {
    const co = await createCompany();
    assertOk(await co.client.from("company_perks").insert({ company_id: co.id, category: "health_insurance", detail: "Fully paid for you" }), "add");
    assertOk(await co.client.from("company_perks").insert({ company_id: co.id, category: "remote_work" }), "add without a detail");
    const mine = assertOk<Perk[]>(await co.client.from("company_perks").select("id, category, detail").eq("company_id", co.id), "read own");
    assert.equal(mine.length, 2);
    assert.equal(mine.find((p) => p.category === "remote_work")?.detail, null);
    const removed = assertOk<{ id: string }[]>(
      await co.client.from("company_perks").delete().eq("id", mine[0].id).select("id"), "remove");
    assert.equal(removed.length, 1);
    assert.equal((await perksOf(co.id)).length, 1);
  });
});

describe("who can read", () => {
  it("any signed-in person or company can read a company's perks; a visitor is refused for lack of a privilege", async () => {
    const co = await createCompany();
    const person = await createPerson();
    const other = await createCompany();
    assertOk(await co.client.from("company_perks").insert({ company_id: co.id, category: "equity", detail: "Options for everyone" }), "add");
    for (const [who, client] of [["a person", person.client], ["another company", other.client]] as const) {
      const rows = assertOk<Perk[]>(await client.from("company_perks").select("category, detail").eq("company_id", co.id), `${who} reads`);
      assert.deepEqual(rows, [{ category: "equity", detail: "Options for everyone" }], who);
    }
    assertNoPrivilege(await anonClient().from("company_perks").select("*"), "a visitor reads the table");
  });
});

describe("who can NOT write", () => {
  it("a person can't add perks (the foreign key refuses a non-company, 23503)", async () => {
    const person = await createPerson();
    assertDbError(await person.client.from("company_perks").insert({ company_id: person.id, category: "bonus" }), "23503", "a person adds a perk for itself");
  });

  it("a company can't add a perk to ANOTHER company (RLS rejects the row)", async () => {
    const a = await createCompany();
    const b = await createCompany();
    assertRlsRejected(await b.client.from("company_perks").insert({ company_id: a.id, category: "bonus", detail: "fake" }), "company b writes for company a");
    assert.equal((await perksOf(a.id)).length, 0);
  });

  it("a person or another company deletes nothing: 0 rows touched and the row survives", async () => {
    const a = await createCompany();
    const b = await createCompany();
    const person = await createPerson();
    assertOk(await a.client.from("company_perks").insert({ company_id: a.id, category: "tuition" }), "add");
    const [row] = await perksOf(a.id);
    for (const [who, client] of [["another company", b.client], ["a person", person.client]] as const) {
      assertNoRows(await client.from("company_perks").delete().eq("id", row.id).select("id"), `${who} deletes`);
    }
    assert.equal((await perksOf(a.id)).length, 1, "still there");
    assertNoPrivilege(await anonClient().from("company_perks").delete().eq("id", row.id), "a visitor deletes");
    assertNoPrivilege(await anonClient().from("company_perks").insert({ company_id: a.id, category: "bonus" }), "a visitor inserts");
  });

  it("nobody can UPDATE (no grant), not even the owner", async () => {
    const co = await createCompany();
    assertOk(await co.client.from("company_perks").insert({ company_id: co.id, category: "wellness", detail: "Gym" }), "add");
    assertNoPrivilege(await co.client.from("company_perks").update({ detail: "changed" }).eq("company_id", co.id), "the owner updates");
    assert.equal((await perksOf(co.id))[0].detail, "Gym");
  });

  it("the id and created_at can't be set on insert (column grants)", async () => {
    const co = await createCompany();
    assertNoPrivilege(
      await co.client.from("company_perks").insert({ id: "11111111-1111-4111-8111-111111111111", company_id: co.id, category: "bonus" }),
      "choosing the id",
    );
    assertNoPrivilege(
      await co.client.from("company_perks").insert({ company_id: co.id, category: "bonus", created_at: "2001-01-01T00:00:00Z" }),
      "choosing created_at",
    );
  });
});

describe("the table's own rules", () => {
  const add = (c: { client: ReturnType<typeof anonClient>; id: string }, values: Record<string, unknown>) =>
    c.client.from("company_perks").insert({ company_id: c.id, ...values });

  it("category must be on the fixed list (23514)", async () => {
    const co = await createCompany();
    assertDbError(await add(co, { category: "free_pizza" }), "23514", "unknown category");
    assertDbError(await add(co, { category: "Health_Insurance" }), "23514", "wrong case");
  });

  it("detail: 1 to 200 characters or null; blank string and 201 characters are refused (23514)", async () => {
    const co = await createCompany();
    assertDbError(await add(co, { category: "bonus", detail: "" }), "23514", "empty string");
    assertOk(await add(co, { category: "bonus", detail: "d".repeat(200) }), "exactly 200");
    assertDbError(await add(co, { category: "equity", detail: "d".repeat(201) }), "23514", "201");
    assertOk(await add(co, { category: "equity", detail: "d" }), "one character");
  });

  it("'other' needs a detail (23514) and may be listed many times; any other category only once (23505)", async () => {
    const co = await createCompany();
    assertDbError(await add(co, { category: "other" }), "23514", "other without a detail");
    assertOk(await add(co, { category: "other", detail: "Dog-friendly office" }), "other #1");
    assertOk(await add(co, { category: "other", detail: "Sabbatical after 5 years" }), "other #2");
    assertOk(await add(co, { category: "paid_time_off", detail: "25 days" }), "first");
    assertDbError(await add(co, { category: "paid_time_off", detail: "30 days" }), "23505", "the same category twice");
    assert.equal((await perksOf(co.id)).length, 3);
  });

  it("two companies can each list the same category", async () => {
    const a = await createCompany();
    const b = await createCompany();
    assertOk(await add(a, { category: "remote_work" }), "a");
    assertOk(await add(b, { category: "remote_work" }), "b");
  });

  it("at most 30 per company: the 30th is accepted, the 31st is refused (54000); other companies are unaffected", async () => {
    const co = await createCompany();
    // Insert 30 in one go with the service role is not allowed to dodge the trigger (it still runs); use 18 categories + 12 'other'.
    const rows = [
      ...["health_insurance", "dental_vision", "retirement_match", "equity", "bonus", "paid_time_off", "parental_leave", "remote_work", "flexible_hours", "learning_budget", "tuition", "wellness", "mental_health", "childcare", "home_office", "commuter", "relocation", "free_meals"].map((category) => ({ company_id: co.id, category })),
      ...Array.from({ length: 12 }, (_, i) => ({ company_id: co.id, category: "other", detail: `Other perk ${i}` })),
    ];
    assert.equal(rows.length, 30);
    for (const row of rows) assertOk(await co.client.from("company_perks").insert(row), `add ${row.category}`);
    assertDbError(await add(co, { category: "other", detail: "one too many" }), "54000", "the 31st");
    assert.equal((await perksOf(co.id)).length, 30);
    // Removing one makes room again.
    const [first] = await perksOf(co.id);
    assertOk(await co.client.from("company_perks").delete().eq("id", first.id), "remove one");
    assertOk(await add(co, { category: "other", detail: "fits now" }), "room again");
    const other = await createCompany();
    assertOk(await add(other, { category: "bonus" }), "another company is unaffected");
  });

  it("deleting the company removes its perks", async () => {
    const co = await createCompany();
    assertOk(await add(co, { category: "bonus" }), "add");
    assertOk(await adminClient().from("accounts").delete().eq("id", co.id), "delete the company account");
    assert.equal((await perksOf(co.id)).length, 0);
  });
});
