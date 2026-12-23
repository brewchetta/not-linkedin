// POST /api/oauth/token: the board MCP server's token endpoint (migration 0063). An AI app swaps a one-time
// code (with its PKCE verifier) for a one-hour access token and a refresh token, and later swaps the refresh
// token for new ones. Each refresh token works once (rotation): the answer that gives the new one is the
// moment the old one stops working.
//
// Form-encoded bodies, as OAuth requires (a JSON-only parser would answer 415, which Claude treats as broken).
// Every refusal of a code or refresh token is the same `invalid_grant`, whatever the reason.
//
// WHY THE ADMIN (SERVICE-ROLE) CLIENT: there is no session here, only the secrets the app sends, and the swap
// functions can be called by the service role only (so the per-IP budget can't be skipped). The database
// checks every secret itself; nothing this route decides can make a token for another account.
import { createAdminClient } from "@/lib/supabase/admin";
import { takeAllBudgets } from "@/lib/api-budget";
import { oauthTokenBudgets } from "@/lib/api-limits";
import { clientIp } from "@/lib/login-limits";
import { logSecurityEvent } from "@/lib/security-events";
import { isTokenAnswer, mcpResource, parseTokenRequest, requestOrigin } from "@/lib/workboard-oauth";
import { PUBLIC_HEADERS, oauthError, preflight } from "../cors";

export async function POST(request: Request) {
  const ip = clientIp(request.headers.get("x-forwarded-for"), request.headers.get("x-real-ip"));
  if (!(await takeAllBudgets(oauthTokenBudgets(ip)))) return oauthError("temporarily_unavailable", 429);

  const origin = requestOrigin(process.env.SITE_URL, (name) => request.headers.get(name));
  if (!origin) return oauthError("temporarily_unavailable", 503);

  // Form fields only. A body that isn't a form gives no fields, and so "invalid_request".
  let form: URLSearchParams;
  try {
    form = new URLSearchParams(await request.text());
  } catch {
    return oauthError("invalid_request");
  }
  const parsed = parseTokenRequest((name) => form.get(name), mcpResource(origin));
  if (!parsed.ok) return oauthError(parsed.error);

  const admin = createAdminClient();
  if (!admin) return oauthError("temporarily_unavailable", 503);
  const req = parsed.value;
  const { data, error } =
    req.grant === "authorization_code"
      ? await admin.rpc("workboard_oauth_exchange", { p_code: req.code, p_client_id: req.clientId, p_redirect_uri: req.redirectUri, p_verifier: req.verifier })
      : await admin.rpc("workboard_oauth_refresh", { p_refresh: req.refreshToken, p_client_id: req.clientId });
  if (error) return oauthError("temporarily_unavailable", 503);
  if (!isTokenAnswer(data)) {
    // A refused code or refresh token. Logged with a fixed subject only: never the secret or the client id.
    await logSecurityEvent({ type: "access.denied", subject: `workboard.oauth_${req.grant}` });
    return oauthError("invalid_grant");
  }
  return Response.json(data, { headers: PUBLIC_HEADERS });
}

export const OPTIONS = preflight;
