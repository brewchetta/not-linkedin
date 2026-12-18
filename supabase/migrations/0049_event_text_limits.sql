-- Shorter limits for community-calendar events (owner, Dec 18 2026): a TITLE of at most 60 characters (was 120)
-- and a DESCRIPTION of at most 240 (was 3000), so the event cards stay short and easy to scan on a phone.
--
-- The rules live HERE, in the database, as well as in the form and in src/lib/calendar.ts, because anyone holding
-- the public API key can call `create_event` directly. `add_event` (0032) inserts into `events`, so these CHECKs
-- are what refuse an over-long text. A drift test (src/lib/calendar.test.ts) reads THIS file and checks the
-- numbers agree with MAX_EVENT_TITLE_LENGTH and MAX_EVENT_DESCRIPTION_LENGTH.
--
-- NOT VALID: events already saved with a longer title or description are kept as they are (nothing is cut or
-- deleted), while every NEW row and every row that is updated from now on must meet the new limit. The
-- description is also the opening post of the event's thread (3000 characters allowed there); that is unchanged.
alter table events drop constraint events_title_check;
alter table events add constraint events_title_check
  check (char_length(title) between 1 and 60 and title !~ '^\s*$') not valid;

alter table events drop constraint events_description_check;
alter table events add constraint events_description_check
  check (char_length(description) between 1 and 240 and description !~ '^\s*$') not valid;
