// Tests for src/lib/embeddings.ts: the Voyage AI embeddings client. Run with `npm test`.
//
// Nothing here touches the internet: `stubFetch` (test-helpers.ts) replaces `fetch` for one test.
//
// WHAT WE PROMISE (and test)
// - One request goes to Voyage's endpoint with the key in the Authorization header only, and the
//   body asks for exactly our model, dimension, input type and "do not silently truncate".
// - A reply is trusted only if it has one embedding per text, in the right order, each of exactly
//   1024 finite numbers. Anything else is "bad_response", never a throw.
// - Every failure (no key, bad input, HTTP error, network error, timeout) is a short fixed reason;
//   the response body is never read on an error status.
// - The constants match migration 0020 (vector size, model name stored per row).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  EMBED_TIMEOUT_MS,
  MAX_TEXTS_PER_REQUEST,
  MAX_TEXT_CHARS,
  VOYAGE_API_URL,
  embedMany,
  embedQuery,
  embedTexts,
  parseEmbeddingsResponse,
  toBatches,
  toVectorLiteral,
} from "./embeddings.ts";
import { fetchCall, jsonResponse, stubFetch } from "./test-helpers.ts";

const KEY = "pa-test-key-123";

// A fake embedding of the right size whose first number tells us which text it belongs to.
function fakeVector(marker: number): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0.5);
  v[0] = marker;
  return v;
}

// A fake Voyage reply for `count` texts (item i has marker i), optionally with usage.
function fakeReply(count: number, tokens: number | null = 7) {
  return {
    object: "list",
    data: Array.from({ length: count }, (_, i) => ({ object: "embedding", embedding: fakeVector(i), index: i })),
    model: EMBEDDING_MODEL,
    usage: tokens === null ? {} : { total_tokens: tokens },
  };
}

describe("the pinned settings", () => {
  it("pins the endpoint, model, size, limits (literals, so a wrong change is caught)", () => {
    assert.equal(VOYAGE_API_URL, "https://api.voyageai.com/v1/embeddings");
    assert.equal(EMBEDDING_MODEL, "voyage-4");
    assert.equal(EMBEDDING_DIMENSIONS, 1024);
    assert.equal(EMBED_TIMEOUT_MS, 20_000);
    assert.equal(MAX_TEXTS_PER_REQUEST, 128);
    assert.equal(MAX_TEXT_CHARS, 10_000);
  });

  it("matches migration 0020: the vector size and the table's columns", () => {
    const sql = readFileSync(new URL("../../supabase/migrations/0020_knowledge_chunks.sql", import.meta.url), "utf8");
    // The column and the search function's parameter both use the same size.
    const sizes = [...sql.matchAll(/extensions\.vector\((\d+)\)/g)].map((m) => Number(m[1]));
    assert.ok(sizes.length >= 2, "the column and the search function both name the vector size");
    for (const size of sizes) assert.equal(size, EMBEDDING_DIMENSIONS);
    assert.ok(sql.includes("embedding_model text not null"), "the model name is stored per row");
  });
});

describe("embedTexts: the request", () => {
  it("posts one JSON request with the key in the Authorization header only", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(fakeReply(2)));
    const result = await embedTexts({ apiKey: KEY, texts: ["first", "second"], inputType: "document" });
    assert.equal(result.ok, true);
    assert.equal(stub.mock.calls.length, 1, "exactly one request");

    const { url, init } = fetchCall(stub);
    assert.equal(url, VOYAGE_API_URL);
    assert.equal(init.method, "POST");
    const headers = init.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Bearer ${KEY}`);
    assert.equal(headers["Content-Type"], "application/json");
    assert.ok(!url.includes(KEY), "the key is not in the URL");
    assert.ok(!String(init.body).includes(KEY), "the key is not in the body");
    assert.equal(init.cache, "no-store");
    assert.ok(init.signal, "a timeout signal is set");
  });

  it("asks for exactly our model, size, float numbers and no silent truncation", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(fakeReply(2)));
    await embedTexts({ apiKey: KEY, texts: ["first", "second"], inputType: "document" });
    const body = JSON.parse(String(fetchCall(stub).init.body));
    assert.deepEqual(body, {
      input: ["first", "second"],
      model: "voyage-4",
      input_type: "document",
      output_dimension: 1024,
      output_dtype: "float",
      truncation: false,
    });
  });

  it("passes the input type through (query vs document)", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(fakeReply(1)));
    await embedTexts({ apiKey: KEY, texts: ["q"], inputType: "query" });
    assert.equal(JSON.parse(String(fetchCall(stub).init.body)).input_type, "query");
  });

  it("trims the key but sends the texts untouched", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(fakeReply(1)));
    await embedTexts({ apiKey: `  ${KEY}  `, texts: ["  keep my spaces  "], inputType: "document" });
    const { init } = fetchCall(stub);
    assert.equal((init.headers as Record<string, string>).Authorization, `Bearer ${KEY}`);
    assert.deepEqual(JSON.parse(String(init.body)).input, ["  keep my spaces  "]);
  });
});

describe("embedTexts: input rules (no request is made for bad input)", () => {
  it("needs a key (missing, empty or only spaces)", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(fakeReply(1)));
    for (const apiKey of [undefined, "", "   "]) {
      assert.deepEqual(await embedTexts({ apiKey, texts: ["x"], inputType: "query" }), { ok: false, reason: "no_key" }, JSON.stringify(apiKey));
    }
    assert.equal(stub.mock.calls.length, 0);
  });

  it("refuses an empty list", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(fakeReply(0)));
    assert.deepEqual(await embedTexts({ apiKey: KEY, texts: [], inputType: "query" }), { ok: false, reason: "no_texts" });
    assert.equal(stub.mock.calls.length, 0);
  });

  it("accepts exactly 128 texts and refuses 129 (both sides of the limit)", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(fakeReply(128)));
    const ok = await embedTexts({ apiKey: KEY, texts: new Array(128).fill("x"), inputType: "document" });
    assert.equal(ok.ok, true, "128 is allowed");
    const tooMany = await embedTexts({ apiKey: KEY, texts: new Array(129).fill("x"), inputType: "document" });
    assert.deepEqual(tooMany, { ok: false, reason: "too_many_texts" });
    assert.equal(stub.mock.calls.length, 1, "the 129-text call made no request");
  });

  it("refuses an empty or blank text, and a text over 10,000 characters (accepts exactly 10,000)", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(fakeReply(1)));
    for (const text of ["", "   ", "\n\t"]) {
      assert.deepEqual(await embedTexts({ apiKey: KEY, texts: [text], inputType: "query" }), { ok: false, reason: "bad_text" }, JSON.stringify(text));
    }
    assert.deepEqual(await embedTexts({ apiKey: KEY, texts: ["x".repeat(10_001)], inputType: "query" }), { ok: false, reason: "bad_text" });
    assert.equal(stub.mock.calls.length, 0, "no request for bad input");
    assert.equal((await embedTexts({ apiKey: KEY, texts: ["x".repeat(10_000)], inputType: "query" })).ok, true);
  });

  it("refuses a list where only one text is bad", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(fakeReply(2)));
    assert.deepEqual(await embedTexts({ apiKey: KEY, texts: ["fine", ""], inputType: "document" }), { ok: false, reason: "bad_text" });
    assert.equal(stub.mock.calls.length, 0);
  });
});

describe("embedTexts: the reply", () => {
  it("returns the embeddings in the order of the texts and Voyage's token count", async (t) => {
    stubFetch(t, async () => jsonResponse(fakeReply(3, 42)));
    const result = await embedTexts({ apiKey: KEY, texts: ["a", "b", "c"], inputType: "document" });
    assert.ok(result.ok, "ok");
    assert.deepEqual(result.embeddings.map((e) => e[0]), [0, 1, 2]);
    assert.equal(result.tokens, 42);
  });

  it("puts embeddings back in order even if Voyage lists them shuffled", async (t) => {
    const reply = fakeReply(3);
    reply.data = [reply.data[2], reply.data[0], reply.data[1]]; // indexes 2, 0, 1
    stubFetch(t, async () => jsonResponse(reply));
    const result = await embedTexts({ apiKey: KEY, texts: ["a", "b", "c"], inputType: "document" });
    assert.ok(result.ok, "ok");
    assert.deepEqual(result.embeddings.map((e) => e[0]), [0, 1, 2], "marker i must sit at position i");
  });

  it("every HTTP failure is a fixed reason built from the status, never a throw", async (t) => {
    let status = 200;
    stubFetch(t, async () => jsonResponse({ detail: "boom, your text was: secret words" }, status));
    for (const code of [400, 401, 403, 422, 429, 500, 503]) {
      status = code;
      assert.deepEqual(await embedTexts({ apiKey: KEY, texts: ["x"], inputType: "query" }), { ok: false, reason: `status_${code}` }, `HTTP ${code}`);
    }
  });

  it("never reads the body of an error response", async (t) => {
    const trap = {
      ok: false,
      status: 500,
      json: () => assert.fail("the body must not be read"),
      text: () => assert.fail("the body must not be read"),
    };
    stubFetch(t, async () => trap as unknown as Response);
    assert.deepEqual(await embedTexts({ apiKey: KEY, texts: ["x"], inputType: "query" }), { ok: false, reason: "status_500" });
  });

  it("a network error or timeout is 'network' and its message is dropped", async (t) => {
    stubFetch(t, async () => {
      throw new Error("connect ECONNREFUSED, request body was: secret words");
    });
    assert.deepEqual(await embedTexts({ apiKey: KEY, texts: ["x"], inputType: "query" }), { ok: false, reason: "network" });
  });

  it("a success whose body is not JSON is a failure, not a throw", async (t) => {
    stubFetch(t, async () => new Response("<html>not json</html>", { status: 200 }));
    assert.deepEqual(await embedTexts({ apiKey: KEY, texts: ["x"], inputType: "query" }), { ok: false, reason: "network" });
  });

  it("a malformed success body is 'bad_response'", async (t) => {
    stubFetch(t, async () => jsonResponse({ data: "nope" }));
    assert.deepEqual(await embedTexts({ apiKey: KEY, texts: ["x"], inputType: "query" }), { ok: false, reason: "bad_response" });
  });
});

describe("parseEmbeddingsResponse", () => {
  it("accepts a good reply and reads the token count", () => {
    const parsed = parseEmbeddingsResponse(fakeReply(2, 9), 2);
    assert.ok(parsed, "a good reply parses");
    assert.equal(parsed.embeddings.length, 2);
    assert.equal(parsed.tokens, 9);
  });

  it("reports 0 tokens when usage is missing, not a number, negative or not finite", () => {
    assert.equal(parseEmbeddingsResponse(fakeReply(1, null), 1)?.tokens, 0, "usage without total_tokens");
    const noUsage = { ...fakeReply(1), usage: undefined };
    assert.equal(parseEmbeddingsResponse(noUsage, 1)?.tokens, 0, "no usage at all");
    const nullUsage = { ...fakeReply(1), usage: null };
    assert.equal(parseEmbeddingsResponse(nullUsage, 1)?.tokens, 0, "usage null");
    const stringTokens = { ...fakeReply(1), usage: { total_tokens: "12" } };
    assert.equal(parseEmbeddingsResponse(stringTokens, 1)?.tokens, 0, "a string is not a count");
    const negative = { ...fakeReply(1), usage: { total_tokens: -5 } };
    assert.equal(parseEmbeddingsResponse(negative, 1)?.tokens, 0, "negative");
    assert.equal(parseEmbeddingsResponse(fakeReply(1, 0), 1)?.tokens, 0, "0 is a valid count");
  });

  it("rejects anything that is not an object with a data list", () => {
    for (const bad of [null, undefined, "x", 5, [], {}, { data: null }, { data: {} }]) {
      assert.equal(parseEmbeddingsResponse(bad, 1), null, JSON.stringify(bad));
    }
  });

  it("rejects the wrong number of embeddings (one too few, one too many)", () => {
    assert.equal(parseEmbeddingsResponse(fakeReply(2), 3), null, "2 for 3 texts");
    assert.equal(parseEmbeddingsResponse(fakeReply(3), 2), null, "3 for 2 texts");
  });

  it("rejects a too-long reply however the extra item is labelled", () => {
    // We asked for 2 embeddings and Voyage sent 3. Whatever index the extra item carries, the reply
    // must be refused: with only 2 positions (0 and 1) three items cannot each have their own.
    // (The length check at the top of the parser and the index checks below it both refuse this;
    // this test pins the outcome, not which check does the work.)
    const extraIndexes: [string, number][] = [
      ["a position past the end", 2],
      ["a repeat of position 0", 0],
      ["a repeat of position 1", 1],
    ];
    for (const [what, index] of extraIndexes) {
      const reply = fakeReply(2) as { data: { index: number; embedding: number[] }[] };
      reply.data.push({ index, embedding: reply.data[0].embedding });
      assert.equal(reply.data.length, 3, `${what}: the reply really has 3 items`);
      assert.equal(parseEmbeddingsResponse(reply, 2), null, `3 items for 2 texts, extra item is ${what}`);
    }
    // And the same reply is fine when we actually asked for 3 texts, so the refusal is about the count.
    const three = fakeReply(3);
    assert.ok(parseEmbeddingsResponse(three, 3), "3 items for 3 texts is accepted");
  });

  it("rejects a vector with 1023 or 1025 numbers (accepts exactly 1024)", () => {
    for (const size of [0, 1023, 1025, 2048]) {
      const reply = fakeReply(1);
      reply.data[0].embedding = new Array<number>(size).fill(0.1);
      assert.equal(parseEmbeddingsResponse(reply, 1), null, `size ${size}`);
    }
    assert.ok(parseEmbeddingsResponse(fakeReply(1), 1), "1024 is accepted");
  });

  it("rejects non-numbers, NaN and Infinity inside a vector", () => {
    for (const bad of ["0.5", null, NaN, Infinity, -Infinity, undefined]) {
      const reply = fakeReply(1);
      (reply.data[0].embedding as unknown[])[10] = bad;
      assert.equal(parseEmbeddingsResponse(reply, 1), null, `value ${String(bad)}`);
    }
  });

  it("rejects bad indexes: missing, not a number, fractional, negative, out of range, repeated", () => {
    const withIndex = (index: unknown) => {
      const reply = fakeReply(2);
      (reply.data[1] as { index: unknown }).index = index;
      return reply;
    };
    for (const bad of [undefined, "1", 1.5, -1, 2, 99, 0]) {
      // 0 is a repeat of the first item; 2 is out of range for 2 texts.
      assert.equal(parseEmbeddingsResponse(withIndex(bad), 2), null, `index ${String(bad)}`);
    }
    assert.ok(parseEmbeddingsResponse(withIndex(1), 2), "index 1 is the valid one");
  });

  it("rejects items that are not objects, and a missing embedding", () => {
    const reply = fakeReply(1) as { data: unknown[] };
    reply.data = [null];
    assert.equal(parseEmbeddingsResponse(reply, 1), null, "null item");
    reply.data = ["x"];
    assert.equal(parseEmbeddingsResponse(reply, 1), null, "string item");
    reply.data = [{ index: 0 }];
    assert.equal(parseEmbeddingsResponse(reply, 1), null, "no embedding");
    reply.data = [{ index: 0, embedding: "abc" }];
    assert.equal(parseEmbeddingsResponse(reply, 1), null, "embedding is not a list");
  });
});

describe("toBatches", () => {
  it("cuts a list into pieces of at most `size`, keeping order (7 items by 3 = 3 + 3 + 1)", () => {
    assert.deepEqual(toBatches([1, 2, 3, 4, 5, 6, 7], 3), [[1, 2, 3], [4, 5, 6], [7]]);
  });
  it("an exact multiple has no empty last batch, and an empty list has no batches", () => {
    assert.deepEqual(toBatches([1, 2, 3, 4], 2), [[1, 2], [3, 4]]);
    assert.deepEqual(toBatches([], 5), []);
  });
});

describe("embedMany", () => {
  it("makes one request per 128 texts (300 texts = 128 + 128 + 44 = 3 requests) and keeps the order", async (t) => {
    const sizes: number[] = [];
    const stub = stubFetch(t, async (_url, init) => {
      const input = JSON.parse(String(init.body)).input as string[];
      sizes.push(input.length);
      // Each vector's first number is the text's own number, so order can be checked.
      return jsonResponse({
        data: input.map((text, i) => ({ index: i, embedding: fakeVector(Number(text)) })),
        usage: { total_tokens: 10 },
      });
    });
    const texts = Array.from({ length: 300 }, (_, i) => String(i));
    const result = await embedMany({ apiKey: KEY, texts, inputType: "document" });
    assert.ok(result.ok, "ok");
    assert.deepEqual(sizes, [128, 128, 44]);
    assert.equal(stub.mock.calls.length, 3);
    assert.equal(result.embeddings.length, 300);
    assert.deepEqual(result.embeddings.map((e) => e[0]), texts.map(Number), "same order as the texts");
    assert.equal(result.tokens, 30, "3 requests x 10 tokens");
  });

  it("stops at the first failing batch and returns its reason", async (t) => {
    let calls = 0;
    stubFetch(t, async (_url, init) => {
      calls += 1;
      if (calls === 2) return jsonResponse({}, 429);
      const input = JSON.parse(String(init.body)).input as string[];
      return jsonResponse(fakeReply(input.length));
    });
    const result = await embedMany({ apiKey: KEY, texts: new Array(300).fill("x"), inputType: "document" });
    assert.deepEqual(result, { ok: false, reason: "status_429" });
    assert.equal(calls, 2, "the third batch was never sent");
  });

  it("calls onBatch before each request with 1-based numbers, and can stop the run", async (t) => {
    const stub = stubFetch(t, async (_url, init) => jsonResponse(fakeReply(JSON.parse(String(init.body)).input.length)));
    const seen: [number, number][] = [];
    const ok = await embedMany({
      apiKey: KEY,
      texts: new Array(200).fill("x"),
      inputType: "document",
      onBatch: (n, total) => {
        seen.push([n, total]);
        return true;
      },
    });
    assert.ok(ok.ok, "ok");
    assert.deepEqual(seen, [[1, 2], [2, 2]]);

    stub.mock.resetCalls();
    const stopped = await embedMany({
      apiKey: KEY,
      texts: new Array(200).fill("x"),
      inputType: "document",
      onBatch: async (n) => n === 1, // allow the first batch, refuse the second
    });
    assert.deepEqual(stopped, { ok: false, reason: "stopped" });
    assert.equal(stub.mock.calls.length, 1, "only the first batch was sent");
  });

  it("refuses an empty list without a request", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(fakeReply(0)));
    assert.deepEqual(await embedMany({ apiKey: KEY, texts: [], inputType: "document" }), { ok: false, reason: "no_texts" });
    assert.equal(stub.mock.calls.length, 0);
  });

  it("passes a missing key through as 'no_key'", async (t) => {
    stubFetch(t, async () => jsonResponse(fakeReply(1)));
    assert.deepEqual(await embedMany({ apiKey: "", texts: ["x"], inputType: "document" }), { ok: false, reason: "no_key" });
  });
});

describe("embedQuery", () => {
  it("embeds one question as a 'query' and returns a single vector", async (t) => {
    const stub = stubFetch(t, async () => jsonResponse(fakeReply(1, 5)));
    const result = await embedQuery({ apiKey: KEY, query: "how do I answer tell me about yourself?" });
    assert.ok(result.ok, "ok");
    assert.equal(result.embedding.length, 1024);
    assert.equal(result.tokens, 5);
    const body = JSON.parse(String(fetchCall(stub).init.body));
    assert.equal(body.input_type, "query");
    assert.deepEqual(body.input, ["how do I answer tell me about yourself?"]);
  });

  it("passes a failure through", async (t) => {
    stubFetch(t, async () => jsonResponse({}, 401));
    assert.deepEqual(await embedQuery({ apiKey: KEY, query: "hi" }), { ok: false, reason: "status_401" });
  });
});

describe("toVectorLiteral", () => {
  it("writes the numbers in square brackets separated by commas, the way pgvector reads them", () => {
    const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
    v[0] = 0.25;
    v[1] = -1.5;
    v[2] = 1e-7; // JavaScript writes this as 1e-7, which pgvector also accepts
    const text = toVectorLiteral(v);
    assert.ok(text.startsWith("[0.25,-1.5,1e-7,0,"), text.slice(0, 30));
    assert.ok(text.endsWith(",0]"));
    // 1024 numbers = 1023 commas.
    assert.equal(text.split(",").length, 1024);
  });

  it("refuses a vector of the wrong size (1023 and 1025) and non-finite numbers", () => {
    assert.throws(() => toVectorLiteral(new Array<number>(1023).fill(0)), /exactly 1024 numbers, got 1023/);
    assert.throws(() => toVectorLiteral(new Array<number>(1025).fill(0)), /exactly 1024 numbers, got 1025/);
    for (const bad of [NaN, Infinity, -Infinity]) {
      const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
      v[5] = bad;
      assert.throws(() => toVectorLiteral(v), /finite/, String(bad));
    }
    assert.doesNotThrow(() => toVectorLiteral(new Array<number>(EMBEDDING_DIMENSIONS).fill(0)));
  });
});
