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
// Give up after this long, so a stuck request can't hold a page open forever. A request may ask
// for longer with `timeoutMs` (reading a PDF takes longer than a chat turn), but never for less
// than 1 second or more than MAX_TIMEOUT_MS: a bad value must not turn the limit off.
export const DEFAULT_TIMEOUT_MS = 45_000;
export const MAX_TIMEOUT_MS = 120_000;

// ---------- Types ----------

// A conversation turn is plain text (the screening assistant) OR a list of "content blocks"
// (the site chatbot). Blocks are needed for TOOL USE: when the model asks to run a tool, its turn
// contains a `tool_use` block, and our answer goes back in a `tool_result` block that quotes the
// same `id`. The API refuses a tool_result whose id doesn't match a tool_use, so we must keep ids.
export type TextBlock = { type: "text"; text: string };
export type ToolUseBlock = { type: "tool_use"; id: string; name: string; input: unknown };
export type ToolResultBlock = { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
// A whole file for the model to read. Used by the resume import, which sends the person's PDF as base64
// text and lets Claude read it (so scanned or oddly laid-out PDFs work too, with no extra npm package).
// It only ever goes in a USER turn, and the model never sends one back.
export type DocumentBlock = { type: "document"; source: { type: "base64"; media_type: "application/pdf"; data: string } };
// A picture for the model to look at (the brand kit's "inspiration" uploads). Same rules as the document block:
// base64 bytes, USER turns only. The type must be one of the four the API accepts; callers decide it from the
// file's real bytes (inspiration-files.ts), never from what the browser claimed.
export type ImageMediaType = "image/jpeg" | "image/png" | "image/webp" | "image/gif";
export type ImageBlock = { type: "image"; source: { type: "base64"; media_type: ImageMediaType; data: string } };
export type ChatContentBlock = TextBlock | ToolUseBlock | ToolResultBlock | DocumentBlock | ImageBlock;

export type ChatMessage = { role: "user" | "assistant"; content: string | ChatContentBlock[] };
// A tool the model may "call" (really: fill in). `input_schema` is a JSON Schema.
export type ChatTool = { name: string; description: string; input_schema: Record<string, unknown> };
// Anthropic's own WEB SEARCH tool. Unlike a `ChatTool` it is a "server tool": the API itself runs the searches (we
// never run anything and never answer a tool_use for it), and the reply carries the pages it found. `max_uses` caps
// how many (paid) searches one request may make. The org must have web search enabled in the Anthropic console; if
// not, the API answers with an HTTP error and `callClaude` reports `{ ok: false, reason: "http", status }`.
export const WEB_SEARCH_TOOL_TYPE = "web_search_20250305";
export type WebSearchTool = { type: typeof WEB_SEARCH_TOOL_TYPE; name: "web_search"; max_uses: number };
export function webSearchTool(maxUses: number): WebSearchTool {
  // A bad number must not turn the cap off: whole numbers from 1 up, nothing else.
  return { type: WEB_SEARCH_TOOL_TYPE, name: "web_search", max_uses: Number.isInteger(maxUses) && maxUses >= 1 ? maxUses : 1 };
}
// auto = the model chooses; tool = the model MUST call that tool (used to force a final answer);
// none = the model may NOT call tools (the site chatbot uses it for its last allowed round, so the
// reply is text. The tools are still listed because the API needs them while the conversation
// contains earlier tool calls).
export type ToolChoice = { type: "auto" } | { type: "tool"; name: string } | { type: "none" };

export type ChatRequest = {
  model: string;
  system: string;
  messages: ChatMessage[];
  maxTokens: number;
  tools?: ChatTool[];
  // Server tools (the API runs them, see WebSearchTool). A separate list so `tools` keeps meaning "tools WE run or fill in",
  // which is what every caller reads `input_schema` from. They are sent first, then `tools`.
  serverTools?: WebSearchTool[];
  toolChoice?: ToolChoice;
  // How long to wait before giving up, in milliseconds (see `timeoutFor`). Leave out for the default.
  timeoutMs?: number;
};

export type ChatReply = {
  // All the text blocks of the reply joined together (may be empty, e.g. when a tool is forced).
  text: string;
  // Each tool the model called, with the (unchecked!) input it supplied. `id` is what a
  // tool_result must quote ("" if the API somehow sent none; the site chatbot treats that as a
  // failed reply, the screening assistant never looks at it).
  toolCalls: { id: string; name: string; input: unknown }[];
  // The text and tool_use blocks exactly as the model produced them. To continue a tool
  // conversation we send this back as the assistant turn, followed by our tool_result blocks.
  blocks: (TextBlock | ToolUseBlock)[];
  stopReason: string | null;
  // The https web addresses that the web search tool actually returned (only present when it searched). The model's
  // own text can say anything, so a caller that shows a link the model "found" must check it is in this list.
  searchUrls?: string[];
  // How many web searches the API ran for this reply (only present when at least one ran). Tells "searched and found
  // nothing" (searchCount 1, no searchUrls) apart from "never searched" (neither present).
  searchCount?: number;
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
  const tools = [...(req.serverTools ?? []), ...(req.tools ?? [])];
  if (tools.length > 0) {
    body.tools = tools;
    body.tool_choice = req.toolChoice ?? { type: "auto" };
  }
  return body;
}

// A PDF as a content block, from the file's bytes (a Buffer or Uint8Array). Pure: only wraps the data.
export function pdfDocumentBlock(bytes: Uint8Array): DocumentBlock {
  return { type: "document", source: { type: "base64", media_type: "application/pdf", data: Buffer.from(bytes).toString("base64") } };
}

// An image as a content block, from the file's bytes. Pure: only wraps the data.
export function imageBlock(bytes: Uint8Array, mediaType: ImageMediaType): ImageBlock {
  return { type: "image", source: { type: "base64", media_type: mediaType, data: Buffer.from(bytes).toString("base64") } };
}

// The timeout to use for a request: the default, or the request's own value kept between 1 second and
// MAX_TIMEOUT_MS. Anything that isn't a usable number (NaN, 0, negative, a string from a bug) gives the default.
export function timeoutFor(requested: number | undefined): number {
  if (typeof requested !== "number" || !Number.isFinite(requested) || requested <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(requested, 1_000), MAX_TIMEOUT_MS);
}

// ---------- 2. Read the reply ----------

// The API answers with a list of "content blocks": {type:"text", text} and {type:"tool_use",
// id, name, input}. Returns null if the shape isn't what we expect (so the caller treats it as a
// failure instead of guessing).
export function parseChatReply(body: unknown): ChatReply | null {
  if (typeof body !== "object" || body === null) return null;
  const { content, stop_reason } = body as { content?: unknown; stop_reason?: unknown };
  if (!Array.isArray(content)) return null;

  const texts: string[] = [];
  const toolCalls: { id: string; name: string; input: unknown }[] = [];
  const blocks: (TextBlock | ToolUseBlock)[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const b = block as { type?: unknown; text?: unknown; id?: unknown; name?: unknown; input?: unknown };
    if (b.type === "text" && typeof b.text === "string") {
      texts.push(b.text);
      blocks.push({ type: "text", text: b.text });
    }
    if (b.type === "tool_use" && typeof b.name === "string") {
      const id = typeof b.id === "string" ? b.id : "";
      toolCalls.push({ id, name: b.name, input: b.input });
      blocks.push({ type: "tool_use", id, name: b.name, input: b.input });
    }
  }
  const searchUrls = readSearchUrls(content);
  const searchCount = content.filter((b) => isWebSearchCall(b)).length;
  return {
    text: texts.join("\n").trim(),
    toolCalls,
    blocks,
    stopReason: typeof stop_reason === "string" ? stop_reason : null,
    // Only added when there is something, so replies from requests without web search keep their old shape.
    ...(searchUrls.length > 0 ? { searchUrls } : {}),
    ...(searchCount > 0 ? { searchCount } : {}),
  };
}

// A search the API ran for us: a `server_tool_use` block for the web search tool. (It is NOT a `tool_use`, so it never
// lands in `toolCalls`: we must never try to answer it.)
function isWebSearchCall(block: unknown): boolean {
  if (typeof block !== "object" || block === null) return false;
  const b = block as { type?: unknown; name?: unknown };
  return b.type === "server_tool_use" && b.name === "web_search";
}

// The addresses inside `web_search_tool_result` blocks: content is a list of { type: "web_search_result", url, ... }.
// An error result has an object (not a list) as its content and yields nothing. Only https addresses are kept, no
// repeats. Pure, so it is tested without the network.
export function readSearchUrls(content: unknown[]): string[] {
  const urls: string[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const b = block as { type?: unknown; content?: unknown };
    if (b.type !== "web_search_tool_result" || !Array.isArray(b.content)) continue;
    for (const item of b.content) {
      const url = typeof item === "object" && item !== null ? (item as { url?: unknown }).url : null;
      if (typeof url === "string" && url.startsWith("https://") && !urls.includes(url)) urls.push(url);
    }
  }
  return urls;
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
      signal: AbortSignal.timeout(timeoutFor(req.timeoutMs)),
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
