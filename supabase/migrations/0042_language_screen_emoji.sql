-- Happy Hour moderation, step 3: the language screen learns EMOJI and closes more gaps, and
-- admins get functions to manage the blocked list without a migration.
--
-- Builds on 0029 (blocked_terms, screen_normalize, screen_text). Every board write function already
-- calls `screen_text`, so everything here takes effect for threads, replies and story comments, and
-- for any later feature (for example live chat) that calls `screen_text` before it writes.
--
-- What was wrong before (found while building the chat, session 3001):
--   * `screen_normalize` turned every character that is not a letter or digit into a space, so an
--     emoji INSIDE a word split it ("fu<knife>ck" became "fu ck") and the word got through.
--   * Emoji were thrown away completely, so a threat or insult made of emoji could never be matched.
--
-- What this migration changes
--   1. `screen_normalize` now
--        - runs Unicode compatibility folding (NFKC), so full-width letters, circled letters,
--          mathematical-alphabet letters and ligatures become plain letters;
--        - maps lookalike letters of the Cyrillic and Greek alphabets to their Latin twins
--          (a Cyrillic "a" is not an ASCII "a" to a regex);
--        - drops soft hyphens, word joiners, emoji variation selectors and skin-tone modifiers
--          (they change how an emoji looks, not what it means);
--        - reads a single "*" or "#" between two letters as a masked vowel ("f*ck", "sh#t": each of
--          the five vowels is tried and the readings are appended);
--        - keeps each emoji as its own token (surrounded by spaces, so a term can match it) AND adds
--          a copy of the text with the emoji removed, so an emoji inside a word no longer hides it.
--   2. `blocked_terms.term` may now contain emoji as tokens: tokens are separated by single spaces
--      and each token is either letters/digits or ONE emoji ("fuck", "ill kill you", "🖕",
--      "🍆 💦", "you 🔪"). `screen_term_pattern` builds the matching regex for such terms.
--      Terms without emoji get exactly the regex they had before, so the stored `pattern` of the
--      103 existing rows is still right (nothing is deleted or re-inserted).
--   3. New terms: emoji threats / insults / sexual use, plus more text threats, slurs, sexual
--      harassment phrases and common misspellings of the strongest profanity.
--   4. Admin functions to read, add, enable and disable terms and to check what a text would do:
--      `admin_get_blocked_terms`, `admin_add_blocked_term`, `admin_set_blocked_term_enabled`,
--      `admin_check_text`. They check `site_admins` inside Postgres, like every `admin_*` function.
--
-- Calibration for EMOJI (written down so it can be argued with, same spirit as 0029):
--   BLOCKED   the middle finger; a knife or gun emoji pointed at "you"/"u" (either side) or at
--             "yourself"; the classic explicit-sex emoji pairs (eggplant + splash / peach / tongue,
--             peach + splash, tongue + splash, banana + splash); the "adults only" sign.
--   ALLOWED   every emoji on its own that has ordinary uses: a knife (cooking), a gun (water pistol,
--             games), an eggplant (vegetable, joke), a peach, a banana, a splash, a skull, poop, a
--             clown. A threat needs a target; the explicit meaning needs the pair.
--   TEXT      more threats ("i know where you live", "i will stab you"), hate ("kill all jews"),
--             sexual harassment ("send nudes", "suck my dick") and the commonest ways to misspell
--             the f-word ("fvck", "fck"). Still allowed: ordinary workplace venting and mild
--             profanity, "dick" and "cock" as ordinary words, "porn", "rape" on their own.
-- Known limits (also true of 0029): symbols other than * and # standing in for a letter, two or more
-- masking symbols in a row ("f**k"), letters changed to other letters ("phuck" is listed, "fuhk" is
-- not), a word broken into two short pieces ("fu ck"), and swastika characters (not emoji; they
-- are CJK characters that also appear in ordinary Asian text, so they are not matched). It is a speed
-- bump for casual abuse; reports and admins are the rest.
--
-- Same privacy approach as 0027 / 0028 / 0029: no grants on the table; the matcher is closed; the
-- admin functions are granted to `authenticated` but check `site_admins` themselves.

-- ---------- 1. The term regex builder, now emoji-aware ----------
-- Postgres regular expressions cannot say "any emoji", so the ranges are written out. They are
-- the same ranges used in `screen_normalize` below and in the CHECK on `blocked_terms`
-- (a drift test in src/lib/board.test.ts reads this file to keep them identical):
--   U+1F300-1FAFF  pictographs, faces, hands, animals, food, objects, transport, symbols
--   U+2600-27BF    miscellaneous symbols and dingbats (hearts, stars, scissors, warning signs)
--   U+2B50, U+2B55 star and circle
--   U+231A-23FF    watch, hourglass, media-control symbols
create or replace function screen_term_pattern(p_term text)
returns text
language plpgsql immutable as $$
declare
  emoji_re constant text := '[\U0001F300-\U0001FAFF\u2600-\u27BF\u2B50\u2B55\u231A-\u23FF]';
  v text := '';
  i int := 1;
  n int := length(p_term);
  c text;
  run int;
  has_emoji boolean := p_term ~ emoji_re;
begin
  while i <= n loop
    c := substr(p_term, i, 1);
    if c = ' ' then
      v := v || ' ';
      i := i + 1;
      continue;
    end if;
    if c ~ emoji_re then
      -- One emoji token; "(?: X)*" lets the same emoji repeat ("<knife><knife> you").
      v := v || c || '(?: ' || c || ')*';
      i := i + 1;
      continue;
    end if;
    -- Letters and digits: each one matches itself, repeated at least as often as in the term.
    run := 1;
    while i + run <= n and substr(p_term, i + run, 1) = c loop
      run := run + 1;
    end loop;
    v := v || c || case when run = 1 then '+' else '{' || run || ',}' end;
    i := i + run;
  end loop;
  if has_emoji then
    -- \m / \M (word edges) don't work next to an emoji, but the normalized text always has single
    -- spaces between tokens, so a space or the text's edge is a reliable boundary.
    return '(^| )' || v || '( |$)';
  end if;
  return '\m' || v || '\M';
end
$$;

-- ---------- 2. Let the list hold emoji ----------
alter table blocked_terms drop constraint blocked_terms_term_check;
alter table blocked_terms add constraint blocked_terms_term_check check (
  term ~ '^(?:[a-z0-9]+|[\U0001F300-\U0001FAFF\u2600-\u27BF\u2B50\u2B55\u231A-\u23FF])(?: (?:[a-z0-9]+|[\U0001F300-\U0001FAFF\u2600-\u27BF\u2B50\u2B55\u231A-\u23FF]))*$'
  and char_length(term) <= 60
);

-- Who added a term (NULL for the seeded ones and when the account is gone).
alter table blocked_terms add column created_by uuid references accounts (id) on delete set null;

-- ---------- 3. The matcher ----------
-- Order matters: fold -> strip invisibles -> lookalikes -> leetspeak -> masks -> spaced letters ->
-- emoji tokens. See the header for what each step is for. Immutable: same text, same answer.
create or replace function screen_normalize(p_text text)
returns text
language plpgsql immutable as $$
declare
  emoji_body constant text := '\U0001F300-\U0001FAFF\u2600-\u27BF\u2B50\u2B55\u231A-\u23FF';
  v text;
  s text;               -- v with every emoji removed (an emoji inside a word must not split it)
  run text;
  joined text := '';    -- letters that were spaced apart, joined back into words
  masked text := '';    -- "f*ck" read with each vowel in the mask
  vowel text;
begin
  -- 1. NFKC: full-width, circled, math-alphabet letters and ligatures become plain letters.
  v := lower(normalize(coalesce(p_text, ''), NFKC));
  -- 2. Invisible characters: zero-width space/joiners, byte-order mark, word joiner, soft hyphen,
  --    emoji variation selectors, skin-tone modifiers.
  v := regexp_replace(v, '[\u200B-\u200D\uFEFF\u2060\u00AD\uFE0E\uFE0F\U0001F3FB-\U0001F3FF]', '', 'g');
  -- 3. Accents, then lookalike letters of other alphabets. The two strings in each translate()
  --    must have the same length (a drift test checks it: a longer FROM silently deletes characters).
  v := translate(v, 'àáâãäåèéêëìíîïòóôõöùúûüýÿñç', 'aaaaaaeeeeiiiiooooouuuuyync');
  v := translate(v, 'аеорсхуіјѕԁӏοανιρτκευ', 'aeopcxyijsdloaviptkeu');
  -- 4. Apostrophes vanish ("I'll" -> "ill"); leetspeak; "!" between letters is an i.
  v := regexp_replace(v, '[''’`]', '', 'g');
  v := translate(v, '@$013457', 'asoieast');
  v := regexp_replace(v, '([a-z])!([a-z])', '\1i\2', 'g');
  v := regexp_replace(v, '([a-z])!([a-z])', '\1i\2', 'g');
  -- 5. A single "*" or "#" between two letters is a masked vowel: try all five and append them.
  if v ~ '[a-z][*#][a-z]' then
    foreach vowel in array array['a', 'e', 'i', 'o', 'u'] loop
      masked := masked || ' ' || regexp_replace(v, '([a-z])[*#]([a-z])', '\1' || vowel || '\2', 'g');
    end loop;
  end if;
  -- 6. The text with emoji removed, for "fu<emoji>ck".
  s := regexp_replace(v, '[' || emoji_body || ']', '', 'g');
  -- 7. Letters spaced apart ("f u c k", "f.u.c.k", "f<emoji>u<emoji>c<emoji>k"): runs of at least
  --    four single letters, each separated by one or two non-letters, are joined and ADDED.
  for run in
    select (m)[1] from regexp_matches(v, '(?:^|[^a-z])([a-z](?:[^a-z]{1,2}[a-z]){3,})(?![a-z])', 'g') as m
    union all
    select (m)[1] from regexp_matches(s, '(?:^|[^a-z])([a-z](?:[^a-z]{1,2}[a-z]){3,})(?![a-z])', 'g') as m
    where s <> v
  loop
    joined := joined || ' ' || regexp_replace(run, '[^a-z]', '', 'g');
  end loop;
  -- 8. Each emoji becomes its own token (a space on both sides), then everything that is not a
  --    letter, a digit or an emoji turns into one space.
  v := regexp_replace(v, '([' || emoji_body || '])', ' \1 ', 'g');
  v := regexp_replace(v || ' ' || s || joined || masked, '[^a-z0-9' || emoji_body || ']+', ' ', 'g');
  return btrim(v);
end
$$;

-- ---------- 4. New terms ----------
-- Emoji are written WITHOUT variation selectors or skin tones (the matcher strips those).
insert into blocked_terms (term, category) values
  -- Emoji: the middle finger.
  ('🖕', 'profanity'),
  -- Emoji: a knife or gun aimed at someone (the target word may come before or after).
  ('🔪 you', 'threat'), ('you 🔪', 'threat'), ('🔪 u', 'threat'), ('u 🔪', 'threat'),
  ('🔫 you', 'threat'), ('you 🔫', 'threat'), ('🔫 u', 'threat'), ('u 🔫', 'threat'),
  ('🔪 yourself', 'threat'), ('🔫 yourself', 'threat'),
  -- Emoji: explicit sexual pairs and the adults-only sign.
  ('🍆 💦', 'sexual'), ('💦 🍆', 'sexual'), ('🍆 🍑', 'sexual'), ('🍑 🍆', 'sexual'),
  ('🍑 💦', 'sexual'), ('💦 🍑', 'sexual'), ('🍆 👅', 'sexual'), ('👅 🍆', 'sexual'),
  ('👅 💦', 'sexual'), ('💦 👅', 'sexual'), ('🍌 💦', 'sexual'), ('💦 🍌', 'sexual'),
  ('🔞', 'sexual'),
  -- More slurs and variant spellings.
  ('niggah', 'slur'), ('niggaz', 'slur'), ('nignog', 'slur'), ('nignogs', 'slur'),
  -- ("fagot" is left out: it is an ordinary English word for a bundle of sticks and a bassoon.)
  ('faggit', 'slur'), ('faggy', 'slur'),
  ('mongoloid', 'slur'), ('mongoloids', 'slur'), ('wop', 'slur'), ('wops', 'slur'),
  ('dago', 'slur'), ('dagos', 'slur'), ('sand monkey', 'slur'), ('sand monkeys', 'slur'),
  ('sandmonkey', 'slur'), ('sandmonkeys', 'slur'),
  -- More hate.
  ('kill all jews', 'hate'), ('kill all muslims', 'hate'), ('kill all blacks', 'hate'),
  ('kill all gays', 'hate'), ('kill all whites', 'hate'), ('kill all women', 'hate'),
  ('kill all immigrants', 'hate'), ('hitler was right', 'hate'),
  -- More threats and wishing harm.
  ('you deserve to die', 'threat'), ('i hope you get cancer', 'threat'),
  ('i hope you get raped', 'threat'), ('hope you get raped', 'threat'),
  ('i will beat you up', 'threat'), ('ill beat you up', 'threat'),
  ('i will stab you', 'threat'), ('ill stab you', 'threat'),
  ('i will shoot you', 'threat'), ('ill shoot you', 'threat'),
  ('ill find you', 'threat'), ('im going to hurt you', 'threat'),
  ('going to hurt you', 'threat'), ('gonna hurt you', 'threat'),
  ('ill burn your house down', 'threat'), ('i know where you live', 'threat'),
  ('off yourself', 'threat'), ('unalive yourself', 'threat'), ('end yourself', 'threat'),
  -- Common misspellings of the f-word.
  ('fck', 'profanity'), ('fuk', 'profanity'), ('fuq', 'profanity'), ('fvck', 'profanity'),
  ('fcuk', 'profanity'), ('phuck', 'profanity'), ('fuking', 'profanity'), ('kunt', 'profanity'),
  -- Sexual harassment.
  ('send nudes', 'sexual'), ('send me nudes', 'sexual'), ('dick pic', 'sexual'),
  ('dick pics', 'sexual'), ('suck my dick', 'sexual'), ('suck my cock', 'sexual'),
  ('suck my balls', 'sexual'), ('suck a dick', 'sexual'), ('cock sucker', 'sexual'),
  ('cock suckers', 'sexual'), ('cum on my face', 'sexual'), ('cum on your face', 'sexual'),
  ('cum in my mouth', 'sexual'), ('eat my ass', 'sexual');

-- ---------- 5. Admin: managing the list ----------
-- No hard delete, on purpose (the project keeps things): a term is switched off with `enabled`.

-- Light clean-up of a term an admin typed: lower-case, drop invisibles and apostrophes, put a space
-- around every emoji ("🍆💦" -> "🍆 💦"), squeeze spaces. Closed helper. It does NOT read leetspeak,
-- because "n1gger" typed on purpose as a term should stay as typed (the table's CHECK decides if
-- the result is a valid term).
create function clean_blocked_term(p_term text)
returns text
language sql immutable as $$
  select btrim(regexp_replace(
    regexp_replace(
      regexp_replace(lower(normalize(coalesce(p_term, ''), NFKC)),
        '[\u200B-\u200D\uFEFF\u2060\u00AD\uFE0E\uFE0F\U0001F3FB-\U0001F3FF''’`]', '', 'g'),
      '([\U0001F300-\U0001FAFF\u2600-\u27BF\u2B50\u2B55\u231A-\u23FF])', ' \1 ', 'g'),
    '\s+', ' ', 'g'))
$$;
revoke execute on function clean_blocked_term(text) from public, anon, authenticated;

-- The list, 50 per page by default (clamped 1-100), category then term. `p_search` is a plain
-- "contains" match (position(), so % and _ are ordinary characters). Nothing for a non-admin.
create function admin_get_blocked_terms(p_search text, p_limit int, p_offset int)
returns table (id int, term text, category text, enabled boolean, created_at timestamptz, total_count bigint)
language sql stable security definer set search_path = public as $$
  select b.id, b.term, b.category, b.enabled, b.created_at, count(*) over ()
  from blocked_terms b
  where is_site_admin()
    and (coalesce(btrim(p_search), '') = '' or position(lower(btrim(p_search)) in b.term) > 0)
  order by array_position(array['slur', 'hate', 'threat', 'profanity', 'sexual'], b.category), b.term
  limit greatest(least(coalesce(p_limit, 50), 100), 1)
  offset greatest(coalesce(p_offset, 0), 0)
$$;

-- Adds a term and returns its id. Errors: 42501 not staff, 23514 the cleaned term is not a valid
-- term or the category is unknown, 23505 the term is already on the list (switch it back on instead).
create function admin_add_blocked_term(p_term text, p_category text)
returns int
language plpgsql security definer set search_path = public as $$
declare
  v_admin uuid := assert_site_admin();
  v_id int;
begin
  insert into blocked_terms (term, category, created_by)
  values (clean_blocked_term(p_term), p_category, v_admin)
  returning id into v_id;
  return v_id;
end
$$;

-- Switches a term on or off. Error P0002 when there is no such term.
create function admin_set_blocked_term_enabled(p_id int, p_enabled boolean)
returns void
language plpgsql security definer set search_path = public as $$
begin
  perform assert_site_admin();
  update blocked_terms set enabled = coalesce(p_enabled, false) where id = p_id;
  if not found then
    raise exception 'no such term' using errcode = 'P0002';
  end if;
end
$$;

-- "What would the screen do with this text?": the category it would block with (NULL = it passes)
-- and the normalized form the matcher saw, for tuning the list. Staff only (the matcher itself stays
-- closed to users so nobody else can probe the list); a non-admin gets 42501.
create function admin_check_text(p_text text)
returns table (category text, normalized text)
language plpgsql stable security definer set search_path = public as $$
begin
  perform assert_site_admin();
  return query select screen_text(left(coalesce(p_text, ''), 3200)), left(screen_normalize(left(coalesce(p_text, ''), 3200)), 3200);
end
$$;

revoke execute on function
  admin_get_blocked_terms(text, int, int), admin_add_blocked_term(text, text),
  admin_set_blocked_term_enabled(int, boolean), admin_check_text(text)
from public, anon;
grant execute on function
  admin_get_blocked_terms(text, int, int), admin_add_blocked_term(text, text),
  admin_set_blocked_term_enabled(int, boolean), admin_check_text(text)
to authenticated;
