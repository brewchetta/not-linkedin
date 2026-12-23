// Integration tests for migration 0063: OAuth 2.1 sign-in for the board's MCP server (`workboard_oauth_clients`,
// `workboard_oauth_codes`, `workboard_oauth_grants`, and the register / code / exchange / refresh / revoke functions).
// Run with `npm run test:integration -- workboard-oauth` (needs the local Supabase stack, see CLAUDE.md "Testing").
// NEVER run against the hosted project: dev and production share one hosted database.
//
// THE PROMISES TESTED HERE
//   1. Who may call what: registering, swapping codes and refreshing are the SERVICE ROLE's alone (as in the app's
//      /api/oauth/* routes, the service role is the caller here by design, not a fixture); a signed-in member can
//      only look up a client, make a code for THEMSELVES and revoke their OWN grants; a visitor can do nothing.
//   2. The whole flow: register, allow, swap the code (PKCE checked), use the access token on the board, refresh
//      (the old refresh token dies at once), and the grant listed for its owner without its secret.
//   3. Refusals are one answer (`invalid_grant`): a wrong verifier, another client or redirect URI, an expired
//      code, a disabled account. A code used twice revokes what its first use made.
//   4. Read-only consent gives a read-only token; revoking a grant stops its access tokens at once.
//   5. Caps: 20 live grants; an app's hourly access tokens don't count toward the 10 personal tokens.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createCompany, createPerson, type TestUser } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";

after(cleanupUsers);

const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const LOOPBACK = "http://localhost/callback";
type Answer = { access_token?: string; refresh_token?: string; scope?: string; expires_in?: number; error?: string };

// A PKCE pair, computed here with Node's crypto (not by the code under test): verifier and its S256 challenge.
function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

const register = async (name = "Claude", uris = [CLAUDE, LOOPBACK]): Promise<string> =>
  assertOk<string>(await adminClient().rpc("workboard_oauth_register", { p_client_name: name, p_redirect_uris: uris }), "register");

const allow = async (user: TestUser, client: string, redirect: string, challenge: string, canWrite = true): Promise<string> =>
  assertOk<string>(
    await user.client.rpc("create_workboard_oauth_code", { p_client_id: client, p_redirect_uri: redirect, p_code_challenge: challenge, p_can_write: canWrite }),
    "allow",
  );

const exchange = async (code: string, client: string, redirect: string, verifier: string): Promise<Answer> =>
  assertOk<Answer>(await adminClient().rpc("workboard_oauth_exchange", { p_code: code, p_client_id: client, p_redirect_uri: redirect, p_verifier: verifier }), "exchange");

const refresh = async (token: string, client: string): Promise<Answer> =>
  assertOk<Answer>(await adminClient().rpc("workboard_oauth_refresh", { p_refresh: token, p_client_id: client }), "refresh");

// What /api/mcp asks first with any token.
const check = (token: string) => adminClient().rpc("workboard_mcp", { p_token: token, p_op: "check", p_args: {} });

// A connected app for `user`: register, allow, swap. Returns the client id and the token answer.
async function connect(user: TestUser, canWrite = true): Promise<{ client: string; answer: Answer }> {
  const client = await register();
  const { verifier, challenge } = pkce();
  const code = await allow(user, client, "http://localhost:51234/callback", challenge, canWrite);
  return { client, answer: await exchange(code, client, "http://localhost:51234/callback", verifier) };
}

describe("who may call what", () => {
  it("members and visitors can't register, swap codes or refresh", async () => {
    const person = await createPerson();
    for (const client of [person.client, anonClient()]) {
      assertNoPrivilege(await client.rpc("workboard_oauth_register", { p_client_name: "x", p_redirect_uris: [CLAUDE] }), "register");
      assertNoPrivilege(await client.rpc("workboard_oauth_exchange", { p_code: "x", p_client_id: "x", p_redirect_uri: CLAUDE, p_verifier: "x" }), "exchange");
      assertNoPrivilege(await client.rpc("workboard_oauth_refresh", { p_refresh: "x", p_client_id: "x" }), "refresh");
    }
  });

  it("visitors can't look up clients, make codes or revoke; nobody reads codes, clients or refresh hashes", async () => {
    const person = await createPerson();
    const client = await register();
    assertNoPrivilege(await anonClient().rpc("get_workboard_oauth_client", { p_client_id: client }), "visitor looks up");
    assertNoPrivilege(await anonClient().rpc("create_workboard_oauth_code", { p_client_id: client, p_redirect_uri: CLAUDE, p_code_challenge: pkce().challenge, p_can_write: true }), "visitor allows");
    assertNoPrivilege(await anonClient().rpc("revoke_workboard_oauth_grant", { p_id: "00000000-0000-4000-8000-000000000000" }), "visitor revokes");
    assertNoPrivilege(await person.client.from("workboard_oauth_clients").select("client_id"), "read clients");
    assertNoPrivilege(await person.client.from("workboard_oauth_codes").select("code_hash"), "read codes");
    assertNoPrivilege(await person.client.from("workboard_oauth_grants").select("refresh_hash"), "read refresh hash");
    assertNoPrivilege(await person.client.from("workboard_oauth_grants").update({ can_write: true }).eq("owner_id", person.id), "write grants");
  });

  it("registration refuses bad redirect URIs and a name the language screen blocks", async () => {
    for (const uris of [["http://evil.example/cb"], ["https://user@evil.example/cb"], ["https://ok.example/cb#x"], []]) {
      assertDbError(await adminClient().rpc("workboard_oauth_register", { p_client_name: "x", p_redirect_uris: uris }), "22023", JSON.stringify(uris));
    }
    const { data: term } = await adminClient().from("blocked_terms").select("term").eq("enabled", true).limit(1).maybeSingle();
    if (term?.term) assertDbError(await adminClient().rpc("workboard_oauth_register", { p_client_name: `App ${term.term}`, p_redirect_uris: [CLAUDE] }), "22023", "screened name");
  });
});

describe("the flow", () => {
  it("register, allow, swap, use, refresh with rotation; the owner sees the app but not its secret", async () => {
    const person = await createPerson();
    const client = await register("Claude", [CLAUDE, LOOPBACK]);
    assert.deepEqual(assertOk(await person.client.rpc("get_workboard_oauth_client", { p_client_id: client }), "look up"), {
      client_name: "Claude",
      redirect_uris: [CLAUDE, LOOPBACK],
    });

    const { verifier, challenge } = pkce();
    // Claude Code listens on a random port: a loopback redirect matches whatever the port.
    const code = await allow(person, client, "http://localhost:53124/callback", challenge);
    assert.match(code, /^nlwa_[A-Za-z0-9_-]{43}$/);
    const answer = await exchange(code, client, "http://localhost:53124/callback", verifier);
    assert.equal(answer.scope, "board:read board:write");
    assert.equal(answer.expires_in, 3600);
    assert.match(answer.access_token!, /^nlwb_/);
    assert.match(answer.refresh_token!, /^nlwr_/);
    assert.deepEqual(assertOk(await check(answer.access_token!), "use"), { owner: person.id, can_write: true });

    const next = await refresh(answer.refresh_token!, client);
    assert.notEqual(next.refresh_token, answer.refresh_token);
    assert.deepEqual(assertOk(await check(next.access_token!), "use new"), { owner: person.id, can_write: true });
    assert.deepEqual(await refresh(answer.refresh_token!, client), { error: "invalid_grant" }); // rotated away
    // The earlier access token still works until its hour is up (a request on its way doesn't fail).
    assertOk(await check(answer.access_token!), "old access token");

    const grants = assertOk<Record<string, unknown>[]>(await person.client.from("workboard_oauth_grants").select("client_name, can_write, revoked_at"), "own grants");
    assert.deepEqual(grants, [{ client_name: "Claude", can_write: true, revoked_at: null }]);
  });

  it("read-only consent gives a read-only token", async () => {
    const person = await createPerson();
    const { answer } = await connect(person, false);
    assert.equal(answer.scope, "board:read");
    assert.deepEqual(assertOk(await check(answer.access_token!), "check"), { owner: person.id, can_write: false });
    const write = await adminClient().rpc("workboard_mcp", { p_token: answer.access_token, p_op: "setup", p_args: {} });
    assertDbError(write, "42501", "write with read-only");
  });
});

describe("refusals", () => {
  it("a code only works once, for its client, redirect URI and verifier, within 10 minutes", async () => {
    const person = await createPerson();
    const client = await register();
    const other = await register("Other");
    const refused = { error: "invalid_grant" };

    // Each case gets everything right except the one thing named, so that thing alone is what's refused.
    for (const [what, swap] of [
      ["wrong verifier", (c: string) => exchange(c, client, CLAUDE, pkce().verifier)],
      ["another client", (c: string, v: string) => exchange(c, other, CLAUDE, v)],
      ["another redirect", (c: string, v: string) => exchange(c, client, LOOPBACK, v)],
    ] as const) {
      const { verifier, challenge } = pkce();
      const code = await allow(person, client, CLAUDE, challenge);
      assert.deepEqual(await swap(code, verifier), refused, what);
      // The refusal spent the code: even the right answer is refused now.
      assert.deepEqual(await exchange(code, client, CLAUDE, verifier), refused, `${what}, then right`);
    }

    const { verifier, challenge } = pkce();
    const code = await allow(person, client, CLAUDE, challenge);
    // Backdate rather than wait (fixture write).
    assertOk(await adminClient().from("workboard_oauth_codes").update({ expires_at: "2020-01-01" }).eq("owner_id", person.id).is("used_at", null), "expire");
    assert.deepEqual(await exchange(code, client, CLAUDE, verifier), refused, "expired");
    assert.deepEqual(await exchange("nlwa_" + "A".repeat(43), client, CLAUDE, verifier), refused, "made up");
  });

  it("a code used twice revokes what its first use made", async () => {
    const person = await createPerson();
    const client = await register();
    const { verifier, challenge } = pkce();
    const code = await allow(person, client, CLAUDE, challenge);
    const first = await exchange(code, client, CLAUDE, verifier);
    assertOk(await check(first.access_token!), "works");
    assert.deepEqual(await exchange(code, client, CLAUDE, verifier), { error: "invalid_grant" });
    assertDbError(await check(first.access_token!), "42501", "access token after replay");
    assert.deepEqual(await refresh(first.refresh_token!, client), { error: "invalid_grant" });
  });

  it("the member can only make codes for registered redirect URIs, and with a well-formed challenge", async () => {
    const person = await createPerson();
    const client = await register("Claude", [CLAUDE]);
    const bad = (redirect: string, challenge: string) =>
      person.client.rpc("create_workboard_oauth_code", { p_client_id: client, p_redirect_uri: redirect, p_code_challenge: challenge, p_can_write: true });
    assertDbError(await bad("https://claude.ai/api/mcp/other", pkce().challenge), "22023", "unregistered redirect");
    assertDbError(await bad("http://localhost:5/callback", pkce().challenge), "22023", "loopback not registered");
    assertDbError(await bad(CLAUDE, "short"), "22023", "bad challenge");
    assertDbError(await person.client.rpc("create_workboard_oauth_code", { p_client_id: "nlwc_" + "A".repeat(43), p_redirect_uri: CLAUDE, p_code_challenge: pkce().challenge, p_can_write: true }), "22023", "no such client");
  });

  it("a disabled account's refresh token stops working", async () => {
    const person = await createPerson();
    const { client, answer } = await connect(person);
    assertOk(await adminClient().from("account_disables").insert({ account_id: person.id, reason: "test" }), "disable");
    assert.deepEqual(await refresh(answer.refresh_token!, client), { error: "invalid_grant" });
    assertDbError(await check(answer.access_token!), "42501", "access token");
  });
});

describe("the owner's connected apps", () => {
  it("revoking a grant stops its access and refresh tokens at once; nobody else can revoke it", async () => {
    const person = await createPerson();
    const stranger = await createCompany();
    const { client, answer } = await connect(person);
    const [{ id }] = assertOk<{ id: string }[]>(await person.client.from("workboard_oauth_grants").select("id"), "grant id");
    assert.equal(assertOk<boolean>(await stranger.client.rpc("revoke_workboard_oauth_grant", { p_id: id }), "stranger revokes"), false);
    assertOk(await check(answer.access_token!), "still works");
    assert.deepEqual(assertOk(await stranger.client.from("workboard_oauth_grants").select("id"), "stranger lists"), []);

    assert.equal(assertOk<boolean>(await person.client.rpc("revoke_workboard_oauth_grant", { p_id: id }), "revoke"), true);
    assert.equal(assertOk<boolean>(await person.client.rpc("revoke_workboard_oauth_grant", { p_id: id }), "again"), false);
    assertDbError(await check(answer.access_token!), "42501", "access after revoke");
    assert.deepEqual(await refresh(answer.refresh_token!, client), { error: "invalid_grant" });
  });

  it("20 live grants at most; an app's access tokens don't count toward the 10 personal tokens", async () => {
    const person = await createPerson();
    const client = await register();
    for (let i = 0; i < 20; i++) {
      const { verifier, challenge } = pkce();
      await exchange(await allow(person, client, CLAUDE, challenge), client, CLAUDE, verifier);
    }
    assertDbError(
      await person.client.rpc("create_workboard_oauth_code", { p_client_id: client, p_redirect_uri: CLAUDE, p_code_challenge: pkce().challenge, p_can_write: true }),
      "54000",
      "21st app",
    );
    // 20 app access tokens exist, yet 10 personal tokens can still be made.
    for (let i = 0; i < 10; i++) {
      assertOk(await person.client.rpc("create_workboard_token", { p_label: `t${i}`, p_can_write: false, p_days: 7 }), `personal ${i}`);
    }
    assertDbError(await person.client.rpc("create_workboard_token", { p_label: "t10", p_can_write: false, p_days: 7 }), "54000", "11th personal");
  });

  it("deleting an account deletes its grants and codes", async () => {
    const person = await createPerson();
    await connect(person);
    assertOk(await adminClient().auth.admin.deleteUser(person.id), "delete user");
    assert.deepEqual(assertOk(await adminClient().from("workboard_oauth_grants").select("id").eq("owner_id", person.id), "grants left"), []);
    assert.deepEqual(assertOk(await adminClient().from("workboard_oauth_codes").select("owner_id").eq("owner_id", person.id), "codes left"), []);
  });
});
