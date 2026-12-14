// Integration tests for migration 0036: the `company_external_info` cache (Wikipedia; the source column leaves room for others)
// and `claim_company_info`, the "may I fetch now?" function. Run with `npm run test:integration`
// (needs the local Supabase stack, see CLAUDE.md).
//
// THE PROMISES TESTED HERE
//   1. Only the service role (our server code) can read, write or claim: a visitor, a person and a
//      company are refused for lack of a PRIVILEGE (`assertNoPrivilege`), not by some other rule. If
//      a user could write the table they could plant text and links on any company's profile; if
//      they could call the claim they could burn a company's daily fetch and keep its card empty.
//   2. The claim is ATOMIC and once per 24 hours per (company, source): the first caller gets true,
//      the next gets false, even when many ask at the same instant. Checked on both sides of the
//      24-hour edge, with rows backdated by the service role (never by sleeping).
//   3. Different companies are separate claims; a source other than 'wikipedia' (AP was skipped) is refused.
//   4. The table's own rules: unknown company (23503), unknown source (23514), bad status, an
//      over-long reason and an over-big answer are all refused (23514).
//   5. Deleting a company removes its cache rows.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

after(cleanupUsers);

const claim = (companyId: string, source = "wikipedia") =>
  adminClient().rpc("claim_company_info", { p_company_id: companyId, p_source: source });

async function row(companyId: string, source = "wikipedia") {
  const rows = assertOk<{ status: string; data: unknown; fetched_at: string }[]>(
    await adminClient().from("company_external_info").select("status, data, fetched_at").eq("company_id", companyId).eq("source", source),
    "read the cache row with the service role",
  );
  return rows[0] ?? null;
}

// Moves a row's "last tried" time into the past by `minutes`, as if that long had gone by.
async function age(companyId: string, minutes: number, source = "wikipedia") {
  const when = new Date(Date.now() - minutes * 60_000).toISOString();
  assertOk(await adminClient().from("company_external_info").update({ fetched_at: when }).eq("company_id", companyId).eq("source", source), "backdate");
}

describe("company_external_info: closed to everyone but the service role", () => {
  it("a visitor, a person and a company can't read, write or claim", async () => {
    const person = await createPerson();
    const company = await createCompany();
    assert.equal(assertOk(await claim(company.id), "service role claims"), true);
    const callers = [
      { who: "a visitor (anon)", client: anonClient() },
      { who: "a signed-in person", client: person.client },
      { who: "a signed-in company", client: company.client },
    ];
    for (const { who, client } of callers) {
      assertNoPrivilege(await client.from("company_external_info").select("*"), `${who} reads the table`);
      assertNoPrivilege(
        await client.from("company_external_info").insert({ company_id: company.id, source: "wikipedia", status: "found", data: { x: 1 } }),
        `${who} inserts a row`,
      );
      assertNoPrivilege(await client.from("company_external_info").update({ data: { planted: true } }).eq("company_id", company.id), `${who} updates a row`);
      assertNoPrivilege(await client.from("company_external_info").delete().eq("company_id", company.id), `${who} deletes a row`);
      assertNoPrivilege(await client.rpc("claim_company_info", { p_company_id: company.id, p_source: "wikipedia" }), `${who} calls the claim function`);
    }
    // Nothing changed: still the one pending row, no planted data.
    assert.equal((await row(company.id))?.data, null);
  });
});

describe("claim_company_info", () => {
  it("the first claim wins and creates a pending row; the second is refused", async () => {
    const c = await createCompany();
    assert.equal(assertOk(await claim(c.id), "first claim"), true);
    assert.equal((await row(c.id))?.status, "pending");
    assert.equal(assertOk(await claim(c.id), "second claim"), false);
  });

  it("six claims at the same instant: exactly one wins", async () => {
    const c = await createCompany();
    const answers = await Promise.all(Array.from({ length: 6 }, () => claim(c.id)));
    const results = answers.map((a) => assertOk(a, "racing claim"));
    assert.equal(results.filter((r) => r === true).length, 1, `answers: ${JSON.stringify(results)}`);
  });

  it("is due again after 24 hours, not a minute before", async () => {
    const c = await createCompany();
    assert.equal(assertOk(await claim(c.id), "first"), true);
    await age(c.id, 24 * 60 - 1); // 23 h 59 min ago
    assert.equal(assertOk(await claim(c.id), "23h59m later"), false);
    await age(c.id, 24 * 60 + 1); // 24 h 1 min ago
    assert.equal(assertOk(await claim(c.id), "24h01m later"), true);
    // ...and winning restarts the clock.
    assert.equal(assertOk(await claim(c.id), "right after"), false);
  });

  it("keeps the stored data when a later claim is won", async () => {
    const c = await createCompany();
    await claim(c.id);
    assertOk(await adminClient().from("company_external_info").update({ status: "found", data: { title: "Kept" } }).eq("company_id", c.id), "save");
    await age(c.id, 25 * 60);
    assert.equal(assertOk(await claim(c.id), "claim after a day"), true);
    const r = await row(c.id);
    assert.deepEqual(r?.data, { title: "Kept" }, "yesterday's answer survives until a new one is saved");
    assert.equal(r?.status, "found");
  });

  it("companies are separate claims", async () => {
    const a = await createCompany();
    const b = await createCompany();
    assert.equal(assertOk(await claim(a.id), "a"), true);
    assert.equal(assertOk(await claim(b.id), "b"), true);
    assert.equal(assertOk(await claim(a.id), "a again"), false);
  });

  it("refuses an unknown company (23503), a person's id (23503) and an unknown source (23514)", async () => {
    const person = await createPerson();
    assertDbError(await claim("00000000-0000-4000-8000-000000000000"), "23503", "unknown company");
    assertDbError(await claim(person.id), "23503", "a person is not a company");
    const c = await createCompany();
    // AP was evaluated and skipped (paid licence): the table must not accept it.
    for (const source of ["ap", "reddit"]) {
      assertDbError(await claim(c.id, source), "23514", `unknown source ${source}`);
      assert.equal(await row(c.id, source), null);
    }
  });
});

describe("table rules", () => {
  it("status, reason length and answer size are checked (both sides of each limit)", async () => {
    const c = await createCompany();
    await claim(c.id);
    const update = (values: Record<string, unknown>) => adminClient().from("company_external_info").update(values).eq("company_id", c.id);
    assertDbError(await update({ status: "bogus" }), "23514", "unknown status");
    for (const status of ["pending", "found", "none", "error"]) assertOk(await update({ status }), `status ${status}`);
    assertOk(await update({ error: "e".repeat(100) }), "reason of 100");
    assertDbError(await update({ error: "e".repeat(101) }), "23514", "reason of 101");
    // jsonb text of {"t":"..."} is 9 characters of wrapping (jsonb prints {"t": "..."}): 9 + 19991 = 20000.
    assertOk(await update({ data: { t: "x".repeat(19_991) } }), "answer of exactly 20000 characters");
    assertDbError(await update({ data: { t: "x".repeat(19_992) } }), "23514", "answer of 20001 characters");
  });

  it("deleting the company deletes its cache rows", async () => {
    const c = await createCompany();
    await claim(c.id);
    assertOk(await adminClient().auth.admin.deleteUser(c.id).then((r) => ({ data: null, error: r.error as { code?: string; message?: string } | null })), "delete company");
    assert.equal(await row(c.id), null);
  });
});
