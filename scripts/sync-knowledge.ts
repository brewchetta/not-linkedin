// Copies the knowledge base into the database: reads `knowledge/`, cuts the reviewed documents into
// chunks, embeds the chunks that are new or changed with Voyage AI, and stores them in the
// `knowledge_chunks` table (migration 0020) so the chatbot can search them.
//
// Usage:
//   npm run knowledge:sync -- --dry-run          show what WOULD change; sends nothing, writes nothing
//   npm run knowledge:sync -- --local --dry-run  the same against the local Docker stack
//   npm run knowledge:sync -- --local            sync into the local stack (needs VOYAGE_API_KEY)
//   npm run knowledge:sync -- --yes              sync into the project in .env.local (the HOSTED one)
//   add --batch-size N --pause SECONDS            to go slowly under a Voyage rate limit (see below)
//
// WHAT IT NEEDS: `.env.local` (loaded by the npm script) with NEXT_PUBLIC_SUPABASE_URL,
// SUPABASE_SERVICE_ROLE_KEY and VOYAGE_API_KEY. With `--local` the URL and service key come from the
// running local stack (`supabase status`) instead, so `.env.local` is only used for the Voyage key.
// A dry run needs no Voyage key. Keys are never printed.
//
// WHY A SCRIPT AND NOT PART OF THE APP: embedding the library costs Voyage quota and writes to the
// database, so a person runs it on purpose (after editing documents), and the app itself only ever
// embeds one short question per chat search.
//
// WHAT IT DOES, in this order (so a failure part-way never leaves the table worse than before):
//   1. validate every document (same rules as `npm test`) and chunk the reviewed ones
//   2. read what the table holds now (everything except the vectors)
//   3. decide what changed (src/lib/knowledge-sync.ts): embed / update columns / delete
//   4. embed ONLY the changed chunks (up to 128 per request), saving each batch as soon as it is embedded
//   5. update metadata-only changes, then delete stale chunk ids
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { EMBEDDING_MODEL, MAX_TEXTS_PER_REQUEST, embedTexts, toBatches } from "../src/lib/embeddings.ts";
import { chunkKnowledgeBase } from "../src/lib/knowledge-chunks.ts";
import { parseKnowledgeDoc, type KnowledgeDoc } from "../src/lib/knowledge-docs.ts";
import { planKnowledgeSync, toKnowledgeRows, chunkMetadata, type StoredChunk } from "../src/lib/knowledge-sync.ts";
import { connectionFor } from "./knowledge-connection.ts";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const useLocal = args.includes("--local");
const confirmed = args.includes("--yes");

// ---------- 1. documents -> chunks ----------
const knowledgeDir = fileURLToPath(new URL("../knowledge/", import.meta.url));
const paths = (readdirSync(knowledgeDir, { recursive: true }) as string[])
  .map((p) => p.replace(/\\/g, "/"))
  .filter((p) => p.endsWith(".md") && p !== "README.md")
  .sort();

const docs: KnowledgeDoc[] = [];
let invalid = false;
for (const path of paths) {
  const result = parseKnowledgeDoc(path, readFileSync(`${knowledgeDir}${path}`, "utf8"));
  if (result.ok) docs.push(result.doc);
  else {
    invalid = true;
    console.error(`${path} is not valid:\n  - ${result.errors.join("\n  - ")}`);
  }
}
// Syncing a library with a broken document would silently drop it, so stop.
if (invalid) process.exit(1);
const chunks = chunkKnowledgeBase(docs);
console.log(`${docs.length} documents, ${chunks.length} reviewed chunks.`);

// ---------- Where to connect ----------
// (shared with the evaluation script: scripts/knowledge-connection.ts)
const { url, serviceKey } = connectionFor(useLocal);
// Show the HOST only (never a key) so it is clear which database this run is about.
console.log(`Database: ${new URL(url).host}${useLocal ? " (local stack)" : ""}${dryRun ? "  [dry run]" : ""}`);

// A real write to a database that is not the local one needs an explicit --yes, so a stray run can't
// change the hosted project.
if (!dryRun && !useLocal && !confirmed) {
  console.error("Refusing to write to a non-local database without --yes. Use --dry-run to look first, or --local.");
  process.exit(1);
}

const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

// ---------- 2. what the table holds now ----------
// Everything except the vectors (1024 numbers per row is a lot to download just to compare). Read in
// pages of 500 because PostgREST caps one response (1000 rows by default).
const COLUMNS =
  "chunk_id, doc_id, position, heading, breadcrumb, text, words, content_hash, doc_title, area, audience, level, tags, site_links, question_type, portfolio_applicability, skills_shown, embedding_model";
const stored = new Map<string, StoredChunk>();
for (let from = 0; ; from += 500) {
  const { data, error } = await db.from("knowledge_chunks").select(COLUMNS).order("chunk_id").range(from, from + 499);
  if (error) {
    console.error(`Couldn't read knowledge_chunks (is migration 0020 applied?): ${error.message}`);
    process.exit(1);
  }
  for (const row of data as StoredChunk[]) stored.set(row.chunk_id, row);
  if (data.length < 500) break;
}
console.log(`The table holds ${stored.size} chunks now.`);

// ---------- 3. the plan ----------
const numberArg = (name: string, fallback: number) => {
  const i = args.indexOf(name);
  const n = i >= 0 ? Number(args[i + 1]) : fallback;
  return Number.isInteger(n) && n > 0 ? n : fallback;
};
const batchSize = Math.min(numberArg("--batch-size", MAX_TEXTS_PER_REQUEST), MAX_TEXTS_PER_REQUEST);
const pauseSeconds = numberArg("--pause", 0);
const plan = planKnowledgeSync(chunks, stored, EMBEDDING_MODEL);
const requests = Math.ceil(plan.toEmbed.length / batchSize);
console.log(
  `Plan: embed ${plan.toEmbed.length} (${requests} Voyage request(s) of up to ${batchSize}${pauseSeconds > 0 ? `, ${pauseSeconds} s apart` : ""}), update columns of ${plan.toUpdateMetadata.length}, ` +
    `delete ${plan.toDelete.length}, leave ${plan.unchanged} alone.`,
);
for (const chunk of plan.toEmbed.slice(0, 10)) console.log(`  embed  ${chunk.chunkId}`);
if (plan.toEmbed.length > 10) console.log(`  ... and ${plan.toEmbed.length - 10} more to embed`);
for (const chunk of plan.toUpdateMetadata) console.log(`  update ${chunk.chunkId}`);
for (const id of plan.toDelete) console.log(`  delete ${id}`);

if (dryRun) {
  console.log("Dry run: nothing was sent and nothing was written.");
  process.exit(0);
}

// ---------- 4 + 5. embed the changed chunks and store them, batch by batch ----------
// Each batch is saved as soon as it is embedded, so if Voyage refuses part-way (a rate limit, say) the
// finished batches are kept and simply running the script again carries on with the rest (the plan
// only lists chunks that are not stored yet). Every row is complete when written, so a partial sync
// never leaves a half-made row. Stale chunks are deleted last, at the end.
//
// RATE LIMITS: Voyage accounts without a payment method are limited to a few requests and about
// 10,000 tokens per minute, far less than 128 chunks. Use --batch-size and --pause to go slowly:
//   npm run knowledge:sync -- --local --batch-size 16 --pause 25
// A refusal with status 429 is retried after a minute, up to 3 times.
const embeddedAt = new Date();
const sleep = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

let embeddedCount = 0;
const batches = toBatches(plan.toEmbed, batchSize);
for (const [n, batch] of batches.entries()) {
  if (n > 0 && pauseSeconds > 0) await sleep(pauseSeconds);
  console.log(`Embedding batch ${n + 1} of ${batches.length} (${batch.length} chunks)...`);
  let result = await embedTexts({ apiKey: process.env.VOYAGE_API_KEY, texts: batch.map((c) => c.text), inputType: "document" });
  for (let retry = 1; !result.ok && result.reason === "status_429" && retry <= 3; retry++) {
    console.log(`  rate limited (429); waiting 65 seconds (retry ${retry} of 3)...`);
    await sleep(65);
    result = await embedTexts({ apiKey: process.env.VOYAGE_API_KEY, texts: batch.map((c) => c.text), inputType: "document" });
  }
  // `reason` is a fixed word like "status_429" or "no_key", never text from Voyage.
  if (!result.ok) {
    console.error(`Embedding failed (${result.reason}). ${embeddedCount} chunk(s) were saved; run the script again to continue.`);
    process.exit(1);
  }
  const rows = toKnowledgeRows(batch, result.embeddings, EMBEDDING_MODEL, embeddedAt);
  const { error } = await db.from("knowledge_chunks").upsert(rows, { onConflict: "chunk_id" });
  if (error) {
    console.error(`Writing chunks failed: ${error.message}`);
    process.exit(1);
  }
  embeddedCount += rows.length;
}
// Metadata-only changes: UPDATE, not upsert (an upsert would need the NOT NULL embedding column).
for (const chunk of plan.toUpdateMetadata) {
  const { chunk_id, ...columns } = chunkMetadata(chunk);
  const { error } = await db.from("knowledge_chunks").update(columns).eq("chunk_id", chunk_id);
  if (error) {
    console.error(`Updating ${chunk_id} failed: ${error.message}`);
    process.exit(1);
  }
}
// Stale ids last, so the table never has fewer chunks than it should while the rest is written.
for (const batch of toBatches(plan.toDelete, 100)) {
  const { error } = await db.from("knowledge_chunks").delete().in("chunk_id", batch);
  if (error) {
    console.error(`Deleting stale chunks failed: ${error.message}`);
    process.exit(1);
  }
}
console.log(`Done: ${embeddedCount} embedded, ${plan.toUpdateMetadata.length} updated, ${plan.toDelete.length} deleted.`);
