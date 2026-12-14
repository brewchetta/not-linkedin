// Integration tests for migration 0030: the `job_digest_sends` table that remembers who has already
// been emailed today. Run with `npm run test:integration` (needs the local Supabase stack, see CLAUDE.md).
//
// THE PROMISES TESTED HERE
//   1. Nobody but the service role (our server code) can read, write, change or delete it: a
//      visitor, a signed-in person and a signed-in company are all refused for lack of a PRIVILEGE
//      (`assertNoPrivilege`), not by some other rule. If a user could insert a row they could block
//      someone's email; if they could read it they would learn who is on the email list.
//   2. The claim is ATOMIC: the same (person, day, kind) can be inserted once; the second insert is
//      refused with unique_violation (23505). This is what stops a duplicate or overlapping
//      scheduler run from sending twice, so it is also tested with two inserts racing each other.
//   3. A different kind ('daily' vs 'test'), a different day or a different person is a different
//      claim (the test schedule must not be blocked by the real one).
//   4. The table's own rules: kind must be 'daily' or 'test', the day and kind can't be empty, the
//      person must be a real account.
//   5. Giving a claim back (the run's release step) lets the same claim be made again.
//   6. Deleting an account removes its claims.
//
// Claims are written with the service role, exactly as the app does (the only role with access).
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

after(cleanupUsers);

const DAY = "2026-12-14";
const OTHER_DAY = "2026-12-15";

// One claim row, in the column names the table uses.
const claimRow = (personId: string, day = DAY, kind = "daily") => ({ person_id: personId, digest_day: day, kind });

async function rowsFor(personId: string) {
  return assertOk<{ person_id: string; digest_day: string; kind: string; claimed_at: string }[]>(
    await adminClient().from("job_digest_sends").select("person_id, digest_day, kind, claimed_at").eq("person_id", personId),
    "read the claims with the service role",
  );
}

describe("job_digest_sends: closed to everyone but the service role", () => {
  it("a visitor, a person and a company can't read, insert, change or delete a claim", async () => {
    const person = await createPerson();
    const company = await createCompany();
    // A real row for the update/delete attempts to aim at.
    assertOk(await adminClient().from("job_digest_sends").insert(claimRow(person.id)), "service role inserts a claim");

    const callers = [
      { who: "a visitor (anon)", client: anonClient() },
      { who: "a signed-in person", client: person.client },
      { who: "a signed-in company", client: company.client },
    ];
    for (const { who, client } of callers) {
      assertNoPrivilege(await client.from("job_digest_sends").select("*"), `${who} reads the table`);
      assertNoPrivilege(await client.from("job_digest_sends").insert(claimRow(person.id, OTHER_DAY)), `${who} inserts a claim`);
      assertNoPrivilege(await client.from("job_digest_sends").update({ kind: "test" }).eq("person_id", person.id), `${who} updates a claim`);
      assertNoPrivilege(await client.from("job_digest_sends").delete().eq("person_id", person.id), `${who} deletes a claim`);
    }
    // And nothing changed: still exactly the one row, still 'daily'.
    const rows = await rowsFor(person.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, "daily");
  });
});

describe("job_digest_sends: the claim is atomic", () => {
  it("the same (person, day, kind) can be claimed once; the second try is a unique violation", async () => {
    const person = await createPerson();
    assertOk(await adminClient().from("job_digest_sends").insert(claimRow(person.id)), "first claim");
    assertDbError(await adminClient().from("job_digest_sends").insert(claimRow(person.id)), "23505", "second claim of the same day and kind");
    assert.equal((await rowsFor(person.id)).length, 1, "still one row");
  });

  it("two claims racing at the same moment: exactly one wins, the other gets the unique violation", async () => {
    const person = await createPerson();
    const attempts = await Promise.all(
      Array.from({ length: 6 }, () => adminClient().from("job_digest_sends").insert(claimRow(person.id))),
    );
    const winners = attempts.filter((a) => a.error === null);
    const losers = attempts.filter((a) => a.error !== null);
    assert.equal(winners.length, 1, "exactly one of the six racing inserts may succeed");
    assert.equal(losers.length, 5);
    for (const loser of losers) assertDbError(loser, "23505", "a losing racer");
    assert.equal((await rowsFor(person.id)).length, 1);
  });

  it("a different kind, a different day or a different person is a different claim", async () => {
    const a = await createPerson();
    const b = await createPerson();
    assertOk(await adminClient().from("job_digest_sends").insert(claimRow(a.id, DAY, "daily")), "a daily");
    assertOk(await adminClient().from("job_digest_sends").insert(claimRow(a.id, DAY, "test")), "a test, same day: the test run is not blocked by the real run");
    assertOk(await adminClient().from("job_digest_sends").insert(claimRow(a.id, OTHER_DAY, "daily")), "a daily, next day");
    assertOk(await adminClient().from("job_digest_sends").insert(claimRow(b.id, DAY, "daily")), "b daily, same day");
    assert.equal((await rowsFor(a.id)).length, 3);
    assert.equal((await rowsFor(b.id)).length, 1);
  });

  it("giving a claim back (the run's release step) lets it be claimed again, and only that one claim is removed", async () => {
    const person = await createPerson();
    assertOk(await adminClient().from("job_digest_sends").insert(claimRow(person.id, DAY, "daily")), "daily claim");
    assertOk(await adminClient().from("job_digest_sends").insert(claimRow(person.id, DAY, "test")), "test claim");

    // Release only the daily claim, the way the app does: by all three key columns.
    assertOk(
      await adminClient().from("job_digest_sends").delete().eq("person_id", person.id).eq("digest_day", DAY).eq("kind", "daily"),
      "release the daily claim",
    );
    const left = await rowsFor(person.id);
    assert.deepEqual(left.map((r) => r.kind), ["test"], "the test claim must still be there");

    assertOk(await adminClient().from("job_digest_sends").insert(claimRow(person.id, DAY, "daily")), "claim again after release");
  });

  it("stamps claimed_at with the time of the claim", async () => {
    const person = await createPerson();
    const before = Date.now();
    assertOk(await adminClient().from("job_digest_sends").insert(claimRow(person.id)), "claim");
    const [row] = await rowsFor(person.id);
    const stamped = new Date(row.claimed_at).getTime();
    // Generous window: the database clock and this process run on the same machine here.
    assert.ok(Math.abs(stamped - before) < 60_000, `claimed_at ${row.claimed_at} should be within a minute of now`);
  });
});

describe("job_digest_sends: the table's own rules", () => {
  it("kind must be 'daily' or 'test' (CHECK violation otherwise)", async () => {
    const person = await createPerson();
    for (const kind of ["weekly", "", "DAILY", "daily "]) {
      assertDbError(await adminClient().from("job_digest_sends").insert(claimRow(person.id, DAY, kind)), "23514", `kind ${JSON.stringify(kind)}`);
    }
    assert.equal((await rowsFor(person.id)).length, 0, "nothing was stored");
  });

  it("the day and the kind are required (NOT NULL)", async () => {
    const person = await createPerson();
    assertDbError(await adminClient().from("job_digest_sends").insert({ person_id: person.id, kind: "daily" }), "23502", "no digest_day");
    assertDbError(await adminClient().from("job_digest_sends").insert({ person_id: person.id, digest_day: DAY }), "23502", "no kind");
  });

  it("the person must be a real account (foreign key)", async () => {
    assertDbError(
      await adminClient().from("job_digest_sends").insert(claimRow("00000000-0000-4000-8000-00000000dead")),
      "23503",
      "a claim for an account that doesn't exist",
    );
  });

  it("deleting the account removes its claims (and only its claims)", async () => {
    const gone = await createPerson();
    const stays = await createPerson();
    assertOk(await adminClient().from("job_digest_sends").insert(claimRow(gone.id)), "claim for the person who will be deleted");
    assertOk(await adminClient().from("job_digest_sends").insert(claimRow(stays.id)), "claim for the other person");

    const { error } = await adminClient().auth.admin.deleteUser(gone.id);
    assert.equal(error, null, `delete the auth user: ${error?.message}`);

    assert.equal((await rowsFor(gone.id)).length, 0, "the deleted person's claims must be gone");
    assert.equal((await rowsFor(stays.id)).length, 1, "the other person's claim must remain");
  });
});
