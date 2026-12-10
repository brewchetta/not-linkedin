// The chunker: turns validated knowledge-base documents into "chunks", the small pieces that a later
// step will embed (turn into numbers) and store in a vector database for the chatbot to search.
//
// WHY CHUNK AT ALL: a chatbot can't read the whole library for every question, and one embedding of a
// whole document would be vague. So each document is cut into pieces that each cover ONE idea, and the
// search returns only the few pieces that match the question.
//
// HOW WE CUT: one chunk = one `##` section. `knowledge-docs.ts` already forces every section to stand
// alone and to be 150-400 words, so no clever splitting (by tokens, sentences or overlap) is needed:
// the AUTHORING RULES do the hard part and this file just carries each section, plus the facts about
// its document (area, audience, tags...), into one flat record per chunk.
//
// WHAT THIS FILE ADDS on top of `splitIntoSections`:
//   - the document's metadata copied onto every chunk (so a search can filter, e.g. "company advice only")
//   - a CONTENT HASH of the text, so a later step re-embeds a chunk only when its text really changed
//     (embedding calls cost money and quota)
//   - the draft/reviewed filter: only `reviewed` documents are chunked unless you ask otherwise
//
// This file is PURE (text in, records out): it reads no files and uses no network or database, so Node
// can test it directly. Reading the folder is done by `scripts/chunk-knowledge.ts`. It does import
// Node's built-in `node:crypto` for the hash, which is part of Node, not an npm package.

import { createHash } from "node:crypto";
import { extractSkillsShown, splitIntoSections, type DocMeta, type KnowledgeDoc } from "./knowledge-docs.ts";

// One chunk, ready to be embedded and stored. Fields marked "metadata" are copied from the document
// and may change without the chunk needing a new embedding; `text` and `contentHash` are what the
// embedding is made from.
export type KnowledgeChunk = {
  chunkId: string; // "<doc id>#<position>", e.g. "resumes-achievement-bullets#2" (stable unless sections are reordered)
  docId: string;
  position: number; // 1-based position of the section in its document
  heading: string; // the `##` heading
  breadcrumb: string; // "Document title > Section heading"
  text: string; // what gets embedded: the breadcrumb, a blank line, then the section body
  words: number; // word count of the section body (not counting the breadcrumb)
  contentHash: string; // SHA-256 of `text` as 64 hex characters: changes exactly when the text changes
  // metadata (copied from the document's front matter)
  docTitle: string;
  area: DocMeta["area"];
  audience: DocMeta["audience"];
  level: DocMeta["level"];
  tags: string[];
  siteLinks: string[];
  questionType: DocMeta["question_type"]; // undefined unless it is an interview question-type document
  portfolioApplicability: DocMeta["portfolio_applicability"]; // undefined unless it is a portfolio document
  skillsShown: string[]; // from a "Skills shown:" line in portfolio project sections, otherwise []
};

// SHA-256 as hex. The same text always gives the same hash, and any change (even one character) gives
// a different one, which is all the "did this chunk change?" check needs. It is not used for security.
export function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// Cuts ONE document into chunks, whatever its status (the draft filter is applied one level up, in
// chunkKnowledgeBase, so this function stays simple to test).
export function chunkDocument(doc: KnowledgeDoc): KnowledgeChunk[] {
  const pieces = splitIntoSections(doc);
  // splitIntoSections gives one piece per section, in order, so section i matches piece i.
  return pieces.map((piece, index) => {
    const section = doc.sections[index];
    return {
      chunkId: piece.chunkId,
      docId: piece.docId,
      position: index + 1,
      heading: section.heading,
      breadcrumb: piece.breadcrumb,
      text: piece.text,
      words: section.words,
      contentHash: hashText(piece.text),
      docTitle: doc.title,
      area: doc.meta.area,
      audience: doc.meta.audience,
      level: doc.meta.level,
      // Copies, so changing a chunk's list later can never change the document's own list.
      tags: [...doc.meta.tags],
      siteLinks: [...doc.meta.site_links],
      questionType: doc.meta.question_type,
      portfolioApplicability: doc.meta.portfolio_applicability,
      skillsShown: extractSkillsShown(section),
    };
  });
}

export type ChunkOptions = {
  // false (the default): `draft` documents are skipped, because only fact-checked documents should be
  // searchable by the chatbot. Set true only for local experiments.
  includeDrafts?: boolean;
};

// Chunks every document. Documents are processed in the order given and each one's chunks stay in
// section order, so the output order is predictable (the caller sorts the documents by path).
export function chunkKnowledgeBase(docs: KnowledgeDoc[], options: ChunkOptions = {}): KnowledgeChunk[] {
  const includeDrafts = options.includeDrafts === true;
  return docs
    .filter((doc) => includeDrafts || doc.meta.status === "reviewed")
    .flatMap((doc) => chunkDocument(doc));
}

// What changed between what is ALREADY stored (chunk id -> content hash) and the chunks we just made.
// A later step uses it to embed only `toEmbed`, and to remove `toDelete` from the database:
//   toEmbed  = chunks that are new, or whose text changed (their hash differs)
//   toDelete = ids stored in the database that no chunk has any more (a section was removed or the
//              document was un-reviewed). Sorted, so the result is the same every time.
//   unchanged = how many chunks need nothing (a count is enough for a log line)
export function planChunkSync(
  chunks: KnowledgeChunk[],
  stored: ReadonlyMap<string, string>,
): { toEmbed: KnowledgeChunk[]; toDelete: string[]; unchanged: number } {
  const toEmbed = chunks.filter((chunk) => stored.get(chunk.chunkId) !== chunk.contentHash);
  const current = new Set(chunks.map((chunk) => chunk.chunkId));
  const toDelete = [...stored.keys()].filter((id) => !current.has(id)).sort();
  return { toEmbed, toDelete, unchanged: chunks.length - toEmbed.length };
}
