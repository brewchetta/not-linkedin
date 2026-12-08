// Tests for src/lib/claude-chat.ts, mainly `callClaude`, the screening assistant's only network call.
// Run with `npm test`.
//
// WHY THIS FILE EXISTS
// `screening.test.ts` already checks the two PURE helpers of this module (`buildChatRequestBody`
// and `parseChatReply`) in one test each. What was never tested is `callClaude` itself: the code
// that sends a candidate's conversation to Anthropic and turns every possible outcome (success,
// HTTP error, network error, timeout, garbage reply) into a plain result object that the
// screening Server Action can act on. The action's promises depend on it, for example
// "a failed Claude call stores nothing so the candidate can resend".
//
// HOW WE TEST A NETWORK CALL WITHOUT THE NETWORK
// `t.mock.method(globalThis, "fetch", fn)` swaps the real `fetch` for `fn` while ONE test runs
// and restores it automatically afterwards (so nothing leaks between tests). `fn` returns a
// `Response` object just like the real API would. `fetchStub.mock.calls` remembers what we SENT.
//
// PRIVACY PROMISES THAT HAVE TESTS HERE
// - The API key goes in a header only, never in the body.
// - On an HTTP error we do NOT read the response body (it could echo candidate text).
// - Nothing is written to the console (the file says "never log request or reply bodies").
import test from "node:test";
import assert from "node:assert/strict";
import { buildChatRequestBody, callClaude, parseChatReply, SCREENING_MODEL, type ChatRequest } from "./claude-chat.ts";

// ---------- helpers ----------

// A normal interview request. Individual tests tweak it with `{ ...request, ... }`.
const request: ChatRequest = {
  model: SCREENING_MODEL,
  system: "You are a screening assistant.",
  messages: [{ role: "user", content: "I built our checkout flow in React." }],
  maxTokens: 500,
};

// A tool plus "you must call it": how the app forces the final assessment on the last turn.
const withForcedTool: ChatRequest = {
  ...request,
  tools: [{ name: "submit_assessment", description: "Submit the assessment", input_schema: { type: "object" } }],
  toolChoice: { type: "tool", name: "submit_assessment" },
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// What `fetch` was called with, typed so tests can read `.headers`, `.body` and so on.
type FetchArgs = [url: string, init: RequestInit];
const lastCall = (stub: { mock: { calls: { arguments: unknown[] }[] } }) =>
  stub.mock.calls[0].arguments as unknown as FetchArgs;

// ---------- callClaude: success ----------

test("callClaude: a good reply comes back parsed as { ok: true, reply }", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    jsonResponse({
      stop_reason: "end_turn",
      content: [
        { type: "text", text: "Thanks! Which testing tools did you use?" },
        { type: "text", text: "Take your time." },
      ],
    }),
  );

  const result = await callClaude("sk-test", request);

  assert.deepEqual(result, {
    ok: true,
    reply: { text: "Thanks! Which testing tools did you use?\nTake your time.", toolCalls: [], stopReason: "end_turn" },
  });
});

test("callClaude: a tool call (the final assessment) is passed through unchanged for the caller to validate", async (t) => {
  // callClaude does NOT trust or check the tool input; screening.ts's parseAssessment does that.
  const input = { summary: "anything the model said", ratings: "not even the right shape" };
  t.mock.method(globalThis, "fetch", async () =>
    jsonResponse({ stop_reason: "tool_use", content: [{ type: "tool_use", name: "submit_assessment", input }] }),
  );

  const result = await callClaude("sk-test", withForcedTool);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.reply.toolCalls, [{ name: "submit_assessment", input }]);
    assert.equal(result.reply.text, ""); // a forced tool call may have no text at all
  }
});

test("callClaude: an empty content list is still a successful, empty reply (not an error)", async (t) => {
  t.mock.method(globalThis, "fetch", async () => jsonResponse({ content: [] }));
  assert.deepEqual(await callClaude("k", request), {
    ok: true,
    reply: { text: "", toolCalls: [], stopReason: null },
  });
});

// ---------- callClaude: what we send ----------

test("callClaude: sends one POST to the Messages API with the right headers", async (t) => {
  const fetchStub = t.mock.method(globalThis, "fetch", async () => jsonResponse({ content: [] }));

  await callClaude("sk-test-key", request);

  assert.equal(fetchStub.mock.callCount(), 1);
  const [url, init] = lastCall(fetchStub);
  assert.equal(url, "https://api.anthropic.com/v1/messages");
  assert.equal(init.method, "POST");
  assert.deepEqual(init.headers, {
    "content-type": "application/json",
    "x-api-key": "sk-test-key",
    "anthropic-version": "2023-06-01",
  });
});

test("callClaude: the body is exactly what buildChatRequestBody produces, tools and forced choice included", async (t) => {
  const fetchStub = t.mock.method(globalThis, "fetch", async () => jsonResponse({ content: [] }));

  await callClaude("k", withForcedTool);

  const [, init] = lastCall(fetchStub);
  const sent = JSON.parse(String(init.body));
  assert.deepEqual(sent, JSON.parse(JSON.stringify(buildChatRequestBody(withForcedTool))));
  assert.deepEqual(sent.tool_choice, { type: "tool", name: "submit_assessment" });
  assert.equal(sent.model, SCREENING_MODEL);
});

test("callClaude: the API key is never placed in the request body", async (t) => {
  const fetchStub = t.mock.method(globalThis, "fetch", async () => jsonResponse({ content: [] }));

  await callClaude("sk-super-secret-key", request);

  const [, init] = lastCall(fetchStub);
  assert.ok(!String(init.body).includes("sk-super-secret-key"));
});

test("callClaude: asks fetch not to cache (a cached interview would be a privacy bug) and sets a timeout", async (t) => {
  const fetchStub = t.mock.method(globalThis, "fetch", async () => jsonResponse({ content: [] }));

  await callClaude("k", request);

  const [, init] = lastCall(fetchStub);
  assert.equal(init.cache, "no-store");
  // AbortSignal.timeout() makes an AbortSignal; without one a hung request would hold the page open forever.
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.signal.aborted, false); // not already expired when the request starts
});

// ---------- callClaude: failures ----------

// Anthropic's real error codes: 400 bad request, 401 bad key, 403 forbidden, 429 rate limited,
// 500 their bug, 529 overloaded. All become { reason: "http", status } and nothing else.
for (const status of [400, 401, 403, 404, 429, 500, 503, 529]) {
  test(`callClaude: HTTP ${status} gives { ok: false, reason: "http", status } and nothing else`, async (t) => {
    t.mock.method(globalThis, "fetch", async () => new Response("error body", { status }));
    // deepEqual is strict about extra keys, so this also proves no response text was copied into the result.
    assert.deepEqual(await callClaude("k", request), { ok: false, reason: "http", status });
  });
}

test("callClaude: on an HTTP error the response body is never read", async (t) => {
  // The error body could repeat what the candidate wrote. We promise to neither read nor keep it.
  const response = new Response("echoing the candidate's words back", { status: 429 });
  t.mock.method(globalThis, "fetch", async () => response);

  await callClaude("k", request);

  assert.equal(response.bodyUsed, false);
});

test("callClaude: a network failure gives reason 'network'", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("fetch failed");
  });
  assert.deepEqual(await callClaude("k", request), { ok: false, reason: "network" });
});

test("callClaude: a timeout gives reason 'timeout' (AbortSignal.timeout throws a TimeoutError)", async (t) => {
  // This is the real shape of the error: in Node it is a DOMException named "TimeoutError".
  t.mock.method(globalThis, "fetch", async () => {
    throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  });
  assert.deepEqual(await callClaude("k", request), { ok: false, reason: "timeout" });
});

test("callClaude: only a TimeoutError counts as a timeout; other aborts, odd errors and non-errors are 'network'", async (t) => {
  const thrown: unknown[] = [
    new DOMException("aborted", "AbortError"), // someone cancelled the request: not a timeout
    new Error("socket hang up"),
    "a plain string",
    { name: "TimeoutError" }, // looks like one but isn't an Error, so we don't trust it
  ];
  for (const value of thrown) {
    t.mock.method(globalThis, "fetch", async () => {
      throw value;
    });
    assert.deepEqual(await callClaude("k", request), { ok: false, reason: "network" }, String(value));
  }
});

test("callClaude: a 200 whose body is not JSON gives 'bad_reply'", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response("<html>gateway page</html>", { status: 200 }));
  assert.deepEqual(await callClaude("k", request), { ok: false, reason: "bad_reply" });
});

test("callClaude: a 200 with JSON of the wrong shape gives 'bad_reply'", async (t) => {
  const wrongShapes: unknown[] = [null, 42, "text", [], {}, { content: "not a list" }, { content: { type: "text" } }];
  for (const body of wrongShapes) {
    t.mock.method(globalThis, "fetch", async () => jsonResponse(body));
    assert.deepEqual(await callClaude("k", request), { ok: false, reason: "bad_reply" }, JSON.stringify(body));
  }
});

test("callClaude: writes nothing to the console, whether the call works or fails", async (t) => {
  // The module promises never to log request or reply bodies (they hold the candidate's words).
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) => t.mock.method(console, level, () => {}));

  t.mock.method(globalThis, "fetch", async () => jsonResponse({ content: [{ type: "text", text: "secret answer" }] }));
  await callClaude("k", request);
  t.mock.method(globalThis, "fetch", async () => new Response("secret", { status: 500 }));
  await callClaude("k", request);
  t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("fetch failed");
  });
  await callClaude("k", request);

  for (const spy of spies) assert.equal(spy.mock.callCount(), 0);
});

// ---------- buildChatRequestBody / parseChatReply: extra edge cases ----------
// (The basics are in screening.test.ts; these cover details that tests there don't pin down.)

test("buildChatRequestBody: tools default to tool_choice 'auto', and an empty tools list is left out entirely", () => {
  const tools = [{ name: "t", description: "d", input_schema: {} }];
  assert.deepEqual(buildChatRequestBody({ ...request, tools }).tool_choice, { type: "auto" });
  // Sending `tools: []` makes the API reject the request, so it must be omitted.
  const none = buildChatRequestBody({ ...request, tools: [], toolChoice: { type: "auto" } });
  assert.equal("tools" in none, false);
  assert.equal("tool_choice" in none, false);
});

test("buildChatRequestBody: carries the model, system prompt, messages and token cap through unchanged", () => {
  assert.deepEqual(buildChatRequestBody(request), {
    model: SCREENING_MODEL,
    max_tokens: 500,
    system: "You are a screening assistant.",
    messages: request.messages,
  });
});

test("parseChatReply: trims the joined text, and skips text blocks whose text isn't a string", () => {
  const reply = parseChatReply({
    content: [
      { type: "text", text: "  Hello  " },
      { type: "text", text: 42 }, // malformed: ignored
      { type: "text" }, // malformed: ignored
      { type: "text", text: "World\n" },
    ],
  })!;
  assert.equal(reply.text, "Hello  \nWorld"); // joined with a newline, then trimmed at both ends
});

test("parseChatReply: ignores junk blocks, and tool_use blocks without a string name", () => {
  const reply = parseChatReply({
    content: [null, "text", 7, { type: "tool_use", name: 5, input: {} }, { type: "tool_use", name: "ok", input: 1 }],
  })!;
  assert.deepEqual(reply.toolCalls, [{ name: "ok", input: 1 }]);
  assert.equal(reply.text, "");
});

test("parseChatReply: stopReason is null unless the API sent a string", () => {
  assert.equal(parseChatReply({ content: [], stop_reason: 5 })!.stopReason, null);
  assert.equal(parseChatReply({ content: [] })!.stopReason, null);
  assert.equal(parseChatReply({ content: [], stop_reason: "max_tokens" })!.stopReason, "max_tokens");
});

test("parseChatReply: anything that isn't an object with a content array is rejected", () => {
  for (const body of [undefined, null, 0, "x", true, [], {}, { content: null }]) {
    assert.equal(parseChatReply(body), null, JSON.stringify(body));
  }
});
