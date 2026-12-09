// Smoke test for the integration setup itself. Run with `npm run test:integration`.
//
// Before testing any rule we check the foundations, so that a later failure means "the app's rule is wrong"
// and not "the test setup is broken":
//   1. the SAFETY GUARD refuses anything that isn't a local address;
//   2. the `supabase status` parser and the helpers work (none of this needs the database);
//   3. the local stack is up with ALL migrations applied and the seed loaded;
//   4. the two kinds of "permission denied" can be told apart on the real database;
//   5. a user made by our helper really is what a sign-up produces, and cleanup removes exactly what it promises.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { integrationEnv, isLocalUrl } from "./helpers/env.ts";
import { connectionFromStatus, parseStatusEnv } from "./helpers/status.ts";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, removeEach, trackLogGroup } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertNoRows, assertOk, assertRlsRejected } from "./helpers/expect.ts";

// Always remove the users this file creates, even if a test fails half-way.
after(cleanupUsers);

describe("the assertion helpers (needs no database)", () => {
  // Every later test leans on these helpers, so a helper that is too forgiving would make a whole file pass for
  // the wrong reason. Here they are checked with made-up results, in both directions: they must accept the right
  // outcome AND throw for every wrong one. The two messages below are the real ones Postgres sends (see the
  // "told apart on the real database" test further down, which proves it).
  const noGrant = { data: null, error: { code: "42501", message: "permission denied for table people" } };
  const rlsRefused = { data: null, error: { code: "42501", message: 'new row violates row-level security policy for table "job_listings"' } };
  const duplicate = { data: null, error: { code: "23505", message: "duplicate key value" } };

  it("assertOk returns the data, and throws on an error (naming the code)", () => {
    assert.deepEqual(assertOk({ data: [1, 2], error: null }, "a query"), [1, 2]);
    assert.throws(() => assertOk(noGrant, "a query"), /a query: expected success, got error 42501/);
  });

  it("assertDbError accepts exactly the expected code, and rejects other codes and success", () => {
    assertDbError(duplicate, "23505", "a duplicate");
    assert.throws(() => assertDbError(duplicate, "23514", "a duplicate"), /expected error 23514, got error 23505/);
    assert.throws(() => assertDbError({ data: [], error: null }, "23505", "a duplicate"), /expected error 23505, but it succeeded/);
  });

  it("assertNoPrivilege accepts a missing grant or EXECUTE right, and rejects an RLS refusal that has the SAME code", () => {
    assertNoPrivilege(noGrant, "a read");
    assertNoPrivilege({ data: null, error: { code: "42501", message: "permission denied for function take_api_budget" } }, "a call");
    assert.throws(() => assertNoPrivilege(rlsRefused, "a write"), /not a missing privilege/);
    assert.throws(() => assertNoPrivilege(duplicate, "a write"), /expected error 42501, got error 23505/);
    assert.throws(() => assertNoPrivilege({ data: [{ id: 1 }], error: null }, "a read"), /expected error 42501, but it succeeded/);
  });

  it("assertRlsRejected accepts a row-level security refusal, and rejects a missing grant that has the SAME code", () => {
    assertRlsRejected(rlsRefused, "a write");
    assert.throws(() => assertRlsRejected(noGrant, "a write"), /not a row-level security rejection/);
    assert.throws(() => assertRlsRejected(duplicate, "a write"), /expected error 42501, got error 23505/);
    assert.throws(() => assertRlsRejected({ data: null, error: null }, "a write"), /expected error 42501, but it succeeded/);
  });

  it("assertNoRows accepts an empty or null result, and rejects rows and errors", () => {
    assertNoRows({ data: [], error: null }, "a hidden row");
    assertNoRows({ data: null, error: null }, "a hidden row");
    assert.throws(() => assertNoRows({ data: [{ id: 1 }], error: null }, "a hidden row"), /expected no rows/);
    assert.throws(() => assertNoRows({ data: { id: 1 }, error: null }, "a hidden row"), /expected no rows/); // a single object counts as a row
    assert.throws(() => assertNoRows(noGrant, "a hidden row"), /expected an empty result, got error 42501/);
  });
});

describe("removeEach (needs no database)", () => {
  // The engine of cleanup: it must keep going after a failure, and report exactly which ids failed and why.
  it("calls `remove` for every id, even after one fails, and returns only the failures", async () => {
    const called: string[] = [];
    const failures = await removeEach(["a", "b", "c", "d"], async (id) => {
      called.push(id);
      return id === "b" || id === "d" ? `could not remove ${id}` : null;
    });
    assert.deepEqual(called, ["a", "b", "c", "d"]); // it did not stop at "b"
    assert.deepEqual(failures, [
      { id: "b", message: "could not remove b" },
      { id: "d", message: "could not remove d" },
    ]);
  });

  it("counts a thrown error as a failure too, and keeps going", async () => {
    const failures = await removeEach(["a", "b"], async (id) => {
      if (id === "a") throw new Error("network down");
      return null;
    });
    assert.deepEqual(failures, [{ id: "a", message: "network down" }]);
  });

  it("returns nothing when everything was removed, or when there is nothing to remove", async () => {
    assert.deepEqual(await removeEach(["a", "b"], async () => null), []);
    assert.deepEqual(await removeEach([], async () => "never called"), []);
  });
});

describe("the safety guard (needs no database)", () => {
  it("accepts only addresses on this machine", () => {
    for (const url of ["http://127.0.0.1:54321", "http://localhost:54321", "http://[::1]:54321", "https://localhost"]) {
      assert.equal(isLocalUrl(url), true, url);
    }
  });

  it("refuses real hosts, including ones that merely CONTAIN a local name", () => {
    const refused = [
      "https://abcdefgh.supabase.co", // a hosted project
      "http://127.0.0.1.evil.test", // starts like a local address, but the host is evil.test
      "http://localhost.evil.test",
      "http://localhost@evil.test", // "localhost" is only the user name here; the real host is evil.test
      "http://192.168.1.10:54321", // another machine on the network
      "http://0.0.0.0:54321",
      "not a url",
      "",
    ];
    for (const url of refused) assert.equal(isLocalUrl(url), false, JSON.stringify(url));
  });

  it("integrationEnv refuses to run against a non-local URL, even with keys set", () => {
    assert.throws(
      () => integrationEnv({ SUPABASE_URL: "https://abcdefgh.supabase.co", SUPABASE_ANON_KEY: "a", SUPABASE_SERVICE_ROLE_KEY: "s" }),
      /not a local address/,
    );
  });

  it("integrationEnv names every setting that is missing, and says how to run the tests", () => {
    assert.throws(() => integrationEnv({}), /missing SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY\..*npm run test:integration/);
  });

  it("integrationEnv names ONLY the setting that is missing", () => {
    const url = "http://127.0.0.1:54321";
    const messageFor = (env: Record<string, string>) => {
      try {
        integrationEnv(env);
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    };
    const noService = messageFor({ SUPABASE_URL: url, SUPABASE_ANON_KEY: "a" });
    assert.match(noService, /missing SUPABASE_SERVICE_ROLE_KEY\./);
    assert.doesNotMatch(noService, /missing[^.]*SUPABASE_URL|missing[^.]*SUPABASE_ANON_KEY/);

    const noUrl = messageFor({ SUPABASE_ANON_KEY: "a", SUPABASE_SERVICE_ROLE_KEY: "s" });
    assert.match(noUrl, /missing SUPABASE_URL\./);
    assert.doesNotMatch(noUrl, /missing[^.]*SUPABASE_ANON_KEY|missing[^.]*SUPABASE_SERVICE_ROLE_KEY/);
  });

  it("integrationEnv returns the settings for a local URL", () => {
    const env = integrationEnv({ SUPABASE_URL: "http://127.0.0.1:54321", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "service" });
    assert.deepEqual(env, { url: "http://127.0.0.1:54321", anonKey: "anon", serviceRoleKey: "service" });
  });
});

describe("reading `supabase status -o env` (needs no database)", () => {
  const output = [
    'API_URL="http://127.0.0.1:54321"',
    'ANON_KEY="legacy-anon"',
    'SERVICE_ROLE_KEY="legacy-service"',
    'PUBLISHABLE_KEY="sb_publishable_x"',
    'SECRET_KEY="sb_secret_y"',
    'JWT_SECRET="has=an=equals=sign"',
    "",
    "Stopped services: [supabase_studio_notlinkedin]", // a notice, not a setting
    "NOT A SETTING",
  ].join("\n");

  it("keeps NAME=\"value\" lines, strips the quotes, and ignores everything else", () => {
    const vars = parseStatusEnv(output);
    assert.equal(vars.API_URL, "http://127.0.0.1:54321");
    assert.equal(vars.ANON_KEY, "legacy-anon");
    assert.equal(vars.JWT_SECRET, "has=an=equals=sign"); // only the FIRST "=" separates name and value
    assert.deepEqual(Object.keys(vars).sort(), ["ANON_KEY", "API_URL", "JWT_SECRET", "PUBLISHABLE_KEY", "SECRET_KEY", "SERVICE_ROLE_KEY"]);
  });

  it("also reads unquoted values", () => {
    assert.deepEqual(parseStatusEnv("API_URL=http://127.0.0.1:54321\n"), { API_URL: "http://127.0.0.1:54321" });
  });

  it("prefers the older signed keys when both styles are reported", () => {
    assert.deepEqual(connectionFromStatus(parseStatusEnv(output)), {
      url: "http://127.0.0.1:54321",
      anonKey: "legacy-anon",
      serviceRoleKey: "legacy-service",
    });
  });

  it("falls back to the newer sb_ keys when the older ones are absent", () => {
    const vars = parseStatusEnv('API_URL="http://127.0.0.1:54321"\nPUBLISHABLE_KEY="sb_publishable_x"\nSECRET_KEY="sb_secret_y"');
    assert.deepEqual(connectionFromStatus(vars), { url: "http://127.0.0.1:54321", anonKey: "sb_publishable_x", serviceRoleKey: "sb_secret_y" });
  });

  it("names what is missing, and suggests starting the stack", () => {
    assert.throws(() => connectionFromStatus({}), /API_URL, ANON_KEY[\s\S]*SERVICE_ROLE_KEY[\s\S]*npm run db:start/);
    assert.throws(() => connectionFromStatus({ API_URL: "http://127.0.0.1:54321", ANON_KEY: "a" }), /SERVICE_ROLE_KEY/);
  });
});

describe("the local stack", () => {
  // One table (or view) introduced by each migration. If any migration failed to apply, its table is missing
  // and the service role gets an error. (0001 also creates accounts, people, companies, skills...)
  const tablesByMigration: [migration: string, table: string][] = [
    ["0001_init", "accounts"],
    ["0001_init", "people"],
    ["0001_init", "work_experiences"],
    ["0003_industry_photos", "industry_images"],
    ["0005_job_postings", "job_postings"],
    ["0006_job_listings_and_candidate_matches", "job_listings"],
    ["0008_company_stock_data", "company_stock_snapshots"],
    ["0009_company_reviews", "company_reviews"],
    ["0010_stock_history_and_sentiment", "company_stock_history"],
    ["0014_api_budgets", "api_budgets"],
    ["0015_security_events", "security_events"],
    ["0015_security_events", "security_alert_rules"],
    ["0015_security_events", "security_alerts"],
    ["0016_screening_chats", "screening_sessions"],
    ["0016_screening_chats", "screening_messages"],
    ["0016_screening_chats", "shortlist_entries"],
    ["0017_chat_messages", "chat_messages"],
  ];

  it("has the tables of every migration (so every migration applied)", async () => {
    for (const [migration, table] of tablesByMigration) {
      const result = await adminClient().from(table).select("*").limit(1);
      assertOk(result, `table ${table} (from ${migration})`);
    }
  });

  it("applied migration 0013 too: work_experiences no longer has a company_id column", async () => {
    // 0013 drops that column so a review can't be linked to a person through their jobs. Asking for it must fail
    // with "undefined column" (42703), which also proves we are testing the LATEST schema, not an older one.
    const result = await adminClient().from("work_experiences").select("company_id").limit(1);
    assert.equal(result.error?.code, "42703", `expected undefined column, got ${JSON.stringify(result.error)}`);
  });

  it("has the 'avatars' storage bucket from migration 0004", async () => {
    const buckets = assertOk<{ id: string }[]>(await adminClient().storage.listBuckets(), "listing buckets");
    assert.ok(buckets.some((b) => b.id === "avatars"), `buckets: ${buckets.map((b) => b.id).join(", ")}`);
  });

  it("has the starting alert rules from migrations 0015 (nine) and 0018 (three sign-in-code rules)", async () => {
    // The names come from the migration. (Rules can be added or tuned later, so the check is "these are present".)
    const expected = [
      "access_denied_spike",
      "brute_force_account",
      "brute_force_source",
      "budget_exhausted",
      "candidate_harvest",
      "company_mapping_churn",
      "otp_brute_force_account",
      "otp_brute_force_source",
      "otp_send_flood",
      "outside_api_failures",
      "server_error_spike",
      "signup_burst",
    ];
    const rules = assertOk<{ rule: string }[]>(await adminClient().from("security_alert_rules").select("rule"), "reading the alert rules");
    const present = rules.map((r) => r.rule);
    for (const rule of expected) assert.ok(present.includes(rule), `alert rule "${rule}" is missing (found: ${present.join(", ")})`);
  });

  it("loaded the seed data (the four demo companies exist)", async () => {
    const accounts = assertOk<{ handle: string; account_type: string }[]>(
      await adminClient().from("accounts").select("handle, account_type").in("handle", ["nvidia", "adobe", "berkshire-hathaway", "vodafone"]),
      "reading the seeded companies",
    );
    assert.deepEqual(accounts.map((a) => a.handle).sort(), ["adobe", "berkshire-hathaway", "nvidia", "vodafone"]);
    assert.ok(accounts.every((a) => a.account_type === "company"));
  });

  it("keeps strangers out: an anonymous client may not read accounts", async () => {
    assertNoPrivilege(await anonClient().from("accounts").select("id").limit(1), "anonymous read of accounts");
  });
});

describe("the two kinds of 'permission denied' on the real database", () => {
  // Both come back with code 42501, but they guard different things (see helpers/expect.ts). This proves, against
  // the real database, that the two helpers really do tell them apart: each accepts its own kind and REJECTS the
  // other, so a test can't pass because the wrong layer happened to say no.
  it("a missing table grant and a missing function EXECUTE right are 'no privilege'", async () => {
    const person = await createPerson();
    const readOnlyTable = await anonClient().from("accounts").select("id").limit(1);
    assertNoPrivilege(readOnlyTable, "anonymous read of accounts");
    assert.throws(() => assertRlsRejected(readOnlyTable, "anonymous read of accounts"), /not a row-level security rejection/);

    const serviceOnlyFunction = await person.client.rpc("take_api_budget", { p_key: "x", p_cost: 1, p_limit: 1, p_window_seconds: 60 });
    assertNoPrivilege(serviceOnlyFunction, "a user calling a service-only function");
  });

  it("a row-level security policy refusing a write is 'RLS rejected', not 'no privilege'", async () => {
    const owner = await createCompany();
    const other = await createCompany();
    // `owner` may insert into job_listings (it has the privilege), but the policy only lets it add a listing for ITSELF.
    const forSomeoneElse = await owner.client.from("job_listings").insert({ company_id: other.id, title: "Spam", description: "Not mine" });
    assertRlsRejected(forSomeoneElse, "a company adding a listing for another company");
    assert.throws(() => assertNoPrivilege(forSomeoneElse, "a company adding a listing for another company"), /not a missing privilege/);
  });
});

describe("the test-user helper", () => {
  it("makes a person exactly as a real sign-up does (the trigger creates the account and person rows)", async () => {
    const person = await createPerson("Smoke Person");
    const admin = adminClient();

    const account = assertOk(await admin.from("accounts").select("*").eq("id", person.id).single(), "reading the new account");
    assert.equal(account.account_type, "person");
    assert.equal(account.handle, person.handle);
    assert.equal(account.display_name, "Smoke Person");
    assert.equal(account.avatar_url, null);

    // The private flags exist and start OFF. (A user can't read them; the service role can.)
    const row = assertOk(await admin.from("people").select("is_job_seeking, open_to_matches").eq("account_id", person.id).single(), "reading the new person");
    assert.deepEqual(row, { is_job_seeking: false, open_to_matches: false });
  });

  it("makes a company, whose name starts as its display name", async () => {
    const company = await createCompany("Smoke Corp");
    const row = assertOk(await adminClient().from("companies").select("name").eq("account_id", company.id).single(), "reading the new company");
    assert.equal(row.name, "Smoke Corp");
  });

  it("returns a client that acts as that user (it can read its own account through the real rules)", async () => {
    const person = await createPerson();
    const own = assertOk(await person.client.from("accounts").select("id, handle").eq("id", person.id).single(), "the user reading their own account");
    assert.deepEqual(own, { id: person.id, handle: person.handle });
  });

  it("cleanup removes the users and everything attached to them, and can be called twice", async () => {
    const person = await createPerson();
    const company = await createCompany();
    await cleanupUsers();
    await cleanupUsers(); // the second call has nothing to do and must not fail

    const admin = adminClient();
    for (const user of [person, company]) {
      const accounts = assertOk(await admin.from("accounts").select("id").eq("id", user.id), "looking for a deleted account");
      assert.equal(accounts.length, 0, `${user.kind} account should be gone`);
      const people = assertOk(await admin.from("people").select("account_id").eq("account_id", user.id), "looking for a deleted person");
      const companies = assertOk(await admin.from("companies").select("account_id").eq("account_id", user.id), "looking for a deleted company");
      assert.equal(people.length + companies.length, 0, `${user.kind}'s person/company row should be gone`);
      const { data } = await admin.auth.admin.getUserById(user.id);
      assert.equal(data.user, null, `${user.kind}'s login should be gone`);
    }
  });

  it("cleanup treats a user that is already gone as removed (a test may delete its own user)", async () => {
    const person = await createPerson();
    const { error } = await adminClient().auth.admin.deleteUser(person.id); // the test removes the user itself
    assert.equal(error, null);
    await cleanupUsers(); // must not throw "user not found"
    await cleanupUsers();
  });

  it("cleanup also removes the security log rows and alerts it promises to, and leaves unrelated ones alone", async () => {
    const admin = adminClient();
    const person = await createPerson();
    // Events with no actor are grouped by a fingerprint or a subject: a test registers the value it used.
    const tag = () => randomBytes(16).toString("hex");
    const [ipTag, emailTag, subjectTag, controlSubject] = [tag(), tag(), tag(), tag()];
    for (const value of [ipTag, emailTag, subjectTag]) trackLogGroup(value);

    // What cleanup must remove:
    assertOk(await admin.from("security_events").insert({ event_type: "access.denied", severity: "warn", actor_id: person.id }), "event by actor");
    assertOk(await admin.from("security_events").insert({ event_type: "auth.signin_failed", severity: "warn", ip_hash: ipTag }), "event by ip fingerprint");
    assertOk(await admin.from("security_events").insert({ event_type: "auth.signin_failed", severity: "warn", email_hash: emailTag }), "event by email fingerprint");
    assertOk(await admin.from("security_events").insert({ event_type: "budget.shared_exhausted", severity: "warn", subject: subjectTag }), "event by subject");
    const now = new Date().toISOString();
    const alert = (rule: string, groupValue: string) => ({ rule, environment: "development", group_value: groupValue, severity: "warn", peak_count: 5, first_seen: now, last_seen: now });
    assertOk(await admin.from("security_alerts").insert(alert("access_denied_spike", person.id)), "alert for the user");
    assertOk(await admin.from("security_alerts").insert(alert("brute_force_source", ipTag)), "alert for the fingerprint");
    // A control row that belongs to nobody the test created: cleanup must NOT touch it.
    assertOk(await admin.from("security_events").insert({ event_type: "budget.shared_exhausted", severity: "warn", subject: controlSubject }), "control event");

    await cleanupUsers();

    const count = async (table: string, column: string, value: string) =>
      assertOk<unknown[]>(await admin.from(table).select("*").eq(column, value), `looking in ${table}`).length;
    assert.equal(await count("security_events", "actor_id", person.id), 0, "the user's events should be gone");
    assert.equal(await count("security_events", "ip_hash", ipTag), 0, "events with a tracked ip fingerprint should be gone");
    assert.equal(await count("security_events", "email_hash", emailTag), 0, "events with a tracked email fingerprint should be gone");
    assert.equal(await count("security_events", "subject", subjectTag), 0, "events with a tracked subject should be gone");
    assert.equal(await count("security_alerts", "group_value", person.id), 0, "the user's alerts should be gone");
    assert.equal(await count("security_alerts", "group_value", ipTag), 0, "alerts for a tracked value should be gone");
    assert.equal(await count("security_events", "subject", controlSubject), 1, "an unrelated event must survive cleanup");

    // Remove the control row ourselves, so this test leaves nothing behind either.
    assertOk(await admin.from("security_events").delete().eq("subject", controlSubject), "removing the control event");
  });
});
