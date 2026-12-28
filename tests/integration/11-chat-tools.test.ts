// Integration tests for the site chatbot's tools (src/lib/chat-tools.ts) against the real local database.
// Run with `npm run test:integration` (needs the local Supabase stack and the seed, see CLAUDE.md "Testing").
//
// THE PROMISE TESTED HERE: THE CHATBOT NEVER TALKS ABOUT OTHER USERS.
// Row Level Security would NOT stop a careless tool (any signed-in user may read most tables, including
// every person's skills and work history), so the protection is the tools themselves: they only read
// companies, job listings, review averages and the caller's OWN skills. These tests run every tool as a
// real signed-in user, exactly as the app does (the tool gets that user's own database client), and check
// that nothing about any other person comes back. The seeds give us 190 fictional people to look for,
// and we add a second test person with a recognisable skill and name.
//
// What the tests can NOT prove: how the AI itself behaves (pirate voice, refusing off-topic requests).
// That is prompt-level and is checked by hand (see "Verification" in the plan / CLAUDE.md).
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { adminClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertOk } from "./helpers/expect.ts";
import { executeChatTool } from "../../src/lib/chat-tools.ts";
import { LISTING_DETAIL_CHARS, MAX_SEARCH_RESULTS, parseToolCall, type ChatAccountType } from "../../src/lib/chatbot.ts";

after(cleanupUsers);

// Runs a tool the way the app does: the AI's input is validated first, then the tool runs with the
// SIGNED-IN USER's own client and id. Returns the tool's outcome.
async function run(user: TestUser, name: string, input: unknown) {
  const parsed = parseToolCall(name, input);
  assert.ok(parsed.ok, `the tool input should be valid: ${JSON.stringify(parsed)}`);
  return executeChatTool(user.client, user.id, user.kind as ChatAccountType, parsed.call);
}
// Same, but the outcome must be a success; returns its data. The data is typed loosely (`any`) on
// purpose: each tool returns a different shape and the tests below check the fields they care about.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function data(user: TestUser, name: string, input: unknown): Promise<any> {
  const outcome = await run(user, name, input);
  assert.ok(outcome.ok, `${name} failed: ${JSON.stringify(outcome)}`);
  return outcome.data;
}

const suffix = randomBytes(3).toString("hex");
// A skill only the OTHER person has, and one only the caller has. They are made up and unique to
// this run on purpose: the seed holds 100 job listings that ask for real skills like Python, and the
// recommendation tool only returns the 5 best-scoring companies, so with a real skill name the test
// company's listing could be pushed out of the top 5 by seeded listings. A made-up skill can only be
// asked for by this test's own listing. (addSkill puts the name in the skills table, which is what
// makes the matcher recognise it in the listing text.) These rows stay in `skills` until a db reset.
const CALLER_SKILL = `Callerskill${suffix}`;
const OTHER_SKILL = `Otherskill${suffix}`;

let caller: TestUser; // a person
let other: TestUser; // another person, who must never show up
let company: TestUser; // a company with one listing
let listingId: string;
// What we look for in the output of every tool (filled in by `before`).
let secrets: { label: string; text: string }[] = [];

async function addSkill(personId: string, name: string) {
  const admin = adminClient();
  // The skills table is shared by everybody; reuse the row if the name already exists.
  const existing = await admin.from("skills").select("id").eq("name", name).maybeSingle();
  let skillId = existing.data?.id as number | undefined;
  if (skillId === undefined) {
    const created = assertOk<{ id: number }[]>(await admin.from("skills").insert({ name }).select("id"), `create skill ${name}`);
    skillId = created[0].id;
  }
  assertOk(await admin.from("person_skills").insert({ person_id: personId, skill_id: skillId }), `give ${name} to a person`);
}

before(async () => {
  caller = await createPerson(`Caller Person ${suffix}`);
  other = await createPerson(`Other Person ${suffix}`);
  company = await createCompany(`Tool Test Co ${suffix}`);
  await addSkill(caller.id, CALLER_SKILL);
  await addSkill(other.id, OTHER_SKILL);
  // A headline for the other person, so we can check it never leaks.
  assertOk(await other.client.from("people").update({ headline: `Secret headline ${suffix}` }).eq("account_id", other.id), "set headline");

  // The company posts a listing that asks for BOTH skills (as the company itself, like the real app).
  const created = assertOk<{ id: string }[]>(
    await company.client
      .from("job_listings")
      .insert({
        company_id: company.id,
        title: `Platform Engineer ${suffix}`,
        description: `## Requirements\nYou need ${CALLER_SKILL} and ${OTHER_SKILL}.\n\n## About us\nWe like boats.`,
        pay_min: 120000,
        pay_period: "year",
      })
      .select("id"),
    "company posts a listing",
  );
  listingId = created[0].id;

  // Everything about OTHER people that must never appear: the seed's fictional people (the 40
  // employees of seed.sql and the 150 people of seed-more.sql: names, handles, headlines) plus the
  // other test person (name, handle, headline).
  const admin = adminClient();
  const accounts = assertOk<{ id: string; handle: string; display_name: string }[]>(
    await admin.from("accounts").select("id, handle, display_name").eq("account_type", "person"),
    "list person accounts",
  );
  const seedPeople = accounts.filter((a) => a.id.startsWith("5eed0000-0000-4000-9000-"));
  assert.equal(seedPeople.length, 190, "the seeds should hold 40 + 150 fictional people (run `npm run db:reset` if not)");
  const headlines = assertOk<{ account_id: string; headline: string | null }[]>(
    await admin.from("people").select("account_id, headline"),
    "list headlines",
  );
  const headlineOf = new Map(headlines.map((h) => [h.account_id, h.headline]));
  secrets = [];
  for (const p of [...seedPeople, { id: other.id, handle: other.handle, display_name: other.displayName }]) {
    secrets.push({ label: `name of ${p.handle}`, text: p.display_name }, { label: `handle ${p.handle}`, text: p.handle });
    const headline = headlineOf.get(p.id);
    if (headline) secrets.push({ label: `headline of ${p.handle}`, text: headline });
  }
  assert.ok(secrets.length >= 80, "the list of things that must never leak should be long");
});

// Fails if the text mentions anything about another person.
function assertNoOtherUsers(output: unknown, what: string) {
  const text = JSON.stringify(output).toLowerCase();
  for (const s of secrets) assert.equal(text.includes(s.text.toLowerCase()), false, `${what} leaked the ${s.label}`);
}

describe("no tool reveals other users", () => {
  it("every tool, run as a person, returns nothing about any other person", async () => {
    const outputs = [
      await data(caller, "search_companies", {}),
      await data(caller, "search_companies", { query: "software" }),
      await data(caller, "search_companies", { query: other.displayName }), // searching for a PERSON's name finds nothing
      await data(caller, "get_company", { handle: "nvidia" }),
      await data(caller, "search_job_listings", {}),
      await data(caller, "search_job_listings", { company_handle: company.handle }),
      await data(caller, "get_job_listing", { id: listingId }),
      await data(caller, "get_company_review_summary", { handle: "nvidia" }),
      await data(caller, "recommend_companies_for_me", {}),
    ];
    outputs.forEach((o, i) => assertNoOtherUsers(o, `tool call #${i + 1}`));
  });

  it("the same holds for a company account (everything but the recommendation tool)", async () => {
    const outputs = [
      await data(company, "search_companies", {}),
      await data(company, "get_company", { handle: "adobe" }),
      await data(company, "search_job_listings", {}),
      await data(company, "get_company_review_summary", { handle: "adobe" }),
    ];
    outputs.forEach((o, i) => assertNoOtherUsers(o, `company tool call #${i + 1}`));
  });

  it("a person's handle is not a lookup key: get_company and the review summary say 'not found'", async () => {
    assert.deepEqual(await data(caller, "get_company", { handle: other.handle }), { found: false });
    assert.deepEqual(await data(caller, "get_company_review_summary", { handle: other.handle }), { found: false });
    assert.deepEqual(await data(caller, "search_job_listings", { company_handle: other.handle }), {
      listings: [],
      note: "No company with that handle.",
    });
  });

  it("searching companies by a person's name or handle finds no companies", async () => {
    for (const query of [other.displayName, other.handle, "Priya Raman"]) {
      const result = await data(caller, "search_companies", { query });
      assert.deepEqual(result.companies, [], `query ${query}`);
    }
  });
});

describe("recommend_companies_for_me uses the caller's OWN skills only", () => {
  it("lists the caller's skill as 'have' and the other person's skill as 'to build', never as 'have'", async () => {
    const result = await data(caller, "recommend_companies_for_me", {});
    const mine = result.recommendations.find((r: { path: string }) => r.path === `/p/${company.handle}`);
    assert.ok(mine, "the test company's listing asks for the caller's skill, so it should be recommended");
    assert.deepEqual(mine.skillsYouHave, [CALLER_SKILL]);
    assert.ok(mine.skillsToBuild.includes(OTHER_SKILL), "the other person's skill is something the CALLER lacks");
    assert.equal(mine.bestListing.path, `/jobs/${listingId}`);
    assert.equal(typeof mine.matchScore, "number");
  });

  it("the other person gets THEIR skills' view (the answer depends on who asks)", async () => {
    const result = await data(other, "recommend_companies_for_me", {});
    const mine = result.recommendations.find((r: { path: string }) => r.path === `/p/${company.handle}`);
    assert.ok(mine);
    assert.deepEqual(mine.skillsYouHave, [OTHER_SKILL]);
    assert.ok(mine.skillsToBuild.includes(CALLER_SKILL));
  });

  it("a person with no skills is told to add some, and nothing is recommended", async () => {
    const newcomer = await createPerson();
    const result = await data(newcomer, "recommend_companies_for_me", {});
    assert.equal(result.needsSkills, true);
    assert.equal("recommendations" in result, false);
  });

  it("is refused for a company account", async () => {
    const outcome = await run(company, "recommend_companies_for_me", {});
    assert.equal(outcome.ok, false);
    assert.match(outcome.ok ? "" : outcome.error, /only for job seekers/);
  });
});

describe("the other look-ups", () => {
  it("get_company returns the profile and its open listings with links", async () => {
    const result = await data(caller, "get_company", { handle: company.handle });
    assert.equal(result.found, true);
    assert.equal(result.name, `Tool Test Co ${suffix}`);
    assert.equal(result.path, `/p/${company.handle}`);
    assert.deepEqual(result.openListings, [{ title: `Platform Engineer ${suffix}`, path: `/jobs/${listingId}` }]);
  });

  it("get_company for an unknown handle says not found", async () => {
    assert.deepEqual(await data(caller, "get_company", { handle: `nobody-${suffix}` }), { found: false });
  });

  it("search_job_listings finds the listing by a word in its title, with the company's name and link", async () => {
    const result = await data(caller, "search_job_listings", { query: `Platform Engineer ${suffix}` });
    assert.equal(result.listings.length, 1);
    assert.deepEqual(
      { company: result.listings[0].company, companyPath: result.listings[0].companyPath, path: result.listings[0].path },
      { company: `Tool Test Co ${suffix}`, companyPath: `/p/${company.handle}`, path: `/jobs/${listingId}` },
    );
  });

  it("search_job_listings limited to a company only shows that company's listings", async () => {
    const result = await data(caller, "search_job_listings", { company_handle: company.handle });
    assert.deepEqual(result.listings.map((l: { path: string }) => l.path), [`/jobs/${listingId}`]);
  });

  it("get_job_listing returns the listing; an unknown id says not found", async () => {
    const found = await data(caller, "get_job_listing", { id: listingId });
    assert.equal(found.found, true);
    assert.equal(found.title, `Platform Engineer ${suffix}`);
    assert.deepEqual(await data(caller, "get_job_listing", { id: "00000000-0000-4000-8000-000000000000" }), { found: false });
  });

  it("a long description is cut to the limit, with an ellipsis", async () => {
    const long = assertOk<{ id: string }[]>(
      await company.client.from("job_listings").insert({ company_id: company.id, title: "Long one", description: "word ".repeat(2000), pay_min: 25, pay_period: "hour" }).select("id"),
      "long listing",
    );
    const result = await data(caller, "get_job_listing", { id: long[0].id });
    assert.equal(result.description.length, LISTING_DETAIL_CHARS);
    assert.ok(result.description.endsWith("…"));
  });

  it("search results are capped, and 'moreMayExist' says when there were more", async () => {
    const result = await data(caller, "search_job_listings", {});
    assert.ok(result.listings.length <= MAX_SEARCH_RESULTS);
    const companies = await data(caller, "search_companies", {});
    assert.ok(companies.companies.length <= MAX_SEARCH_RESULTS);
    assert.equal(typeof companies.moreMayExist, "boolean");
  });

  it("search text with filter characters does not break out of the query", async () => {
    // A comma would add a second filter and the parenthesis would close the group: both are neutralised.
    const result = await data(caller, "search_companies", { query: "x,id.neq.0)" });
    assert.ok(Array.isArray(result.companies));
    assert.equal(result.companies.length, 0, "nothing is named like that, and no extra filter returned everything");
  });
});

describe("company review summaries", () => {
  it("a company with enough reviews (the seeded NVIDIA has 10) gets averages and a count, nothing else", async () => {
    const result = await data(caller, "get_company_review_summary", { handle: "nvidia" });
    assert.equal(result.available, true);
    assert.equal(result.reviews, 10);
    for (const key of ["overall", "culture", "compensation", "workLifeBalance", "management", "careerGrowth"]) {
      const value = result.averages[key];
      assert.ok(typeof value === "number" && value >= 1 && value <= 5, `${key} should be an average from 1 to 5, got ${value}`);
    }
    assert.deepEqual(Object.keys(result).sort(), ["available", "averages", "found", "reviews", "scale"]);
  });

  it("a company with fewer than 3 reviews gets NO averages and no count", async () => {
    const result = await data(caller, "get_company_review_summary", { handle: company.handle });
    assert.deepEqual(result, { found: true, available: false, note: "Not enough reviews yet to share averages." });
  });
});
