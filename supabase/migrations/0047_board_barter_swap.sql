-- Happy Hour board: one more category, "Barter / Swap" (after migration 0038's nine).
--
-- Categories are plain rows in `board_categories`, so this migration only inserts data: no new
-- table, function or grant. Everything else (RLS on, no user grants, the get_/create_ functions,
-- the language screen of 0029, reports and bans, the 90-day inactive archive and the search of
-- 0043) works for any category row automatically.
--
--   * barter-swap - members trade goods, services and skills with each other instead of paying:
--                   "I'll review your resume if you photograph my product shots".
--
-- THREADS ONLY (project owner, Dec 2026): this is an ordinary thread board and nothing else. It
-- has NO live chat room (the three chat rooms of migration 0039 are a fixed list: venting,
-- coworking, collabs, mirrored by CHAT_ROOMS in src/lib/board-chat.ts, and this slug is not in
-- it) and it is NOT a calendar event category (event_category_slug() in 0032 is unchanged), so
-- an offer is always a thread and the deal is made in the replies.
--
-- `who_can_start = 'members'` is how this table says "anyone signed in" (the other value is
-- 'staff'). Sort order continues after 9 (coworking).
insert into board_categories (slug, name, description, sort_order, who_can_start) values
  ('barter-swap', 'Barter / Swap',
    'Trade skills, services and things you no longer need instead of paying. Say what you offer and what you want in return.', 10, 'members')
on conflict (slug) do nothing;
