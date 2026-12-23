// Shared answers for the public OAuth endpoints (discovery documents, registration, tokens; migration 0063).
//
// CORS "*": these endpoints carry no cookies and no session, only what the calling app sends in the request
// itself, so letting a browser-based MCP client (such as the MCP Inspector) read them gives away nothing.
// `no-store`: an OAuth answer (especially a token) must never be cached anywhere (RFC 6749 section 5.1).
export const PUBLIC_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version",
  "Cache-Control": "no-store",
} as const;

// The browser's CORS "may I?" question, answered yes with no body.
export function preflight(): Response {
  return new Response(null, { status: 204, headers: PUBLIC_HEADERS });
}

// An OAuth error answer (RFC 6749 section 5.2 shape). `error` is always one of our fixed codes.
export function oauthError(error: string, status = 400, description?: string): Response {
  return Response.json(description ? { error, error_description: description } : { error }, { status, headers: PUBLIC_HEADERS });
}
