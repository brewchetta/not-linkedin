// POST /api/oauth/register: Dynamic Client Registration (RFC 7591) for the board's MCP server (migration 0063).
// An AI app sends its name and redirect URIs and gets a client id. No secret is issued: every client is public
// and proves itself with PKCE instead.
//
// OPEN TO ANYONE, so it is careful: per-IP and whole-site budgets (api-limits.ts) come first; the body is
// re-checked by src/lib/workboard-oauth.ts; the database checks the redirect URIs again and puts the name
// through the language screen (it is shown to members on the consent page). Registering gives an app nothing
// by itself: only a member pressing "Allow" lets it near a board.
//
// WHY THE ADMIN (SERVICE-ROLE) CLIENT: there is no signed-in member here, and `workboard_oauth_register` can be
// called by the service role only, so nobody can skip these budgets by calling Postgres directly. It is used
// for that one function.
import { createAdminClient } from "@/lib/supabase/admin";
import { takeAllBudgets } from "@/lib/api-budget";
import { oauthRegisterBudgets } from "@/lib/api-limits";
import { clientIp } from "@/lib/login-limits";
import { parseRegistration, registrationResponse } from "@/lib/workboard-oauth";
import { PUBLIC_HEADERS, oauthError, preflight } from "../cors";

// A registration body is a few hundred bytes; anything far bigger is refused before it is parsed.
const MAX_BODY = 8_000;

export async function POST(request: Request) {
  const ip = clientIp(request.headers.get("x-forwarded-for"), request.headers.get("x-real-ip"));
  if (!(await takeAllBudgets(oauthRegisterBudgets(ip)))) return oauthError("temporarily_unavailable", 429);

  const text = await request.text();
  if (text.length > MAX_BODY) return oauthError("invalid_client_metadata", 400, "The registration is too large.");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return oauthError("invalid_client_metadata", 400, "The body must be JSON.");
  }
  const parsed = parseRegistration(body);
  if (!parsed.ok) return oauthError(parsed.error, 400, parsed.description);

  const admin = createAdminClient();
  if (!admin) return oauthError("temporarily_unavailable", 503);
  const { data, error } = await admin.rpc("workboard_oauth_register", {
    p_client_name: parsed.value.clientName,
    p_redirect_uris: parsed.value.redirectUris,
  });
  // 22023 = the database refused the name (language screen) or the URIs: a fixed answer, never its text.
  if (error) return error.code === "22023" ? oauthError("invalid_client_metadata", 400, "That client name or redirect URI isn't accepted.") : oauthError("temporarily_unavailable", 503);
  if (typeof data !== "string") return oauthError("temporarily_unavailable", 503);
  return Response.json(registrationResponse(data, parsed.value, Math.floor(Date.now() / 1000)), { status: 201, headers: PUBLIC_HEADERS });
}

export const OPTIONS = preflight;
