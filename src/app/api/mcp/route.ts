// POST /api/mcp: the MCP (Model Context Protocol) server that lets an AI assistant such as Claude manage
// the user's "My board" (migrations 0059 and 0061). The user makes a personal access token on
// /workboard/connect and gives it to their AI client, which sends it as `Authorization: Bearer <token>`.
//
// HOW A REQUEST IS HANDLED
//   1. The token's SHAPE is checked here (junk never costs a database call). No token: 401.
//   2. `workboard_mcp(token, 'check')` turns the token into its owner and kind INSIDE Postgres. A wrong,
//      revoked or expired token, or a disabled account, is 401 (one answer for all, logged).
//   3. A per-account budget (api-limits.ts `workboardMcp`) slows a client stuck in a loop: 429.
//   4. The protocol itself (initialize, tools/list, tools/call) is handled by the official SDK. Each tool
//      call is checked by src/lib/workboard-mcp.ts (the board page's own rules) and becomes ONE call of
//      `workboard_mcp(token, op, args)`, which re-checks the token and runs 0059's internal functions.
//
// WHY THE ADMIN (SERVICE-ROLE) CLIENT: there is no signed-in session here, only a token, and
// `workboard_mcp` can be called by the service role ONLY (so nobody can skip this route's budget and
// logging by calling Postgres directly). This route uses the admin client for that ONE function and
// nothing else. The function trusts nothing this route says about who is calling: the owner comes only
// from the token, so even a bug here can't reach another account's board.
//
// WHY STATELESS: each POST is answered on its own (no MCP session id, JSON answers rather than a stream),
// so it works on serverless functions with no shared memory. GET (a server-to-client stream) and DELETE
// (ending a session) are therefore not offered: 405, as the protocol allows.
//
// NOTHING PRIVATE IS LOGGED: a refused token logs `access.denied` with a fixed subject (never the token);
// a refused tool call logs the actor and a fixed op name (never a title, note or id).
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createAdminClient } from "@/lib/supabase/admin";
import { takeBudget } from "@/lib/api-budget";
import { perAccountBudget } from "@/lib/api-limits";
import { logSecurityEvent } from "@/lib/security-events";
import {
  MCP_INSTRUCTIONS,
  bearerToken,
  describeResult,
  errorText,
  listTools,
  mcpErrorFromDb,
  parseToolCall,
  type McpOp,
  type ToolText,
} from "@/lib/workboard-mcp";
import { bearerChallenge, requestOrigin } from "@/lib/workboard-oauth";

// Tells the client how to authenticate. `resource_metadata` points an app such as Claude Desktop at this site's
// OAuth discovery documents (migration 0063), so it can offer "Connect" and a sign-in instead of a pasted token.
// OAuth access tokens are ordinary `nlwb_` tokens, so everything below treats both kinds the same.
function unauthorized(request: Request): Response {
  const origin = requestOrigin(process.env.SITE_URL, (name) => request.headers.get(name));
  return Response.json({ error: "invalid_token" }, { status: 401, headers: { "WWW-Authenticate": bearerChallenge(origin) } });
}

type AdminClient = NonNullable<ReturnType<typeof createAdminClient>>;

// One call of the database entry point. `token` is the caller's own token: the database re-checks it on
// every call, so a token revoked in the middle of a conversation stops working at once.
async function callBoard(admin: AdminClient, token: string, op: McpOp, args: Record<string, unknown>) {
  return admin.rpc("workboard_mcp", { p_token: token, p_op: op, p_args: args });
}

export async function POST(request: Request) {
  const token = bearerToken(request.headers.get("authorization"));
  if (!token) return unauthorized(request);

  // No service-role key on this machine: the feature is unavailable, never a fake success.
  const admin = createAdminClient();
  if (!admin) return Response.json({ error: "unavailable" }, { status: 503 });

  const check = await callBoard(admin, token, "check", {});
  if (check.error) {
    if (check.error.code === "42501") {
      await logSecurityEvent({ type: "access.denied", subject: "workboard.mcp_token" });
      return unauthorized(request);
    }
    return Response.json({ error: "unavailable" }, { status: 503 });
  }
  const { owner, can_write: canWrite } = (check.data ?? {}) as { owner?: unknown; can_write?: unknown };
  if (typeof owner !== "string") return Response.json({ error: "unavailable" }, { status: 503 });

  if (!(await takeBudget(perAccountBudget.workboardMcp(owner)))) {
    return Response.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "300" } });
  }

  // A fresh protocol server per request (stateless). Read-only tokens are only shown the read tools.
  const server = new Server(
    { name: "notlinkedin-board", title: "NotLinkedIn: My board", version: "1.0.0" },
    { capabilities: { tools: {} }, instructions: MCP_INSTRUCTIONS },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listTools(canWrite === true) }));

  server.setRequestHandler(CallToolRequestSchema, async (call) => {
    const reply = (result: ToolText) => ({ content: [{ type: "text" as const, text: result.text }], isError: result.isError });

    const parsed = parseToolCall(call.params.name, call.params.arguments, canWrite === true);
    if (!parsed.ok) return reply(errorText(parsed.error));

    const { data, error } = await callBoard(admin, token, parsed.call.op, parsed.call.args);
    if (error) {
      const code = mcpErrorFromDb(parsed.call.op, error.code, error.message);
      // A refusal by the database (the token turned read-only or was revoked mid-conversation) is
      // logged like the page's refusals: the actor and a fixed op name, never the arguments.
      if (error.code === "42501") {
        await logSecurityEvent({ type: "access.denied", actorId: owner, subject: `workboard.mcp_${parsed.call.op}` });
      }
      return reply(errorText(code));
    }
    return reply(describeResult(parsed.call.op, data));
  });

  // `sessionIdGenerator: undefined` = stateless; `enableJsonResponse` = answer with plain JSON.
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(request);
}

// No server-to-client stream and no sessions to end (see WHY STATELESS above).
function methodNotAllowed(): Response {
  return Response.json({ error: "method_not_allowed" }, { status: 405, headers: { Allow: "POST" } });
}
export const GET = methodNotAllowed;
export const DELETE = methodNotAllowed;
