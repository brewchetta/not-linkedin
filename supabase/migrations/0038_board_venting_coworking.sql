-- Happy Hour board: two more categories, "Venting" and "Coworking" (after migration 0027's seven).
--
-- Categories are plain rows in `board_categories`, so this migration only inserts data: no new
-- table, function or grant. Everything else (RLS on, no user grants, the get_/create_ functions,
-- the language screen of 0029, reports and bans) works for any category row automatically.
--
--   * venting   - a place to let off steam about work. Anyone may start a thread, and the
--                 existing "post under a random alias" checkbox works as everywhere else (the
--                 page encourages it). The language screen still allows ordinary workplace
--                 swearing by design and still blocks slurs, threats and abuse.
--   * coworking - find people to work alongside, online or in person.
--
-- `who_can_start = 'members'` is how this table says "anyone signed in" (the other value is
-- 'staff'). Sort order continues after 7 (collabs).
insert into board_categories (slug, name, description, sort_order, who_can_start) values
  ('venting', 'Venting',
    'Let off steam about work. Be honest, not cruel: no slurs or threats. You can post under a random alias.', 8, 'members'),
  ('coworking', 'Coworking',
    'Find people to work alongside, online or in person: study hall, cafe sessions, shared desks.', 9, 'members')
on conflict (slug) do nothing;
