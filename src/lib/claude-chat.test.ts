// Tests for src/lib/claude-chat.ts: `buildChatRequestBody`, `parseChatReply` and `callClaude`, the
// screening assistant's only network call. Run with `npm test`.
//
// `callClaude` is the code that sends a candidate's conversation to Anthropic and turns every
// possible outcome (success, HTTP error, network error, timeout, garbage reply) into a plain result
// object that the screening Server Action can act on. The action's promises depend on it, for
// example "a failed Claude call stores nothing so the candidate can resend".
//
// `stubFetch` (see test-helpers.ts) swaps the real `fetch` for a fake for ONE test and puts it back
// afterwards, so nothing here touches the network.
//
// PRIVACY PROMISES THAT HAVE TESTS HERE
// - The API key goes in a header only, never in the body.
// - On an HTTP error we do NOT read the response body (it could echo candidate text).
// - Nothing is written to the console (the file says "never log request or reply bodies").
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildChatRequestBody,
  callClaude,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  parseChatReply,
  readSearchUrls,
  webSearchTool,
  WEB_SEARCH_TOOL_TYPE,
  imageBlock,
  pdfDocumentBlock,
  SCREENING_MODEL,
  timeoutFor,
  type ChatRequest,
} from "./claude-chat.ts";
import { fetchCall, jsonResponse, stubFetch } from "./test-helpers.ts";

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

describe("buildChatRequestBody", () => {
  it("carries the model, system prompt, messages and token cap through unchanged", () => {
    assert.deepEqual(buildChatRequestBody(request), {
      model: SCREENING_MODEL,
      max_tokens: 500,
      system: "You are a screening assistant.",
      messages: request.messages,
    });
  });

  it("adds the tools and the forced choice when there are tools", () => {
    const body = buildChatRequestBody(withForcedTool);
    assert.deepEqual(body.tools, withForcedTool.tools);
    assert.deepEqual(body.tool_choice, { type: "tool", name: "submit_assessment" });
  });

  it("lets the model choose ('auto') when tools are given without a choice", () => {
    const tools = [{ name: "t", description: "d", input_schema: {} }];
    assert.deepEqual(buildChatRequestBody({ ...request, tools }).tool_choice, { type: "auto" });
  });

  it("leaves tools out entirely when there are none, even an empty list (the API rejects `tools: []`)", () => {
    for (const tools of [undefined, []]) {
      const body = buildChatRequestBody({ ...request, tools, toolChoice: { type: "auto" } });
      assert.equal("tools" in body, false);
      assert.equal("tool_choice" in body, false);
    }
  });
});

describe("parseChatReply", () => {
  it("joins text blocks with a newline, collects tool calls (with their ids) and reads the stop reason", () => {
    assert.deepEqual(
      parseChatReply({
        stop_reason: "tool_use",
        content: [
          { type: "text", text: "Thank you." },
          { type: "text", text: "Goodbye." },
          { type: "tool_use", id: "toolu_1", name: "submit_assessment", input: { a: 1 } },
        ],
      }),
      {
        text: "Thank you.\nGoodbye.",
        toolCalls: [{ id: "toolu_1", name: "submit_assessment", input: { a: 1 } }],
        // The blocks are what we echo back as the assistant turn when we answer a tool call.
        blocks: [
          { type: "text", text: "Thank you." },
          { type: "text", text: "Goodbye." },
          { type: "tool_use", id: "toolu_1", name: "submit_assessment", input: { a: 1 } },
        ],
        stopReason: "tool_use",
      },
    );
  });

  it("uses an empty id when the API sent none or a non-string one (callers that need ids reject it)", () => {
    for (const id of [undefined, 5, null]) {
      const reply = parseChatReply({ content: [{ type: "tool_use", id, name: "t", input: {} }] })!;
      assert.equal(reply.toolCalls[0].id, "", `id ${String(id)}`);
      assert.deepEqual(reply.blocks, [{ type: "tool_use", id: "", name: "t", input: {} }]);
    }
  });

  it("trims the joined text, and skips text blocks whose text isn't a string", () => {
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

  it("ignores unknown block types, junk blocks, and tool_use blocks without a string name", () => {
    const reply = parseChatReply({
      content: [{ type: "thinking" }, null, "text", 7, { type: "tool_use", name: 5, input: {} }, { type: "tool_use", name: "ok", input: 1 }],
    })!;
    assert.deepEqual(reply.toolCalls, [{ id: "", name: "ok", input: 1 }]);
    assert.deepEqual(reply.blocks, [{ type: "tool_use", id: "", name: "ok", input: 1 }]); // junk blocks never reach `blocks`
    assert.equal(reply.text, "");
  });

  it("stopReason is null unless the API sent a string", () => {
    assert.equal(parseChatReply({ content: [], stop_reason: 5 })!.stopReason, null);
    assert.equal(parseChatReply({ content: [] })!.stopReason, null);
    assert.equal(parseChatReply({ content: [], stop_reason: "max_tokens" })!.stopReason, "max_tokens");
  });

  it("rejects anything that isn't an object with a content array", () => {
    for (const body of [undefined, null, 0, "x", true, [], {}, { content: null }, { content: "nope" }, { content: {} }]) {
      assert.equal(parseChatReply(body), null, JSON.stringify(body));
    }
  });
});

describe("callClaude: success", () => {
  it("returns a good reply parsed as { ok: true, reply }", async (t) => {
    stubFetch(t, async () =>
      jsonResponse({
        stop_reason: "end_turn",
        content: [
          { type: "text", text: "Thanks! Which testing tools did you use?" },
          { type: "text", text: "Take your time." },
        ],
      }),
    );
    assert.deepEqual(await callClaude("sk-test", request), {
      ok: true,
      reply: {
        text: "Thanks! Which testing tools did you use?\nTake your time.",
        toolCalls: [],
        blocks: [
          { type: "text", text: "Thanks! Which testing tools did you use?" },
          { type: "text", text: "Take your time." },
        ],
        stopReason: "end_turn",
      },
    });
  });

  it("passes a tool call (the final assessment) through unchanged for the caller to validate", async (t) => {
    // callClaude does NOT trust or check the tool input; screening.ts's parseAssessment does that.
    const input = { summary: "anything the model said", ratings: "not even the right shape" };
    stubFetch(t, async () => jsonResponse({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_9", name: "submit_assessment", input }] }));
    const result = await callClaude("sk-test", withForcedTool);
    assert.ok(result.ok);
    assert.deepEqual(result.reply.toolCalls, [{ id: "toolu_9", name: "submit_assessment", input }]);
    assert.equal(result.reply.text, ""); // a forced tool call may have no text at all
  });

  it("counts an empty content list as a successful, empty reply (not an error)", async (t) => {
    stubFetch(t, async () => jsonResponse({ content: [] }));
    assert.deepEqual(await callClaude("k", request), {
      ok: true,
      reply: { text: "", toolCalls: [], blocks: [], stopReason: null },
    });
  });
});

describe("callClaude: what it sends", () => {
  it("makes one POST to the Messages API with the right headers", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse({ content: [] }));
    await callClaude("sk-test-key", request);
    assert.equal(stub.mock.callCount(), 1);
    const { url, init } = fetchCall(stub);
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    assert.equal(init.method, "POST");
    assert.deepEqual(init.headers, {
      "content-type": "application/json",
      "x-api-key": "sk-test-key",
      "anthropic-version": "2023-06-01",
    });
  });

  it("sends exactly what buildChatRequestBody produces, tools and forced choice included", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse({ content: [] }));
    await callClaude("k", withForcedTool);
    const sent = JSON.parse(String(fetchCall(stub).init.body));
    assert.deepEqual(sent, JSON.parse(JSON.stringify(buildChatRequestBody(withForcedTool))));
  });

  it("never puts the API key in the request body", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse({ content: [] }));
    await callClaude("sk-super-secret-key", request);
    assert.ok(!String(fetchCall(stub).init.body).includes("sk-super-secret-key"));
  });

  it("asks fetch not to cache (a cached interview would be a privacy bug) and sets a timeout", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse({ content: [] }));
    await callClaude("k", request);
    const { init } = fetchCall(stub);
    assert.equal(init.cache, "no-store");
    // AbortSignal.timeout() makes an AbortSignal; without one a hung request would hold the page open forever.
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(init.signal.aborted, false); // not already expired when the request starts
  });
});

describe("callClaude: failures", () => {
  // Anthropic's real error codes: 400 bad request, 401 bad key, 403 forbidden, 429 rate limited,
  // 500 their bug, 529 overloaded. All become { reason: "http", status } and nothing else.
  for (const status of [400, 401, 403, 404, 429, 500, 503, 529]) {
    it(`HTTP ${status} gives { ok: false, reason: "http", status } and nothing else`, async (t) => {
      stubFetch(t, async () => new Response("error body", { status }));
      // deepEqual is strict about extra keys, so this also proves no response text was copied into the result.
      assert.deepEqual(await callClaude("k", request), { ok: false, reason: "http", status });
    });
  }

  it("on an HTTP error the response body is never read (it could repeat the candidate's words)", async (t) => {
    const response = new Response("echoing the candidate's words back", { status: 429 });
    stubFetch(t, async () => response);
    await callClaude("k", request);
    assert.equal(response.bodyUsed, false);
  });

  it("a network failure gives reason 'network'", async (t) => {
    stubFetch(t, async () => {
      throw new TypeError("fetch failed");
    });
    assert.deepEqual(await callClaude("k", request), { ok: false, reason: "network" });
  });

  it("a timeout gives reason 'timeout' (AbortSignal.timeout throws a DOMException named TimeoutError)", async (t) => {
    stubFetch(t, async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    });
    assert.deepEqual(await callClaude("k", request), { ok: false, reason: "timeout" });
  });

  it("only a real TimeoutError counts as a timeout; other aborts, odd errors and non-errors are 'network'", async (t) => {
    let thrown: unknown;
    stubFetch(t, async () => {
      throw thrown;
    });
    const cases: [description: string, value: unknown][] = [
      ["someone cancelled the request (AbortError)", new DOMException("aborted", "AbortError")],
      ["an ordinary error", new Error("socket hang up")],
      ["a plain string", "a plain string"],
      ["a lookalike object that isn't an Error", { name: "TimeoutError" }],
    ];
    for (const [description, value] of cases) {
      thrown = value;
      assert.deepEqual(await callClaude("k", request), { ok: false, reason: "network" }, description);
    }
  });

  it("a 200 whose body is not JSON gives 'bad_reply'", async (t) => {
    stubFetch(t, async () => new Response("<html>gateway page</html>", { status: 200 }));
    assert.deepEqual(await callClaude("k", request), { ok: false, reason: "bad_reply" });
  });

  it("a 200 with JSON of the wrong shape gives 'bad_reply'", async (t) => {
    let body: unknown;
    stubFetch(t, async () => jsonResponse(body));
    for (body of [null, 42, "text", [], {}, { content: "not a list" }, { content: { type: "text" } }]) {
      assert.deepEqual(await callClaude("k", request), { ok: false, reason: "bad_reply" }, JSON.stringify(body));
    }
  });

  it("writes nothing to the console, whether the call works or fails", async (t) => {
    // The module promises never to log request or reply bodies (they hold the candidate's words).
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) => t.mock.method(console, level, () => {}));
    let respond: () => Promise<Response> = async () => jsonResponse({ content: [{ type: "text", text: "secret answer" }] });
    stubFetch(t, () => respond());

    await callClaude("k", request);
    respond = async () => new Response("secret", { status: 500 });
    await callClaude("k", request);
    respond = async () => {
      throw new TypeError("fetch failed");
    };
    await callClaude("k", request);

    for (const spy of spies) assert.equal(spy.mock.callCount(), 0);
  });
});

describe("pdfDocumentBlock and PDF messages (used by the resume import)", () => {
  it("wraps the bytes as base64 in a document block", () => {
    // "%PDF-" = 0x25 0x50 0x44 0x46 0x2d. Base64 works on 3-byte groups: 25 50 44 -> "JVBE", then
    // 46 2d (2 bytes, padded) -> "Ri0=". So the five bytes encode to "JVBERi0=".
    assert.deepEqual(pdfDocumentBlock(Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d])), {
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: "JVBERi0=" },
    });
  });

  it("goes into the request body exactly as given, next to the instruction text", () => {
    const block = pdfDocumentBlock(Uint8Array.from([1, 2, 3]));
    const withPdf: ChatRequest = {
      ...withForcedTool,
      messages: [{ role: "user", content: [block, { type: "text", text: "Read this resume." }] }],
    };
    const body = buildChatRequestBody(withPdf) as { messages: { content: unknown[] }[] };
    assert.deepEqual(body.messages[0].content, [block, { type: "text", text: "Read this resume." }]);
  });

  it("the reply is still read the same way when the request carried a document", async (t) => {
    stubFetch(t, async () => jsonResponse({ content: [{ type: "tool_use", id: "tu_1", name: "submit_assessment", input: { ok: 1 } }], stop_reason: "tool_use" }));
    const result = await callClaude("k", { ...withForcedTool, messages: [{ role: "user", content: [pdfDocumentBlock(Uint8Array.from([1]))] }] });
    assert.ok(result.ok);
    assert.deepEqual(result.reply.toolCalls, [{ id: "tu_1", name: "submit_assessment", input: { ok: 1 } }]);
  });
});

describe("imageBlock (used by the brand kit's inspiration uploads)", () => {
  it("wraps the bytes as base64 with the given media type", () => {
    // 0xFF 0xD8 0xFF = a JPEG start. Base64 of one 3-byte group: ff d8 ff -> 111111 111101 100011 111111 -> "/9j/".
    assert.deepEqual(imageBlock(Uint8Array.from([0xff, 0xd8, 0xff]), "image/jpeg"), {
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: "/9j/" },
    });
  });
  it("keeps whatever media type it is given, and goes into the request body as is", () => {
    const block = imageBlock(Uint8Array.from([1, 2, 3]), "image/webp");
    assert.equal(block.source.media_type, "image/webp");
    const body = buildChatRequestBody({ ...request, messages: [{ role: "user", content: [block, { type: "text", text: "Look." }] }] }) as { messages: { content: unknown[] }[] };
    assert.deepEqual(body.messages[0].content, [block, { type: "text", text: "Look." }]);
  });
});

describe("timeoutFor and the timeout actually used", () => {
  it("the default is 45 seconds and the ceiling 2 minutes (pinned)", () => {
    assert.equal(DEFAULT_TIMEOUT_MS, 45_000);
    assert.equal(MAX_TIMEOUT_MS, 120_000);
  });

  it("no request value gives the default", () => {
    assert.equal(timeoutFor(undefined), DEFAULT_TIMEOUT_MS);
  });

  it("a request value is used, kept between 1 second and the ceiling (both edges, and one beyond each)", () => {
    assert.equal(timeoutFor(90_000), 90_000);
    assert.equal(timeoutFor(1_000), 1_000); // exactly the floor
    assert.equal(timeoutFor(999), 1_000); // one below: raised to the floor
    assert.equal(timeoutFor(120_000), 120_000); // exactly the ceiling
    assert.equal(timeoutFor(120_001), 120_000); // one above: cut to the ceiling
    assert.equal(timeoutFor(Number.MAX_SAFE_INTEGER), 120_000);
  });

  it("anything that is not a usable positive number falls back to the default, never to 'no limit'", () => {
    for (const bad of [0, -5, NaN, Infinity, -Infinity, "90000" as unknown as number, null as unknown as number]) {
      assert.equal(timeoutFor(bad), DEFAULT_TIMEOUT_MS, `${String(bad)} must give the default`);
    }
  });

  it("callClaude passes the chosen timeout to AbortSignal.timeout", async (t) => {
    stubFetch(t, async () => jsonResponse({ content: [] }));
    const spy = t.mock.method(AbortSignal, "timeout");
    await callClaude("k", request);
    await callClaude("k", { ...request, timeoutMs: 90_000 });
    assert.deepEqual(spy.mock.calls.map((c) => c.arguments[0]), [45_000, 90_000]);
  });
});

// ---------- The web search server tool (used by "Check this name") ----------

describe("webSearchTool", () => {
  it("is the API's own tool shape, with the number of searches it is allowed", () => {
    // The literal string is pinned here on purpose: it is what the API recognises (checked live, Dec 2026).
    assert.equal(WEB_SEARCH_TOOL_TYPE, "web_search_20250305");
    assert.deepEqual(webSearchTool(3), { type: "web_search_20250305", name: "web_search", max_uses: 3 });
  });

  it("a request with only a server tool still sends tools, and one with neither sends none", () => {
    assert.deepEqual(buildChatRequestBody({ ...request, serverTools: [webSearchTool(1)] }).tools, [{ type: "web_search_20250305", name: "web_search", max_uses: 1 }]);
    assert.equal("tools" in buildChatRequestBody({ ...request, serverTools: [], tools: [] }), false);
    assert.equal("tool_choice" in buildChatRequestBody({ ...request, serverTools: [] }), false);
  });

  it("never turns the cap off: a bad number becomes 1", () => {
    for (const bad of [0, -2, 1.5, NaN, Infinity, "3" as unknown as number]) {
      assert.equal(webSearchTool(bad).max_uses, 1, `${String(bad)} must give 1`);
    }
    assert.equal(webSearchTool(1).max_uses, 1);
  });

  it("is sent in the request body next to a normal tool, with the tool choice left on auto", () => {
    const body = buildChatRequestBody({
      ...request,
      serverTools: [webSearchTool(2)],
      tools: [{ name: "submit_x", description: "d", input_schema: { type: "object" } }],
    });
    assert.deepEqual(body.tools, [
      { type: "web_search_20250305", name: "web_search", max_uses: 2 },
      { name: "submit_x", description: "d", input_schema: { type: "object" } },
    ]);
    assert.deepEqual(body.tool_choice, { type: "auto" });
  });
});

describe("readSearchUrls and parseChatReply with web search", () => {
  const result = (urls: unknown[]) => ({
    type: "web_search_tool_result",
    tool_use_id: "srvtoolu_1",
    content: urls.map((url) => ({ type: "web_search_result", url, title: "t" })),
  });

  it("collects the https addresses the search returned, once each, in order", () => {
    const content = [
      { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "x" } },
      result(["https://a.example/1", "https://b.example/2", "https://a.example/1"]),
      result(["https://c.example/3"]),
    ];
    assert.deepEqual(readSearchUrls(content), ["https://a.example/1", "https://b.example/2", "https://c.example/3"]);
  });

  it("drops addresses that are not https, not text, or inside something that is not a search result", () => {
    const content = [
      result(["http://plain.example/", "javascript:alert(1)", 42, null, "https://ok.example/"]),
      { type: "text", text: "see https://in-text.example/ ", content: [{ url: "https://sneaky.example/" }] },
      { type: "tool_use", id: "t", name: "n", input: { url: "https://input.example/" } },
    ];
    assert.deepEqual(readSearchUrls(content), ["https://ok.example/"]);
  });

  it("an error result (an object, not a list) yields nothing, and so do non-block entries", () => {
    const content = [
      { type: "web_search_tool_result", tool_use_id: "s", content: { type: "web_search_tool_result_error", error_code: "unavailable" } },
      null,
      "text",
      7,
    ];
    assert.deepEqual(readSearchUrls(content), []);
  });

  it("parseChatReply adds searchUrls only when the search returned something, and ignores the server blocks otherwise", () => {
    const searched = parseChatReply({
      stop_reason: "end_turn",
      content: [
        { type: "server_tool_use", id: "srvtoolu_1", name: "web_search", input: { query: "x" } },
        result(["https://a.example/1"]),
        { type: "text", text: "Found one." },
        { type: "tool_use", id: "toolu_9", name: "submit_x", input: { ok: true } },
      ],
    });
    assert.deepEqual(searched?.searchUrls, ["https://a.example/1"]);
    assert.equal(searched?.searchCount, 1);
    // The server_tool_use block is NOT one of our tool calls: we must never try to answer it.
    assert.deepEqual(searched?.toolCalls, [{ id: "toolu_9", name: "submit_x", input: { ok: true } }]);
    assert.equal(searched?.text, "Found one.");

    const plain = parseChatReply({ stop_reason: "end_turn", content: [{ type: "text", text: "Hi" }] });
    assert.equal(plain !== null && "searchUrls" in plain, false);
    assert.equal(plain !== null && "searchCount" in plain, false);
  });

  it("counts searches that found nothing: searchCount is set but searchUrls is not", () => {
    const reply = parseChatReply({
      stop_reason: "end_turn",
      content: [
        { type: "server_tool_use", id: "s1", name: "web_search", input: { query: "x" } },
        { type: "web_search_tool_result", tool_use_id: "s1", content: [] },
        { type: "server_tool_use", id: "s2", name: "web_search", input: { query: "y" } },
        { type: "web_search_tool_result", tool_use_id: "s2", content: [] },
      ],
    });
    assert.equal(reply?.searchCount, 2);
    assert.equal(reply !== null && "searchUrls" in reply, false);
  });

  it("only a server_tool_use block for web_search counts as a search", () => {
    const reply = parseChatReply({
      stop_reason: "end_turn",
      content: [
        { type: "server_tool_use", id: "s1", name: "code_execution", input: {} },
        { type: "tool_use", id: "t1", name: "web_search", input: {} },
        null,
        "server_tool_use",
      ],
    });
    assert.equal(reply !== null && "searchCount" in reply, false);
  });

  it("keeps the stop reason pause_turn, so a caller can tell the answer is unfinished", () => {
    const reply = parseChatReply({ stop_reason: "pause_turn", content: [{ type: "text", text: "Searching" }] });
    assert.equal(reply?.stopReason, "pause_turn");
  });
});
