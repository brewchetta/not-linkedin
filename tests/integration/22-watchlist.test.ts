// Integration tests for migration 0031: the `watchlist_entries` table and `get_my_watchlist()`.
// Run with `npm run test:integration -- watchlist` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. An owner (a person OR a company) can add, read, change and remove their own entries and notes.
//   2. A watchlist is PRIVATE: nobody else (person, company, the watched company itself, or a signed-out
//      visitor) can read it, change it or remove from it. RLS hides rows silently on UPDATE/DELETE, so those are
//      checked by reading the truth back with the service role.
//   3. Only companies can be watched (foreign key, 23503), once each (23505), never yourself (23514).
//   4. The note CHECK holds at both edges (1-2000 characters; NULL means no note; '' is refused).
//   5. At most 100 entries per account (trigger, 54000).
//   6. `get_my_watchlist()` ranks by the newest job posting, companies with no jobs last, and only returns the
//      caller's own entries; it is closed to anon.
//   7. Deleting either account deletes the entry.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, createTargetCompanies, type TestUser } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk, assertRlsRejected } from "./helpers/expect.ts";

after(cleanupUsers);

type Entry = { id: string; account_id: string; company_id: string; note: string | null };

// Adds one job listing to a company with the service role (companies can post themselves, but we need to
// BACKDATE `created_at`, which a user can't do), and returns its id.
async function postJob(company: TestUser, daysAgo: number, title = "Engineer"): Promise<string> {
  const createdAt = new Date(Date.now() - daysAgo * 86_400_000).toISOString();
  const [job] = assertOk<{ id: string }[]>(
    await adminClient().from("job_listings").insert({ company_id: company.id, title, description: "A job.", created_at: createdAt, pay_min: 25, pay_period: "hour" }).select("id"),
    "admin posts a job",
  );
  return job.id;
}

const watch = (who: TestUser, company: TestUser, extra: Record<string, unknown> = {}) =>
  who.client.from("watchlist_entries").insert({ account_id: who.id, company_id: company.id, ...extra }).select("id, account_id, company_id, note");

describe("the owner", () => {
  it("a person can add, read, annotate and remove a watched company", async () => {
    const me = await createPerson();
    const company = await createCompany();
    const [created] = assertOk<Entry[]>(await watch(me, company), "person watches");
    assert.equal(created.note, null, "a new entry has no note");

    assertOk(await me.client.from("watchlist_entries").update({ note: "Ask about the Denver team" }).eq("id", created.id), "owner writes a note");
    const mine = assertOk<{ note: string }[]>(await me.client.from("watchlist_entries").select("note").eq("company_id", company.id), "owner reads");
    assert.deepEqual(mine, [{ note: "Ask about the Denver team" }]);

    const removed = assertOk<{ id: string }[]>(await me.client.from("watchlist_entries").delete().eq("id", created.id).select("id"), "owner removes");
    assert.equal(removed.length, 1);
  });

  it("a company can watch another company too", async () => {
    const watcher = await createCompany();
    const target = await createCompany();
    assertOk<Entry[]>(await watch(watcher, target), "company watches company");
  });

  it("updated_at moves forward when the note changes (set by a trigger, not by the app)", async () => {
    const me = await createPerson();
    const company = await createCompany();
    const [created] = assertOk<Entry[]>(await watch(me, company), "watch");
    // Backdate both timestamps so the difference is certain without sleeping.
    await adminClient().from("watchlist_entries").update({ updated_at: "2020-01-01T00:00:00Z" }).eq("id", created.id);
    assertOk(await me.client.from("watchlist_entries").update({ note: "x" }).eq("id", created.id), "owner edits");
    const [after] = assertOk<{ updated_at: string }[]>(await adminClient().from("watchlist_entries").select("updated_at").eq("id", created.id), "admin reads");
    assert.ok(new Date(after.updated_at).getFullYear() >= 2026, `updated_at should be now, got ${after.updated_at}`);
  });

  it("can't create an entry for someone else, nor move their entry to someone else", async () => {
    const me = await createPerson();
    const other = await createPerson();
    const company = await createCompany();
    assertRlsRejected(await me.client.from("watchlist_entries").insert({ account_id: other.id, company_id: company.id }), "insert for another account");
    const [mine] = assertOk<Entry[]>(await watch(me, company), "own insert");
    assertRlsRejected(await me.client.from("watchlist_entries").update({ account_id: other.id }).eq("id", mine.id), "move the entry to another account");
    const stays = assertOk<{ account_id: string }[]>(await adminClient().from("watchlist_entries").select("account_id").eq("id", mine.id), "admin reads back");
    assert.deepEqual(stays, [{ account_id: me.id }]);
  });
});

describe("privacy: nobody else sees a watchlist", () => {
  it("another person, a company and the watched company itself see nothing and can't change or remove it", async () => {
    const owner = await createPerson();
    const company = await createCompany();
    const stranger = await createPerson();
    const otherCompany = await createCompany();
    const [created] = assertOk<Entry[]>(await watch(owner, company, { note: "private thought" }), "owner watches");

    for (const [who, client] of [["a person", stranger.client], ["another company", otherCompany.client], ["the watched company", company.client]] as const) {
      const seen = assertOk<unknown[]>(await client.from("watchlist_entries").select("id, note").eq("id", created.id), `${who} reads`);
      assert.equal(seen.length, 0, `${who} must see nothing`);
      const byCompany = assertOk<unknown[]>(await client.from("watchlist_entries").select("id").eq("company_id", company.id), `${who} reads by company`);
      assert.equal(byCompany.length, 0, `${who} must not learn who watches a company`);
      // RLS hides the row from UPDATE and DELETE: no error, but zero rows are touched.
      const updated = assertOk<unknown[]>(await client.from("watchlist_entries").update({ note: "defaced" }).eq("id", created.id).select("id"), `${who} update`);
      assert.equal(updated.length, 0, `${who} must not update`);
      const deleted = assertOk<unknown[]>(await client.from("watchlist_entries").delete().eq("id", created.id).select("id"), `${who} delete`);
      assert.equal(deleted.length, 0, `${who} must not delete`);
    }
    const truth = assertOk<{ note: string }[]>(await adminClient().from("watchlist_entries").select("note").eq("id", created.id), "admin reads back");
    assert.deepEqual(truth, [{ note: "private thought" }], "the entry is untouched");
  });

  it("a signed-out visitor has no privilege on the table or on the function", async () => {
    const anon = anonClient();
    assertNoPrivilege(await anon.from("watchlist_entries").select("id"), "anon select");
    assertNoPrivilege(await anon.from("watchlist_entries").insert({ account_id: crypto.randomUUID(), company_id: crypto.randomUUID() }), "anon insert");
    assertNoPrivilege(await anon.rpc("get_my_watchlist"), "anon rpc");
  });
});

describe("what can be watched", () => {
  it("a person can't be watched (foreign key to companies, 23503)", async () => {
    const me = await createPerson();
    const target = await createPerson();
    assertDbError(await watch(me, target), "23503", "watch a person");
  });

  it("the same company twice is refused (23505) and leaves one entry", async () => {
    const me = await createPerson();
    const company = await createCompany();
    assertOk(await watch(me, company), "first watch");
    assertDbError(await watch(me, company), "23505", "second watch");
    const count = assertOk<unknown[]>(await adminClient().from("watchlist_entries").select("id").eq("account_id", me.id), "admin counts");
    assert.equal(count.length, 1);
  });

  it("a company can't watch itself (23514)", async () => {
    const company = await createCompany();
    assertDbError(await watch(company, company), "23514", "self watch");
  });
});

describe("the note", () => {
  it("accepts 1 and 2000 characters, refuses 2001 and the empty string, and allows NULL", async () => {
    const me = await createPerson();
    const company = await createCompany();
    const [created] = assertOk<Entry[]>(await watch(me, company), "watch");
    const setNote = (note: string | null) => me.client.from("watchlist_entries").update({ note }).eq("id", created.id);

    assertOk(await setNote("a"), "1 character");
    assertOk(await setNote("a".repeat(2000)), "2000 characters");
    assertDbError(await setNote("a".repeat(2001)), "23514", "2001 characters");
    assertDbError(await setNote(""), "23514", "empty string (the app stores NULL instead)");
    assertOk(await setNote(null), "NULL");
  });
});

describe("the cap", () => {
  it("allows 100 entries per account and refuses the 101st (54000)", async () => {
    const me = await createPerson();
    // 101 distinct companies (an account can watch each only once). They are only watched, never act, so they are
    // made without signing in (`createTargetCompanies`): half the cost of a full test user each.
    const [extraId, ...companyIds] = await createTargetCompanies(101);
    const rows = companyIds.map((id) => ({ account_id: me.id, company_id: id }));
    // The trigger runs per row, so one bulk insert of exactly 100 still has to pass...
    assertOk(await me.client.from("watchlist_entries").insert(rows), "100 entries");
    // ...and one more is refused.
    const extra = { account_id: me.id, company_id: extraId };
    assertDbError(await me.client.from("watchlist_entries").insert(extra), "54000", "the 101st entry");
    // Removing one makes room again.
    assertOk(await me.client.from("watchlist_entries").delete().eq("company_id", companyIds[0]), "remove one");
    assertOk(await me.client.from("watchlist_entries").insert(extra), "watch after removing one");
  });
});

describe("get_my_watchlist()", () => {
  it("ranks by the newest job, puts companies without jobs last and returns only the caller's entries", async () => {
    const me = await createPerson();
    const other = await createPerson();
    const oldest = await createCompany("Oldest Posting Co");
    const newest = await createCompany("Newest Posting Co");
    const middle = await createCompany("Middle Posting Co");
    const noJobs = await createCompany("No Jobs Co");

    // Hand-computed expectation: newest job ages are 30 days (oldest), 1 day (newest), 10 days (middle).
    // Order must therefore be newest (1), middle (10), oldest (30), then the company with no jobs.
    await postJob(oldest, 30);
    await postJob(newest, 1);
    await postJob(newest, 20); // an older second job must not change newest's rank, only its job count
    await postJob(middle, 10);

    // Watched in a scrambled order, so the ranking can't be the insertion order.
    for (const c of [noJobs, oldest, newest, middle]) assertOk(await watch(me, c), `watch ${c.id}`);
    // Someone else's entry must never show up.
    assertOk(await watch(other, newest), "other watches newest");
    assertOk(await watch(other, noJobs, { note: "theirs" }), "other watches noJobs");

    const rows = assertOk<{ company_id: string; open_jobs: number; latest_job_at: string | null; note: string | null; company_name: string }[]>(
      await me.client.rpc("get_my_watchlist"),
      "rpc",
    );
    assert.deepEqual(rows.map((r) => r.company_id), [newest.id, middle.id, oldest.id, noJobs.id], "ranked by newest job, no-jobs last");
    assert.deepEqual(rows.map((r) => r.open_jobs), [2, 1, 1, 0], "job counts");
    assert.equal(rows[3].latest_job_at, null, "no jobs means no date");
    assert.ok(rows.every((r) => r.note === null), "notes of other accounts must not appear");
    assert.equal(rows[0].company_name, "Newest Posting Co");
  });

  it("returns nothing for an account that watches nothing", async () => {
    const me = await createPerson();
    assert.deepEqual(assertOk<unknown[]>(await me.client.rpc("get_my_watchlist"), "rpc"), []);
  });
});

describe("cleanup behaviour", () => {
  it("deleting the watched company, or the watcher, removes the entry", async () => {
    const me = await createPerson();
    const doomedCompany = await createCompany();
    const doomedWatcher = await createPerson();
    const keeper = await createCompany();
    assertOk(await watch(me, doomedCompany), "watch doomed company");
    assertOk(await watch(doomedWatcher, keeper), "doomed watcher watches");

    assert.equal((await adminClient().auth.admin.deleteUser(doomedCompany.id)).error, null);
    assert.equal((await adminClient().auth.admin.deleteUser(doomedWatcher.id)).error, null);

    const left = assertOk<unknown[]>(
      await adminClient().from("watchlist_entries").select("id").in("account_id", [me.id, doomedWatcher.id]),
      "admin reads back",
    );
    assert.equal(left.length, 0, "both entries are gone");
  });
});
