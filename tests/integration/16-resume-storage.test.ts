// Integration tests for migration 0025: the PRIVATE `resumes` bucket and the `person_resumes` table.
// Run with `npm run test:integration -- resume` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. The bucket is private (no public URL), accepts only PDFs and has the 5 MB limit.
//   2. An owner can upload, read and delete files in THEIR OWN folder; nobody else can read, list, upload to
//      or delete from it: another person, a company and a signed-out visitor all get nothing.
//   3. A file can't be changed in place (there is no update policy).
//   4. `person_resumes`: the owner can read their own row; everyone else sees no rows; NOBODY (not even the owner)
//      can write it with a user session (no insert / update / delete privilege); rows can't point into someone
//      else's folder; the size and name limits hold.
//   5. Deleting the person removes their row.
//
// Fixtures that a user can't create (the `person_resumes` rows) are written with the service role. Every storage
// object a test makes is registered so it is removed afterwards: `cleanupUsers` removes users but NOT Storage files.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson } from "./helpers/users.ts";
import { assertNoPrivilege, assertDbError, assertNoRows, assertOk } from "./helpers/expect.ts";

const BUCKET = "resumes";
const FIVE_MB = 5 * 1024 * 1024;

// Storage paths the tests created, so the after-hook can remove them with the service role.
const createdPaths: string[] = [];

after(async () => {
  if (createdPaths.length) await adminClient().storage.from(BUCKET).remove(createdPaths.splice(0));
  await cleanupUsers();
});

// A tiny but real-looking PDF (the signature is all the bucket cares about; the bucket checks the declared type).
const pdfBytes = (marker = "x") => new Blob([`%PDF-1.4\n% ${marker}\n%%EOF\n`], { type: "application/pdf" });

// Uploads as a user and remembers the path for cleanup.
async function uploadAs(client: ReturnType<typeof anonClient>, path: string, body: Blob, contentType = "application/pdf") {
  createdPaths.push(path);
  return client.storage.from(BUCKET).upload(path, body, { contentType });
}

describe("the bucket", () => {
  it("is private, PDF-only and limited to 5 MB", async () => {
    const { data, error } = await adminClient().storage.getBucket(BUCKET);
    assert.equal(error, null, `getBucket: ${error?.message}`);
    assert.equal(data?.public, false, "the resumes bucket must be private");
    assert.equal(data?.file_size_limit, FIVE_MB);
    assert.deepEqual(data?.allowed_mime_types, ["application/pdf"]);
  });

  it("has no public URL that works: a stranger fetching the 'public' address of a real file is refused", async () => {
    const person = await createPerson();
    const path = `${person.id}/public-url.pdf`;
    assertOk(await uploadAs(person.client, path, pdfBytes("public")), "owner uploads");
    // getPublicUrl just builds the address; the request itself must fail because the bucket is private.
    const { data } = anonClient().storage.from(BUCKET).getPublicUrl(path);
    const response = await fetch(data.publicUrl);
    assert.notEqual(response.status, 200, "a private bucket must not serve the file at its public address");
    assert.ok(response.status >= 400, `expected an error status, got ${response.status}`);
  });
});

describe("storage policies: the owner's own folder", () => {
  it("the owner can upload, list, download, and delete their file", async () => {
    const person = await createPerson();
    const path = `${person.id}/own.pdf`;
    assertOk(await uploadAs(person.client, path, pdfBytes("own")), "owner uploads into own folder");

    const list = assertOk<{ name: string }[]>(await person.client.storage.from(BUCKET).list(person.id), "owner lists own folder");
    assert.deepEqual(list.map((f) => f.name), ["own.pdf"]);

    const { data: blob, error: downloadError } = await person.client.storage.from(BUCKET).download(path);
    assert.equal(downloadError, null, `owner downloads: ${downloadError?.message}`);
    assert.match(await blob!.text(), /^%PDF-1\.4/);

    assertOk(await person.client.storage.from(BUCKET).remove([path]), "owner deletes");
    const after = assertOk<{ name: string }[]>(await adminClient().storage.from(BUCKET).list(person.id), "admin lists after delete");
    assert.equal(after.length, 0, "the file must really be gone");
  });
});

describe("storage policies: everyone else is refused", () => {
  it("another person can't download, list, upload to, or delete from someone else's folder", async () => {
    const owner = await createPerson();
    const stranger = await createPerson();
    const path = `${owner.id}/secret.pdf`;
    assertOk(await uploadAs(owner.client, path, pdfBytes("secret")), "owner uploads");

    // Download: RLS hides the object, so Storage answers "not found".
    const download = await stranger.client.storage.from(BUCKET).download(path);
    assert.ok(download.error, "a stranger's download must fail");
    // List: RLS hides rows silently, so the list is empty rather than an error.
    const list = assertOk<unknown[]>(await stranger.client.storage.from(BUCKET).list(owner.id), "stranger lists");
    assert.equal(list.length, 0, "a stranger must see no files in someone else's folder");
    // Upload into the other person's folder: refused by the insert policy.
    const intrusion = await uploadAs(stranger.client, `${owner.id}/planted.pdf`, pdfBytes("planted"));
    assert.ok(intrusion.error, "uploading into someone else's folder must fail");
    assert.match(intrusion.error.message, /row-level security|violates|unauthorized/i);
    // Delete: touches nothing (RLS hides it), then check with the service role that the file is still there.
    await stranger.client.storage.from(BUCKET).remove([path]);
    const still = assertOk<{ name: string }[]>(await adminClient().storage.from(BUCKET).list(owner.id), "admin lists");
    assert.deepEqual(still.map((f) => f.name).sort(), ["secret.pdf"], "the owner's file must survive a stranger's delete, and nothing was planted");
  });

  it("a company can't read a person's resume (companies get access later, through the server, not this policy)", async () => {
    const owner = await createPerson();
    const company = await createCompany();
    const path = `${owner.id}/for-companies-later.pdf`;
    assertOk(await uploadAs(owner.client, path, pdfBytes("company")), "owner uploads");
    const download = await company.client.storage.from(BUCKET).download(path);
    assert.ok(download.error, "a company's download must fail");
    const list = assertOk<unknown[]>(await company.client.storage.from(BUCKET).list(owner.id), "company lists");
    assert.equal(list.length, 0);
    const signed = await company.client.storage.from(BUCKET).createSignedUrl(path, 60);
    assert.ok(signed.error, "a company must not be able to mint a signed link either");
  });

  it("a signed-out visitor can't download, list, upload or sign a link", async () => {
    const owner = await createPerson();
    const path = `${owner.id}/anon.pdf`;
    assertOk(await uploadAs(owner.client, path, pdfBytes("anon")), "owner uploads");
    const anon = anonClient();
    assert.ok((await anon.storage.from(BUCKET).download(path)).error, "anonymous download must fail");
    const list = await anon.storage.from(BUCKET).list(owner.id);
    assert.equal(list.data?.length ?? 0, 0, "anonymous list must be empty");
    assert.ok((await uploadAs(anon, `${owner.id}/anon-planted.pdf`, pdfBytes("x"))).error, "anonymous upload must fail");
    assert.ok((await anon.storage.from(BUCKET).createSignedUrl(path, 60)).error, "anonymous signed link must fail");
  });

  it("a file can't be replaced in place (there is no update policy)", async () => {
    const owner = await createPerson();
    const path = `${owner.id}/fixed.pdf`;
    assertOk(await uploadAs(owner.client, path, pdfBytes("first")), "first upload");
    // upsert = overwrite an existing object, which needs the UPDATE policy that does not exist.
    const overwrite = await owner.client.storage.from(BUCKET).upload(path, pdfBytes("second"), { contentType: "application/pdf", upsert: true });
    assert.ok(overwrite.error, "overwriting must be refused");
    const { data: blob } = await adminClient().storage.from(BUCKET).download(path);
    assert.match(await blob!.text(), /first/, "the original content must be unchanged");
  });
});

describe("the bucket's own limits", () => {
  it("refuses a file that is not declared as a PDF, even in the owner's own folder", async () => {
    const owner = await createPerson();
    const result = await uploadAs(owner.client, `${owner.id}/page.html`, new Blob(["<html></html>"], { type: "text/html" }), "text/html");
    assert.ok(result.error, "an HTML file must be refused by the allow-list");
    assert.match(result.error.message, /mime type|not supported/i);
  });

  it("accepts a file of exactly 5 MB and refuses one byte more", async () => {
    const owner = await createPerson();
    const header = "%PDF-1.4\n";
    const make = (bytes: number) => new Blob([header, "0".repeat(bytes - header.length)], { type: "application/pdf" });
    assertOk(await uploadAs(owner.client, `${owner.id}/at-limit.pdf`, make(FIVE_MB)), "exactly 5 MB");
    const over = await uploadAs(owner.client, `${owner.id}/over-limit.pdf`, make(FIVE_MB + 1));
    assert.ok(over.error, "5 MB + 1 byte must be refused");
    assert.match(over.error.message, /size|exceed|too large/i);
  });
});

describe("person_resumes", () => {
  it("the owner reads their own row; another person, a company and a visitor see no rows", async () => {
    const owner = await createPerson();
    const stranger = await createPerson();
    const company = await createCompany();
    assertOk(
      await adminClient().from("person_resumes").insert({ person_id: owner.id, storage_path: `${owner.id}/a.pdf`, file_name: "Jane CV.pdf", size_bytes: 1234 }),
      "service role inserts the row",
    );
    const own = assertOk<{ file_name: string; size_bytes: number }[]>(
      await owner.client.from("person_resumes").select("file_name, size_bytes").eq("person_id", owner.id),
      "owner reads",
    );
    assert.deepEqual(own, [{ file_name: "Jane CV.pdf", size_bytes: 1234 }]);
    for (const [who, client] of [["a person", stranger.client], ["a company", company.client], ["a visitor", anonClient()]] as const) {
      const result = await client.from("person_resumes").select("file_name").eq("person_id", owner.id);
      if (who === "a visitor") assertNoPrivilege(result, `${who} has no SELECT privilege at all`);
      else assertNoRows(result, `${who} reading someone else's row`);
    }
  });

  it("nobody can write the table with a user session, not even the owner (no insert / update / delete privilege)", async () => {
    const owner = await createPerson();
    const row = { person_id: owner.id, storage_path: `${owner.id}/w.pdf`, file_name: "w.pdf", size_bytes: 10 };
    assertNoPrivilege(await owner.client.from("person_resumes").insert(row), "owner insert");
    assertOk(await adminClient().from("person_resumes").insert(row), "service role inserts");
    assertNoPrivilege(await owner.client.from("person_resumes").update({ file_name: "hacked.pdf" }).eq("person_id", owner.id), "owner update");
    assertNoPrivilege(await owner.client.from("person_resumes").delete().eq("person_id", owner.id), "owner delete");
    const stillThere = assertOk<{ file_name: string }[]>(await adminClient().from("person_resumes").select("file_name").eq("person_id", owner.id), "admin reads back");
    assert.deepEqual(stillThere, [{ file_name: "w.pdf" }], "the row must be unchanged");
  });

  it("a row can't point into someone else's folder", async () => {
    const owner = await createPerson();
    const other = await createPerson();
    const result = await adminClient().from("person_resumes").insert({ person_id: owner.id, storage_path: `${other.id}/theirs.pdf`, file_name: "x.pdf", size_bytes: 10 });
    assertDbError(result, "23514", "storage_path must start with the owner's id (check violation)");
  });

  it("the size limits hold at both edges and the name must be 1-120 characters", async () => {
    const owner = await createPerson();
    const base = { person_id: owner.id, storage_path: `${owner.id}/limits.pdf` };
    const admin = adminClient();
    assertDbError(await admin.from("person_resumes").insert({ ...base, file_name: "a.pdf", size_bytes: 0 }), "23514", "size 0");
    assertDbError(await admin.from("person_resumes").insert({ ...base, file_name: "a.pdf", size_bytes: FIVE_MB + 1 }), "23514", "size 5 MB + 1");
    assertDbError(await admin.from("person_resumes").insert({ ...base, file_name: "", size_bytes: 1 }), "23514", "empty name");
    assertDbError(await admin.from("person_resumes").insert({ ...base, file_name: "n".repeat(121), size_bytes: 1 }), "23514", "name of 121 characters");
    assertOk(await admin.from("person_resumes").insert({ ...base, file_name: "n".repeat(120), size_bytes: FIVE_MB }), "name of 120 characters and exactly 5 MB");
  });

  it("only one row per person, and the row goes away when the person does", async () => {
    const owner = await createPerson();
    const admin = adminClient();
    const row = { person_id: owner.id, storage_path: `${owner.id}/one.pdf`, file_name: "one.pdf", size_bytes: 5 };
    assertOk(await admin.from("person_resumes").insert(row), "first row");
    assertDbError(await admin.from("person_resumes").insert(row), "23505", "a second row for the same person");
    assertOk(await admin.auth.admin.deleteUser(owner.id), "delete the person");
    assertNoRows(await admin.from("person_resumes").select("person_id").eq("person_id", owner.id), "row after the person is deleted");
  });
});
