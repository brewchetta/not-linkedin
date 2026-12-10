// Prints how the knowledge base is chunked, so you can inspect it before any embedding or database
// step exists. Reads `knowledge/`, checks every document with the same rules `npm test` uses, cuts
// the reviewed ones into chunks and prints a summary.
//
// Usage:
//   npm run chunk:knowledge                 summary per area + the first chunk of every document
//   npm run chunk:knowledge -- --json       every chunk as JSON (for piping into a file or jq)
//   npm run chunk:knowledge -- --drafts     include documents whose status is still `draft`
//
// It reads files and writes to the screen only: no network, no database, no API key.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chunkKnowledgeBase } from "../src/lib/knowledge-chunks.ts";
import { parseKnowledgeDoc, type KnowledgeDoc } from "../src/lib/knowledge-docs.ts";

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const includeDrafts = args.includes("--drafts");

// fileURLToPath (not URL.pathname): a folder name with a space breaks the latter.
const knowledgeDir = fileURLToPath(new URL("../knowledge/", import.meta.url));

const paths = (readdirSync(knowledgeDir, { recursive: true }) as string[])
  .map((p) => p.replace(/\\/g, "/"))
  .filter((p) => p.endsWith(".md") && p !== "README.md")
  .sort();

const docs: KnowledgeDoc[] = [];
let failed = false;
for (const path of paths) {
  const result = parseKnowledgeDoc(path, readFileSync(`${knowledgeDir}${path}`, "utf8"));
  if (result.ok) docs.push(result.doc);
  else {
    failed = true;
    console.error(`${path} is not valid:\n  - ${result.errors.join("\n  - ")}`);
  }
}
// Chunking invalid documents would hide a real problem, so stop here.
if (failed) process.exit(1);

const chunks = chunkKnowledgeBase(docs, { includeDrafts });

if (asJson) {
  console.log(JSON.stringify(chunks, null, 2));
} else {
  const skipped = docs.length - new Set(chunks.map((c) => c.docId)).size;
  console.log(`${docs.length} documents, ${chunks.length} chunks${skipped > 0 ? ` (${skipped} draft document(s) skipped, use --drafts)` : ""}`);

  const perArea = new Map<string, { chunks: number; words: number }>();
  for (const c of chunks) {
    const entry = perArea.get(c.area) ?? { chunks: 0, words: 0 };
    entry.chunks += 1;
    entry.words += c.words;
    perArea.set(c.area, entry);
  }
  console.log("\nPer area:");
  for (const [area, n] of perArea) console.log(`  ${area.padEnd(16)} ${String(n.chunks).padStart(3)} chunks, avg ${Math.round(n.words / n.chunks)} words`);

  const sizes = chunks.map((c) => c.words).sort((a, b) => a - b);
  if (sizes.length > 0) console.log(`\nChunk size in words: min ${sizes[0]}, median ${sizes[Math.floor(sizes.length / 2)]}, max ${sizes[sizes.length - 1]}`);

  console.log("\nFirst chunk of each document:");
  const seen = new Set<string>();
  for (const c of chunks) {
    if (seen.has(c.docId)) continue;
    seen.add(c.docId);
    console.log(`  ${c.chunkId.padEnd(70)} ${c.words}w  ${c.contentHash.slice(0, 8)}`);
  }
}
