// Integration tests for migration 0040: the AI review summary's cache table `company_review_syntheses`, the atomic
// `claim_review_synthesis`, and the two service-role-only readers `get_review_synthesis_state` and
// `get_review_synthesis_inputs`. Run with `npm run test:integration` (needs the local Supabase stack, see CLAUDE.md).
//
// THE PROMISES TESTED HERE
//   1. Everything is closed to everyone but the service role (our server): a visitor, a person and a company are refused for
//      lack of a PRIVILEGE (`assertNoPrivilege`). If a user could write the table they could plant text on a company's
//      profile; if they could call the readers they could read review text and ratings that must stay anonymous.
//   2. The review-text reader hands over NOTHING below 10 reviews (9: empty, 10: all of them), returns only headline,
//      pros, cons and the six ratings (no identity column, and none of the reviewers' ids, handles or names appear in the
//      JSON), honours the row limit (clamped to at least 1) and shuffles the order.
//   3. The claim is ATOMIC with a cooldown: first caller wins, the next loses, six at once give exactly one winner, and
//      it is due again after the cooldown (checked on both sides of the edge with rows backdated by the service role).
//   4. The table's own rules (status list, "ready" needs a report, size cap, no negative count) and the cascade on delete.
//
// Fixtures (reviews) are inserted with the service role because a user can't write reviews directly (migration 0013).
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

after(cleanupUsers);

const admin = () => adminClient();
const claim = (companyId: string, cooldown = 600) =>
  admin().rpc("claim_review_synthesis", { p_company_id: companyId, p_cooldown_seconds: cooldown });
const inputs = (companyId: string, limit?: number) =>
  admin().rpc("get_review_synthesis_inputs", limit === undefined ? { p_company_id: companyId } : { p_company_id: companyId, p_limit: limit });

async function addReview(company: TestUser, reviewer: TestUser, headline: string) {
  assertOk(
    await admin().from("company_reviews").insert({
      company_id: company.id,
      reviewer_id: reviewer.id,
      overall_rating: 4,
      culture_rating: 3,
      compensation_rating: 2,
      work_life_balance_rating: 5,
      management_rating: 1,
      career_growth_rating: 4,
      headline,
      pros: `PROS-${headline}`,
      cons: `CONS-${headline}`,
      // Fields that must NEVER come back from the reader:
      culture_comment: `COMMENT-${headline}`,
    }),
    `add review ${headline}`,
  );
}

// ONE pool of 10 reviewers for the whole file, made on first use (in parallel). A review is unique per
// (reviewer, company) (migration 0009), and every test makes a NEW company, so the same 10 people can review each
// one. Making a user is the slowest fixture an integration test has (an auth call, a sign-in and the signup
// trigger); a fresh person per review cost about 50 of them in this file. The anonymity test still searches the
// reader's JSON for every reviewer of ITS company, which are these same 10 people.
let pool: Promise<TestUser[]> | null = null;
const reviewerPool = () => (pool ??= Promise.all(Array.from({ length: 10 }, () => createPerson())));

// A company with `count` reviews (at most 10), each by a different person from the pool. Returns those people too
// (to search the JSON for them).
async function companyWithReviews(count: number) {
  const company = await createCompany();
  const reviewers = (await reviewerPool()).slice(0, count);
  for (const [i, p] of reviewers.entries()) await addReview(company, p, `h${i}`);
  return { company, reviewers };
}

async function age(companyId: string, seconds: number) {
  const when = new Date(Date.now() - seconds * 1000).toISOString();
  assertOk(await admin().from("company_review_syntheses").update({ attempted_at: when }).eq("company_id", companyId), "backdate attempted_at");
}

describe("closed to everyone but the service role", () => {
  it("a visitor, a person and a company can't touch the table or call any function", async () => {
    const person = await createPerson();
    const company = await createCompany();
    assert.equal(assertOk(await claim(company.id), "service role claims"), true);
    const callers = [
      { who: "a visitor (anon)", client: anonClient() },
      { who: "a signed-in person", client: person.client },
      { who: "a signed-in company", client: company.client },
    ];
    for (const { who, client } of callers) {
      const t = client.from("company_review_syntheses");
      assertNoPrivilege(await t.select("*"), `${who} reads the table`);
      assertNoPrivilege(await t.insert({ company_id: company.id, status: "ready", report: { planted: true } }), `${who} inserts`);
      assertNoPrivilege(await t.update({ report: { planted: true } }).eq("company_id", company.id), `${who} updates`);
      assertNoPrivilege(await t.delete().eq("company_id", company.id), `${who} deletes`);
      assertNoPrivilege(await client.rpc("claim_review_synthesis", { p_company_id: company.id, p_cooldown_seconds: 0 }), `${who} claims`);
      assertNoPrivilege(await client.rpc("get_review_synthesis_state", { p_company_id: company.id }), `${who} reads the state`);
      assertNoPrivilege(await client.rpc("get_review_synthesis_inputs", { p_company_id: company.id }), `${who} reads review text`);
    }
    const rows = assertOk<{ report: unknown }[]>(await admin().from("company_review_syntheses").select("report").eq("company_id", company.id), "read back");
    assert.equal(rows[0].report, null, "nothing was planted");
  });
});

describe("get_review_synthesis_state", () => {
  it("counts reviews and reports the newest change; an empty company has 0 and no time", async () => {
    const empty = await createCompany();
    const e = assertOk<{ review_count: number | string; last_change: string | null }[]>(
      await admin().rpc("get_review_synthesis_state", { p_company_id: empty.id }), "state of an empty company");
    assert.equal(Number(e[0].review_count), 0);
    assert.equal(e[0].last_change, null);

    const { company } = await companyWithReviews(2);
    const when = "2026-03-04T05:06:07.000Z";
    assertOk(await admin().from("company_reviews").update({ updated_at: when }).eq("company_id", company.id).eq("headline", "h0"), "backdate one");
    const s = assertOk<{ review_count: number | string; last_change: string }[]>(
      await admin().rpc("get_review_synthesis_state", { p_company_id: company.id }), "state");
    assert.equal(Number(s[0].review_count), 2);
    // h1 was updated "now", h0 in March: the newest change is h1's (after March).
    assert.ok(Date.parse(s[0].last_change) > Date.parse(when));
  });
});

describe("get_review_synthesis_inputs: the 10-review floor and anonymity", () => {
  it("returns nothing with 9 reviews and every review with 10 (the floor is exactly 10)", async () => {
    const { company } = await companyWithReviews(9);
    assert.deepEqual(assertOk(await inputs(company.id), "9 reviews"), []);
    await addReview(company, (await reviewerPool())[9], "h9"); // the 10th pool member, who has not reviewed it yet
    const rows = assertOk<{ headline: string }[]>(await inputs(company.id), "10 reviews");
    assert.equal(rows.length, 10);
    assert.deepEqual(rows.map((r) => r.headline).sort(), Array.from({ length: 10 }, (_, i) => `h${i}`).sort());
  });

  it("falls back below the floor when a review is deleted", async () => {
    const { company } = await companyWithReviews(10);
    assert.equal(assertOk<unknown[]>(await inputs(company.id), "10").length, 10);
    assertOk(await admin().from("company_reviews").delete().eq("company_id", company.id).eq("headline", "h3"), "delete one");
    assert.deepEqual(assertOk(await inputs(company.id), "9 again"), []);
  });

  it("returns exactly headline, pros, cons and the six ratings, and nothing that points at a reviewer", async () => {
    const { company, reviewers } = await companyWithReviews(10);
    const rows = assertOk<Record<string, unknown>[]>(await inputs(company.id), "inputs");
    const expected = [
      "career_growth_rating", "compensation_rating", "cons", "culture_rating", "headline", "management_rating",
      "overall_rating", "pros", "work_life_balance_rating",
    ];
    for (const r of rows) assert.deepEqual(Object.keys(r).sort(), expected);
    const json = JSON.stringify(rows);
    for (const p of reviewers) {
      for (const secret of [p.id, p.handle, p.email]) assert.ok(!json.includes(secret), `the response must not contain ${secret}`);
    }
    assert.ok(!json.includes("COMMENT-"), "per-category comments are not handed over");
    assert.ok(!json.includes(company.id), "not even the company id");
    // The values themselves are the ones stored.
    const h5 = rows.find((r) => r.headline === "h5");
    assert.ok(h5);
    assert.equal(h5.pros, "PROS-h5");
    assert.equal(h5.cons, "CONS-h5");
    assert.equal(h5.overall_rating, 4);
    assert.equal(h5.management_rating, 1);
  });

  it("respects the row limit, clamped to at least 1 and to the 100 maximum", async () => {
    const { company } = await companyWithReviews(10);
    assert.equal(assertOk<unknown[]>(await inputs(company.id, 3), "limit 3").length, 3);
    assert.equal(assertOk<unknown[]>(await inputs(company.id, 0), "limit 0 -> 1").length, 1);
    assert.equal(assertOk<unknown[]>(await inputs(company.id, -5), "limit -5 -> 1").length, 1);
    assert.equal(assertOk<unknown[]>(await inputs(company.id, 10_000), "limit huge").length, 10, "all 10 (the 100 cap is above them)");
    assert.equal(assertOk<unknown[]>(await inputs(company.id), "default").length, 10);
  });

  it("shuffles the order, so position says nothing about who wrote what or when", async () => {
    const { company } = await companyWithReviews(10);
    const orders = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const rows = assertOk<{ headline: string }[]>(await inputs(company.id), "inputs");
      orders.add(rows.map((r) => r.headline).join(","));
    }
    // 5 identical orders by chance has probability 1 in (10!)^4: if this fails the order is not random.
    assert.ok(orders.size > 1, "five calls gave five identical orders");
  });
});

describe("claim_review_synthesis", () => {
  it("the first claim wins and creates a pending row; the second is refused", async () => {
    const c = await createCompany();
    assert.equal(assertOk(await claim(c.id), "first"), true);
    const row = assertOk<{ status: string; report: unknown; generated_at: string | null }[]>(
      await admin().from("company_review_syntheses").select("status, report, generated_at").eq("company_id", c.id), "row");
    assert.equal(row[0].status, "pending");
    assert.equal(row[0].report, null);
    assert.equal(row[0].generated_at, null);
    assert.equal(assertOk(await claim(c.id), "second"), false);
  });

  it("six claims at the same instant: exactly one wins", async () => {
    const c = await createCompany();
    const answers = (await Promise.all(Array.from({ length: 6 }, () => claim(c.id)))).map((a) => assertOk(a, "racing claim"));
    assert.equal(answers.filter((r) => r === true).length, 1, `answers: ${JSON.stringify(answers)}`);
  });

  it("is due again after the cooldown: 599 s ago refuses, 601 s ago wins, and winning restarts the clock", async () => {
    const c = await createCompany();
    assert.equal(assertOk(await claim(c.id), "first"), true);
    await age(c.id, 599);
    assert.equal(assertOk(await claim(c.id), "599 s later"), false);
    await age(c.id, 601);
    assert.equal(assertOk(await claim(c.id), "601 s later"), true);
    assert.equal(assertOk(await claim(c.id), "right after"), false);
  });

  it("the cooldown is the caller's number: 30 s ago is due with a 20 s cooldown and not with 60 s; a negative one acts as 0", async () => {
    const c = await createCompany();
    await claim(c.id);
    await age(c.id, 30);
    assert.equal(assertOk(await claim(c.id, 60), "60 s cooldown"), false);
    assert.equal(assertOk(await claim(c.id, 20), "20 s cooldown"), true);
    await age(c.id, 5);
    assert.equal(assertOk(await claim(c.id, -100), "negative cooldown acts as 0"), true);
  });

  it("keeps the stored report when a later claim is won", async () => {
    const c = await createCompany();
    await claim(c.id);
    assertOk(await admin().from("company_review_syntheses").update({ status: "ready", report: { overview: "Kept" }, review_count: 12 }).eq("company_id", c.id), "save");
    await age(c.id, 700);
    assert.equal(assertOk(await claim(c.id), "claim later"), true);
    const row = assertOk<{ report: unknown; status: string }[]>(
      await admin().from("company_review_syntheses").select("report, status").eq("company_id", c.id), "row");
    assert.deepEqual(row[0].report, { overview: "Kept" });
    assert.equal(row[0].status, "ready");
  });

  it("companies are separate claims; an unknown company and a person's id are refused (23503)", async () => {
    const a = await createCompany();
    const b = await createCompany();
    assert.equal(assertOk(await claim(a.id), "a"), true);
    assert.equal(assertOk(await claim(b.id), "b"), true);
    assertDbError(await claim("00000000-0000-4000-8000-000000000000"), "23503", "unknown company");
    assertDbError(await claim((await createPerson()).id), "23503", "a person is not a company");
  });
});

describe("the table's own rules", () => {
  const put = (companyId: string, values: Record<string, unknown>) =>
    admin().from("company_review_syntheses").insert({ company_id: companyId, ...values });

  it("status must be pending, ready or error (23514)", async () => {
    const c = await createCompany();
    assertDbError(await put(c.id, { status: "done" }), "23514", "unknown status");
    assertOk(await put(c.id, { status: "error", error: "http_429" }), "error is fine");
  });

  it("'ready' needs a report (23514), and a pending/error row may have none", async () => {
    const c = await createCompany();
    assertDbError(await put(c.id, { status: "ready" }), "23514", "ready without a report");
    assertOk(await put(c.id, { status: "ready", report: { overview: "x" }, review_count: 10, model: "m" }), "ready with one");
  });

  it("the stored report is capped at 8000 characters", async () => {
    const small = await createCompany();
    const big = await createCompany();
    const fits = { overview: "x".repeat(7900) }; // + the JSON wrapper stays under 8000
    assertOk(await put(small.id, { status: "ready", report: fits }), "just under");
    assertDbError(await put(big.id, { status: "ready", report: { overview: "x".repeat(8000) } }), "23514", "over the cap");
  });

  it("review_count can't be negative; the reason and model are length-limited", async () => {
    const c = await createCompany();
    assertDbError(await put(c.id, { review_count: -1 }), "23514", "negative count");
    assertDbError(await put(c.id, { error: "e".repeat(101) }), "23514", "reason of 101");
    assertDbError(await put(c.id, { model: "m".repeat(101) }), "23514", "model of 101");
    assertOk(await put(c.id, { review_count: 0, error: "e".repeat(100), model: "m".repeat(100) }), "all at the limit");
  });

  it("deleting the company removes its summary row", async () => {
    const c = await createCompany();
    await claim(c.id);
    assertOk(await admin().from("accounts").delete().eq("id", c.id), "delete the company account");
    const rows = assertOk<unknown[]>(await admin().from("company_review_syntheses").select("company_id").eq("company_id", c.id), "read");
    assert.equal(rows.length, 0);
  });
});
