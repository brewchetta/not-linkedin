// Integration tests for migration 0020: the `knowledge_chunks` table and the `search_knowledge_chunks`
// function behind the chatbot's knowledge search.
// Run with `npm run test:integration` (needs the local Supabase stack, see CLAUDE.md "Testing").
//
// THE PROMISES TESTED HERE
//   1. Nobody except our server (the service role) can read or write `knowledge_chunks`: no grant for
//      signed-out visitors or signed-in users. If a user could add rows, they could plant fake
//      "advice" that the chatbot would repeat to everyone. The proof is a "permission denied" error
//      (assertNoPrivilege), not an RLS refusal.
//   2. Nobody except the service role can call `search_knowledge_chunks` (no EXECUTE right).
//   3. The search itself is right: closest first, the similarity number is correct, the audience and
//      area filters work, and the limit is clamped to 1..20.
//   4. The table's own checks hold (a chunk id must look like "<doc id>#<number>", audience is one
//      of three words, the vector must have 1024 numbers).
//
// NO VOYAGE CALLS: embeddings are made up here. Every test vector is built from "axes": a vector
// with a 1 in one position and 0 everywhere else (axis(0) = [1,0,0,...]). Cosine similarity between
// two such vectors is easy to work out by hand: the same axis = 1, different axes = 0, and a mix of
// two axes (1/sqrt(2) each) is 1/sqrt(2) ~ 0.7071 from either of them.
//
// ISOLATION: every fixture row has area "zzztest" and a chunk id starting "zztest-", and every search
// filters on that area, so real chunks (if the library was synced into this database) never mix in.
import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { adminClient, anonClient } from "./helpers/clients.ts";
import { cleanupUsers, createPerson } from "./helpers/users.ts";
import { assertDbError, assertNoPrivilege, assertOk } from "./helpers/expect.ts";
import { EMBEDDING_DIMENSIONS, toVectorLiteral } from "../../src/lib/embeddings.ts";
import { assertClose } from "../../src/lib/test-helpers.ts";

const TEST_AREA = "zzztest";
const HASH = "c".repeat(64);

// A vector with a 1 at `index` and 0 elsewhere.
function axis(index: number): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  v[index] = 1;
  return v;
}

// A vector with 1/sqrt(2) on two axes: 45 degrees between them.
function between(a: number, b: number): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  v[a] = Math.SQRT1_2;
  v[b] = Math.SQRT1_2;
  return v;
}

type Fixture = { id: string; audience?: "person" | "company" | "both"; area?: string; vector: number[] };

// The row for one fixture, with every NOT NULL column filled.
function row(f: Fixture) {
  return {
    chunk_id: `zztest-${f.id}#1`,
    doc_id: `zztest-${f.id}`,
    position: 1,
    heading: `Heading ${f.id}`,
    breadcrumb: `Doc ${f.id} > Heading ${f.id}`,
    text: `Doc ${f.id} > Heading ${f.id}\n\nbody of ${f.id}`,
    words: 3,
    content_hash: HASH,
    doc_title: `Doc ${f.id}`,
    area: f.area ?? TEST_AREA,
    audience: f.audience ?? "both",
    level: "all",
    embedding: toVectorLiteral(f.vector),
    embedding_model: "test-model",
  };
}

async function insertFixtures(fixtures: Fixture[]) {
  assertOk(await adminClient().from("knowledge_chunks").insert(fixtures.map(row)), "insert fixtures");
}

type Hit = { chunk_id: string; similarity: number; audience: string; area: string; text: string };

// Calls the search the way the server does (service role), restricted to the test area unless told otherwise.
async function search(vector: number[], args: { limit?: number | null; audience?: string | null; area?: string | null } = {}): Promise<Hit[]> {
  const result = await adminClient().rpc("search_knowledge_chunks", {
    p_embedding: toVectorLiteral(vector),
    p_limit: args.limit === undefined ? 20 : args.limit,
    p_audience: args.audience ?? null,
    p_area: args.area === undefined ? TEST_AREA : args.area,
  });
  return assertOk<Hit[]>(result, "search_knowledge_chunks");
}

// Removes every fixture row, even if a test failed half way.
async function removeFixtures() {
  assertOk(await adminClient().from("knowledge_chunks").delete().like("chunk_id", "zztest-%"), "remove fixtures");
}

before(removeFixtures);
afterEach(removeFixtures);
after(async () => {
  await removeFixtures();
  await cleanupUsers();
});

describe("who can touch the table (nobody but the service role)", () => {
  it("a signed-out visitor has no privilege to read or write", async () => {
    await insertFixtures([{ id: "one", vector: axis(0) }]);
    const anon = anonClient();
    assertNoPrivilege(await anon.from("knowledge_chunks").select("chunk_id").limit(1), "anon select");
    assertNoPrivilege(await anon.from("knowledge_chunks").insert(row({ id: "anon", vector: axis(0) })), "anon insert");
    assertNoPrivilege(await anon.from("knowledge_chunks").update({ text: "hacked" }).eq("chunk_id", "zztest-one#1"), "anon update");
    assertNoPrivilege(await anon.from("knowledge_chunks").delete().eq("chunk_id", "zztest-one#1"), "anon delete");
  });

  it("a signed-in user has no privilege either (no grant, so it is not an RLS refusal)", async () => {
    const ana = await createPerson();
    await insertFixtures([{ id: "one", vector: axis(0) }]);
    assertNoPrivilege(await ana.client.from("knowledge_chunks").select("chunk_id").limit(1), "user select");
    assertNoPrivilege(await ana.client.from("knowledge_chunks").insert(row({ id: "user", vector: axis(0) })), "user insert (planting fake advice)");
    assertNoPrivilege(await ana.client.from("knowledge_chunks").update({ text: "hacked" }).eq("chunk_id", "zztest-one#1"), "user update");
    assertNoPrivilege(await ana.client.from("knowledge_chunks").delete().eq("chunk_id", "zztest-one#1"), "user delete");
    // The service role confirms nothing changed.
    const truth = assertOk<{ chunk_id: string; text: string }[]>(
      await adminClient().from("knowledge_chunks").select("chunk_id, text").like("chunk_id", "zztest-%"),
      "truth",
    );
    assert.deepEqual(truth.map((r) => r.chunk_id), ["zztest-one#1"]);
    assert.equal(truth[0].text, "Doc one > Heading one\n\nbody of one", "the text must be untouched");
  });

  it("nobody but the service role may call the search function", async () => {
    const ana = await createPerson();
    const args = { p_embedding: toVectorLiteral(axis(0)), p_limit: 5, p_audience: null, p_area: TEST_AREA };
    assertNoPrivilege(await anonClient().rpc("search_knowledge_chunks", args), "anon calls the search");
    assertNoPrivilege(await ana.client.rpc("search_knowledge_chunks", args), "a signed-in user calls the search");
    assertOk(await adminClient().rpc("search_knowledge_chunks", args), "the service role may call it");
  });

  it("the service role can write and read the table", async () => {
    await insertFixtures([{ id: "one", vector: axis(0) }]);
    const rows = assertOk<{ chunk_id: string }[]>(await adminClient().from("knowledge_chunks").select("chunk_id").like("chunk_id", "zztest-%"), "read");
    assert.deepEqual(rows.map((r) => r.chunk_id), ["zztest-one#1"]);
  });
});

describe("search_knowledge_chunks: ordering and similarity", () => {
  it("returns the closest chunk first, with similarity 1 - cosine distance (hand-computed)", async () => {
    await insertFixtures([
      { id: "far", vector: axis(1) }, // axis 1 vs query axis 0: cosine 0, similarity 0
      { id: "same", vector: axis(0) }, // same direction: similarity 1
      { id: "mid", vector: between(0, 1) }, // 45 degrees: cos = 1/sqrt(2) ~ 0.70711
    ]);
    const hits = await search(axis(0));
    assert.deepEqual(hits.map((h) => h.chunk_id), ["zztest-same#1", "zztest-mid#1", "zztest-far#1"]);
    // pgvector stores 32-bit floats, so results are exact only to about 1e-7: allow 1e-6.
    assertClose(hits[0].similarity, 1, "same direction", 1e-6);
    assertClose(hits[1].similarity, Math.SQRT1_2, "45 degrees", 1e-6); // 1/sqrt(2) = 0.70711 (the hand value)
    assertClose(hits[2].similarity, 0, "unrelated", 1e-6);
  });

  it("a different query gives a different order (the order depends on the question)", async () => {
    await insertFixtures([
      { id: "a", vector: axis(0) },
      { id: "b", vector: axis(1) },
    ]);
    assert.equal((await search(axis(0)))[0].chunk_id, "zztest-a#1");
    assert.equal((await search(axis(1)))[0].chunk_id, "zztest-b#1");
  });

  it("returns the chunk's text and its identifying columns, and never the embedding", async () => {
    await insertFixtures([{ id: "one", vector: axis(0) }]);
    const [hit] = await search(axis(0));
    assert.equal(hit.text, "Doc one > Heading one\n\nbody of one");
    assert.deepEqual(Object.keys(hit).sort(), [
      "area", "audience", "breadcrumb", "chunk_id", "doc_id", "doc_title", "heading", "level", "similarity", "site_links", "tags", "text",
    ]);
  });
});

describe("search_knowledge_chunks: filters", () => {
  it("audience 'person' returns person and both chunks, not company ones", async () => {
    await insertFixtures([
      { id: "p", audience: "person", vector: axis(0) },
      { id: "c", audience: "company", vector: axis(0) },
      { id: "b", audience: "both", vector: axis(0) },
    ]);
    const ids = (await search(axis(0), { audience: "person" })).map((h) => h.chunk_id).sort();
    assert.deepEqual(ids, ["zztest-b#1", "zztest-p#1"]);
  });

  it("audience 'company' returns company and both chunks, not person ones", async () => {
    await insertFixtures([
      { id: "p", audience: "person", vector: axis(0) },
      { id: "c", audience: "company", vector: axis(0) },
      { id: "b", audience: "both", vector: axis(0) },
    ]);
    const ids = (await search(axis(0), { audience: "company" })).map((h) => h.chunk_id).sort();
    assert.deepEqual(ids, ["zztest-b#1", "zztest-c#1"]);
  });

  it("no audience filter returns every audience", async () => {
    await insertFixtures([
      { id: "p", audience: "person", vector: axis(0) },
      { id: "c", audience: "company", vector: axis(0) },
      { id: "b", audience: "both", vector: axis(0) },
    ]);
    assert.equal((await search(axis(0), { audience: null })).length, 3);
  });

  it("an unknown audience word matches only 'both' chunks (it can never widen the result)", async () => {
    await insertFixtures([
      { id: "p", audience: "person", vector: axis(0) },
      { id: "b", audience: "both", vector: axis(0) },
    ]);
    const ids = (await search(axis(0), { audience: "admin" })).map((h) => h.chunk_id);
    assert.deepEqual(ids, ["zztest-b#1"]);
  });

  it("the area filter keeps only that folder, and no area filter keeps all of them", async () => {
    await insertFixtures([
      { id: "in", vector: axis(0) },
      { id: "out", area: "zzzother", vector: axis(0) },
    ]);
    assert.deepEqual((await search(axis(0))).map((h) => h.chunk_id), ["zztest-in#1"]);
    assert.deepEqual((await search(axis(0), { area: "zzzother" })).map((h) => h.chunk_id), ["zztest-out#1"]);
    const everywhere = (await search(axis(0), { area: null })).map((h) => h.chunk_id);
    assert.ok(everywhere.includes("zztest-in#1") && everywhere.includes("zztest-out#1"), "no area filter finds both");
  });

  it("an area filter that matches nothing returns no rows, not an error", async () => {
    await insertFixtures([{ id: "one", vector: axis(0) }]);
    assert.deepEqual(await search(axis(0), { area: "nosuchfolder" }), []);
  });
});

describe("search_knowledge_chunks: the limit is clamped to 1..20", () => {
  // 25 chunks, all equally close to the query, so the limit is the only thing that decides the count.
  async function insert25() {
    await insertFixtures(Array.from({ length: 25 }, (_, i) => ({ id: `n${String(i).padStart(2, "0")}`, vector: axis(0) })));
  }

  it("20 is allowed and 21 or 1000 are cut to 20", async () => {
    await insert25();
    assert.equal((await search(axis(0), { limit: 20 })).length, 20, "limit 20");
    assert.equal((await search(axis(0), { limit: 21 })).length, 20, "limit 21 -> 20");
    assert.equal((await search(axis(0), { limit: 1000 })).length, 20, "limit 1000 -> 20");
  });

  it("1 is allowed and 0 or a negative number are raised to 1", async () => {
    await insert25();
    assert.equal((await search(axis(0), { limit: 1 })).length, 1, "limit 1");
    assert.equal((await search(axis(0), { limit: 0 })).length, 1, "limit 0 -> 1");
    assert.equal((await search(axis(0), { limit: -5 })).length, 1, "limit -5 -> 1");
  });

  it("a middle value is honoured, and null means the default of 5", async () => {
    await insert25();
    assert.equal((await search(axis(0), { limit: 7 })).length, 7, "limit 7");
    assert.equal((await search(axis(0), { limit: null })).length, 5, "limit null -> 5");
  });

  it("fewer chunks than the limit just returns what exists", async () => {
    await insertFixtures([{ id: "only", vector: axis(0) }]);
    assert.equal((await search(axis(0), { limit: 20 })).length, 1);
  });
});

describe("the table's own checks", () => {
  it("rejects a chunk id that does not look like '<doc id>#<number>' (23514)", async () => {
    const bad = { ...row({ id: "x", vector: axis(0) }), chunk_id: "zztest-no-position" };
    assertDbError(await adminClient().from("knowledge_chunks").insert(bad), "23514", "chunk id without #number");
    const upper = { ...row({ id: "x", vector: axis(0) }), chunk_id: "ZZTEST-x#1" };
    assertDbError(await adminClient().from("knowledge_chunks").insert(upper), "23514", "uppercase chunk id");
  });

  it("rejects an audience outside person/company/both, a bad hash and position 0 (23514)", async () => {
    const base = row({ id: "x", vector: axis(0) });
    assertDbError(await adminClient().from("knowledge_chunks").insert({ ...base, audience: "everyone" }), "23514", "audience");
    assertDbError(await adminClient().from("knowledge_chunks").insert({ ...base, content_hash: "xyz" }), "23514", "hash");
    assertDbError(await adminClient().from("knowledge_chunks").insert({ ...base, position: 0 }), "23514", "position");
  });

  it("rejects an embedding that does not have 1024 numbers (22000 from pgvector)", async () => {
    const result = await adminClient().from("knowledge_chunks").insert({ ...row({ id: "x", vector: axis(0) }), embedding: "[1,2,3]" });
    assert.ok(result.error, "a 3-number vector must be refused");
    assert.match(result.error.message, /expected 1024 dimensions, not 3/);
  });

  it("two rows can't share a chunk id (23505)", async () => {
    await insertFixtures([{ id: "one", vector: axis(0) }]);
    assertDbError(await adminClient().from("knowledge_chunks").insert(row({ id: "one", vector: axis(1) })), "23505", "duplicate chunk id");
  });
});

describe("drift: the migration says what the app assumes", () => {
  const sql = readFileSync(fileURLToPath(new URL("../../supabase/migrations/0020_knowledge_chunks.sql", import.meta.url)), "utf8");

  it("the embedding column has the same size as EMBEDDING_DIMENSIONS", () => {
    assert.match(sql, new RegExp(`embedding extensions\\.vector\\(${EMBEDDING_DIMENSIONS}\\) not null`));
  });

  it("the search function clamps the limit to 1..20 (the numbers the tests above rely on)", () => {
    assert.match(sql, /least\(greatest\(coalesce\(p_limit, 5\), 1\), 20\)/);
  });
});
