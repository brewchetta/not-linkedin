// Integration tests for "Email me a code" (email one-time-password) sign-in and migration 0018's alert rules.
// Run with `npm run test:integration -- otp`.
//
// WHAT IS (AND ISN'T) TESTED HERE
// The Server Actions in src/app/otp-actions.ts need Next's runtime, so they can't run here. What CAN be tested is
// everything underneath them, through the same HTTP APIs the actions (and an attacker) use:
//   * the real code login: a valid code gives a session for exactly that user, once;
//   * who may NOT log in this way (wrong code, another user's code, an email with no account);
//   * that asking Supabase's own sender for a code for an unknown email creates no account (`shouldCreateUser: false`),
//     and the account lookup (`login_account_exists`, migration 0019) our action runs before asking for a code;
//   * the security log: the three new alert rules, at, and one below, their thresholds.
//
// WHERE THE CODE COMES FROM
// The app asks Supabase for a code with the ADMIN API (`generateLink`, which returns the one-time code without
// sending any email) and emails it itself through Resend, so the tests do the same first half and then check the code
// exactly as the app does (`verifyOtp` with type "email"). The EMAIL half (Resend) needs the real service and is
// covered by unit tests with a stubbed `fetch` (src/lib/login-email.test.ts); the Server Action that joins the two
// needs Next's runtime and is checked by hand.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createPerson, trackLogGroup } from "./helpers/users.ts";
import { assertNoPrivilege, assertOk } from "./helpers/expect.ts";

after(cleanupUsers);

// A fresh one-time code for an existing user, without sending an email.
async function codeFor(email: string): Promise<string> {
  const { data, error } = await adminClient().auth.admin.generateLink({ type: "magiclink", email });
  assert.equal(error, null, `generating a code: ${error?.message}`);
  const code = data.properties?.email_otp;
  assert.match(code ?? "", /^\d{8}$/, "Supabase should return an 8-digit code (auth.email.otp_length in supabase/config.jsonc)");
  return code as string;
}

// Finds an auth user by email (the auth tables are not exposed through the REST API, so we use the admin API).
async function userWithEmail(email: string) {
  const { data, error } = await adminClient().auth.admin.listUsers({ perPage: 1000 });
  assert.equal(error, null, `listing users: ${error?.message}`);
  return data.users.find((u) => u.email === email.toLowerCase()) ?? null;
}

describe("signing in with an emailed code", () => {
  it("the right code gives a session for exactly that user: a wrong code is refused first, and a code works only once", async () => {
    const user = await createPerson();
    const code = await codeFor(user.email);
    const visitor = anonClient(); // a stranger's browser: no session

    // A wrong code must not log anyone in. ("000000" can't be the real one unless we're extremely unlucky; if the
    // real code happened to be 000000 the test would be wrong, so pick another wrong value in that case.)
    const wrongCode = code === "000000" ? "111111" : "000000";
    const wrong = await visitor.auth.verifyOtp({ email: user.email, token: wrongCode, type: "email" });
    assert.ok(wrong.error, "a wrong code must be refused");
    assert.equal(wrong.data.session, null);

    // The right code signs in AS THAT USER.
    const right = await visitor.auth.verifyOtp({ email: user.email, token: code, type: "email" });
    assert.equal(right.error, null, `the right code: ${right.error?.message}`);
    assert.equal(right.data.user?.id, user.id, "the session must belong to the owner of the email");

    // The session is a real one: it reads this user's own account through the normal API.
    const account = assertOk<{ id: string }[]>(await visitor.from("accounts").select("id").eq("id", user.id), "reading my own account");
    assert.equal(account.length, 1);

    // The same code again (a second visitor who saw it over a shoulder, or a replay) must not work.
    const replay = await anonClient().auth.verifyOtp({ email: user.email, token: code, type: "email" });
    assert.ok(replay.error, "a code must work only once");
    assert.equal(replay.data.session, null);
  });

  it("one user's code does not sign anyone in as another user", async () => {
    const alice = await createPerson();
    const bob = await createPerson();
    const aliceCode = await codeFor(alice.email);

    const attack = await anonClient().auth.verifyOtp({ email: bob.email, token: aliceCode, type: "email" });
    assert.ok(attack.error, "alice's code must not work for bob's email");
    assert.equal(attack.data.session, null);

    // ...and it is still good for alice (a failed attempt on bob didn't use it up).
    const own = await anonClient().auth.verifyOtp({ email: alice.email, token: aliceCode, type: "email" });
    assert.equal(own.error, null, `alice's own code: ${own.error?.message}`);
    assert.equal(own.data.user?.id, alice.id);
  });

  it("asking for a code for an email with no account is refused and creates no account (shouldCreateUser: false)", async () => {
    const unknown = `it-nobody-${randomBytes(4).toString("hex")}@integration.test`;
    const sent = await anonClient().auth.signInWithOtp({ email: unknown, options: { shouldCreateUser: false } });
    assert.ok(sent.error, "an unknown email must not get a code (the app hides this error and shows the same screen)");
    assert.equal(await userWithEmail(unknown), null, "no account may have been created");
  });

  it("checking a code for an email with no account fails", async () => {
    const unknown = `it-nobody-${randomBytes(4).toString("hex")}@integration.test`;
    const result = await anonClient().auth.verifyOtp({ email: unknown, token: "123456", type: "email" });
    assert.ok(result.error, "no account, no session");
    assert.equal(result.data.session, null);
    assert.equal(await userWithEmail(unknown), null, "checking a code must not create an account either");
  });

  it("password sign-in still works for a user who also uses codes (the two are independent)", async () => {
    const user = await createPerson(); // createPerson signs in with the password
    const code = await codeFor(user.email);
    const viaCode = await anonClient().auth.verifyOtp({ email: user.email, token: code, type: "email" });
    assert.equal(viaCode.error, null);
    const viaPassword = await anonClient().auth.signInWithPassword({ email: user.email, password: user.password });
    assert.equal(viaPassword.error, null, `password sign-in after a code sign-in: ${viaPassword.error?.message}`);
    assert.equal(viaPassword.data.user?.id, user.id);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// migration 0019: the yes/no lookup our server uses BEFORE asking Supabase for a code. It matters because the
// admin API's `generateLink` CREATES an account for an unknown email, and "Email me a code" must never do that.
describe("login_account_exists (migration 0019)", () => {
  const exists = async (email: string) =>
    assertOk<boolean>(await adminClient().rpc("login_account_exists", { p_email: email }), `looking up ${email}`);

  it("says yes for a real account, whatever the capitals or stray spaces typed around the email", async () => {
    const user = await createPerson();
    assert.equal(await exists(user.email), true);
    assert.equal(await exists(user.email.toUpperCase()), true, "capitals");
    assert.equal(await exists(`  ${user.email}  `), true, "spaces");
  });

  it("says no for an email with no account, and looking it up creates nothing", async () => {
    const unknown = `it-nobody-${randomBytes(4).toString("hex")}@integration.test`;
    assert.equal(await exists(unknown), false);
    assert.equal(await userWithEmail(unknown), null, "a lookup must not create an account");
  });

  it("is closed to everyone but the server: a stranger and a signed-in user are both refused (it would be an account-existence oracle)", async () => {
    const user = await createPerson();
    assertNoPrivilege(await anonClient().rpc("login_account_exists", { p_email: user.email }), "a stranger calling the lookup");
    assertNoPrivilege(await user.client.rpc("login_account_exists", { p_email: user.email }), "a signed-in user calling the lookup");
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The security log. We write events the way src/lib/security-events.ts does (with the service role) and run the
// detector, then look at the alerts. Each rule is tested one event BELOW its threshold (no alert) and AT it (alert).
// The pg_cron job that runs the detector every 5 minutes is paused by the test runner, so nothing else interferes.
describe("the security log and the sign-in-code alert rules (migration 0018)", () => {
  // A random fingerprint, registered so cleanup removes the events and alerts it creates.
  const fingerprint = () => {
    const value = randomBytes(16).toString("hex");
    trackLogGroup(value);
    return value;
  };

  type Column = "email_hash" | "ip_hash";
  const insertEvents = async (column: Column, group: string, types: string[]) => {
    const rows = types.map((event_type) => ({ environment: "test", event_type, severity: "warn", [column]: group }));
    assertOk(await adminClient().from("security_events").insert(rows), `inserting ${rows.length} events`);
  };
  const detect = async () => assertOk<number>(await adminClient().rpc("detect_security_alerts"), "running the detector");
  const alertsFor = async (rule: string, group: string) =>
    assertOk<{ rule: string; peak_count: number; severity: string }[]>(
      await adminClient().from("security_alerts").select("rule, peak_count, severity").eq("rule", rule).eq("group_value", group),
      "reading alerts",
    );
  const repeat = (type: string, n: number) => Array.from({ length: n }, () => type);

  it("the log is closed to users: they can neither read nor write it", async () => {
    const user = await createPerson();
    assertNoPrivilege(await user.client.from("security_events").select("event_type").limit(1), "a user reading the log");
    assertNoPrivilege(await user.client.from("security_events").insert({ event_type: "auth.otp_failed" }), "a user writing the log");
  });

  it("otp_brute_force_account: 9 failed or refused attempts for one email are quiet, the 10th raises a critical alert", async () => {
    const hash = fingerprint();
    // 5 failed + 4 rate limited = 9 events: one below the threshold of 10.
    await insertEvents("email_hash", hash, [...repeat("auth.otp_failed", 5), ...repeat("auth.otp_rate_limited", 4)]);
    await detect();
    assert.equal((await alertsFor("otp_brute_force_account", hash)).length, 0, "9 events must not alert");

    await insertEvents("email_hash", hash, ["auth.otp_rate_limited"]); // the 10th: both event types count
    await detect();
    const alerts = await alertsFor("otp_brute_force_account", hash);
    assert.equal(alerts.length, 1, "the 10th event must raise one alert");
    assert.equal(alerts[0].peak_count, 10);
    assert.equal(alerts[0].severity, "critical");
  });

  it("otp_brute_force_source: 29 failed attempts from one place are quiet, the 30th raises a critical alert", async () => {
    const ip = fingerprint();
    await insertEvents("ip_hash", ip, repeat("auth.otp_failed", 29));
    await detect();
    assert.equal((await alertsFor("otp_brute_force_source", ip)).length, 0, "29 events must not alert");

    await insertEvents("ip_hash", ip, ["auth.otp_failed"]);
    await detect();
    const alerts = await alertsFor("otp_brute_force_source", ip);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].peak_count, 30);
    assert.equal(alerts[0].severity, "critical");
  });

  it("otp_send_flood: 7 codes emailed for requests from one place are quiet, the 8th raises a warning", async () => {
    const ip = fingerprint();
    await insertEvents("ip_hash", ip, repeat("auth.otp_sent", 7));
    await detect();
    assert.equal((await alertsFor("otp_send_flood", ip)).length, 0, "7 sent codes must not alert");

    await insertEvents("ip_hash", ip, ["auth.otp_sent"]);
    await detect();
    const alerts = await alertsFor("otp_send_flood", ip);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].peak_count, 8);
    assert.equal(alerts[0].severity, "warn");
  });

  it("the code rules do not count password sign-in events, and the password rules do not count code events", async () => {
    // 10 failed PASSWORD sign-ins for one email: the code rule (same threshold) must ignore them.
    const email = fingerprint();
    await insertEvents("email_hash", email, repeat("auth.signin_failed", 10));
    await detect();
    assert.equal((await alertsFor("otp_brute_force_account", email)).length, 0, "password failures are not code failures");
    assert.equal((await alertsFor("brute_force_account", email)).length, 1, "but the password rule still fires on them (setup check)");

    // 30 failed CODE attempts from one place (exactly the password rule's threshold) must not trip the password rule.
    const ip = fingerprint();
    await insertEvents("ip_hash", ip, repeat("auth.otp_failed", 30));
    await detect();
    assert.equal((await alertsFor("brute_force_source", ip)).length, 0, "code failures are not password failures");
    assert.equal((await alertsFor("otp_brute_force_source", ip)).length, 1, "but the code rule fires on them (setup check)");
  });
});
