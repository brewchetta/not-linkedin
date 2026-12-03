-- Cache of news summaries fetched from the GDELT API ("In the news" on company profiles).
--
-- Why a cache? GDELT is free and needs no key, but it only allows ONE request
-- every 5 seconds, and each company needs two requests (tone over time, plus
-- recent headlines). Without a cache, every profile view would wait on GDELT and
-- a handful of visitors would get us blocked. With it, GDELT is asked at most
-- once per company per day, and everyone after that reads our own database.

create table company_news_cache (
  -- The company name, trimmed and lower-cased ("acme corp"), so "Acme Corp" and
  -- "acme  corp" share one row. We key by NAME (not account id) because the name
  -- is what we actually search GDELT for.
  name_key text primary key,
  -- The whole result as JSON: { summary, articles }. `summary` is null when
  -- GDELT had no coverage at all, so "nobody wrote about this company" is cached
  -- too and we don't ask again for a day. We never store a FAILED request, so
  -- the next visit simply tries again.
  data jsonb not null,
  -- When we last asked GDELT. Rows older than a day are refreshed.
  fetched_at timestamptz not null default now()
);

-- Row Level Security on, and NO policies and NO grants for normal users. Same
-- reasoning as job_postings (0005): only our server code touches this table,
-- using the service-role key, so a signed-in user calling the Supabase API
-- directly can neither read nor write it. That stops anyone planting fake
-- headlines that would then be shown on a company's profile.
alter table company_news_cache enable row level security;
revoke all on company_news_cache from anon, authenticated;
