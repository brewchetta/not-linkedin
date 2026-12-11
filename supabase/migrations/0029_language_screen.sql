-- Happy Hour moderation, step 2: a language screen for board posts.
--
-- What this migration adds
--   1. `blocked_terms`: the list of words and phrases the board refuses, each with a category.
--      Edited by hand (SQL editor) for now; every term is stored lower-case, letters and digits
--      only, and the table computes the regular expression that matches it (see below).
--   2. `screen_normalize` + `screen_text`: the matcher. It lower-cases the text, folds accents,
--      reads common "leetspeak" (a $ becomes s, a 1 becomes i...), joins letters that were spaced
--      out ("f u c k", "f.u.c.k"), and then looks for each term as a WHOLE WORD or phrase, where
--      repeated letters still match ("fuuuck") but a short word never matches inside a longer one
--      (so "assess", "class" and "Scunthorpe" are fine).
--   3. The three write functions of the board (`create_board_thread`, `create_board_post`,
--      `create_board_story_post`) now screen the text BEFORE writing anything. A blocked post is
--      NOT saved and the function returns NULL instead of an id (the app says "not published").
--      It returns NULL rather than raising an error on purpose: a raised error rolls the whole
--      transaction back, which would also roll back the record of the attempt below.
--   4. `board_blocked_attempts`: every blocked attempt (who, what kind, which category, the text).
--   5. `language_flags`: when an account makes 3 blocked attempts within 24 hours (counted from
--      after the last time an admin closed a flag on it) a flag is opened AUTOMATICALLY, which is
--      the "automatic report" admins see in the panel. Further attempts update the same open flag.
--   6. `admin_get_language_flags` / `admin_resolve_language_flag`: the admin side.
--
-- Why in the DATABASE and not only in the app? Anyone holding the public API key can call
-- `create_board_post` directly, so a check that lived only in a Server Action could be skipped. In the
-- database every route to a post goes through the screen, and every blocked attempt is recorded
-- in the same place.
--
-- Calibration (project owner: "use your best judgement"), written down so it can be argued with:
--   BLOCKED   slurs and hate slogans; threats and telling someone to hurt or kill themselves;
--             the strongest profanity (the f-word family, the c-word); sexually explicit and
--             sexually demeaning words.
--   ALLOWED   ordinary workplace venting and mild profanity: damn, hell, crap, shit, bullshit,
--             ass, asshole, bitch (as a verb), piss, bastard. People talk honestly about bad jobs
--             here, and a site for talking about employers should not refuse "my boss is an
--             asshole". Insults at a specific person are what REPORTS are for.
--   LEFT OUT  words that are slurs but also ordinary words, names or places, where whole-word
--             matching would hit innocent text (for example "chink in the armour", "Coon Rapids",
--             "dyke"), and "cum" (it is in "magna cum laude", which belongs on a CV).
-- Known limits: lookalike letters from other alphabets, misspellings that change a letter
-- ("fvck"), and symbols that replace a letter without a single-letter reading ("f*ck") are not
-- caught. This is a speed bump for casual abuse, not a guarantee; reports and admins are the rest.
--
-- Same privacy approach as 0027 / 0028: RLS on, no policy, no grants for users; the matcher and
-- the recorder are closed helpers; the admin functions check `site_admins` themselves.

-- ---------- 1. The matcher's building blocks ----------

-- Turns a term into the regular expression that finds it as a whole word or phrase:
--   - each letter matches itself repeated at least as often as in the term ("fuck" -> f+u+c+k+,
--     "ass" -> a+s{2,}, so "ass" and "asss" match but the word "as" does not),
--   - a space in a phrase matches one space (the matcher squeezes spaces first),
--   - \m ... \M are Postgres' word edges, so a term never matches inside a longer word.
create function screen_term_pattern(p_term text)
returns text
language plpgsql immutable as $$
declare
  v text := '';
  i int := 1;
  n int := length(p_term);
  c text;
  run int;
begin
  while i <= n loop
    c := substr(p_term, i, 1);
    if c = ' ' then
      v := v || ' ';
      i := i + 1;
      continue;
    end if;
    run := 1;
    while i + run <= n and substr(p_term, i + run, 1) = c loop
      run := run + 1;
    end loop;
    v := v || c || case when run = 1 then '+' else '{' || run || ',}' end;
    i := i + run;
  end loop;
  return '\m' || v || '\M';
end
$$;

-- ---------- 2. The list ----------
create table blocked_terms (
  id int generated always as identity primary key,
  -- Lower-case letters and digits, single spaces between the words of a phrase. Apostrophes are
  -- dropped by the matcher, so write "ill kill you", not "i'll kill you".
  term text not null unique check (term ~ '^[a-z0-9]+( [a-z0-9]+)*$' and char_length(term) <= 60),
  category text not null check (category in ('slur', 'hate', 'threat', 'profanity', 'sexual')),
  -- Computed, so it can never disagree with `term`.
  pattern text generated always as (screen_term_pattern(term)) stored,
  enabled boolean not null default true,
  created_at timestamptz not null default now()
);

alter table blocked_terms enable row level security;
revoke all on blocked_terms from anon, authenticated;

insert into blocked_terms (term, category) values
  -- Slurs.
  ('nigger', 'slur'), ('niggers', 'slur'), ('nigga', 'slur'), ('niggas', 'slur'),
  ('sandnigger', 'slur'), ('sandniggers', 'slur'),
  ('faggot', 'slur'), ('faggots', 'slur'), ('fag', 'slur'), ('fags', 'slur'),
  ('tranny', 'slur'), ('trannies', 'slur'), ('shemale', 'slur'),
  ('retard', 'slur'), ('retards', 'slur'), ('retarded', 'slur'),
  ('spic', 'slur'), ('spics', 'slur'), ('kike', 'slur'), ('kikes', 'slur'),
  ('gook', 'slur'), ('gooks', 'slur'), ('wetback', 'slur'), ('wetbacks', 'slur'),
  ('paki', 'slur'), ('pakis', 'slur'), ('towelhead', 'slur'), ('towelheads', 'slur'),
  ('raghead', 'slur'), ('ragheads', 'slur'), ('beaner', 'slur'), ('beaners', 'slur'),
  ('jigaboo', 'slur'), ('jigaboos', 'slur'),
  -- Hate slogans.
  ('heil hitler', 'hate'), ('sieg heil', 'hate'), ('white power', 'hate'), ('gas the jews', 'hate'),
  ('go back to your country', 'hate'), ('go back to africa', 'hate'), ('go back to mexico', 'hate'),
  -- Threats, and telling someone to hurt or kill themselves.
  ('kill yourself', 'threat'), ('kill yourselves', 'threat'), ('go kill yourself', 'threat'),
  ('kys', 'threat'), ('go die', 'threat'), ('hope you die', 'threat'), ('hope you all die', 'threat'),
  ('you should die', 'threat'), ('drink bleach', 'threat'), ('neck yourself', 'threat'),
  ('hang yourself', 'threat'), ('shoot yourself', 'threat'),
  ('i will kill you', 'threat'), ('ill kill you', 'threat'), ('im going to kill you', 'threat'),
  ('going to kill you', 'threat'), ('gonna kill you', 'threat'),
  ('i will find you', 'threat'), ('i will hurt you', 'threat'), ('ill hurt you', 'threat'),
  ('i will murder you', 'threat'), ('ill murder you', 'threat'),
  ('i will rape you', 'threat'), ('ill rape you', 'threat'), ('rape you', 'threat'),
  -- The strongest profanity (the f-word family and the c-word).
  ('fuck', 'profanity'), ('fucks', 'profanity'), ('fucked', 'profanity'), ('fucker', 'profanity'),
  ('fuckers', 'profanity'), ('fucking', 'profanity'), ('fuckin', 'profanity'),
  ('motherfucker', 'profanity'), ('motherfuckers', 'profanity'), ('motherfucking', 'profanity'),
  ('fuckface', 'profanity'), ('fuckwit', 'profanity'), ('fuckhead', 'profanity'), ('stfu', 'profanity'),
  ('cunt', 'profanity'), ('cunts', 'profanity'), ('twat', 'profanity'), ('twats', 'profanity'),
  -- Sexually explicit or demeaning words.
  ('cocksucker', 'sexual'), ('cocksuckers', 'sexual'), ('blowjob', 'sexual'), ('blowjobs', 'sexual'),
  ('handjob', 'sexual'), ('handjobs', 'sexual'), ('dildo', 'sexual'), ('dildos', 'sexual'),
  ('pussy', 'sexual'), ('pussies', 'sexual'), ('slut', 'sexual'), ('sluts', 'sexual'),
  ('whore', 'sexual'), ('whores', 'sexual'), ('tits', 'sexual'), ('titties', 'sexual'),
  ('jizz', 'sexual'), ('cumshot', 'sexual'), ('gangbang', 'sexual');

-- ---------- 3. The matcher ----------

-- Puts text into the one plain shape the terms are matched against:
--   1. lower-case, fold common accents (e -> e), drop zero-width characters and apostrophes
--      ("I'll" -> "ill");
--   2. read leetspeak: @ $ 0 1 3 4 5 7 become a s o i e a s t, and a "!" between two letters
--      becomes i ("sh!t"); a "!" at the end of a word is left alone;
--   3. find runs of single letters spaced apart ("f u c k", "f.u.c.k", "f-u-c-k": at least four
--      letters, each separated by one or two non-letters) and ADD the joined word to the end;
--   4. turn everything that is not a letter or digit into a space and squeeze the spaces.
-- It is immutable: the same text always gives the same answer.
create function screen_normalize(p_text text)
returns text
language plpgsql immutable as $$
declare
  v text := lower(coalesce(p_text, ''));
  run text;
  joined text := '';
begin
  v := regexp_replace(v, '[​-‍﻿]', '', 'g');
  v := translate(v, 'àáâãäåèéêëìíîïòóôõöùúûüýÿñç', 'aaaaaaeeeeiiiiooooouuuuyync');
  v := regexp_replace(v, '[''’`]', '', 'g');
  v := translate(v, '@$013457', 'asoieast');
  -- Twice, so "s!h!t" style runs of single replacements overlap safely.
  v := regexp_replace(v, '([a-z])!([a-z])', '\1i\2', 'g');
  v := regexp_replace(v, '([a-z])!([a-z])', '\1i\2', 'g');
  for run in
    select (m)[1] from regexp_matches(v, '(?:^|[^a-z])([a-z](?:[^a-z]{1,2}[a-z]){3,})(?![a-z])', 'g') as m
  loop
    joined := joined || ' ' || regexp_replace(run, '[^a-z]', '', 'g');
  end loop;
  v := regexp_replace(v || joined, '[^a-z0-9]+', ' ', 'g');
  return btrim(v);
end
$$;

-- The category of the first blocked term found in the text (the most serious category wins), or
-- NULL when the text is clean. Closed to users: if people could ask "is this blocked?" they could
-- probe the list.
create function screen_text(p_text text)
returns text
language sql stable security definer set search_path = public as $$
  with prepared as (select screen_normalize(p_text) as t)
  select b.category
  from blocked_terms b, prepared
  where b.enabled and prepared.t <> '' and prepared.t ~ b.pattern
  order by array_position(array['slur', 'hate', 'threat', 'profanity', 'sexual'], b.category), b.id
  limit 1
$$;
revoke execute on function screen_text(text) from public, anon, authenticated;
revoke execute on function screen_normalize(text) from public, anon, authenticated;
revoke execute on function screen_term_pattern(text) from public, anon, authenticated;

-- ---------- 4. Recording blocked attempts, and the automatic report ----------
create table board_blocked_attempts (
  id bigint generated always as identity primary key,
  -- The real account, even for an attempt to post under an alias: admins may know who is behind
  -- an alias (the board's forms say so). Goes with the account if it is deleted.
  account_id uuid not null references accounts (id) on delete cascade,
  kind text not null check (kind in ('thread', 'post', 'story_post')),
  category text not null check (category in ('slur', 'hate', 'threat', 'profanity', 'sexual')),
  -- What they tried to post (a thread's title and text together), kept so an admin can judge a
  -- flag. At most 3200 characters: a 120-character title plus a 3000-character text plus a newline,
  -- with room to spare; longer input is cut before saving.
  body text not null check (char_length(body) between 1 and 3200),
  created_at timestamptz not null default now()
);
create index board_blocked_attempts_account on board_blocked_attempts (account_id, created_at desc);

create table language_flags (
  id bigint generated always as identity primary key,
  account_id uuid not null references accounts (id) on delete cascade,
  status text not null default 'open' check (status in ('open', 'dismissed', 'handled')),
  -- Blocked attempts counted for this flag (grows while the flag is open).
  attempt_count int not null check (attempt_count >= 1),
  first_attempt_at timestamptz not null,
  last_attempt_at timestamptz not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references accounts (id) on delete set null,
  resolution_note text check (char_length(resolution_note) between 1 and 1000),
  check ((status = 'open') = (resolved_at is null))
);
-- One OPEN flag per account at a time; closed flags are history.
create unique index language_flags_one_open on language_flags (account_id) where status = 'open';
create index language_flags_queue on language_flags (status, last_attempt_at desc);

alter table board_blocked_attempts enable row level security;
alter table language_flags enable row level security;
revoke all on board_blocked_attempts, language_flags from anon, authenticated;

-- Saves one blocked attempt and opens or updates the account's flag. Returns nothing; the caller
-- then returns NULL to the app. The numbers are the policy: 3 attempts in 24 hours, counted from
-- after the last time an admin closed a flag on this account (so a dismissed flag doesn't instantly
-- reopen from attempts an admin has already seen). LANGUAGE_FLAG_ATTEMPTS / _HOURS in
-- src/lib/board.ts are the same numbers (a drift test reads this file).
create function record_blocked_attempt(p_account uuid, p_kind text, p_category text, p_text text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_threshold constant int := 3;
  v_window constant interval := interval '24 hours';
  v_since timestamptz;
  v_count int;
  v_first timestamptz;
begin
  insert into board_blocked_attempts (account_id, kind, category, body)
  values (p_account, p_kind, p_category, left(coalesce(nullif(btrim(p_text), ''), '(empty)'), 3200));

  select greatest(now() - v_window, coalesce(max(resolved_at), '-infinity'::timestamptz))
  into v_since
  from language_flags
  where account_id = p_account and status <> 'open';

  select count(*), min(created_at) into v_count, v_first
  from board_blocked_attempts
  where account_id = p_account and created_at > v_since;

  if v_count >= v_threshold then
    insert into language_flags (account_id, attempt_count, first_attempt_at, last_attempt_at)
    values (p_account, v_count, v_first, now())
    on conflict (account_id) where status = 'open'
    do update set attempt_count = excluded.attempt_count, last_attempt_at = excluded.last_attempt_at;
  end if;
end
$$;
revoke execute on function record_blocked_attempt(uuid, text, text, text) from public, anon, authenticated;

-- ---------- 5. The board's write functions, now screened ----------
-- Same as 0027 except for the lines marked SCREEN. They return NULL (nothing was saved) when the
-- text is blocked. Everything else (who may write, bans, staff-only categories) happens first and
-- still raises its usual errors.

create or replace function create_board_thread(p_category_slug text, p_title text, p_body text, p_anonymous boolean)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := board_check_writer(p_anonymous);
  v_category board_categories;
  v_thread uuid;
  v_blocked text;
begin
  select * into v_category from board_categories where slug = p_category_slug;
  if not found then
    raise exception 'unknown category' using errcode = 'P0002';
  end if;
  if v_category.who_can_start = 'staff' and not is_site_admin() then
    raise exception 'only staff can start threads here' using errcode = '42501';
  end if;

  -- SCREEN: the title and the text together.
  v_blocked := screen_text(coalesce(p_title, '') || E'\n' || coalesce(p_body, ''));
  if v_blocked is not null then
    perform record_blocked_attempt(v_uid, 'thread', v_blocked, coalesce(p_title, '') || E'\n' || coalesce(p_body, ''));
    return null;
  end if;

  insert into board_threads (category_id, title)
  values (v_category.id, regexp_replace(coalesce(p_title, ''), '^\s+|\s+$', '', 'g'))
  returning id into v_thread;
  perform add_board_post(v_thread, v_uid, p_body, p_anonymous, true);
  return v_thread;
end
$$;

create or replace function create_board_post(p_thread_id uuid, p_body text, p_anonymous boolean)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := board_check_writer(p_anonymous);
  v_thread board_threads;
  v_blocked text;
begin
  select * into v_thread from board_threads where id = p_thread_id for share;
  if not found or not board_thread_visible(v_thread) then
    raise exception 'unknown thread' using errcode = 'P0002';
  end if;

  -- SCREEN
  v_blocked := screen_text(p_body);
  if v_blocked is not null then
    perform record_blocked_attempt(v_uid, 'post', v_blocked, p_body);
    return null;
  end if;

  return add_board_post(p_thread_id, v_uid, p_body, p_anonymous, false);
end
$$;

create or replace function create_board_story_post(p_story_id uuid, p_body text, p_anonymous boolean)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := board_check_writer(p_anonymous);
  v_thread board_threads;
  v_new uuid;
  v_blocked text;
begin
  -- SCREEN: before the thread is created, so a blocked first comment doesn't leave an empty thread.
  v_blocked := screen_text(p_body);
  if v_blocked is not null then
    perform record_blocked_attempt(v_uid, 'story_post', v_blocked, p_body);
    return null;
  end if;

  select * into v_thread from board_threads where story_id = p_story_id;
  if not found then
    perform 1 from news_stories where id = p_story_id and archived_at is null for share;
    if not found then
      raise exception 'unknown story' using errcode = 'P0002';
    end if;
    insert into board_threads (category_id, story_id)
    select id, p_story_id from board_categories where slug = 'current-events'
    on conflict (story_id) do nothing
    returning id into v_new;
    select * into v_thread from board_threads where story_id = p_story_id;
  end if;
  if not board_thread_visible(v_thread) then
    raise exception 'unknown thread' using errcode = 'P0002';
  end if;
  perform add_board_post(v_thread.id, v_uid, p_body, p_anonymous, false);
  return v_thread.id;
end
$$;

-- ---------- 6. Admin: the automatic reports ----------

-- The open flags, most recent attempt first, with the account and its latest attempts (up to 10, the
-- text they tried to post). Page size clamped to 1-50. Nothing for a non-admin.
create function admin_get_language_flags(p_limit int, p_offset int)
returns table (
  flag_id bigint, total_count bigint,
  account_id uuid, handle text, display_name text, account_type text, account_disabled boolean,
  attempt_count int, first_attempt_at timestamptz, last_attempt_at timestamptz,
  attempts jsonb
)
language sql stable security definer set search_path = public as $$
  with page as (
    select f.*, count(*) over () as total_count
    from language_flags f
    where f.status = 'open' and is_site_admin()
    order by f.last_attempt_at desc, f.id
    limit greatest(least(coalesce(p_limit, 10), 50), 1)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select
    g.id, g.total_count,
    a.id, a.handle, a.display_name, a.account_type::text,
    exists (select 1 from account_disables d where d.account_id = a.id and d.enabled_at is null),
    g.attempt_count, g.first_attempt_at, g.last_attempt_at,
    (select coalesce(jsonb_agg(jsonb_build_object(
        'kind', x.kind, 'category', x.category, 'body', x.body, 'created_at', x.created_at)
        order by x.created_at desc), '[]'::jsonb)
     from (select * from board_blocked_attempts t where t.account_id = a.id
           order by t.created_at desc, t.id desc limit 10) x)
  from page g
  join accounts a on a.id = g.account_id
  order by g.last_attempt_at desc, g.id
$$;

-- Closes an open flag: 'dismiss' (nothing to do) or 'handled' (the admin dealt with it, for example
-- by disabling the account). The note is optional. After this, new attempts count from now.
-- Errors: 42501 not staff, P0002 no such open flag, 22023 bad action, 23514 note too long.
create function admin_resolve_language_flag(p_flag_id bigint, p_action text, p_note text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_admin uuid := assert_site_admin();
  v_note text := nullif(regexp_replace(coalesce(p_note, ''), '^\s+|\s+$', '', 'g'), '');
begin
  if p_action not in ('dismiss', 'handled') then
    raise exception 'unknown action' using errcode = '22023';
  end if;
  update language_flags
  set status = case p_action when 'dismiss' then 'dismissed' else 'handled' end,
      resolved_at = now(), resolved_by = v_admin, resolution_note = v_note
  where id = p_flag_id and status = 'open';
  if not found then
    raise exception 'no such open flag' using errcode = 'P0002';
  end if;
end
$$;

revoke execute on function admin_get_language_flags(int, int), admin_resolve_language_flag(bigint, text, text) from public, anon;
grant execute on function admin_get_language_flags(int, int), admin_resolve_language_flag(bigint, text, text) to authenticated;
