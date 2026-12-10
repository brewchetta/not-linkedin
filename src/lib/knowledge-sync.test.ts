// Tests for the pure part of the knowledge sync (knowledge-sync.ts): how a chunk becomes a database
// row and which chunks must be embedded, updated or deleted. Expected values are written by hand.
// Embedding vectors are 1024 numbers, so tests compare small fields, never whole vectors.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from "./embeddings.ts";
import type { KnowledgeChunk } from "./knowledge-chunks.ts";
import {
  chunkMetadata,
  planKnowledgeSync,
  sameMetadata,
  toKnowledgeRow,
  toKnowledgeRows,
  type StoredChunk,
} from "./knowledge-sync.ts";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const NOW = new Date("2026-12-10T12:00:00.000Z");

function makeChunk(overrides: Partial<KnowledgeChunk> = {}): KnowledgeChunk {
  return {
    chunkId: "site-example-doc#1",
    docId: "site-example-doc",
    position: 1,
    heading: "First part",
    breadcrumb: "Example document > First part",
    text: "Example document > First part\n\nalpha alpha alpha",
    words: 3,
    contentHash: HASH_A,
    docTitle: "Example document",
    area: "site",
    audience: "both",
    level: "all",
    tags: ["one", "two"],
    siteLinks: ["/matches"],
    questionType: undefined,
    portfolioApplicability: undefined,
    skillsShown: [],
    ...overrides,
  };
}

function vector(marker: number): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  v[0] = marker;
  return v;
}

// What the database would hold for a chunk that was embedded earlier (same values the chunk has).
function storedFor(chunk: KnowledgeChunk, overrides: Partial<StoredChunk> = {}): StoredChunk {
  return { ...chunkMetadata(chunk), text: chunk.text, content_hash: chunk.contentHash, embedding_model: EMBEDDING_MODEL, ...overrides };
}

describe("chunkMetadata", () => {
  it("renames every field to its column and turns undefined into null", () => {
    assert.deepEqual(chunkMetadata(makeChunk()), {
      chunk_id: "site-example-doc#1",
      doc_id: "site-example-doc",
      position: 1,
      heading: "First part",
      breadcrumb: "Example document > First part",
      words: 3,
      doc_title: "Example document",
      area: "site",
      audience: "both",
      level: "all",
      tags: ["one", "two"],
      site_links: ["/matches"],
      question_type: null,
      portfolio_applicability: null,
      skills_shown: [],
    });
  });

  it("keeps question type, portfolio applicability and skills when the document has them", () => {
    const meta = chunkMetadata(makeChunk({ questionType: "behavioral", portfolioApplicability: "expected", skillsShown: ["SQL", "Python"] }));
    assert.equal(meta.question_type, "behavioral");
    assert.equal(meta.portfolio_applicability, "expected");
    assert.deepEqual(meta.skills_shown, ["SQL", "Python"]);
  });
});

describe("toKnowledgeRow", () => {
  it("copies text, hash and metadata, and adds the model, time and vector text", () => {
    const row = toKnowledgeRow(makeChunk(), vector(0.25), "voyage-4", NOW);
    assert.equal(row.chunk_id, "site-example-doc#1");
    assert.equal(row.text, "Example document > First part\n\nalpha alpha alpha");
    assert.equal(row.content_hash, HASH_A);
    assert.equal(row.embedding_model, "voyage-4");
    assert.equal(row.embedded_at, "2026-12-10T12:00:00.000Z");
    assert.ok(row.embedding.startsWith("[0.25,0,0,"), row.embedding.slice(0, 20));
    // 1024 numbers = 1023 commas, so 1024 pieces.
    assert.equal(row.embedding.split(",").length, 1024);
    assert.equal(row.question_type, null);
  });

  it("refuses a vector of the wrong size (never sends it to the database)", () => {
    assert.throws(() => toKnowledgeRow(makeChunk(), new Array<number>(1023).fill(0), "voyage-4", NOW), /exactly 1024 numbers, got 1023/);
  });
});

describe("toKnowledgeRows", () => {
  it("pairs chunk i with embedding i", () => {
    const chunks = [makeChunk({ chunkId: "site-example-doc#1" }), makeChunk({ chunkId: "site-example-doc#2", position: 2 })];
    const rows = toKnowledgeRows(chunks, [vector(0.5), vector(0.75)], "voyage-4", NOW);
    assert.deepEqual(rows.map((r) => r.chunk_id), ["site-example-doc#1", "site-example-doc#2"]);
    assert.ok(rows[0].embedding.startsWith("[0.5,"));
    assert.ok(rows[1].embedding.startsWith("[0.75,"));
  });

  it("refuses too few or too many embeddings, naming both counts", () => {
    const chunks = [makeChunk(), makeChunk({ chunkId: "site-example-doc#2" })];
    assert.throws(() => toKnowledgeRows(chunks, [vector(1)], "voyage-4", NOW), /got 1 embeddings for 2 chunks/);
    assert.throws(() => toKnowledgeRows(chunks, [vector(1), vector(2), vector(3)], "voyage-4", NOW), /got 3 embeddings for 2 chunks/);
  });

  it("accepts no chunks and no embeddings", () => {
    assert.deepEqual(toKnowledgeRows([], [], "voyage-4", NOW), []);
  });
});

describe("sameMetadata", () => {
  const base = chunkMetadata(makeChunk());

  it("is true for equal metadata, even when the lists are different arrays", () => {
    assert.equal(sameMetadata(base, { ...base, tags: [...base.tags], site_links: [...base.site_links], skills_shown: [] }), true);
  });

  // One case per field: a difference in ANY single field must be noticed.
  const differences: [string, Partial<ReturnType<typeof chunkMetadata>>][] = [
    ["chunk_id", { chunk_id: "site-example-doc#9" }],
    ["doc_id", { doc_id: "other" }],
    ["position", { position: 2 }],
    ["heading", { heading: "Other" }],
    ["breadcrumb", { breadcrumb: "Other > Other" }],
    ["words", { words: 4 }],
    ["doc_title", { doc_title: "Other" }],
    ["area", { area: "resumes" }],
    ["audience", { audience: "person" }],
    ["level", { level: "senior" }],
    ["tags (changed item)", { tags: ["one", "three"] }],
    ["tags (order)", { tags: ["two", "one"] }],
    ["tags (longer)", { tags: ["one", "two", "three"] }],
    ["tags (shorter)", { tags: ["one"] }],
    ["site_links", { site_links: ["/search"] }],
    ["question_type", { question_type: "behavioral" }],
    ["portfolio_applicability", { portfolio_applicability: "rare" }],
    ["skills_shown", { skills_shown: ["SQL"] }],
  ];
  for (const [name, change] of differences) {
    it(`notices a different ${name}`, () => {
      assert.equal(sameMetadata(base, { ...base, ...change }), false, name);
      assert.equal(sameMetadata({ ...base, ...change }, base), false, `${name} (swapped)`);
    });
  }
});

describe("planKnowledgeSync", () => {
  const c1 = makeChunk({ chunkId: "site-example-doc#1", position: 1 });
  const c2 = makeChunk({ chunkId: "site-example-doc#2", position: 2, contentHash: HASH_B });

  it("embeds everything when nothing is stored yet", () => {
    const plan = planKnowledgeSync([c1, c2], new Map(), EMBEDDING_MODEL);
    assert.deepEqual(plan.toEmbed.map((c) => c.chunkId), ["site-example-doc#1", "site-example-doc#2"]);
    assert.deepEqual(plan.toUpdateMetadata, []);
    assert.deepEqual(plan.toDelete, []);
    assert.equal(plan.unchanged, 0);
  });

  it("does nothing when everything stored is current", () => {
    const stored = new Map([[c1.chunkId, storedFor(c1)], [c2.chunkId, storedFor(c2)]]);
    const plan = planKnowledgeSync([c1, c2], stored, EMBEDDING_MODEL);
    assert.deepEqual(plan, { toEmbed: [], toUpdateMetadata: [], toDelete: [], unchanged: 2 });
  });

  it("re-embeds a chunk whose text hash changed, and only that one", () => {
    const stored = new Map([[c1.chunkId, storedFor(c1, { content_hash: HASH_B })], [c2.chunkId, storedFor(c2)]]);
    const plan = planKnowledgeSync([c1, c2], stored, EMBEDDING_MODEL);
    assert.deepEqual(plan.toEmbed.map((c) => c.chunkId), ["site-example-doc#1"]);
    assert.equal(plan.unchanged, 1);
  });

  it("re-embeds a chunk that was embedded with another model, even though its text is unchanged", () => {
    const stored = new Map([[c1.chunkId, storedFor(c1, { embedding_model: "voyage-3" })], [c2.chunkId, storedFor(c2)]]);
    const plan = planKnowledgeSync([c1, c2], stored, EMBEDDING_MODEL);
    assert.deepEqual(plan.toEmbed.map((c) => c.chunkId), ["site-example-doc#1"]);
    assert.deepEqual(plan.toUpdateMetadata, []);
  });

  it("only updates the columns (no embedding) when just the metadata changed", () => {
    const stored = new Map([[c1.chunkId, storedFor(c1, { tags: ["old"] })], [c2.chunkId, storedFor(c2)]]);
    const plan = planKnowledgeSync([c1, c2], stored, EMBEDDING_MODEL);
    assert.deepEqual(plan.toEmbed, []);
    assert.deepEqual(plan.toUpdateMetadata.map((c) => c.chunkId), ["site-example-doc#1"]);
    // 2 chunks - 0 to embed - 1 to update = 1 untouched.
    assert.equal(plan.unchanged, 1);
  });

  it("a changed text wins over changed metadata (one embed, not also an update)", () => {
    const stored = new Map([[c1.chunkId, storedFor(c1, { content_hash: HASH_B, tags: ["old"] })]]);
    const plan = planKnowledgeSync([c1], stored, EMBEDDING_MODEL);
    assert.equal(plan.toEmbed.length, 1);
    assert.equal(plan.toUpdateMetadata.length, 0);
    assert.equal(plan.unchanged, 0);
  });

  it("deletes stored ids that no chunk has any more, sorted", () => {
    const stale1 = makeChunk({ chunkId: "zzz-old#1" });
    const stale2 = makeChunk({ chunkId: "aaa-old#3" });
    const stored = new Map([
      [stale1.chunkId, storedFor(stale1)],
      [c1.chunkId, storedFor(c1)],
      [stale2.chunkId, storedFor(stale2)],
    ]);
    const plan = planKnowledgeSync([c1], stored, EMBEDDING_MODEL);
    assert.deepEqual(plan.toDelete, ["aaa-old#3", "zzz-old#1"]);
    assert.equal(plan.unchanged, 1);
  });

  it("deletes everything stored when there are no chunks", () => {
    const stored = new Map([[c1.chunkId, storedFor(c1)]]);
    const plan = planKnowledgeSync([], stored, EMBEDDING_MODEL);
    assert.deepEqual(plan, { toEmbed: [], toUpdateMetadata: [], toDelete: ["site-example-doc#1"], unchanged: 0 });
  });
});
