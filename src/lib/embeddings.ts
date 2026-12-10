// Turns text into embeddings with the Voyage AI API (https://docs.voyageai.com/reference/embeddings-api).
//
// WHAT AN EMBEDDING IS: a list of numbers (here 1024 of them) that captures the MEANING of a text.
// Two texts about the same thing get lists that point the same way, so "how do I answer 'tell me
// about yourself'?" lands near the chunk of advice on exactly that, even with no shared words. The
// knowledge base stores one embedding per chunk (migration 0020) and, to answer a question, we embed
// the question too and look for the closest chunks.
//
// WHY VOYAGE: Anthropic has no embeddings endpoint, and Voyage is the provider it recommends.
// It is a plain HTTPS API, so like login-email.ts and sentiment.ts we use `fetch` and no SDK.
//
// TWO KINDS OF INPUT: Voyage embeds a text slightly differently when told it is a "document" (a
// chunk to be found) or a "query" (a question looking for chunks); retrieval works best when we say
// which. Chunks are always embedded as "document", questions as "query".
//
// PRIVACY: only OUR OWN document text is sent when syncing the library. At question time the typed
// question is sent (it is the user's chat message, so the chatbot's privacy note must mention it
// when `search_knowledge` is added). Nothing is logged here and the key goes in a header only.
//
// This file is plain TypeScript with no framework imports (no `server-only`, no `@/`), and it never
// reads environment variables (the caller passes the key in), so `npm test` can run it against a
// stubbed `fetch` (src/lib/embeddings.test.ts).

// Voyage's "create embeddings" endpoint.
export const VOYAGE_API_URL = "https://api.voyageai.com/v1/embeddings";

// The model. All vectors in the database must come from the SAME model (vectors from different
// models can't be compared), which is why migration 0020 stores the model name per row. voyage-4 is
// Voyage's general-purpose model of the 4 series; changing this means re-embedding everything.
export const EMBEDDING_MODEL = "voyage-4";

// How many numbers each embedding has. Voyage's 4-series models support 256, 512, 1024 (default) and
// 2048. Must equal `vector(1024)` in migration 0020 (a drift test checks that).
export const EMBEDDING_DIMENSIONS = 1024;

// Never let a slow third-party API hang the request that waits for it. Generous because a batch of
// chunks is a bigger request than a single question.
export const EMBED_TIMEOUT_MS = 20_000;

// Voyage accepts up to 1000 texts per request and a total token cap (320K for voyage-4). A chunk is
// at most 400 words (about 600 tokens), so 128 chunks are at most about 77K tokens: far under both
// limits, with room to spare.
export const MAX_TEXTS_PER_REQUEST = 128;

// The longest single text we send, in characters. Chunks are at most 400 words (~3000 characters);
// 10,000 is a guard against sending something enormous by mistake, not a tuning knob. A user's chat
// message is capped at 2000 characters elsewhere.
export const MAX_TEXT_CHARS = 10_000;

export type EmbedInputType = "document" | "query";

// What came of a call. `reason` is a short FIXED word for logs ("status_429", "network"...), never
// text copied from the response. `tokens` is what Voyage says it charged (0 if it didn't say).
export type EmbedResult =
  | { ok: true; embeddings: number[][]; tokens: number }
  | { ok: false; reason: string };

// ---------- Checking what Voyage sends back ----------

// A reply is trusted only if it is exactly what we asked for: one embedding per text, in the right
// order, each with exactly EMBEDDING_DIMENSIONS finite numbers. Anything else (a wrong-sized vector
// would be rejected by the database anyway, but a clear error here is better) gives `null`.
export function parseEmbeddingsResponse(json: unknown, expectedCount: number): { embeddings: number[][]; tokens: number } | null {
  if (typeof json !== "object" || json === null) return null;
  const data = (json as { data?: unknown }).data;
  if (!Array.isArray(data) || data.length !== expectedCount) return null;

  // Voyage tags each item with its position (`index`); put them back in that order and require every
  // position 0..n-1 exactly once, so an embedding can never be paired with the wrong text.
  const ordered: (number[] | undefined)[] = new Array(expectedCount).fill(undefined);
  for (const item of data) {
    if (typeof item !== "object" || item === null) return null;
    const { index, embedding } = item as { index?: unknown; embedding?: unknown };
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= expectedCount) return null;
    if (ordered[index] !== undefined) return null; // the same position twice
    if (!Array.isArray(embedding) || embedding.length !== EMBEDDING_DIMENSIONS) return null;
    if (!embedding.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
    ordered[index] = embedding as number[];
  }

  const usage = (json as { usage?: unknown }).usage;
  const total = typeof usage === "object" && usage !== null ? (usage as { total_tokens?: unknown }).total_tokens : undefined;
  const tokens = typeof total === "number" && Number.isFinite(total) && total >= 0 ? total : 0;
  return { embeddings: ordered as number[][], tokens };
}

// ---------- One request ----------

// Embeds `texts` in ONE request (1 to MAX_TEXTS_PER_REQUEST of them). NEVER throws. The response
// body is only read on success; on an error status it is not read at all (nothing here needs it, and
// error bodies can echo the input). The key goes in the Authorization header only.
export async function embedTexts(args: {
  apiKey: string | undefined;
  texts: string[];
  inputType: EmbedInputType;
}): Promise<EmbedResult> {
  const apiKey = (args.apiKey ?? "").trim();
  if (!apiKey) return { ok: false, reason: "no_key" };
  if (args.texts.length === 0) return { ok: false, reason: "no_texts" };
  if (args.texts.length > MAX_TEXTS_PER_REQUEST) return { ok: false, reason: "too_many_texts" };
  for (const text of args.texts) {
    // Voyage rejects empty strings, and an enormous text is almost certainly a bug.
    if (typeof text !== "string" || text.trim() === "" || text.length > MAX_TEXT_CHARS) return { ok: false, reason: "bad_text" };
  }

  try {
    const res = await fetch(VOYAGE_API_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        input: args.texts,
        model: EMBEDDING_MODEL,
        input_type: args.inputType,
        output_dimension: EMBEDDING_DIMENSIONS,
        // Default: a plain list of numbers. (Stated so a Voyage change of default can't break us.)
        output_dtype: "float",
        // If a text is longer than the model accepts, fail instead of silently cutting it off: a
        // silently truncated chunk would be embedded from only part of its text.
        truncation: false,
      }),
      // Embeddings are cheap to ask for but must never be served from an HTTP cache.
      cache: "no-store",
      signal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, reason: `status_${res.status}` };
    const parsed = parseEmbeddingsResponse(await res.json(), args.texts.length);
    if (!parsed) return { ok: false, reason: "bad_response" };
    return { ok: true, ...parsed };
  } catch {
    // A network error, a timeout, or a body that wasn't JSON. (We can't tell which from here and
    // don't need to: the caller treats them all as "the call failed".)
    return { ok: false, reason: "network" };
  }
}

// ---------- Many texts ----------

// Cuts a list into batches of at most `size`, keeping the order.
export function toBatches<T>(items: T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
  return batches;
}

// Embeds any number of texts, MAX_TEXTS_PER_REQUEST at a time, one request after another (not in
// parallel, to stay polite and under Voyage's rate limit). Stops at the first failure and reports it;
// the embeddings come back in the same order as `texts`. `onBatch` is called before each request
// (with the batch number, 1-based, and the total), which is where a caller can take a budget or wait
// for a rate limit; return false from it to stop with reason "stopped".
export async function embedMany(args: {
  apiKey: string | undefined;
  texts: string[];
  inputType: EmbedInputType;
  onBatch?: (batchNumber: number, batchCount: number) => Promise<boolean> | boolean;
}): Promise<EmbedResult> {
  const batches = toBatches(args.texts, MAX_TEXTS_PER_REQUEST);
  if (batches.length === 0) return { ok: false, reason: "no_texts" };
  const embeddings: number[][] = [];
  let tokens = 0;
  for (const [i, batch] of batches.entries()) {
    if (args.onBatch && !(await args.onBatch(i + 1, batches.length))) return { ok: false, reason: "stopped" };
    const result = await embedTexts({ apiKey: args.apiKey, texts: batch, inputType: args.inputType });
    if (!result.ok) return result;
    embeddings.push(...result.embeddings);
    tokens += result.tokens;
  }
  return { ok: true, embeddings, tokens };
}

// Embeds ONE question for a search (input type "query"). Returns the vector, or a fixed reason.
export async function embedQuery(args: {
  apiKey: string | undefined;
  query: string;
}): Promise<{ ok: true; embedding: number[]; tokens: number } | { ok: false; reason: string }> {
  const result = await embedTexts({ apiKey: args.apiKey, texts: [args.query], inputType: "query" });
  if (!result.ok) return result;
  return { ok: true, embedding: result.embeddings[0], tokens: result.tokens };
}

// ---------- Handing a vector to Postgres ----------

// pgvector reads a vector written as text, "[0.1,0.2,0.3]". supabase-js sends it in a JSON body and
// Postgres casts the string to `vector`, so this is how embeddings are written to
// `knowledge_chunks.embedding` and passed to `search_knowledge_chunks`. It refuses a vector of the
// wrong size or with a non-finite number, so a bad one can never reach the database.
export function toVectorLiteral(embedding: number[]): string {
  if (embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(`an embedding must have exactly ${EMBEDDING_DIMENSIONS} numbers, got ${embedding.length}`);
  }
  if (!embedding.every((n) => Number.isFinite(n))) throw new Error("an embedding may only contain finite numbers");
  return `[${embedding.join(",")}]`;
}
