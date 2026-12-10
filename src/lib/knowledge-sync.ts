// The pure half of "knowledge:sync": decides WHAT must change in the `knowledge_chunks` table and
// builds the rows to write. The script (scripts/sync-knowledge.ts) does the impure half: reading
// files, calling Voyage and talking to the database.
//
// WHY A SEPARATE PURE FILE: so Node can test every decision (which chunks to embed, which rows to
// delete, how a chunk becomes a database row) without a network, a database or an API key. This
// file has no `server-only` / `@/` imports and reads no environment variables.
//
// WHY NOT JUST `planChunkSync` (knowledge-chunks.ts)? That one only compares text hashes, so it can't
// see two things that matter once rows live in a database:
//   1. a chunk embedded by a DIFFERENT model: vectors from different models can't be compared, so
//      such a row must be embedded again even though its text did not change;
//   2. a metadata-only edit (a tag, the audience, the document title): the text, and so the
//      embedding, is still right, so no Voyage call is needed, but the row must still be updated or
//      a search filter would use stale values.
import { toVectorLiteral } from "./embeddings.ts";
import type { KnowledgeChunk } from "./knowledge-chunks.ts";

// A row of `knowledge_chunks` as it is written (column names exactly as in migration 0020).
// `embedded_at` is passed in by the caller rather than left to the column default, because on an
// upsert of an existing row the default would not run.
export type KnowledgeRow = {
  chunk_id: string;
  doc_id: string;
  position: number;
  heading: string;
  breadcrumb: string;
  text: string;
  words: number;
  content_hash: string;
  doc_title: string;
  area: string;
  audience: string;
  level: string;
  tags: string[];
  site_links: string[];
  question_type: string | null;
  portfolio_applicability: string | null;
  skills_shown: string[];
  embedding: string; // pgvector text form, "[0.1,0.2,...]"
  embedding_model: string;
  embedded_at: string; // ISO time
};

// The columns of a stored row that the sync needs to read back to decide what changed. Everything
// except the embedding itself (1024 numbers per row is a lot to download just to compare).
export type StoredChunk = Omit<KnowledgeRow, "embedding" | "embedded_at">;

// The columns that are copied from the document and can change without a new embedding.
// (Everything in StoredChunk except the text-derived ones, `text` and `content_hash`, and the model.)
export type ChunkMetadata = Omit<StoredChunk, "text" | "content_hash" | "embedding_model">;

// Metadata of a freshly made chunk, in database column names. `undefined` becomes null because that
// is what the table stores for "not an interview question-type / portfolio document".
export function chunkMetadata(chunk: KnowledgeChunk): ChunkMetadata {
  return {
    chunk_id: chunk.chunkId,
    doc_id: chunk.docId,
    position: chunk.position,
    heading: chunk.heading,
    breadcrumb: chunk.breadcrumb,
    words: chunk.words,
    doc_title: chunk.docTitle,
    area: chunk.area,
    audience: chunk.audience,
    level: chunk.level,
    tags: chunk.tags,
    site_links: chunk.siteLinks,
    question_type: chunk.questionType ?? null,
    portfolio_applicability: chunk.portfolioApplicability ?? null,
    skills_shown: chunk.skillsShown,
  };
}

// Builds the row for one chunk and its embedding. Throws if the embedding is the wrong size (that is
// `toVectorLiteral`'s job: a bad vector must never reach the database).
export function toKnowledgeRow(chunk: KnowledgeChunk, embedding: number[], model: string, embeddedAt: Date): KnowledgeRow {
  return {
    ...chunkMetadata(chunk),
    text: chunk.text,
    content_hash: chunk.contentHash,
    embedding: toVectorLiteral(embedding),
    embedding_model: model,
    embedded_at: embeddedAt.toISOString(),
  };
}

// Pairs chunks with the embeddings Voyage returned for them (same order) and builds their rows.
// Refuses a length mismatch instead of silently attaching a vector to the wrong chunk.
export function toKnowledgeRows(chunks: KnowledgeChunk[], embeddings: number[][], model: string, embeddedAt: Date): KnowledgeRow[] {
  if (chunks.length !== embeddings.length) {
    throw new Error(`got ${embeddings.length} embeddings for ${chunks.length} chunks`);
  }
  return chunks.map((chunk, i) => toKnowledgeRow(chunk, embeddings[i], model, embeddedAt));
}

// "Is this list the same list?" Order matters (tags are written in the author's order).
function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

// Do the stored row's metadata columns equal the fresh chunk's? Compared field by field (not with
// JSON.stringify) so the check does not depend on key order.
export function sameMetadata(a: ChunkMetadata, b: ChunkMetadata): boolean {
  return (
    a.chunk_id === b.chunk_id &&
    a.doc_id === b.doc_id &&
    a.position === b.position &&
    a.heading === b.heading &&
    a.breadcrumb === b.breadcrumb &&
    a.words === b.words &&
    a.doc_title === b.doc_title &&
    a.area === b.area &&
    a.audience === b.audience &&
    a.level === b.level &&
    sameList(a.tags, b.tags) &&
    sameList(a.site_links, b.site_links) &&
    a.question_type === b.question_type &&
    a.portfolio_applicability === b.portfolio_applicability &&
    sameList(a.skills_shown, b.skills_shown)
  );
}

export type SyncPlan = {
  // New chunks, chunks whose text changed, and chunks stored with another model: these need a Voyage call.
  toEmbed: KnowledgeChunk[];
  // Chunks whose text and model are current but whose metadata differs: update the columns only.
  toUpdateMetadata: KnowledgeChunk[];
  // Stored chunk ids that no chunk has any more, sorted so the result is the same every time.
  toDelete: string[];
  // Chunks that need nothing at all.
  unchanged: number;
};

// Compares what the documents say NOW (`chunks`) with what the table holds (`stored`, keyed by
// chunk id) and says what to do. `model` is the embedding model we would use today.
export function planKnowledgeSync(chunks: KnowledgeChunk[], stored: ReadonlyMap<string, StoredChunk>, model: string): SyncPlan {
  const toEmbed: KnowledgeChunk[] = [];
  const toUpdateMetadata: KnowledgeChunk[] = [];
  for (const chunk of chunks) {
    const row = stored.get(chunk.chunkId);
    if (!row || row.content_hash !== chunk.contentHash || row.embedding_model !== model) {
      toEmbed.push(chunk);
    } else if (!sameMetadata(chunkMetadata(chunk), row)) {
      toUpdateMetadata.push(chunk);
    }
  }
  const current = new Set(chunks.map((chunk) => chunk.chunkId));
  const toDelete = [...stored.keys()].filter((id) => !current.has(id)).sort();
  return { toEmbed, toUpdateMetadata, toDelete, unchanged: chunks.length - toEmbed.length - toUpdateMetadata.length };
}
