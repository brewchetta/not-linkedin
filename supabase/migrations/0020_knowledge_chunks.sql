-- The searchable knowledge base: one row per chunk of a knowledge document, with its embedding.
--
-- BACKGROUND (see knowledge/README.md and src/lib/knowledge-chunks.ts)
-- The documents in `knowledge/` are cut into chunks (one `##` section each). Each chunk's text is
-- turned into an "embedding": a list of 1024 numbers that captures its MEANING, produced by the
-- Voyage AI API (src/lib/embeddings.ts). Texts that mean similar things get lists that point in
-- similar directions, so to answer a question we embed the question the same way and ask the
-- database for the chunks whose lists are closest. The chatbot will do that through a
-- `search_knowledge` tool (a later step).
--
-- pgvector is the Postgres extension that adds the `vector` column type, the distance operators and
-- the index that makes "closest vectors" fast. It is installed in Supabase's `extensions` schema.
--
-- WHO MAY TOUCH THIS TABLE: only our server (the service role), exactly like `job_postings` (0005).
-- The rows are our own public advice text, nothing private, but nobody may write to it through the
-- API: a signed-in user who could add or change rows could plant fake "advice" that the chatbot
-- would then repeat to everyone. So RLS is on, there are no policies and no grants.

create extension if not exists vector with schema extensions;

create table knowledge_chunks (
  -- "<document id>#<section position>", e.g. "resumes-achievement-bullets#2" (the chunker makes it).
  chunk_id text primary key check (chunk_id ~ '^[a-z0-9]+(-[a-z0-9]+)*#[0-9]+$'),
  doc_id text not null,
  position integer not null check (position >= 1),
  heading text not null,
  breadcrumb text not null,
  -- The exact text that was embedded (breadcrumb + section body). Stored so a search result can show
  -- it without a second lookup and so the sync can see what is in the database.
  text text not null,
  words integer not null check (words >= 1),
  -- SHA-256 of `text` (64 hex characters). The sync compares it with the freshly chunked text and
  -- only re-embeds chunks whose hash differs, because every embedding call costs quota.
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),

  -- Copied from the document's front matter so a search can filter on it
  -- (e.g. "only advice for companies", "only the interviews area").
  doc_title text not null,
  area text not null,
  audience text not null check (audience in ('person', 'company', 'both')),
  level text not null check (level in ('student', 'early', 'mid', 'senior', 'all')),
  tags text[] not null default '{}',
  site_links text[] not null default '{}',
  question_type text,
  portfolio_applicability text check (portfolio_applicability in ('expected', 'helpful', 'rare')),
  skills_shown text[] not null default '{}',

  -- The embedding. 1024 is the size src/lib/embeddings.ts asks Voyage for (EMBEDDING_DIMENSIONS; a
  -- test checks the two numbers are equal). Vectors from different models can't be compared, so the
  -- model name is stored too: if we ever change the model, every row must be re-embedded.
  embedding extensions.vector(1024) not null,
  embedding_model text not null,
  embedded_at timestamptz not null default now()
);

-- Row Level Security on, no policies, no grants: only the service-role key (which bypasses RLS) can
-- read or write. Same least-privilege pattern as job_postings and the other cache tables.
alter table knowledge_chunks enable row level security;
revoke all on knowledge_chunks from anon, authenticated;

-- The index that makes "closest vectors" fast. HNSW is a graph index that works well even on small
-- tables and needs no training step. `vector_cosine_ops` = compare by the ANGLE between vectors
-- (cosine distance), the measure Voyage recommends (its vectors are normalised, so cosine and dot
-- product rank the same).
create index knowledge_chunks_embedding_idx
  on knowledge_chunks using hnsw (embedding extensions.vector_cosine_ops);

-- Look-ups by document (the sync deletes a document's old chunks) and by filter.
create index knowledge_chunks_doc_id_idx on knowledge_chunks (doc_id);
create index knowledge_chunks_area_idx on knowledge_chunks (area);

-- The search. Give it the embedding of a question and it returns the closest chunks, best first.
--
-- p_embedding : the question's embedding (PostgREST accepts it as text like '[0.01,-0.02,...]').
-- p_limit     : how many chunks (clamped to 1..20 so nobody can ask for the whole table).
-- p_audience  : optional. 'person' also returns chunks written for 'both' (and the reverse for
--               'company'), because a document for both audiences helps either. null = no filter.
-- p_area      : optional folder name filter (e.g. 'interviews'). null = all areas.
-- similarity  : 1 - cosine distance, so 1 = same direction (about the same meaning) and values near
--               0 mean unrelated. The caller can ignore weak matches.
--
-- WHO MAY CALL IT: ONLY our server (the service role), like take_api_budget (0014). The results are
-- harmless, but there is no reason to expose a search that costs database time to anyone else, and
-- the chatbot calls it for the signed-in user from the server anyway.
--
-- `security definer` + `set search_path = ''` as in 0019: every name in the body is written out in
-- full, so nobody can slip in a look-alike table or operator. That is why the distance operator is
-- written `operator(extensions.<=>)` (pgvector's cosine-distance operator lives in `extensions`).
create or replace function search_knowledge_chunks(
  p_embedding extensions.vector(1024),
  p_limit integer default 5,
  p_audience text default null,
  p_area text default null
)
returns table (
  chunk_id text,
  doc_id text,
  doc_title text,
  heading text,
  breadcrumb text,
  text text,
  area text,
  audience text,
  level text,
  tags text[],
  site_links text[],
  similarity double precision
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    c.chunk_id, c.doc_id, c.doc_title, c.heading, c.breadcrumb, c.text,
    c.area, c.audience, c.level, c.tags, c.site_links,
    1 - (c.embedding operator(extensions.<=>) p_embedding) as similarity
  from public.knowledge_chunks c
  where (p_area is null or c.area = p_area)
    and (
      p_audience is null
      or c.audience = p_audience
      or c.audience = 'both'
    )
  order by c.embedding operator(extensions.<=>) p_embedding
  limit least(greatest(coalesce(p_limit, 5), 1), 20);
$$;

revoke execute on function search_knowledge_chunks(extensions.vector, integer, text, text) from public, anon, authenticated;
grant execute on function search_knowledge_chunks(extensions.vector, integer, text, text) to service_role;
