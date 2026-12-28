// Integration tests for migration 0067: company social media links, and get_public_job for shared job links.
// Run with `npm run test:integration -- social` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. A company sets and clears its OWN links with its own session, and every signed-in account can read them.
//   2. The database enforces the rules even for a direct API write (skipping our form): only the site's own domain,
//      https, a page after the host, at most 300 characters (CHECK, 23514); and the language screen (22023).
//   3. Nobody else can change a company's links: another company or a person updates 0 rows (row-level security).
//   4. A visitor who is NOT signed in can read one job through get_public_job (title, description, company name, date,
//      pay, and the known skill names found in the advert's own text: nothing else), but still has no privilege on
//      job_listings or companies themselves.
//   5. Pay on job postings: required on every new posting (23514), with the shape rules (period, above zero,
//      maximum not below minimum, per-period limit), also for a direct API insert.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertNoRows, assertOk } from "./helpers/expect.ts";

after(cleanupUsers);

const COLUMNS = "facebook_url, youtube_url, instagram_url, tiktok_url, x_url";
type Links = Record<"facebook_url" | "youtube_url" | "instagram_url" | "tiktok_url" | "x_url", string | null>;

async function linksOf(companyId: string): Promise<Links> {
  // The service role reads the truth, whatever RLS would show a user.
  return assertOk<Links>(await adminClient().from("companies").select(COLUMNS).eq("account_id", companyId).single(), "read links as the service role");
}

describe("the owning company", () => {
  it("sets, reads and clears its own links", async () => {
    const co = await createCompany();
    const links: Links = {
      facebook_url: "https://facebook.com/acme",
      youtube_url: "https://www.youtube.com/@acme",
      instagram_url: "https://instagram.com/acme",
      tiktok_url: "https://m.tiktok.com/@acme",
      x_url: "https://twitter.com/acme",
    };
    assertOk(await co.client.from("companies").update(links).eq("account_id", co.id), "set all five");
    assert.deepEqual(await linksOf(co.id), links);

    assertOk(await co.client.from("companies").update({ facebook_url: null, x_url: null }).eq("account_id", co.id), "clear two");
    assert.deepEqual(await linksOf(co.id), { ...links, facebook_url: null, x_url: null });
  });

  it("every signed-in account can read the links", async () => {
    const co = await createCompany();
    const person = await createPerson();
    assertOk(await co.client.from("companies").update({ x_url: "https://x.com/acme" }).eq("account_id", co.id), "set");
    const seen = assertOk<{ x_url: string }>(await person.client.from("companies").select("x_url").eq("account_id", co.id).single(), "a person reads");
    assert.equal(seen.x_url, "https://x.com/acme");
  });
});

describe("the database's own rules (a direct API write)", () => {
  it("refuses another site, a look-alike host, http, a port, no page and odd characters (23514)", async () => {
    const co = await createCompany();
    for (const [column, bad] of [
      ["facebook_url", "https://instagram.com/acme"],
      ["facebook_url", "https://facebook.com.evil.example/acme"],
      ["facebook_url", "https://login.facebook.com/acme"],
      ["facebook_url", "http://facebook.com/acme"],
      ["facebook_url", "https://facebook.com:8443/acme"],
      ["facebook_url", "https://facebook.com/"],
      ["facebook_url", "https://facebook.com"],
      ["youtube_url", "https://youtube.com/a\"b"],
      ["x_url", "https://x.com/a b"],
      ["tiktok_url", "javascript:alert(1)"],
    ] as const) {
      assertDbError(await co.client.from("companies").update({ [column]: bad }).eq("account_id", co.id), "23514", `${column} = ${bad}`);
    }
    assert.deepEqual(await linksOf(co.id), { facebook_url: null, youtube_url: null, instagram_url: null, tiktok_url: null, x_url: null });
  });

  it("accepts exactly 300 characters and refuses 301 (23514)", async () => {
    const co = await createCompany();
    const base = "https://facebook.com/";
    const at300 = base + "a".repeat(300 - base.length);
    assertOk(await co.client.from("companies").update({ facebook_url: at300 }).eq("account_id", co.id), "300 characters");
    assertDbError(await co.client.from("companies").update({ facebook_url: `${at300}a` }).eq("account_id", co.id), "23514", "301 characters");
    assert.equal((await linksOf(co.id)).facebook_url, at300);
  });

  it("refuses a blocked word through the language screen (22023), saving nothing", async () => {
    const co = await createCompany();
    assertDbError(
      await co.client.from("companies").update({ name: "Renamed", x_url: "https://x.com/fuck-this-co" }).eq("account_id", co.id),
      "22023",
      "a blocked word in a link",
    );
    assert.equal((await linksOf(co.id)).x_url, null);
    const row = assertOk<{ name: string }>(await adminClient().from("companies").select("name").eq("account_id", co.id).single(), "read name");
    assert.notEqual(row.name, "Renamed");
  });
});

describe("who can NOT write", () => {
  it("another company and a person change nothing (row-level security: 0 rows)", async () => {
    const co = await createCompany();
    const other = await createCompany();
    const person = await createPerson();
    for (const [who, client] of [["another company", other.client], ["a person", person.client]] as const) {
      assertNoRows(
        await client.from("companies").update({ facebook_url: "https://facebook.com/hijack" }).eq("account_id", co.id).select("account_id"),
        who,
      );
    }
    assert.equal((await linksOf(co.id)).facebook_url, null);
  });
});

describe("get_public_job: the shared job preview", () => {
  it("lets a signed-out visitor read one job's advert fields, and nothing more", async () => {
    const co = await createCompany();
    const job = assertOk<{ id: string }>(
      await co.client.from("job_listings").insert({ company_id: co.id, title: "Baker", description: "## Requirements\n- Sourdough\n\nWe **bake** bread.", pay_min: 25, pay_max: 30, pay_period: "hour" }).select("id").single(),
      "post a job",
    );
    const { name } = assertOk<{ name: string }>(await adminClient().from("companies").select("name").eq("account_id", co.id).single(), "company name");

    const rows = assertOk<Record<string, unknown>[]>(await anonClient().rpc("get_public_job", { p_id: job.id }), "a visitor reads the job");
    assert.equal(rows.length, 1);
    // Exactly these fields: no job id, no company id, nothing about candidates.
    assert.deepEqual(Object.keys(rows[0]).sort(), [
      "company_name", "created_at", "description", "pay_max", "pay_min", "pay_period", "skill_names", "title",
    ]);
    assert.equal(rows[0].title, "Baker");
    assert.equal(rows[0].description, "## Requirements\n- Sourdough\n\nWe **bake** bread.");
    assert.equal(rows[0].company_name, name);
    assert.deepEqual([Number(rows[0].pay_min), Number(rows[0].pay_max), rows[0].pay_period], [25, 30, "hour"]);
    // Only skill names that appear in this advert's own text can come back.
    for (const skill of rows[0].skill_names as string[]) {
      assert.ok(`Baker ## Requirements - Sourdough We **bake** bread.`.toLowerCase().includes(skill.toLowerCase()), skill);
    }
  });

  it("returns nothing for an unknown job", async () => {
    assertNoRows(await anonClient().rpc("get_public_job", { p_id: "0f8fad5b-d9cb-469f-a165-70867728950e" }), "unknown id");
  });

  it("leaves the tables themselves closed to visitors", async () => {
    // job_listings: no privilege at all (revoked from anon in 0006).
    assertNoPrivilege(await anonClient().from("job_listings").select("id"), "a visitor lists jobs");
    // companies: anon keeps Supabase's default grant, but the only read policy is for `authenticated` (0001), so a
    // visitor sees no rows, even of a company that has links.
    const co = await createCompany();
    assertOk(await co.client.from("companies").update({ x_url: "https://x.com/acme" }).eq("account_id", co.id), "set");
    assertNoRows(await anonClient().from("companies").select("facebook_url, x_url").eq("account_id", co.id), "a visitor reads companies");
  });
});

describe("pay on job postings", () => {
  it("is required on a new posting, even through the API (23514)", async () => {
    const co = await createCompany();
    assertDbError(await co.client.from("job_listings").insert({ company_id: co.id, title: "Baker", description: "A job." }), "23514", "no pay");
  });

  it("accepts a single amount and a range in either period", async () => {
    const co = await createCompany();
    for (const pay of [
      { pay_min: 25, pay_period: "hour" },
      { pay_min: 25, pay_max: 30, pay_period: "hour" },
      { pay_min: 62500, pay_max: 75000, pay_period: "year" },
      { pay_min: 1000, pay_period: "hour" },
      { pay_min: 9000000, pay_max: 10000000, pay_period: "year" },
    ]) {
      assertOk(await co.client.from("job_listings").insert({ company_id: co.id, title: "Baker", description: "A job.", ...pay }), JSON.stringify(pay));
    }
  });

  it("refuses pay of the wrong shape (23514)", async () => {
    const co = await createCompany();
    for (const pay of [
      { pay_min: 25 }, // no period
      { pay_min: 25, pay_period: "week" },
      { pay_min: 0, pay_period: "hour" },
      { pay_min: -5, pay_period: "hour" },
      { pay_min: 30, pay_max: 29.99, pay_period: "hour" },
      { pay_min: 1000.01, pay_period: "hour" },
      { pay_min: 60000, pay_period: "hour" }, // a salary typed as hourly
      { pay_min: 9000000, pay_max: 10000000.01, pay_period: "year" },
      { pay_max: 30, pay_period: "hour" }, // a maximum with no minimum
    ]) {
      assertDbError(
        await co.client.from("job_listings").insert({ company_id: co.id, title: "Baker", description: "A job.", ...pay }),
        "23514",
        JSON.stringify(pay),
      );
    }
  });
});
