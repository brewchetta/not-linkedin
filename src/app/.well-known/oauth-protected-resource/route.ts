// GET /.well-known/oauth-protected-resource: the board MCP server's Protected Resource Metadata (RFC 9728,
// migration 0063). An AI app reads it after /api/mcp answers 401, to learn that THIS site is the authorization
// server for https://<site>/api/mcp. Claude asks for the path form (/.well-known/oauth-protected-resource/api/mcp,
// the route next to this one) first and this root form second; both answer the same.
import { protectedResourceMetadata, requestOrigin } from "@/lib/workboard-oauth";
import { PUBLIC_HEADERS, preflight } from "../../api/oauth/cors";

export function GET(request: Request) {
  const origin = requestOrigin(process.env.SITE_URL, (name) => request.headers.get(name));
  if (!origin) return Response.json({ error: "unavailable" }, { status: 503, headers: PUBLIC_HEADERS });
  return Response.json(protectedResourceMetadata(origin), { headers: PUBLIC_HEADERS });
}

export const OPTIONS = preflight;
