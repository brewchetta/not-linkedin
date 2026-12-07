// A small client for Claude's Messages API that supports a back-and-forth conversation and
// "tools" (structured answers). Used by the screening assistant (see screening.ts).
//
// Same approach as sentiment.ts: plain `fetch`, no SDK package (the project avoids extra npm
// dependencies), and no `server-only`/`@/` imports so Node can unit-test the pure parts
// (claude-chat.test.ts). It is split in three:
//   1. buildChatRequestBody(): turns our settings into the JSON the API wants (pure);
//   2. parseChatReply(): turns the API's JSON back into plain text + tool calls (pure);
//   3. callClaude(): the only part that touches the network.
// The API key is passed in by the caller; this file never reads the environment itself.
//
// PRIVACY: this file never logs request or reply bodies. They contain a candidate's words, and
// the rule for the security log (see security-log.ts) is "never log chat text".

// The model that runs the interviews. Sonnet is a step up from the Haiku that scores headlines
// (sentiment.ts): interviewing needs better judgement and follow-up questions.
export const SCREENING_MODEL = "claude-sonnet-5-5";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
// Give up after this long, so a stuck request can't hold a page open forever.
const TIMEOUT_MS = 45_000;

// ---------- Types ----------

export type ChatMessage = { role: "user" | "assistant"; content: string };
// A tool the model may "call" (really: fill in). `input_schema` is a JSON Schema.
export type ChatTool = { name: string; description: string; input_schema: Record<string, unknown> };
// auto = the model chooses; tool = the model MUST call that tool (used to force a final answer).
export type ToolChoice = { type: "auto" } | { type: "tool"; name: string };

export type ChatRequest = {
  model: string;
  system: string;
  messages: ChatMessage[];
  maxTokens: number;
  tools?: ChatTool[];
  toolChoice?: ToolChoice;
};

export type ChatReply = {
  // All the text blocks of the reply joined together (may be empty, e.g. when a tool is forced).
  text: string;
  // Each tool the model called, with the (unchecked!) input it supplied.
  toolCalls: { name: string; input: unknown }[];
  stopReason: string | null;
};

// Why a call failed. `reason` is safe to log; it contains no conversation text.
export type ChatResult =
  | { ok: true; reply: ChatReply }
  | { ok: false; reason: "http" | "network" | "timeout" | "bad_reply"; status?: number };

// ---------- 1. Build the request ----------

export function buildChatRequestBody(req: ChatRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: req.model,
    max_tokens: req.maxTokens,
    system: req.system,
    messages: req.messages,
  };
  if (req.tools && req.tools.length > 0) {
    body.tools = req.tools;
    body.tool_choice = req.toolChoice ?? { type: "auto" };
  }
  return body;
}

// ---------- 2. Read the reply ----------

// The API answers with a list of "content blocks": {type:"text", text} and {type:"tool_use",
// name, input}. Returns null if the shape isn't what we expect (so the caller treats it as a
// failure instead of guessing).
export function parseChatReply(body: unknown): ChatReply | null {
  if (typeof body !== "object" || body === null) return null;
  const { content, stop_reason } = body as { content?: unknown; stop_reason?: unknown };
  if (!Array.isArray(content)) return null;

  const texts: string[] = [];
  const toolCalls: { name: string; input: unknown }[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const b = block as { type?: unknown; text?: unknown; name?: unknown; input?: unknown };
    if (b.type === "text" && typeof b.text === "string") texts.push(b.text);
    if (b.type === "tool_use" && typeof b.name === "string") toolCalls.push({ name: b.name, input: b.input });
  }
  return {
    text: texts.join("\n").trim(),
    toolCalls,
    stopReason: typeof stop_reason === "string" ? stop_reason : null,
  };
}

// ---------- 3. The network call ----------

export async function callClaude(apiKey: string, req: ChatRequest): Promise<ChatResult> {
  let res: Response;
  try {
    res = await fetch(ANTHROPIC_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify(buildChatRequestBody(req)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      // Never let Next.js cache a conversation.
      cache: "no-store",
    });
  } catch (e) {
    // AbortSignal.timeout() fails with a "TimeoutError".
    return { ok: false, reason: e instanceof Error && e.name === "TimeoutError" ? "timeout" : "network" };
  }
  // The status number (401 = bad key, 429 = Anthropic's own limit, 529 = overloaded...) is
  // useful when debugging and holds no private data. The response text is not read or kept.
  if (!res.ok) return { ok: false, reason: "http", status: res.status };

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return { ok: false, reason: "bad_reply" };
  }
  const reply = parseChatReply(json);
  return reply ? { ok: true, reply } : { ok: false, reason: "bad_reply" };
}
