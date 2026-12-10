// The chatbot's `search_knowledge` look-up: turns a question into the closest pieces of the
// knowledge library. All the PURE logic lives here; the parts that touch the outside world are
// passed in as functions (see `KnowledgeSearchDeps`), so Node can test every step with fakes and
// this file needs no `server-only` or `@/` imports.
//
// THE STEPS (runKnowledgeSearch)
//   1. take the shared embedding BUDGET (before any paid call, like every outside call in this app)
//   2. EMBED the question with Voyage AI (a list of 1024 numbers that captures its meaning)
//   3. ask the DATABASE for the closest chunks (`search_knowledge_chunks`, migration 0020)
//   4. CHECK the rows that come back, drop weak matches, cap the size, hand them to the AI
//
// WHO WRITES THE QUERY: the AI, not the user directly. It is told to write a short general
// question with no names or personal details, because the question text goes to Voyage AI (an
// outside company). Only the question leaves our servers: no user id, no profile data.
//
// WHY THE SEARCH IS NOT HANDED THE USER'S DATABASE CLIENT: `search_knowledge_chunks` may only be
// called by the service role (nobody else has EXECUTE), so the server action passes in a function
// that uses the admin client. This file never sees a client or a key.
import { toVectorLiteral } from "./embeddings.ts";
import { clip, type ChatAccountType, type ToolOutcome } from "./chatbot.ts";

// ---------- Settings (policy numbers, pinned by tests) ----------

// How many passages one search returns. A chunk is at most 400 words, and a tool result is cut at
// 6000 characters (MAX_TOOL_RESULT_LENGTH), so three passages fit.
export const MAX_KNOWLEDGE_PASSAGES = 3;
// Longest passage text we pass on, in characters (the ellipsis counts inside it). About 280 words.
export const KNOWLEDGE_PASSAGE_CHARS = 1700;
// Matches weaker than this are dropped: similarity = 1 - cosine distance, so 1 means the same
// meaning and values near 0 mean unrelated. Dropping weak matches lets the assistant say "the
// library doesn't cover that" instead of improvising from an unrelated passage. Tuned with the
// evaluation script (scripts/eval-knowledge.ts, Dec 2026, 40 questions, voyage-4): off-topic questions
// scored at most 0.34 and the right passage at least 0.40, so the floor sits between them. The gap is
// narrow: re-run the eval after changing the documents or the model.
export const MIN_KNOWLEDGE_SIMILARITY = 0.36;

// What we tell the AI when the library can't answer. Fixed words, never text from an error.
export const LIBRARY_BUSY = "The library is very busy right now. Try again in a little while.";
export const LIBRARY_UNAVAILABLE = "The library is not available right now. Answer without it and say so.";

// ---------- Checking what the database returns ----------

// One row of `search_knowledge_chunks` (only the columns we use).
export type KnowledgeHit = {
  chunk_id: string;
  doc_title: string;
  heading: string;
  text: string;
  area: string;
  tags: string[];
  site_links: string[];
  similarity: number;
};

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

// Trusts nothing: a row that is not exactly the shape we expect makes the whole reply invalid
// (null), never a half-understood result.
export function parseKnowledgeHits(data: unknown): KnowledgeHit[] | null {
  if (!Array.isArray(data)) return null;
  const hits: KnowledgeHit[] = [];
  for (const row of data) {
    if (typeof row !== "object" || row === null) return null;
    const r = row as Record<string, unknown>;
    if (
      typeof r.chunk_id !== "string" ||
      typeof r.doc_title !== "string" ||
      typeof r.heading !== "string" ||
      typeof r.text !== "string" ||
      typeof r.area !== "string" ||
      !isStringList(r.tags) ||
      !isStringList(r.site_links) ||
      typeof r.similarity !== "number" ||
      !Number.isFinite(r.similarity)
    ) {
      return null;
    }
    hits.push({
      chunk_id: r.chunk_id,
      doc_title: r.doc_title,
      heading: r.heading,
      text: r.text,
      area: r.area,
      tags: r.tags,
      site_links: r.site_links,
      similarity: r.similarity,
    });
  }
  return hits;
}

// What the AI is shown for one passage.
export type KnowledgePassage = {
  document: string;
  section: string;
  text: string;
  siteLinks: string[];
  relevance: number; // similarity, rounded to two decimals
};

// Keeps the passages that are similar enough (at or above the floor), best first, at most
// MAX_KNOWLEDGE_PASSAGES, with the text cut to KNOWLEDGE_PASSAGE_CHARS. Sorted here (not trusted to
// the database) so the order is guaranteed.
export function toKnowledgePassages(hits: KnowledgeHit[]): KnowledgePassage[] {
  return hits
    .filter((hit) => hit.similarity >= MIN_KNOWLEDGE_SIMILARITY)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, MAX_KNOWLEDGE_PASSAGES)
    .map((hit) => ({
      document: hit.doc_title,
      section: hit.heading,
      text: clip(hit.text, KNOWLEDGE_PASSAGE_CHARS),
      siteLinks: hit.site_links,
      relevance: Math.round(hit.similarity * 100) / 100,
    }));
}

// ---------- The search ----------

// What runKnowledgeSearch needs from the outside world.
export type KnowledgeSearchDeps = {
  // Takes one unit of the shared embedding budget; false when it is used up.
  allowEmbedding: () => Promise<boolean>;
  // Embeds the question (Voyage). `reason` is a fixed word, never text from the response.
  embedQuery: (query: string) => Promise<{ ok: true; embedding: number[] } | { ok: false; reason: string }>;
  // Calls `search_knowledge_chunks` with the service role. `vector` is pgvector's text form.
  searchChunks: (args: { vector: string; limit: number; audience: ChatAccountType }) => Promise<{
    data: unknown;
    error: { code?: string } | null;
  }>;
  // Records a failure of an outside service (logged as external.failed). Short fixed words only.
  reportFailure: (subject: "voyage" | "supabase.knowledge_search", reason: string) => Promise<void> | void;
};

// Runs one knowledge search for a question already checked by parseToolCall. Never throws for an
// outside failure: it returns an error the AI can read (and report to the user).
export async function runKnowledgeSearch(
  deps: KnowledgeSearchDeps,
  query: string,
  audience: ChatAccountType,
): Promise<ToolOutcome> {
  if (!(await deps.allowEmbedding())) return { ok: false, error: LIBRARY_BUSY };

  const embedded = await deps.embedQuery(query);
  if (!embedded.ok) {
    await deps.reportFailure("voyage", embedded.reason);
    return { ok: false, error: LIBRARY_UNAVAILABLE };
  }

  let vector: string;
  try {
    vector = toVectorLiteral(embedded.embedding); // refuses a wrong-sized vector
  } catch {
    await deps.reportFailure("voyage", "bad_vector");
    return { ok: false, error: LIBRARY_UNAVAILABLE };
  }

  const { data, error } = await deps.searchChunks({ vector, limit: MAX_KNOWLEDGE_PASSAGES, audience });
  if (error) {
    await deps.reportFailure("supabase.knowledge_search", error.code ?? "unknown");
    return { ok: false, error: LIBRARY_UNAVAILABLE };
  }
  const hits = parseKnowledgeHits(data);
  if (!hits) {
    await deps.reportFailure("supabase.knowledge_search", "bad_rows");
    return { ok: false, error: LIBRARY_UNAVAILABLE };
  }

  const passages = toKnowledgePassages(hits);
  if (passages.length === 0) {
    return { ok: true, data: { passages: [], note: "The library has nothing on that. Say so instead of answering from memory." } };
  }
  return { ok: true, data: { passages } };
}
