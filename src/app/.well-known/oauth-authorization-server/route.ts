// GET /.well-known/oauth-authorization-server: this site's OAuth Authorization Server Metadata (RFC 8414,
// migration 0063). It tells an AI app where to register, where to send the member to say "Allow", and where to
// swap codes for tokens, and that only public clients, codes and PKCE S256 are accepted.
import { authorizationServerMetadata, requestOrigin } from "@/lib/workboard-oauth";
import { PUBLIC_HEADERS, preflight } from "../../api/oauth/cors";

export function GET(request: Request) {
  const origin = requestOrigin(process.env.SITE_URL, (name) => request.headers.get(name));
  if (!origin) return Response.json({ error: "unavailable" }, { status: 503, headers: PUBLIC_HEADERS });
  return Response.json(authorizationServerMetadata(origin), { headers: PUBLIC_HEADERS });
}

export const OPTIONS = preflight;
