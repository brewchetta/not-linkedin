// Integration tests for migration 0068: the $5 company signup fee (Stripe sandbox).
// Run with `npm run test:integration -- signup-fee` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. Signing up as a company records the fee as DUE (the trigger does it, in the same transaction); a person gets
//      no fee row at all.
//   2. Members can't read or write the fee table, can't ask about another account's fee, and CAN ask about their own
//      (signup_fee_due()).
//   3. An unpaid company is refused by the database itself, even through the API with its own session: it can't
//      post a job (RLS rejection), can't edit its company row (0 rows updated), and can't start a board thread (NL001).
//   4. Once the server marks the fee paid (the admin client here, as the return route does), all of that works.
//   5. A company with NO fee row (one that existed before the fee) is never blocked: it is exempt.
//
// The admin client is used only to set up and read fixtures, never to test a permission (CLAUDE.md "Testing").
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, createUnpaidCompany, type TestUser } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertNoRows, assertOk, assertRlsRejected } from "./helpers/expect.ts";

after(cleanupUsers);

// The service role reads the truth, whatever a member would be shown.
async function feeRow(accountId: string) {
  return assertOk<{ status: string; paid_at: string | null } | null>(
    await adminClient().from("company_signup_fees").select("status, paid_at").eq("account_id", accountId).maybeSingle(),
    "read the fee row as the service role",
  );
}

// What the return route does after Stripe confirms the payment.
async function markPaid(accountId: string) {
  assertOk(
    await adminClient().from("company_signup_fees").update({ status: "paid", paid_at: new Date().toISOString() }).eq("account_id", accountId),
    "mark the fee paid as the service role",
  );
}

const postJob = (co: TestUser) =>
  co.client
    .from("job_listings")
    .insert({ company_id: co.id, title: "Baker", description: "We bake bread.", pay_min: 25, pay_period: "hour" })
    .select("id");
const editCompany = (co: TestUser) => co.client.from("companies").update({ industry: "Bakeries" }).eq("account_id", co.id).select("account_id");
const startThread = (who: TestUser) =>
  who.client.rpc("create_board_thread", { p_category_slug: "collabs", p_title: "Hello", p_body: "First post.", p_anonymous: false });

describe("signing up", () => {
  it("records the fee as due for a new company, and nothing for a person", async () => {
    const co = await createUnpaidCompany();
    assert.deepEqual(await feeRow(co.id), { status: "due", paid_at: null });
    const person = await createPerson();
    assert.equal(await feeRow(person.id), null);
  });
});

describe("who can see the fee", () => {
  it("a member has no privilege on the table, even for their own row", async () => {
    const co = await createUnpaidCompany();
    assertNoPrivilege(await co.client.from("company_signup_fees").select("status"), "read the table");
    assertNoPrivilege(
      await co.client.from("company_signup_fees").update({ status: "paid" }).eq("account_id", co.id),
      "mark itself paid",
    );
    assertNoPrivilege(await co.client.from("company_signup_fees").delete().eq("account_id", co.id), "delete its fee");
  });

  it("a member can't ask about another account, only about themself", async () => {
    const unpaid = await createUnpaidCompany();
    const person = await createPerson();
    assertNoPrivilege(await person.client.rpc("signup_fee_is_due", { p_account: unpaid.id }), "ask about someone else");
    assert.equal(assertOk<boolean>(await unpaid.client.rpc("signup_fee_due"), "own status (unpaid)"), true);
    assert.equal(assertOk<boolean>(await person.client.rpc("signup_fee_due"), "own status (person)"), false);
  });
});

describe("an unpaid company", () => {
  it("can't post a job, edit its profile or start a board thread", async () => {
    const co = await createUnpaidCompany();
    assertRlsRejected(await postJob(co), "post a job");
    assertNoRows(await editCompany(co), "edit its company row");
    assertDbError(await startThread(co), "NL001", "start a board thread");
  });

  it("can do all three once the fee is paid", async () => {
    const co = await createUnpaidCompany();
    await markPaid(co.id);
    assert.equal(assertOk<boolean>(await co.client.rpc("signup_fee_due"), "own status (paid)"), false);
    assert.equal(assertOk<unknown[]>(await postJob(co), "post a job").length, 1);
    assert.equal(assertOk<unknown[]>(await editCompany(co), "edit its company row").length, 1);
    assertOk(await startThread(co), "start a board thread");
  });
});

describe("companies that are not affected", () => {
  it("a company with no fee row (it existed before the fee) is exempt", async () => {
    const co = await createUnpaidCompany();
    // Remove the row the trigger made, so this company looks like one that signed up before migration 0068.
    assertOk(await adminClient().from("company_signup_fees").delete().eq("account_id", co.id), "remove the fee row");
    assert.equal(assertOk<boolean>(await co.client.rpc("signup_fee_due"), "own status (exempt)"), false);
    assert.equal(assertOk<unknown[]>(await postJob(co), "post a job").length, 1);
  });

  it("the ordinary test company (fee already paid) and a person can take part as before", async () => {
    const co = await createCompany();
    assert.equal(assertOk<unknown[]>(await postJob(co), "post a job").length, 1);
    const person = await createPerson();
    assertOk(await startThread(person), "a person starts a board thread");
  });
});
