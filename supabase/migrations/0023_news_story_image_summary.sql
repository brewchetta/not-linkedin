-- A picture link and a short summary for each stored news story.
--
-- CNBC's quote page carries, for every one of ITS OWN stories, a picture link (`promoImage.url`,
-- on image.cnbcfm.com) and a one- or two-sentence summary (`description`); partner-site stories
-- have a fixed-length summary (`shorterDescription`) and NO picture. The scraper (src/lib/cnbc.ts)
-- now reads both, and `sync_news_stories` stores them next to the title, so a story card can show
-- a picture and the start of the story.
--
-- What is stored, and what is not:
--   - `image_url` is only a LINK. We do not download or keep the picture itself. The check below
--     only accepts https links on CNBC's own image host, the same list the scraper allows
--     (ALLOWED_IMAGE_HOSTS in src/lib/cnbc.ts), so a bad value can't make our pages load an
--     image from anywhere else. Null for partner stories.
--   - `summary` is CNBC's own short text, plain text, at most 300 characters (the same number as
--     MAX_SUMMARY_LENGTH in src/lib/cnbc.ts; a drift test reads this file). It is NOT the article.
--   Both are null for stories stored before this migration until the next daily refresh of their
--   ticker fills them in.

alter table news_stories
  add column image_url text
    check (image_url ~ '^https://image\.cnbcfm\.com/' and char_length(image_url) <= 1000),
  add column summary text
    check (char_length(summary) between 1 and 300);

-- Same function as in 0022 (same name, arguments and result, so create-or-replace keeps its
-- privileges: service role only), now also storing the two new fields. The function CLEANS the
-- values itself rather than trusting the caller: a bad picture link or an over-long summary is
-- stored as null / cut, never allowed to make the whole sync fail on a CHECK.
create or replace function sync_news_stories(p_ticker text, p_items jsonb)
returns table (story_id uuid, story_url text)
language plpgsql
set search_path = public
as $$
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'p_items must be a JSON array' using errcode = '22023';
  end if;

  insert into news_stories (ticker, url, title, source, image_url, summary)
  select
    p_ticker,
    i ->> 'url',
    left(btrim(i ->> 'title'), 500),
    left(i ->> 'source', 200),
    -- Only a link on CNBC's image host survives; anything else becomes null.
    case when i ->> 'image' ~ '^https://image\.cnbcfm\.com/' and char_length(i ->> 'image') <= 1000
         then i ->> 'image' end,
    -- Trimmed, cut to 300 characters, and null when nothing is left.
    nullif(left(btrim(i ->> 'summary'), 300), '')
  from jsonb_array_elements(p_items) i
  where i ->> 'url' ~ '^https://' and char_length(i ->> 'url') <= 2000
    and btrim(coalesce(i ->> 'title', '')) <> ''
  on conflict (ticker, url) do update
    set title = excluded.title, source = excluded.source, last_seen_at = now(), archived_at = null,
        image_url = excluded.image_url, summary = excluded.summary;

  update news_stories s
  set archived_at = now()
  where s.ticker = p_ticker and s.archived_at is null
    and not exists (select 1 from jsonb_array_elements(p_items) i where i ->> 'url' = s.url);

  return query
    select s.id, s.url from news_stories s where s.ticker = p_ticker and s.archived_at is null;
end
$$;
