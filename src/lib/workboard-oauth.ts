// The rules for OAuth 2.1 sign-in to the "My board" MCP server (migration 0063), so an AI app such as Claude
// Desktop or claude.ai connects with a click (sign in, press "Allow") instead of a pasted token.
//
// THE FLOW (MCP authorization spec, as Claude's connectors implement it):
//   1. The app calls /api/mcp with no token and gets 401 with
//      `WWW-Authenticate: Bearer resource_metadata="<site>/.well-known/oauth-protected-resource/api/mcp"`.
//   2. That document (RFC 9728) names this site as the authorization server; the app reads
//      /.well-known/oauth-authorization-server (RFC 8414) to find the endpoints below.
//   3. It registers itself at /api/oauth/register (Dynamic Client Registration, RFC 7591) and gets a client id.
//   4. It sends the member to /oauth/authorize with a PKCE challenge. The member signs in if needed, sees which
//      app is asking and what it may do, and presses "Allow" (or "Deny"). The app gets a one-time code.
//   5. It swaps the code (and its PKCE verifier) at /api/oauth/token for a one-hour access token and a refresh
//      token, and later swaps the refresh token for new ones (each refresh token works once).
//
// Why a separate file with no `@/` or `server-only` imports? So `npm test` can check every rule
// (workboard-oauth.test.ts, which also reads migration 0063 to tie these rules to the database's own).
//
// "THE MODEL PROPOSES, CODE DECIDES" applies to OAuth requests too: everything an app sends is untrusted.
// These checks give fixed, early answers; the database checks the same things again (0063).
import { cleanLine } from "./clean-text.ts";

// ---------- Fixed values ----------
export const SCOPE_READ = "board:read";
export const SCOPE_WRITE = "board:write";
export const SCOPES = [SCOPE_READ, SCOPE_WRITE] as const;
export const MAX_CLIENT_NAME = 100;
export const MAX_REDIRECT_URIS = 5;
export const MAX_REDIRECT_URI = 500;
export const MAX_STATE = 500;
// When an app gives no name, the consent page still needs something to call it.
export const DEFAULT_CLIENT_NAME = "An AI app";

// Secrets made by the database (0063): a prefix and 43 URL-safe characters.
export const CLIENT_ID_PATTERN = /^nlwc_[A-Za-z0-9_-]{43}$/;
export const CODE_PATTERN = /^nlwa_[A-Za-z0-9_-]{43}$/;
export const REFRESH_PATTERN = /^nlwr_[A-Za-z0-9_-]{43}$/;
// A PKCE S256 challenge is base64url(sha256(verifier)): exactly 43 characters. A verifier is 43-128 of the
// "unreserved" characters (RFC 7636 section 4.1).
export const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;

// The short-lived cookie that brings a member back to the consent page after signing in (src/lib/supabase/proxy.ts).
export const RETURN_COOKIE = "nl_oauth_return";
export const RETURN_COOKIE_SECONDS = 600;
export const AUTHORIZE_PATH = "/oauth/authorize";

// ---------- This site's addresses ----------

// The site's origin ("https://example.com"). SITE_URL (the public address) wins, so in production a forged
// Host header changes nothing; without it, the address the request came in on. Only http(s) with a plain host,
// so a Host header can't put anything odd into the metadata. A local development address is http unless the
// request says https; anything else is always https.
//
// ONE EXCEPTION: a SITE_URL on localhost (the usual .env.local) can never be the public address, so a request
// that arrived through a tunnel (`npm run ngrok`, for testing Claude Desktop) names itself instead. Otherwise
// the discovery documents would tell Claude the server is at http://localhost:3000, which it can't reach.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1)(:\d+)?$/i;
const PLAIN_HOST = /^[a-z0-9.-]+(:\d{1,5})?$/i;
export function siteOrigin(siteUrl: string | undefined, host: string | null, proto: string | null): string | null {
  const usableHost = host && PLAIN_HOST.test(host) ? host : null;
  if (siteUrl) {
    try {
      const url = new URL(siteUrl);
      const localSite = LOCAL_HOST.test(url.host);
      if ((url.protocol === "https:" || url.protocol === "http:") && !(localSite && usableHost && !LOCAL_HOST.test(usableHost))) {
        return url.origin;
      }
    } catch {
      // fall through to the request's own address
    }
  }
  if (!usableHost) return null;
  const local = LOCAL_HOST.test(usableHost);
  return `${local && proto !== "https" ? "http" : "https"}://${usableHost.toLowerCase()}`;
}

// The origin of a request: SITE_URL, else the (forwarded) host and protocol. `get` reads one header.
export function requestOrigin(siteUrl: string | undefined, get: (name: string) => string | null): string | null {
  return siteOrigin(siteUrl, get("x-forwarded-host") ?? get("host"), get("x-forwarded-proto"));
}

// The MCP server's canonical address: the `resource` tokens are issued for (RFC 8707).
export const mcpResource = (origin: string) => `${origin}/api/mcp`;
export const resourceMetadataUrl = (origin: string) => `${origin}/.well-known/oauth-protected-resource/api/mcp`;

// RFC 9728 Protected Resource Metadata. `resource` must equal the MCP address exactly; Claude uses only the
// first authorization server.
export function protectedResourceMetadata(origin: string) {
  return {
    resource: mcpResource(origin),
    authorization_servers: [origin],
    scopes_supported: [...SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "NotLinkedIn: My board",
  };
}

// RFC 8414 Authorization Server Metadata. Public clients only (no secrets: "none"), codes only, PKCE S256 only.
export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}${AUTHORIZE_PATH}`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    scopes_supported: [...SCOPES],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    authorization_response_iss_parameter_supported: true,
  };
}

// The 401 challenge /api/mcp sends, pointing the app at the metadata above.
export function bearerChallenge(origin: string | null): string {
  const base = 'Bearer realm="NotLinkedIn board"';
  return origin ? `${base}, resource_metadata="${resourceMetadataUrl(origin)}", scope="${SCOPES.join(" ")}"` : base;
}

// ---------- Redirect URIs (0063 has the same rules) ----------

// https with a plain host name (no "user@"), or http on the loopback address. No spaces, control characters
// or "#fragment"; at most 500 characters.
export function isRedirectUri(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_REDIRECT_URI || /[\s\p{Cc}#]/u.test(value)) return false;
  return (
    /^https:\/\/[A-Za-z0-9.-]+\.[A-Za-z0-9-]+(:[0-9]{1,5})?(\/[^?]*)?(\?.*)?$/.test(value) ||
    /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?(\/[^?]*)?(\?.*)?$/.test(value)
  );
}

// A loopback URI without its port, so an app on the person's computer may pick any free port (RFC 8252).
const portless = (uri: string) => uri.replace(/^(http:\/\/(localhost|127\.0\.0\.1|\[::1\])):[0-9]{1,5}/, "$1");

// Does `uri` match one of the client's registered redirect URIs?
export function redirectMatches(registered: readonly string[], uri: string): boolean {
  return isRedirectUri(uri) && registered.some((r) => r === uri || (r.startsWith("http://") && portless(r) === portless(uri)));
}

// The address the member is sent back to: the app's redirect URI plus our answer (a code or an error), the
// app's `state`, and `iss` (RFC 9207, so the app knows which server answered). Built with URL so nothing the
// app sent can break out of its own parameter.
export function redirectWith(redirectUri: string, answer: Record<string, string | null | undefined>): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(answer)) if (value) url.searchParams.set(key, value);
  return url.toString();
}

// ---------- Dynamic Client Registration (RFC 7591) ----------

export type Registration = { clientName: string; redirectUris: string[] };
export type RegistrationError = { error: "invalid_redirect_uri" | "invalid_client_metadata"; description: string };

// Reads a registration request. Only `redirect_uris` (required) and `client_name` matter; other metadata is
// ignored, and every client is registered as public ("none"): we never issue client secrets.
export function parseRegistration(body: unknown): { ok: true; value: Registration } | ({ ok: false } & RegistrationError) {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "invalid_client_metadata", description: "The body must be a JSON object." };
  }
  const meta = body as Record<string, unknown>;
  const uris = meta.redirect_uris;
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > MAX_REDIRECT_URIS || !uris.every(isRedirectUri)) {
    return {
      ok: false,
      error: "invalid_redirect_uri",
      description: `Give 1 to ${MAX_REDIRECT_URIS} redirect URIs: https, or http on localhost, without a #fragment.`,
    };
  }
  // A grant type or response type we don't offer is refused rather than silently changed.
  const grants = meta.grant_types;
  if (grants !== undefined && (!Array.isArray(grants) || !grants.every((g) => g === "authorization_code" || g === "refresh_token"))) {
    return { ok: false, error: "invalid_client_metadata", description: "Only authorization_code and refresh_token are supported." };
  }
  const responses = meta.response_types;
  if (responses !== undefined && (!Array.isArray(responses) || !responses.every((r) => r === "code"))) {
    return { ok: false, error: "invalid_client_metadata", description: "Only the code response type is supported." };
  }
  // The name is shown to members on the consent page: one clean line, cut to the limit; none gives a default.
  const named = cleanLine(meta.client_name);
  const clientName = named ? Array.from(named).slice(0, MAX_CLIENT_NAME).join("").trim() : DEFAULT_CLIENT_NAME;
  return { ok: true, value: { clientName, redirectUris: [...new Set(uris as string[])] } };
}

// The registration answer (RFC 7591 section 3.2.1).
export function registrationResponse(clientId: string, reg: Registration, issuedAt: number) {
  return {
    client_id: clientId,
    client_id_issued_at: issuedAt,
    client_name: reg.clientName,
    redirect_uris: reg.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    scope: SCOPES.join(" "),
  };
}

// ---------- The authorization request (/oauth/authorize) ----------

export type AuthorizeRequest = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  // Whether the app asked to change the board. The member can still choose "read only" on the page.
  wantsWrite: boolean;
};

// Why a request can't be shown. None of these redirect back to the app: the page explains instead, because
// before the client and redirect URI are checked, sending the member anywhere would be an open redirect.
export const AUTHORIZE_ERRORS = {
  request: "This sign-in link is incomplete or broken. Go back to your AI app and try connecting again.",
  client: "This AI app isn't registered here, or the link it sent is wrong. Try connecting again from the app.",
  pkce: "This AI app didn't use the secure sign-in method we require (PKCE with S256).",
  scope: "This AI app asked for access we don't offer.",
  resource: "This sign-in link is for a different server.",
} as const;
export type AuthorizeErrorCode = keyof typeof AUTHORIZE_ERRORS;

const one = (value: string | string[] | undefined): string | null => (typeof value === "string" ? value : null);

// Reads /oauth/authorize's query. `mcpUrl` is this site's MCP address: a `resource` naming anything else is refused.
export function parseAuthorizeRequest(
  query: Record<string, string | string[] | undefined>,
  mcpUrl: string,
): { ok: true; value: AuthorizeRequest } | { ok: false; error: AuthorizeErrorCode } {
  const clientId = one(query.client_id);
  const redirectUri = one(query.redirect_uri);
  if (one(query.response_type) !== "code" || !clientId || !CLIENT_ID_PATTERN.test(clientId) || !isRedirectUri(redirectUri)) {
    return { ok: false, error: !clientId || !CLIENT_ID_PATTERN.test(clientId) ? "client" : "request" };
  }
  const challenge = one(query.code_challenge);
  if (one(query.code_challenge_method) !== "S256" || !challenge || !CHALLENGE_PATTERN.test(challenge)) {
    return { ok: false, error: "pkce" };
  }
  const state = one(query.state);
  if (state !== null && (state.length > MAX_STATE || /\p{Cc}/u.test(state))) return { ok: false, error: "request" };
  const scope = one(query.scope);
  const asked = scope ? scope.split(" ").filter(Boolean) : [];
  if (asked.some((s) => !(SCOPES as readonly string[]).includes(s))) return { ok: false, error: "scope" };
  const resource = one(query.resource);
  if (resource !== null && resource !== mcpUrl) return { ok: false, error: "resource" };
  return {
    ok: true,
    value: { clientId, redirectUri, codeChallenge: challenge, state, wantsWrite: asked.length === 0 || asked.includes(SCOPE_WRITE) },
  };
}

// ---------- The token request (/api/oauth/token) ----------

export type TokenRequest =
  | { grant: "authorization_code"; code: string; redirectUri: string; clientId: string; verifier: string }
  | { grant: "refresh_token"; refreshToken: string; clientId: string };
export type TokenErrorCode = "invalid_request" | "unsupported_grant_type" | "invalid_grant" | "invalid_target";

// Reads a token request (form-encoded, as OAuth requires). Wrong-shaped secrets are `invalid_grant`, the same
// answer the database gives for a wrong secret, so nothing tells a guess from a near miss.
export function parseTokenRequest(get: (name: string) => string | null, mcpUrl: string): { ok: true; value: TokenRequest } | { ok: false; error: TokenErrorCode } {
  const resource = get("resource");
  if (resource !== null && resource !== mcpUrl) return { ok: false, error: "invalid_target" };
  const clientId = get("client_id");
  if (!clientId) return { ok: false, error: "invalid_request" };
  const grant = get("grant_type");
  if (grant === "authorization_code") {
    const code = get("code");
    const redirectUri = get("redirect_uri");
    const verifier = get("code_verifier");
    if (!code || !redirectUri || !verifier) return { ok: false, error: "invalid_request" };
    if (!CODE_PATTERN.test(code) || !VERIFIER_PATTERN.test(verifier) || !CLIENT_ID_PATTERN.test(clientId)) {
      return { ok: false, error: "invalid_grant" };
    }
    return { ok: true, value: { grant, code, redirectUri, clientId, verifier } };
  }
  if (grant === "refresh_token") {
    const refreshToken = get("refresh_token");
    if (!refreshToken) return { ok: false, error: "invalid_request" };
    if (!REFRESH_PATTERN.test(refreshToken) || !CLIENT_ID_PATTERN.test(clientId)) return { ok: false, error: "invalid_grant" };
    return { ok: true, value: { grant, refreshToken, clientId } };
  }
  return { ok: false, error: grant ? "unsupported_grant_type" : "invalid_request" };
}

// Is the database's answer a real token response? Anything else is treated as a refusal.
export function isTokenAnswer(data: unknown): data is { access_token: string; refresh_token: string; expires_in: number; token_type: string; scope: string } {
  if (typeof data !== "object" || data === null) return false;
  const d = data as Record<string, unknown>;
  return (
    typeof d.access_token === "string" && /^nlwb_[A-Za-z0-9_-]{43}$/.test(d.access_token) &&
    typeof d.refresh_token === "string" && REFRESH_PATTERN.test(d.refresh_token) &&
    d.token_type === "Bearer" && typeof d.expires_in === "number" && typeof d.scope === "string"
  );
}

// ---------- Coming back after signing in ----------

// The consent page's address, if `value` is one: a path on THIS site starting "/oauth/authorize?". Anything
// else (another site, "//evil.example", a backslash trick, a very long value) is refused, so the return
// cookie can never send a member somewhere else.
export function safeReturnPath(value: string | null | undefined): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  if (!value.startsWith(`${AUTHORIZE_PATH}?`) || /[\\\s]/.test(value)) return null;
  return value;
}
