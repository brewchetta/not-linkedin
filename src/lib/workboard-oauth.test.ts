// Tests for workboard-oauth.ts (OAuth 2.1 sign-in for the board's MCP server, migration 0063): the discovery
// documents Claude reads, redirect URIs on both sides of every rule (loopback ports, user@ hosts, fragments),
// registration, the authorization and token requests and why each is refused, the return path after signing
// in (no open redirects), and drift tests that read 0063 so these rules can't slip away from the database's.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  AUTHORIZE_ERRORS,
  AUTHORIZE_PATH,
  CHALLENGE_PATTERN,
  CLIENT_ID_PATTERN,
  DEFAULT_CLIENT_NAME,
  MAX_CLIENT_NAME,
  RETURN_COOKIE_SECONDS,
  SCOPES,
  authorizationServerMetadata,
  bearerChallenge,
  isRedirectUri,
  isTokenAnswer,
  mcpResource,
  parseAuthorizeRequest,
  parseRegistration,
  parseTokenRequest,
  protectedResourceMetadata,
  redirectMatches,
  redirectWith,
  registrationResponse,
  requestOrigin,
  resourceMetadataUrl,
  safeReturnPath,
  siteOrigin,
} from "./workboard-oauth.ts";

const sql = readFileSync(new URL("../../supabase/migrations/0063_workboard_oauth.sql", import.meta.url), "utf8");

const ORIGIN = "https://notlinkedin.example";
const MCP = "https://notlinkedin.example/api/mcp";
// Well-formed secrets, written out by hand (prefix + 43 URL-safe characters).
const CLIENT = "nlwc_abcdefghijklmnopqrstuvwxyzABCDEFGHIJ-_01234";
const CODE = "nlwa_abcdefghijklmnopqrstuvwxyzABCDEFGHIJ-_01234";
const REFRESH = "nlwr_abcdefghijklmnopqrstuvwxyzABCDEFGHIJ-_01234";
const ACCESS = "nlwb_abcdefghijklmnopqrstuvwxyzABCDEFGHIJ-_01234";
// RFC 7636's own example pair is not needed here (the database computes S256); these only need the shapes.
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const VERIFIER = "dBjftJeZ4CVP-mJ92ZbaKpPzWjCjB6d1DUKaUzNMKbw";

describe("the test secrets", () => {
  it("have the real shapes", () => {
    assert.equal(CLIENT.length, 48);
    assert.ok(CLIENT_ID_PATTERN.test(CLIENT));
    assert.ok(CHALLENGE_PATTERN.test(CHALLENGE));
  });
});

describe("this site's addresses", () => {
  it("SITE_URL wins, as its origin only", () => {
    assert.equal(siteOrigin("https://notlinkedin.example/some/path", "evil.example", "https"), ORIGIN);
    assert.equal(siteOrigin("http://localhost:3000", null, null), "http://localhost:3000");
  });

  it("a localhost SITE_URL yields to a tunnel's public host, but a real SITE_URL never does", () => {
    assert.equal(siteOrigin("http://localhost:3000", "abc123.ngrok-free.app", "https"), "https://abc123.ngrok-free.app");
    assert.equal(siteOrigin("http://127.0.0.1:3000", "abc123.ngrok-free.app", null), "https://abc123.ngrok-free.app");
    // Still local, or no usable host: the localhost SITE_URL stands.
    assert.equal(siteOrigin("http://localhost:3000", "localhost:3000", null), "http://localhost:3000");
    assert.equal(siteOrigin("http://localhost:3000", null, null), "http://localhost:3000");
    assert.equal(siteOrigin("http://localhost:3000", "evil.example/x", "https"), "http://localhost:3000");
    // A public SITE_URL wins over any Host header.
    assert.equal(siteOrigin(ORIGIN, "abc123.ngrok-free.app", "https"), ORIGIN);
  });

  it("without a usable SITE_URL, the request's host (https unless it is local)", () => {
    assert.equal(siteOrigin(undefined, "localhost:3000", "http"), "http://localhost:3000");
    assert.equal(siteOrigin(undefined, "127.0.0.1:3000", "http"), "http://127.0.0.1:3000");
    // Next's dev server sends no x-forwarded-proto: local stays http; https only when the request says so.
    assert.equal(siteOrigin(undefined, "localhost:3000", null), "http://localhost:3000");
    assert.equal(siteOrigin(undefined, "localhost:3000", "https"), "https://localhost:3000");
    assert.equal(siteOrigin(undefined, "site.example", null), "https://site.example");
    assert.equal(siteOrigin(undefined, "Site.Example", "http"), "https://site.example");
    assert.equal(siteOrigin("ftp://x.example", "site.example", "https"), "https://site.example");
    assert.equal(siteOrigin("not a url", "site.example", "https"), "https://site.example");
    assert.equal(siteOrigin(undefined, null, "https"), null);
    assert.equal(siteOrigin(undefined, "site.example/evil", "https"), null);
    assert.equal(siteOrigin(undefined, "user@site.example", "https"), null);
  });

  it("a request's origin prefers the forwarded host over Host", () => {
    const headers = (h: Record<string, string>) => (name: string) => h[name] ?? null;
    assert.equal(requestOrigin(undefined, headers({ host: "internal:3000", "x-forwarded-host": "site.example", "x-forwarded-proto": "https" })), "https://site.example");
    assert.equal(requestOrigin(undefined, headers({ host: "localhost:3000" })), "http://localhost:3000");
    assert.equal(requestOrigin(ORIGIN, headers({ host: "evil.example" })), ORIGIN);
  });

  it("the MCP address and its metadata address", () => {
    assert.equal(mcpResource(ORIGIN), MCP);
    assert.equal(resourceMetadataUrl(ORIGIN), "https://notlinkedin.example/.well-known/oauth-protected-resource/api/mcp");
  });
});

describe("discovery documents", () => {
  it("protected resource metadata names the exact MCP address and this site as the only server", () => {
    assert.deepEqual(protectedResourceMetadata(ORIGIN), {
      resource: MCP,
      authorization_servers: [ORIGIN],
      scopes_supported: ["board:read", "board:write"],
      bearer_methods_supported: ["header"],
      resource_name: "NotLinkedIn: My board",
    });
  });

  it("authorization server metadata: public clients, codes, PKCE S256 only, registration on", () => {
    assert.deepEqual(authorizationServerMetadata(ORIGIN), {
      issuer: ORIGIN,
      authorization_endpoint: "https://notlinkedin.example/oauth/authorize",
      token_endpoint: "https://notlinkedin.example/api/oauth/token",
      registration_endpoint: "https://notlinkedin.example/api/oauth/register",
      scopes_supported: ["board:read", "board:write"],
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      authorization_response_iss_parameter_supported: true,
    });
  });

  it("the 401 challenge points at the metadata, or stays plain without a site address", () => {
    assert.equal(
      bearerChallenge(ORIGIN),
      'Bearer realm="NotLinkedIn board", resource_metadata="https://notlinkedin.example/.well-known/oauth-protected-resource/api/mcp", scope="board:read board:write"',
    );
    assert.equal(bearerChallenge(null), 'Bearer realm="NotLinkedIn board"');
  });
});

describe("redirect URIs", () => {
  it("accepts https hosts and http on the loopback address", () => {
    for (const uri of [
      "https://claude.ai/api/mcp/auth_callback",
      "https://app.example:8443/cb?x=1",
      "http://localhost/callback",
      "http://localhost:53124/callback",
      "http://127.0.0.1:9/cb",
      "http://[::1]:7000/cb",
      "https://a.example",
    ]) {
      assert.equal(isRedirectUri(uri), true, uri);
    }
  });

  it("refuses plain http elsewhere, user@ hosts, fragments, spaces, other schemes and long URIs", () => {
    for (const uri of [
      "http://claude.ai/cb",
      "https://user@evil.example/cb",
      "https://ok.example/cb#frag",
      "https://ok.example/c b",
      "https://ok.example/c\nb",
      "javascript:alert(1)",
      "https://localhost/cb", // a host without a dot is not a public https site
      "https://evil.example\\@good.example/",
      `https://ok.example/${"x".repeat(482)}`, // 501 characters
      42,
      null,
    ]) {
      assert.equal(isRedirectUri(uri), false, String(uri));
    }
    assert.equal(isRedirectUri(`https://ok.example/${"x".repeat(481)}`), true); // exactly 500 ("https://ok.example/" is 19)
  });

  it("must match a registered one exactly, except a loopback port", () => {
    const registered = ["https://claude.ai/api/mcp/auth_callback", "http://localhost/callback"];
    assert.equal(redirectMatches(registered, "https://claude.ai/api/mcp/auth_callback"), true);
    assert.equal(redirectMatches(registered, "http://localhost:53124/callback"), true);
    assert.equal(redirectMatches(registered, "http://localhost/callback"), true);
    assert.equal(redirectMatches(registered, "https://claude.ai/api/mcp/auth_callback/"), false);
    assert.equal(redirectMatches(registered, "https://claude.ai:443/api/mcp/auth_callback"), false);
    assert.equal(redirectMatches(registered, "http://localhost:53124/other"), false);
    assert.equal(redirectMatches(registered, "http://127.0.0.1:53124/callback"), false);
    assert.equal(redirectMatches(registered, "http://evil.example/callback"), false);
    // A shorter or longer address is not the same address (no prefix matching either way).
    assert.equal(redirectMatches(registered, "https://claude.ai/api/mcp"), false);
    assert.equal(redirectMatches(registered, "https://claude.ai/api/mcp/auth_callback/extra"), false);
    assert.equal(redirectMatches(registered, "http://localhost"), false);
  });

  it("the answer is added as query parameters the app's own values can't break out of", () => {
    assert.equal(
      redirectWith("https://claude.ai/api/mcp/auth_callback", { code: CODE, state: "a&b=c#d", iss: ORIGIN }),
      `https://claude.ai/api/mcp/auth_callback?code=${CODE}&state=a%26b%3Dc%23d&iss=https%3A%2F%2Fnotlinkedin.example`,
    );
    assert.equal(redirectWith("http://localhost:5/cb?keep=1", { error: "access_denied", state: null }), "http://localhost:5/cb?keep=1&error=access_denied");
  });
});

describe("dynamic client registration", () => {
  it("registers a name and redirect URIs (duplicates dropped)", () => {
    assert.deepEqual(
      parseRegistration({ client_name: " Claude ", redirect_uris: ["https://claude.ai/api/mcp/auth_callback", "https://claude.ai/api/mcp/auth_callback"], token_endpoint_auth_method: "none" }),
      { ok: true, value: { clientName: "Claude", redirectUris: ["https://claude.ai/api/mcp/auth_callback"] } },
    );
  });

  it("gives a nameless app a default name and cuts a long one to 100 characters", () => {
    const named = (name: unknown) => {
      const r = parseRegistration({ client_name: name, redirect_uris: ["http://localhost/cb"] });
      return r.ok ? r.value.clientName : null;
    };
    assert.equal(named(undefined), DEFAULT_CLIENT_NAME);
    assert.equal(named("  "), DEFAULT_CLIENT_NAME);
    assert.equal(named("x".repeat(150))?.length, 100);
    assert.equal(MAX_CLIENT_NAME, 100);
  });

  it("refuses a body that isn't an object, and bad or missing redirect URIs", () => {
    for (const body of [null, "x", [], 1]) assert.equal(parseRegistration(body).ok, false);
    const bad = (uris: unknown) => parseRegistration({ redirect_uris: uris });
    for (const uris of [undefined, [], ["http://evil.example/cb"], ["https://a.example/1", "https://a.example/2", "https://a.example/3", "https://a.example/4", "https://a.example/5", "https://a.example/6"], "https://a.example"]) {
      const r = bad(uris);
      assert.equal(r.ok, false);
      if (!r.ok) assert.equal(r.error, "invalid_redirect_uri");
    }
    assert.equal(bad(["https://a.example/1", "https://a.example/2", "https://a.example/3", "https://a.example/4", "https://a.example/5"]).ok, true);
  });

  it("refuses grant and response types we don't offer", () => {
    const r1 = parseRegistration({ redirect_uris: ["http://localhost/cb"], grant_types: ["client_credentials"] });
    assert.equal(r1.ok === false && r1.error, "invalid_client_metadata");
    const r2 = parseRegistration({ redirect_uris: ["http://localhost/cb"], grant_types: "authorization_code" });
    assert.equal(r2.ok, false);
    const r3 = parseRegistration({ redirect_uris: ["http://localhost/cb"], response_types: ["token"] });
    assert.equal(r3.ok === false && r3.error, "invalid_client_metadata");
    assert.equal(parseRegistration({ redirect_uris: ["http://localhost/cb"], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }).ok, true);
  });

  it("answers as a public client with no secret", () => {
    assert.deepEqual(registrationResponse(CLIENT, { clientName: "Claude", redirectUris: ["http://localhost/cb"] }, 1_800_000_000), {
      client_id: CLIENT,
      client_id_issued_at: 1_800_000_000,
      client_name: "Claude",
      redirect_uris: ["http://localhost/cb"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: "board:read board:write",
    });
  });
});

describe("the authorization request", () => {
  const good = { response_type: "code", client_id: CLIENT, redirect_uri: "http://localhost:5/cb", code_challenge: CHALLENGE, code_challenge_method: "S256" };
  const parse = (over: Record<string, string | string[] | undefined>) => parseAuthorizeRequest({ ...good, ...over }, MCP);

  it("accepts a full request; no scope means the app wants to change the board", () => {
    assert.deepEqual(parse({ state: "xyz" }), {
      ok: true,
      value: { clientId: CLIENT, redirectUri: "http://localhost:5/cb", codeChallenge: CHALLENGE, state: "xyz", wantsWrite: true },
    });
    assert.equal(parse({}).ok && (parse({}) as { value: { state: null } }).value.state, null);
  });

  it("scope: read only, both, or refused if unknown", () => {
    const wants = (scope: string) => {
      const r = parse({ scope });
      return r.ok ? r.value.wantsWrite : r.error;
    };
    assert.equal(wants("board:read"), false);
    assert.equal(wants("board:read board:write"), true);
    assert.equal(wants("board:write"), true);
    assert.equal(wants("board:read admin"), "scope");
    assert.equal(wants("offline_access"), "scope");
  });

  it("refuses with the reason, never redirecting", () => {
    assert.deepEqual(parse({ client_id: "nope" }), { ok: false, error: "client" });
    assert.deepEqual(parse({ client_id: undefined }), { ok: false, error: "client" });
    assert.deepEqual(parse({ response_type: "token" }), { ok: false, error: "request" });
    assert.deepEqual(parse({ redirect_uri: "http://evil.example/cb" }), { ok: false, error: "request" });
    assert.deepEqual(parse({ redirect_uri: ["http://localhost/a", "http://localhost/b"] }), { ok: false, error: "request" });
    assert.deepEqual(parse({ code_challenge_method: "plain" }), { ok: false, error: "pkce" });
    assert.deepEqual(parse({ code_challenge_method: undefined }), { ok: false, error: "pkce" });
    assert.deepEqual(parse({ code_challenge: "short" }), { ok: false, error: "pkce" });
    assert.deepEqual(parse({ state: "x".repeat(501) }), { ok: false, error: "request" });
    assert.equal(parse({ state: "x".repeat(500) }).ok, true);
    assert.deepEqual(parse({ state: "a\nb" }), { ok: false, error: "request" });
    assert.deepEqual(parse({ resource: "https://other.example/api/mcp" }), { ok: false, error: "resource" });
    assert.equal(parse({ resource: MCP }).ok, true);
  });

  it("every refusal has a message", () => {
    for (const code of ["request", "client", "pkce", "scope", "resource"]) assert.ok(Object.hasOwn(AUTHORIZE_ERRORS, code), code);
  });
});

describe("the token request", () => {
  const parse = (fields: Record<string, string>) => parseTokenRequest((name) => fields[name] ?? null, MCP);
  const codeGrant = { grant_type: "authorization_code", code: CODE, redirect_uri: "http://localhost:5/cb", client_id: CLIENT, code_verifier: VERIFIER };

  it("reads a code exchange and a refresh", () => {
    assert.deepEqual(parse(codeGrant), {
      ok: true,
      value: { grant: "authorization_code", code: CODE, redirectUri: "http://localhost:5/cb", clientId: CLIENT, verifier: VERIFIER },
    });
    assert.deepEqual(parse({ grant_type: "refresh_token", refresh_token: REFRESH, client_id: CLIENT, resource: MCP }), {
      ok: true,
      value: { grant: "refresh_token", refreshToken: REFRESH, clientId: CLIENT },
    });
  });

  it("missing fields are invalid_request; wrong-shaped secrets are invalid_grant", () => {
    assert.deepEqual(parse({ ...codeGrant, client_id: "" }), { ok: false, error: "invalid_request" });
    assert.deepEqual(parse({ ...codeGrant, code_verifier: "" }), { ok: false, error: "invalid_request" });
    assert.deepEqual(parse({ grant_type: "refresh_token", client_id: CLIENT }), { ok: false, error: "invalid_request" });
    assert.deepEqual(parse({ client_id: CLIENT }), { ok: false, error: "invalid_request" });
    assert.deepEqual(parse({ ...codeGrant, code: "nlwa_short" }), { ok: false, error: "invalid_grant" });
    assert.deepEqual(parse({ ...codeGrant, code_verifier: "x".repeat(42) }), { ok: false, error: "invalid_grant" });
    assert.equal(parse({ ...codeGrant, code_verifier: "x".repeat(128) }).ok, true);
    assert.deepEqual(parse({ ...codeGrant, code_verifier: "x".repeat(129) }), { ok: false, error: "invalid_grant" });
    assert.deepEqual(parse({ ...codeGrant, client_id: "nope" }), { ok: false, error: "invalid_grant" });
    assert.deepEqual(parse({ grant_type: "refresh_token", refresh_token: ACCESS, client_id: CLIENT }), { ok: false, error: "invalid_grant" });
    assert.deepEqual(parse({ grant_type: "refresh_token", refresh_token: REFRESH, client_id: "nope" }), { ok: false, error: "invalid_grant" });
  });

  it("refuses other grant types and other resources", () => {
    assert.deepEqual(parse({ grant_type: "client_credentials", client_id: CLIENT }), { ok: false, error: "unsupported_grant_type" });
    assert.deepEqual(parse({ ...codeGrant, resource: "https://other.example/api/mcp" }), { ok: false, error: "invalid_target" });
  });

  it("only a real token answer from the database is passed on", () => {
    const answer = { access_token: ACCESS, refresh_token: REFRESH, token_type: "Bearer", expires_in: 3600, scope: "board:read" };
    assert.equal(isTokenAnswer(answer), true);
    assert.equal(isTokenAnswer({ error: "invalid_grant" }), false);
    assert.equal(isTokenAnswer(null), false);
    assert.equal(isTokenAnswer({ ...answer, access_token: REFRESH }), false);
    assert.equal(isTokenAnswer({ ...answer, refresh_token: ACCESS }), false);
    assert.equal(isTokenAnswer({ ...answer, token_type: "bearer" }), false);
    assert.equal(isTokenAnswer({ ...answer, expires_in: "3600" }), false);
    assert.equal(isTokenAnswer({ ...answer, scope: undefined }), false);
  });
});

describe("coming back after signing in", () => {
  it("only to the consent page on this site", () => {
    assert.equal(safeReturnPath(`/oauth/authorize?client_id=${CLIENT}&state=x`), `/oauth/authorize?client_id=${CLIENT}&state=x`);
    for (const value of [null, undefined, "", "/", "/oauth/authorize", "https://evil.example/oauth/authorize?x", "//evil.example/oauth/authorize?x", "/oauth/authorize?x\\y", "/oauth/authorize?a b", "/p/chett", `/oauth/authorize?${"x".repeat(2040)}`]) {
      assert.equal(safeReturnPath(value), null, String(value));
    }
    assert.equal(AUTHORIZE_PATH, "/oauth/authorize");
    assert.equal(RETURN_COOKIE_SECONDS, 600);
  });
});

describe("drift: migration 0063 matches this file", () => {
  it("the same redirect URI rules, port-free loopback matching and limits", () => {
    assert.ok(sql.includes("char_length(p_uri) <= 500"));
    assert.ok(sql.includes("p_uri !~ '[[:space:][:cntrl:]#]'"));
    assert.ok(sql.includes("p_uri ~ '^https://[A-Za-z0-9.-]+\\.[A-Za-z0-9-]+(:[0-9]{1,5})?(/[^?]*)?(\\?.*)?$'"));
    assert.ok(sql.includes("p_uri ~ '^http://(localhost|127\\.0\\.0\\.1|\\[::1\\])(:[0-9]{1,5})?(/[^?]*)?(\\?.*)?$'"));
    assert.ok(sql.includes("cardinality(p_uris) not between 1 and 5"));
    assert.ok(sql.includes("char_length(client_name) between 1 and 100"));
  });

  it("the same secret shapes and PKCE rules", () => {
    assert.ok(sql.includes("client_id ~ '^nlwc_[A-Za-z0-9_-]{43}$'"));
    assert.ok(sql.includes("p_code !~ '^nlwa_[A-Za-z0-9_-]{43}$'"));
    assert.ok(sql.includes("p_refresh !~ '^nlwr_[A-Za-z0-9_-]{43}$'"));
    assert.ok(sql.includes("p_verifier !~ '^[A-Za-z0-9._~-]{43,128}$'"));
    assert.ok(sql.includes("code_challenge ~ '^[A-Za-z0-9_-]{43}$'"));
    assert.ok(sql.includes("translate(rtrim(encode(sha256(convert_to(p_verifier, 'UTF8')), 'base64'), '='), '+/', '-_')"));
  });

  it("the same scopes in the token answer", () => {
    assert.ok(sql.includes("case when p_can_write then 'board:read board:write' else 'board:read' end"));
    assert.deepEqual([...SCOPES], ["board:read", "board:write"]);
  });

  it("only the service role registers, swaps codes and refreshes; owners only act for themselves", () => {
    for (const fn of ["workboard_oauth_register(text, text[])", "workboard_oauth_exchange(text, text, text, text)", "workboard_oauth_refresh(text, text)"]) {
      assert.ok(sql.includes(`revoke execute on function ${fn} from public, anon, authenticated;`), fn);
      assert.ok(sql.includes(`grant execute on function ${fn} to service_role;`), fn);
    }
    for (const fn of ["get_workboard_oauth_client(text)", "create_workboard_oauth_code(text, text, text, boolean)", "revoke_workboard_oauth_grant(uuid)"]) {
      assert.ok(sql.includes(`revoke execute on function ${fn} from public, anon;`), fn);
      assert.ok(sql.includes(`grant execute on function ${fn} to authenticated;`), fn);
    }
    assert.ok(sql.includes("v_owner uuid := workboard_caller();"));
  });

  it("refresh hashes are never readable, and no table gets a write grant", () => {
    const grant = /grant select \(([^)]*)\) on workboard_oauth_grants to authenticated;/.exec(sql);
    assert.ok(grant);
    assert.ok(!grant[1].includes("refresh_hash"));
    assert.ok(sql.includes("revoke all on workboard_oauth_clients, workboard_oauth_codes, workboard_oauth_grants from anon, authenticated;"));
    // Comments removed first: "Deleting the grant deletes them" is prose, not a privilege.
    assert.ok(!/\bgrant (insert|update|delete|all)\b/i.test(sql.replace(/--.*$/gm, "")));
  });

  it("client names go through the language screen; a reused code revokes what it made", () => {
    assert.ok(sql.includes("or screen_text(p_client_name) is not null then"));
    assert.ok(sql.includes("update workboard_oauth_grants set revoked_at = now(), refresh_hash = null where id = v_code.grant_id"));
  });
});
