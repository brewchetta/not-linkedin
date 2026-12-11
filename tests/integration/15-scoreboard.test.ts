// Integration tests for migration 0024: get_scoreboard_inputs(), the function behind the front-page scoreboard.
// Run with `npm run test:integration` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. Only the service role (our server code) can call it. Visitors, signed-in people and signed-in companies are
//      refused for lack of the EXECUTE privilege (`assertNoPrivilege`), not by some other rule.
//   2. A company is listed once it has 3 reviews, and not before (2 reviews: absent; the third review: present).
//   3. The averages equal the ones the company's profile card gets from get_company_review_summary(), so the
//      scoreboard and the profile agree.
//   4. Nothing that could point at a reviewer, or repeat what they wrote, comes back.
//   5. Across the WHOLE database: the function lists exactly the companies that have 3 or more reviews.
//
// Fixtures (reviews) are inserted with the service role, because a user can't write them directly (migration 0013);
// the permission checks use real signed-in clients.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertNoPrivilege, assertOk } from "./helpers/expect.ts";

after(cleanupUsers);

type ScoreboardRow = {
  company_id: string; handle: string; display_name: string; avatar_url: string | null; industry: string | null;
  stock_ticker: string | null; review_count: number | string; avg_overall: string | number;
  avg_culture: string | number; avg_compensation: string | number; avg_work_life_balance: string | number;
  avg_management: string | number; avg_career_growth: string | number;
};

// What the service role (our server code) sees.
async function scoreboardRows(): Promise<ScoreboardRow[]> {
  return assertOk<ScoreboardRow[]>(await adminClient().rpc("get_scoreboard_inputs"), "get_scoreboard_inputs as the service role");
}

// One anonymous review, written the way the seed does it: straight into the table with the service role.
// A distinctive headline lets the privacy test search for it in the response.
async function addReview(
  company: TestUser,
  reviewer: TestUser,
  ratings: { overall: number; culture: number; compensation: number; wlb: number; management: number; growth: number },
  headline: string,
) {
  assertOk(
    await adminClient().from("company_reviews").insert({
      company_id: company.id,
      reviewer_id: reviewer.id,
      overall_rating: ratings.overall,
      culture_rating: ratings.culture,
      compensation_rating: ratings.compensation,
      work_life_balance_rating: ratings.wlb,
      management_rating: ratings.management,
      career_growth_rating: ratings.growth,
      headline,
      pros: `PROS-${headline}`,
      cons: `CONS-${headline}`,
    }),
    `add a review for ${company.handle}`,
  );
}

describe("who may call get_scoreboard_inputs()", () => {
  it("is closed to a visitor who is not signed in", async () => {
    assertNoPrivilege(await anonClient().rpc("get_scoreboard_inputs"), "anon calling it");
  });

  it("is closed to a signed-in person and to a signed-in company", async () => {
    const person = await createPerson();
    const company = await createCompany();
    assertNoPrivilege(await person.client.rpc("get_scoreboard_inputs"), "a person calling it");
    assertNoPrivilege(await company.client.rpc("get_scoreboard_inputs"), "a company calling it");
  });

  it("works for the service role", async () => {
    assert.ok(Array.isArray(await scoreboardRows()));
  });
});

describe("the 3-review floor", () => {
  it("lists a company only once it has 3 reviews", async () => {
    const company = await createCompany();
    const [a, b, c] = [await createPerson(), await createPerson(), await createPerson()];
    const good = { overall: 5, culture: 5, compensation: 5, wlb: 5, management: 5, growth: 5 };

    const ids = async () => (await scoreboardRows()).map((r) => r.company_id);
    assert.ok(!(await ids()).includes(company.id), "no reviews: not listed");

    await addReview(company, a, good, "first");
    assert.ok(!(await ids()).includes(company.id), "1 review: not listed");

    await addReview(company, b, good, "second");
    assert.ok(!(await ids()).includes(company.id), "2 reviews: still not listed");

    await addReview(company, c, good, "third");
    const row = (await scoreboardRows()).find((r) => r.company_id === company.id);
    assert.ok(row, "3 reviews: listed");
    assert.equal(Number(row.review_count), 3);
  });
});

describe("the numbers", () => {
  it("returns the same averages as get_company_review_summary, and the public profile fields", async () => {
    const company = await createCompany("Scoreboard Test Co");
    const [a, b, c] = [await createPerson(), await createPerson(), await createPerson()];
    // Overall 5, 4, 2 -> 11 / 3 = 3.666... -> rounded to two places: 3.67
    await addReview(company, a, { overall: 5, culture: 5, compensation: 1, wlb: 3, management: 4, growth: 2 }, "h1");
    await addReview(company, b, { overall: 4, culture: 4, compensation: 2, wlb: 3, management: 4, growth: 3 }, "h2");
    await addReview(company, c, { overall: 2, culture: 3, compensation: 2, wlb: 5, management: 1, growth: 4 }, "h3");

    const row = (await scoreboardRows()).find((r) => r.company_id === company.id);
    assert.ok(row, "the company is listed");
    assert.equal(row.handle, company.handle);
    assert.equal(row.display_name, "Scoreboard Test Co");
    assert.equal(Number(row.avg_overall), 3.67);

    // The profile card's own source of truth, called as a signed-in person (the only way it can be called).
    const summary = assertOk<Record<string, string | number>[]>(
      await a.client.rpc("get_company_review_summary", { p_company_id: company.id }),
      "get_company_review_summary",
    )[0];
    assert.equal(Number(summary.review_count), Number(row.review_count));
    for (const key of ["avg_overall", "avg_culture", "avg_compensation", "avg_work_life_balance", "avg_management", "avg_career_growth"] as const) {
      assert.equal(Number(row[key]), Number(summary[key]), `${key} must equal the profile's number`);
    }
  });
});

describe("what never comes back", () => {
  it("contains no reviewer id, handle, name, email or review text", async () => {
    const company = await createCompany();
    const reviewers = [await createPerson(), await createPerson(), await createPerson()];
    const rating = { overall: 3, culture: 3, compensation: 3, wlb: 3, management: 3, growth: 3 };
    for (const [i, r] of reviewers.entries()) await addReview(company, r, rating, `SECRET-HEADLINE-${i}`);

    // The whole response as text: any leak, in any column, would be found by a plain search.
    const everything = JSON.stringify(await scoreboardRows());
    assert.ok(everything.includes(company.id), "sanity check: the company is in the response");
    for (const r of reviewers) {
      for (const secret of [r.id, r.handle, r.email, r.displayName]) {
        assert.ok(!everything.includes(secret), `the response must not contain ${secret}`);
      }
    }
    for (const word of ["SECRET-HEADLINE", "PROS-", "CONS-"]) {
      assert.ok(!everything.includes(word), `the response must not contain review text (${word})`);
    }
  });

  it("returns exactly the documented columns", async () => {
    const company = await createCompany();
    const reviewers = [await createPerson(), await createPerson(), await createPerson()];
    const rating = { overall: 3, culture: 3, compensation: 3, wlb: 3, management: 3, growth: 3 };
    for (const r of reviewers) await addReview(company, r, rating, "columns");
    const row = (await scoreboardRows()).find((r) => r.company_id === company.id);
    assert.ok(row);
    assert.deepEqual(Object.keys(row).sort(), [
      "avatar_url", "avg_career_growth", "avg_compensation", "avg_culture", "avg_management", "avg_overall",
      "avg_work_life_balance", "company_id", "display_name", "handle", "industry", "review_count", "stock_ticker",
    ]);
  });
});

describe("across the whole database", () => {
  it("lists exactly the companies that have 3 or more reviews", async () => {
    // Ground truth from the table itself (service role), counted here in JavaScript.
    const { data, error } = await adminClient().from("company_reviews").select("company_id");
    assert.equal(error, null);
    const counts = new Map<string, number>();
    for (const r of data ?? []) counts.set(r.company_id as string, (counts.get(r.company_id as string) ?? 0) + 1);
    const expected = [...counts].filter(([, n]) => n >= 3).map(([id]) => id).sort();

    const listed = (await scoreboardRows()).map((r) => r.company_id).sort();
    assert.deepEqual(listed, expected);
    // The review counts match too.
    for (const row of await scoreboardRows()) assert.equal(Number(row.review_count), counts.get(row.company_id));
  });
});
