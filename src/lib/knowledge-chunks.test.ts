// Tests for the chunker (knowledge-chunks.ts), on made-up documents plus the real knowledge folder.
// Expected values are written out by hand (with the arithmetic in comments), never computed with the
// code under test.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chunkDocument, chunkKnowledgeBase, hashText, planChunkSync, type KnowledgeChunk } from "./knowledge-chunks.ts";
import { MAX_SECTION_WORDS, parseKnowledgeDoc, type KnowledgeDoc } from "./knowledge-docs.ts";

// A small document built directly (no parsing needed: this tests the chunker, not the validator).
function makeDoc(overrides: Partial<KnowledgeDoc["meta"]> = {}, sections?: KnowledgeDoc["sections"]): KnowledgeDoc {
  return {
    title: "Example document",
    meta: {
      id: "site-example-doc",
      title: "Example document",
      area: "site",
      audience: "both",
      level: "all",
      tags: ["one", "two"],
      summary: "A made-up document for the chunker tests.",
      status: "reviewed",
      last_reviewed: "2026-12-10",
      site_links: ["/matches"],
      ...overrides,
    },
    sections: sections ?? [
      { heading: "First part", body: "alpha alpha alpha", words: 3 },
      { heading: "Second part", body: "beta beta", words: 2 },
    ],
  };
}

describe("hashText", () => {
  it("gives the known SHA-256 of a known string", () => {
    // Standard test vector: SHA-256("abc").
    assert.equal(hashText("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("is 64 hex characters, the same for the same text and different for a one-character change", () => {
    assert.match(hashText("hello"), /^[0-9a-f]{64}$/);
    assert.equal(hashText("hello"), hashText("hello"));
    assert.notEqual(hashText("hello"), hashText("hellp"));
  });

  it("hashes the UTF-8 bytes, so non-English text works", () => {
    // SHA-256 of the empty string is a known value; "é" must differ from "e".
    assert.equal(hashText(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    // SHA-256 of the two UTF-8 bytes C3 A9 ("é"), computed with the sha256sum tool (a different
    // encoding such as latin1, one byte E9, would give another value).
    assert.equal(hashText("é"), "4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c");
  });
});

describe("chunkDocument", () => {
  it("makes one chunk per section, in order, with 1-based positions and stable ids", () => {
    const chunks = chunkDocument(makeDoc());
    assert.deepEqual(chunks.map((c) => c.chunkId), ["site-example-doc#1", "site-example-doc#2"]);
    assert.deepEqual(chunks.map((c) => c.position), [1, 2]);
    assert.deepEqual(chunks.map((c) => c.heading), ["First part", "Second part"]);
  });

  it("puts the breadcrumb in front of the section text, and counts only the body's words", () => {
    const [first] = chunkDocument(makeDoc());
    assert.equal(first.breadcrumb, "Example document > First part");
    assert.equal(first.text, "Example document > First part\n\nalpha alpha alpha");
    assert.equal(first.words, 3, "the breadcrumb is not counted");
  });

  it("hashes exactly the embedded text", () => {
    const [first, second] = chunkDocument(makeDoc());
    assert.equal(first.contentHash, hashText("Example document > First part\n\nalpha alpha alpha"));
    assert.notEqual(first.contentHash, second.contentHash);
  });

  it("copies the document's metadata onto every chunk", () => {
    for (const chunk of chunkDocument(makeDoc())) {
      assert.equal(chunk.docId, "site-example-doc");
      assert.equal(chunk.docTitle, "Example document");
      assert.equal(chunk.area, "site");
      assert.equal(chunk.audience, "both");
      assert.equal(chunk.level, "all");
      assert.deepEqual(chunk.tags, ["one", "two"]);
      assert.deepEqual(chunk.siteLinks, ["/matches"]);
    }
  });

  it("copies lists, so editing a chunk never edits the document", () => {
    const doc = makeDoc();
    const [chunk] = chunkDocument(doc);
    chunk.tags.push("changed");
    chunk.siteLinks.push("/search");
    assert.deepEqual(doc.meta.tags, ["one", "two"]);
    assert.deepEqual(doc.meta.site_links, ["/matches"]);
  });

  it("carries question type and portfolio applicability, and leaves them undefined otherwise", () => {
    const plain = chunkDocument(makeDoc())[0];
    assert.equal(plain.questionType, undefined);
    assert.equal(plain.portfolioApplicability, undefined);
    const special = chunkDocument(makeDoc({ question_type: "behavioral", portfolio_applicability: "rare" }))[0];
    assert.equal(special.questionType, "behavioral");
    assert.equal(special.portfolioApplicability, "rare");
  });

  it("lists the skills named on a 'Skills shown:' line, and [] when there is none", () => {
    const doc = makeDoc({}, [
      { heading: "A project", body: "Build a thing.\nSkills shown: React, SQL, Data Analysis.", words: 8 },
      { heading: "No skills", body: "Just words here", words: 3 },
    ]);
    const [withSkills, without] = chunkDocument(doc);
    assert.deepEqual(withSkills.skillsShown, ["React", "SQL", "Data Analysis"]);
    assert.deepEqual(without.skillsShown, []);
  });

  it("changing one section changes only that chunk's hash", () => {
    const before = chunkDocument(makeDoc());
    const after = chunkDocument(
      makeDoc({}, [
        { heading: "First part", body: "alpha alpha alpha", words: 3 },
        { heading: "Second part", body: "beta beta CHANGED", words: 3 },
      ]),
    );
    assert.equal(after[0].contentHash, before[0].contentHash);
    assert.notEqual(after[1].contentHash, before[1].contentHash);
  });

  it("changing only metadata (tags) keeps the hash, so no re-embedding is needed", () => {
    const before = chunkDocument(makeDoc())[0];
    const after = chunkDocument(makeDoc({ tags: ["different"] }))[0];
    assert.equal(after.contentHash, before.contentHash);
  });
});

describe("chunkKnowledgeBase", () => {
  const reviewed = makeDoc();
  const draft = makeDoc({ id: "site-draft-doc", status: "draft" }, [{ heading: "Only part", body: "gamma", words: 1 }]);

  it("skips drafts by default (2 chunks from the reviewed document, 0 from the draft)", () => {
    const chunks = chunkKnowledgeBase([reviewed, draft]);
    assert.equal(chunks.length, 2);
    assert.ok(chunks.every((c) => c.docId === "site-example-doc"));
  });

  it("includes drafts only when asked (2 + 1 = 3 chunks); anything but true counts as no", () => {
    assert.equal(chunkKnowledgeBase([reviewed, draft], { includeDrafts: true }).length, 3);
    assert.equal(chunkKnowledgeBase([reviewed, draft], { includeDrafts: false }).length, 2);
    assert.equal(chunkKnowledgeBase([reviewed, draft], {}).length, 2);
  });

  it("keeps document order, then section order", () => {
    const other = makeDoc({ id: "site-other-doc" });
    const ids = chunkKnowledgeBase([other, reviewed]).map((c) => c.chunkId);
    assert.deepEqual(ids, ["site-other-doc#1", "site-other-doc#2", "site-example-doc#1", "site-example-doc#2"]);
  });

  it("returns nothing for no documents", () => {
    assert.deepEqual(chunkKnowledgeBase([]), []);
  });
});

describe("planChunkSync", () => {
  const chunks = chunkDocument(makeDoc()); // ids #1 and #2
  const stored = () => new Map(chunks.map((c) => [c.chunkId, c.contentHash]));

  it("embeds everything when nothing is stored yet", () => {
    const plan = planChunkSync(chunks, new Map());
    assert.equal(plan.toEmbed.length, 2);
    assert.deepEqual(plan.toDelete, []);
    assert.equal(plan.unchanged, 0);
  });

  it("does nothing when everything is stored with the same hash", () => {
    const plan = planChunkSync(chunks, stored());
    assert.deepEqual(plan.toEmbed, []);
    assert.deepEqual(plan.toDelete, []);
    assert.equal(plan.unchanged, 2);
  });

  it("re-embeds only a chunk whose stored hash differs", () => {
    const old = stored();
    old.set("site-example-doc#2", "0".repeat(64));
    const plan = planChunkSync(chunks, old);
    assert.deepEqual(plan.toEmbed.map((c) => c.chunkId), ["site-example-doc#2"]);
    assert.equal(plan.unchanged, 1, "2 chunks - 1 to embed = 1 unchanged");
  });

  it("deletes stored ids that no chunk has any more, sorted", () => {
    const old = stored();
    old.set("site-zzz#1", "a");
    old.set("site-aaa#4", "b");
    const plan = planChunkSync(chunks, old);
    assert.deepEqual(plan.toDelete, ["site-aaa#4", "site-zzz#1"]);
    assert.deepEqual(plan.toEmbed, []);
  });
});

// ---------- The real knowledge folder ----------

const KNOWLEDGE_DIR = fileURLToPath(new URL("../../knowledge/", import.meta.url));

function loadRealDocs(): KnowledgeDoc[] {
  const paths = (readdirSync(KNOWLEDGE_DIR, { recursive: true }) as string[])
    .map((p) => p.replace(/\\/g, "/"))
    .filter((p) => p.endsWith(".md") && p !== "README.md")
    .sort();
  return paths.map((path) => {
    const result = parseKnowledgeDoc(path, readFileSync(`${KNOWLEDGE_DIR}${path}`, "utf8"));
    assert.ok(result.ok, `${path} does not parse: run npm test for the details`);
    return result.doc;
  });
}

describe("the real knowledge base", () => {
  const docs = loadRealDocs();
  const chunks: KnowledgeChunk[] = chunkKnowledgeBase(docs);

  it("has every document reviewed, so nothing is silently left out of the search", () => {
    const drafts = docs.filter((d) => d.meta.status !== "reviewed").map((d) => d.meta.id);
    assert.deepEqual(drafts, [], "these documents are still drafts and would not be chunked");
  });

  it("makes one chunk for every section of every document", () => {
    const sectionCount = docs.reduce((sum, d) => sum + d.sections.length, 0);
    assert.equal(chunks.length, sectionCount);
    assert.ok(chunks.length > 0);
  });

  it("gives every chunk a unique id and a unique-looking hash format", () => {
    assert.equal(new Set(chunks.map((c) => c.chunkId)).size, chunks.length);
    for (const chunk of chunks) assert.match(chunk.contentHash, /^[0-9a-f]{64}$/, chunk.chunkId);
  });

  it("starts every chunk's text with its own breadcrumb and keeps its size within the limit", () => {
    for (const chunk of chunks) {
      assert.ok(chunk.text.startsWith(`${chunk.breadcrumb}\n\n`), `${chunk.chunkId}: text must start with the breadcrumb`);
      assert.ok(chunk.words <= MAX_SECTION_WORDS, `${chunk.chunkId}: ${chunk.words} words`);
      assert.ok(chunk.words >= 30, `${chunk.chunkId}: ${chunk.words} words`);
    }
  });
});
