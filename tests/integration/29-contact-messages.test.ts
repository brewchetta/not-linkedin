// Integration tests for migration 0046: the `contact_messages` table behind the "Contact us" form on the login page, and the
// admin functions behind /admin/contact. Run with `npm run test:integration -- contact-messages`
// (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. The table is closed: nobody (anon, a person, a company, not even staff) can select, insert, update or delete it
//      through the API. Only the service role (the Server Action) writes; only the admin_* functions read.
//   2. Every admin function checks the staff list INSIDE Postgres: anon has no execute right; a person or a company gets
//      nothing back from the read functions and an "admins only" error (42501) from the write function.
//   3. Staff can list (newest first, one state at a time, paged, page size clamped 1-100), count and change messages;
//      "new" clears who/when; nothing is ever deleted; a deleted admin account keeps the message (status_changed_by -> null).
//   4. The table's CHECKs hold at both sides of every limit (the same numbers as src/lib/contact.ts, drift-tested there).
//   5. The functions return only the listed columns (never `status_changed_by`).
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser, shared } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

type Row = {
  id: string; created_at: string; name: string | null; email: string; topic: string; message: string;
  status: string; status_changed_at: string | null; total_count: number | string;
};
type NewMessage = Partial<{ name: string | null; email: string; topic: string; message: string; status: string; created_at: string }>;

// Every message the tests make, so cleanup can remove them (the table has no user-facing delete by design).
const madeIds: string[] = [];
after(async () => {
  await cleanupUsers();
  if (madeIds.length > 0) await adminClient().from("contact_messages").delete().in("id", madeIds);
});

// A valid row to tweak. Made with the SERVICE ROLE, exactly like the Server Action does.
async function makeMessage(extra: NewMessage = {}): Promise<string> {
  const row = { name: "Ada", email: "ada@example.com", topic: "question", message: "Hello from the integration test", ...extra };
  const { data, error } = await adminClient().from("contact_messages").insert(row).select("id").single();
  assert.equal(error, null, `insert: ${error?.message}`);
  madeIds.push(data!.id);
  return data!.id as string;
}

async function makeStaff(who: TestUser) {
  assertOk(await adminClient().from("site_admins").insert({ account_id: who.id }), "make staff");
}

// ONE staff account shared by the tests that only need "a staff member" (see `shared` in helpers/users.ts): a new
// user per test is the slowest fixture there is, and these tests check what staff can do, not who the staff member
// is. A test that deletes, disables or compares staff accounts makes its own.
const sharedStaff = shared(async () => {
  const who = await createPerson();
  await makeStaff(who);
  return who;
});

// What the service role sees in the table for one message (the truth, to check what the functions did).
async function truth(id: string) {
  const { data, error } = await adminClient().from("contact_messages").select("id, status, status_changed_at, status_changed_by").eq("id", id).maybeSingle();
  assert.equal(error, null);
  return data as { id: string; status: string; status_changed_at: string | null; status_changed_by: string | null } | null;
}

describe("the table is closed to every API caller", () => {
  it("anon, a person, a company and even staff have no privilege on it (select, insert, update, delete)", async () => {
    const staff = await sharedStaff();
    const id = await makeMessage();
    const callers: [string, ReturnType<typeof anonClient>][] = [
      ["anon", anonClient()],
      ["a person", (await createPerson()).client],
      ["a company", (await createCompany()).client],
      ["staff", staff.client],
    ];
    for (const [who, client] of callers) {
      assertNoPrivilege(await client.from("contact_messages").select("id"), `${who} selects`);
      assertNoPrivilege(await client.from("contact_messages").insert({ email: "x@y.example", topic: "other", message: "hi" }), `${who} inserts`);
      assertNoPrivilege(await client.from("contact_messages").update({ status: "archived" }).eq("id", id), `${who} updates`);
      assertNoPrivilege(await client.from("contact_messages").delete().eq("id", id), `${who} deletes`);
    }
    // Nothing above changed the row.
    assert.equal((await truth(id))?.status, "new");
  });

  it("the service role (the Server Action) can insert, and a new message starts as 'new' with no who/when", async () => {
    const id = await makeMessage();
    const row = await truth(id);
    assert.ok(row);
    assert.equal(row.status, "new");
    assert.equal(row.status_changed_at, null);
    assert.equal(row.status_changed_by, null);
  });
});

describe("the admin functions check the staff list inside Postgres", () => {
  it("anon has no execute right on any of the three", async () => {
    const anon = anonClient();
    assertNoPrivilege(await anon.rpc("admin_get_contact_messages"), "anon lists");
    assertNoPrivilege(await anon.rpc("admin_get_contact_counts"), "anon counts");
    assertNoPrivilege(await anon.rpc("admin_set_contact_status", { p_id: "00000000-0000-0000-0000-000000000000", p_status: "read" }), "anon changes");
  });

  it("a person and a company get NOTHING from the read functions, not even an error", async () => {
    const id = await makeMessage();
    for (const who of [await createPerson(), await createCompany()]) {
      assert.deepEqual(assertOk(await who.client.rpc("admin_get_contact_messages"), `${who.kind} lists`), [], `${who.kind} must see no messages`);
      assert.deepEqual(assertOk(await who.client.rpc("admin_get_contact_counts"), `${who.kind} counts`), [], `${who.kind} must see no counts`);
      // Even asking for an unknown state gives nothing (the staff check comes first), so a probe learns nothing.
      assert.deepEqual(assertOk(await who.client.rpc("admin_get_contact_messages", { p_status: "nonsense" }), `${who.kind} lists nonsense`), []);
      void id;
    }
  });

  it("a person and a company can't change a message: 'admins only' (42501, and not the missing-privilege kind)", async () => {
    const id = await makeMessage();
    for (const who of [await createPerson(), await createCompany()]) {
      const result = await who.client.rpc("admin_set_contact_status", { p_id: id, p_status: "archived" });
      assertDbError(result, "42501", `${who.kind} changes a message`);
      assert.match(result.error?.message ?? "", /admins only/, "raised by the staff check, not by a missing grant");
    }
    assert.equal((await truth(id))?.status, "new", "nothing changed");
  });
});

describe("what staff can read", () => {
  it("lists newest first with the listed columns only (never who changed it) and a total_count", async () => {
    const staff = await sharedStaff();
    const tag = `list-${Date.now()}`;
    const oldest = await makeMessage({ message: `${tag} oldest`, created_at: "2026-01-01T00:00:00Z", status: "archived" });
    const middle = await makeMessage({ message: `${tag} middle`, created_at: "2026-01-02T00:00:00Z", status: "archived" });
    const newest = await makeMessage({ message: `${tag} newest`, created_at: "2026-01-03T00:00:00Z", status: "archived" });

    const rows = assertOk<Row[]>(await staff.client.rpc("admin_get_contact_messages", { p_status: "archived", p_limit: 100 }), "staff lists");
    const mine = rows.filter((r) => r.message.startsWith(tag));
    assert.deepEqual(mine.map((r) => r.id), [newest, middle, oldest], "newest first");
    assert.deepEqual(Object.keys(mine[0]).sort(), ["created_at", "email", "id", "message", "name", "status", "status_changed_at", "topic", "total_count"]);
    assert.ok(!JSON.stringify(rows).includes("status_changed_by"), "who changed it is never returned");
    // total_count is the same on every row and equals the number of messages in that state.
    const counts = assertOk<{ archived_count: number | string }[]>(await staff.client.rpc("admin_get_contact_counts"), "counts");
    for (const r of rows) assert.equal(Number(r.total_count), Number(counts[0].archived_count));
  });

  it("filters by state (null = every state) and refuses an unknown state with 22023", async () => {
    const staff = await sharedStaff();
    const tag = `filter-${Date.now()}`;
    const a = await makeMessage({ message: `${tag} a`, status: "new" });
    const b = await makeMessage({ message: `${tag} b`, status: "read" });
    const c = await makeMessage({ message: `${tag} c`, status: "archived" });
    const idsIn = async (status: string | null) => {
      const rows = assertOk<Row[]>(await staff.client.rpc("admin_get_contact_messages", { p_status: status, p_limit: 100 }), `list ${status}`);
      return rows.filter((r) => r.message.startsWith(tag)).map((r) => r.id).sort();
    };
    assert.deepEqual(await idsIn("new"), [a]);
    assert.deepEqual(await idsIn("read"), [b]);
    assert.deepEqual(await idsIn("archived"), [c]);
    assert.deepEqual(await idsIn(null), [a, b, c].sort());
    assertDbError(await staff.client.rpc("admin_get_contact_messages", { p_status: "unread" }), "22023", "unknown state");
  });

  it("clamps the page size to 1-100 and a negative offset to 0, and pages with the offset", async () => {
    const staff = await sharedStaff();
    // 105 messages in the 'read' state, so the 100 cap can be seen (other rows in that state only add to it).
    const tag = `clamp-${Date.now()}`;
    const rows = Array.from({ length: 105 }, (_, i) => ({ email: "bulk@example.com", topic: "other", message: `${tag} ${i}`, status: "read" }));
    const { data, error } = await adminClient().from("contact_messages").insert(rows).select("id");
    assert.equal(error, null);
    madeIds.push(...data!.map((r: { id: string }) => r.id));

    const list = async (args: Record<string, unknown>) => assertOk<Row[]>(await staff.client.rpc("admin_get_contact_messages", { p_status: "read", ...args }), JSON.stringify(args));
    assert.equal((await list({ p_limit: 1000 })).length, 100, "100 is the most");
    assert.equal((await list({ p_limit: 100 })).length, 100, "exactly 100 is allowed");
    assert.equal((await list({ p_limit: 0 })).length, 1, "0 is raised to 1");
    assert.equal((await list({ p_limit: -5 })).length, 1, "a negative size is raised to 1");
    assert.equal((await list({ p_limit: 20 })).length, 20);
    const first = await list({ p_limit: 3, p_offset: 0 });
    assert.deepEqual((await list({ p_limit: 3, p_offset: -7 })).map((r) => r.id), first.map((r) => r.id), "a negative offset is 0");
    const next = await list({ p_limit: 3, p_offset: 3 });
    assert.equal(next.length, 3);
    assert.ok(next.every((r) => !first.some((f) => f.id === r.id)), "the next page has different rows");
    // Default page size is 20.
    assert.equal(assertOk<Row[]>(await staff.client.rpc("admin_get_contact_messages", { p_status: "read" }), "default size").length, 20);
  });

  it("counts follow the data: a new message raises 'new' by one, moving it changes both counts", async () => {
    const staff = await sharedStaff();
    const read = async () => {
      const row = assertOk<{ new_count: number | string; read_count: number | string; archived_count: number | string }[]>(await staff.client.rpc("admin_get_contact_counts"), "counts")[0];
      return { n: Number(row.new_count), r: Number(row.read_count), a: Number(row.archived_count) };
    };
    const before = await read();
    const id = await makeMessage();
    assert.deepEqual(await read(), { ...before, n: before.n + 1 });
    assertOk(await staff.client.rpc("admin_set_contact_status", { p_id: id, p_status: "read" }), "mark read");
    assert.deepEqual(await read(), { ...before, r: before.r + 1 });
    assertOk(await staff.client.rpc("admin_set_contact_status", { p_id: id, p_status: "archived" }), "archive");
    assert.deepEqual(await read(), { ...before, a: before.a + 1 });
  });
});

describe("what staff can change", () => {
  it("read and archived record who and when; 'new' clears both; the row is never deleted", async () => {
    const staff = await sharedStaff();
    const id = await makeMessage();

    assertOk(await staff.client.rpc("admin_set_contact_status", { p_id: id, p_status: "read" }), "mark read");
    let row = await truth(id);
    assert.equal(row?.status, "read");
    assert.equal(row?.status_changed_by, staff.id);
    assert.ok(row?.status_changed_at, "when is recorded");

    assertOk(await staff.client.rpc("admin_set_contact_status", { p_id: id, p_status: "archived" }), "archive");
    row = await truth(id);
    assert.equal(row?.status, "archived");
    assert.equal(row?.status_changed_by, staff.id);

    assertOk(await staff.client.rpc("admin_set_contact_status", { p_id: id, p_status: "new" }), "back to new");
    row = await truth(id);
    assert.equal(row?.status, "new");
    assert.equal(row?.status_changed_at, null, "'new' means untouched again");
    assert.equal(row?.status_changed_by, null);
  });

  it("moving a message to the state it is already in is harmless (a double click)", async () => {
    const staff = await sharedStaff();
    const id = await makeMessage();
    for (let i = 0; i < 2; i++) assertOk(await staff.client.rpc("admin_set_contact_status", { p_id: id, p_status: "archived" }), `archive ${i}`);
    assert.equal((await truth(id))?.status, "archived");
  });

  it("an unknown or empty state is 22023, an unknown message is P0002, and neither changes anything", async () => {
    const staff = await sharedStaff();
    const id = await makeMessage();
    for (const bad of ["unread", "", "READ", "delete"]) {
      assertDbError(await staff.client.rpc("admin_set_contact_status", { p_id: id, p_status: bad }), "22023", `state ${JSON.stringify(bad)}`);
    }
    assertDbError(await staff.client.rpc("admin_set_contact_status", { p_id: id, p_status: null }), "22023", "null state");
    assertDbError(await staff.client.rpc("admin_set_contact_status", { p_id: "00000000-0000-4000-8000-000000000000", p_status: "read" }), "P0002", "unknown message");
    assert.equal((await truth(id))?.status, "new");
  });

  it("a deleted staff account does not take the message with it: the row stays and status_changed_by becomes null", async () => {
    const staff = await createPerson();
    await makeStaff(staff);
    const id = await makeMessage();
    assertOk(await staff.client.rpc("admin_set_contact_status", { p_id: id, p_status: "read" }), "mark read");
    assert.equal((await truth(id))?.status_changed_by, staff.id);

    const { error } = await adminClient().auth.admin.deleteUser(staff.id);
    assert.equal(error, null, `delete admin: ${error?.message}`);
    const row = await truth(id);
    assert.ok(row, "the message survives its reader's account");
    assert.equal(row.status, "read");
    assert.equal(row.status_changed_by, null);
  });
});

describe("the table's CHECKs, at both sides of every limit", () => {
  const insert = (fields: NewMessage) =>
    adminClient().from("contact_messages").insert({ email: "ada@example.com", topic: "question", message: "hi", ...fields }).select("id");
  // Registers an accepted row for cleanup, then returns.
  async function accepted(fields: NewMessage, what: string) {
    const rows = assertOk<{ id: string }[]>(await insert(fields), what);
    madeIds.push(...rows.map((r) => r.id));
  }

  it("name: 100 characters pass, 101 are refused, null is allowed, an empty string is refused", async () => {
    await accepted({ name: "a".repeat(100) }, "name 100");
    await accepted({ name: null }, "name null");
    assertDbError(await insert({ name: "a".repeat(101) }), "23514", "name 101");
    assertDbError(await insert({ name: "" }), "23514", "name empty");
  });

  it("email: 254 characters pass, 255 are refused; it needs an '@' that is not the first character; 'a@' (2 characters) is too short", async () => {
    const at = (n: number) => "a".repeat(n - "@example.com".length) + "@example.com";
    await accepted({ email: at(254) }, "email 254");
    assertDbError(await insert({ email: at(255) }), "23514", "email 255");
    assertDbError(await insert({ email: "no-at-sign.example" }), "23514", "no @");
    assertDbError(await insert({ email: "@example.com" }), "23514", "@ first");
    assertDbError(await insert({ email: "a@" }), "23514", "too short");
    await accepted({ email: "a@b" }, "3 characters is the shortest");
  });

  it("topic: only the four words", async () => {
    for (const topic of ["question", "feedback", "account_help", "other"]) await accepted({ topic }, `topic ${topic}`);
    for (const topic of ["", "complaint", "Question", "other "]) assertDbError(await insert({ topic }), "23514", `topic ${JSON.stringify(topic)}`);
  });

  it("message: 1 and 3000 characters pass, 0 and 3001 are refused (whole characters: 3000 emoji pass)", async () => {
    await accepted({ message: "a" }, "message 1");
    await accepted({ message: "a".repeat(3000) }, "message 3000");
    await accepted({ message: "😀".repeat(3000) }, "3000 emoji");
    assertDbError(await insert({ message: "" }), "23514", "message 0");
    assertDbError(await insert({ message: "a".repeat(3001) }), "23514", "message 3001");
    assertDbError(await insert({ message: "😀".repeat(3001) }), "23514", "3001 emoji");
  });

  it("status: only new, read or archived; a missing status defaults to new", async () => {
    for (const status of ["new", "read", "archived"]) await accepted({ status }, `status ${status}`);
    assertDbError(await insert({ status: "deleted" }), "23514", "status deleted");
    const [row] = assertOk<{ id: string }[]>(await insert({}), "default status");
    madeIds.push(row.id);
    assert.equal((await truth(row.id))?.status, "new");
  });

  it("a missing email, topic or message is refused (NOT NULL, 23502)", async () => {
    const base = { email: "ada@example.com", topic: "question", message: "hi" };
    for (const missing of ["email", "topic", "message"] as const) {
      const fields: Record<string, unknown> = { ...base, [missing]: null };
      assertDbError(await adminClient().from("contact_messages").insert(fields), "23502", `${missing} null`);
    }
  });
});
