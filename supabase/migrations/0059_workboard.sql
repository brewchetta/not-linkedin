-- Migration 0059: My board, a private Trello-style work board for every account (branch: feature/workboard).
--
-- WHAT THIS ADDS
--   * `workboards`: one row per account that has set up its board. It only marks "set up", so the
--     default columns are created once and never come back after the owner deletes them.
--   * `workboard_columns`: the owner's columns, in order (`position` 0..n). The owner adds, renames,
--     reorders and deletes them. A new board starts with To do / In progress / Waiting / Done.
--   * `workboard_cards`: a card in a column: title, description, priority, optional due date and
--     link, in order inside its column (`position` 0..n).
--   * `workboard_notes`: a timestamped log of notes on a card.
--   * RPCs to set up the board and to add, change, move and delete columns, cards and notes.
--   In the code this is "workboard" because "board" already means the Happy Hour board; the page
--   calls it "My board". It is drawn on the owner's own profile page (/p/<handle>).
--
-- WHO CAN DO WHAT
--   * A board is PRIVATE. Only its owner can read it (row level security, `owner_id = auth.uid()`),
--     and nobody else can learn that it exists: no admin screen, no public page, no RPC that answers
--     for someone else's ids. Visitors who are not signed in have no privilege at all (anon).
--   * Every row carries `owner_id` (even notes, whose owner could be found through the card) so each
--     RLS policy is one simple comparison, with no join that could be got wrong.
--   * Nobody can INSERT, UPDATE or DELETE a row directly: the tables have only a SELECT grant. Every
--     write is a `security definer` function that takes the owner from `auth.uid()` INSIDE Postgres.
--     Anyone holding the public API key can call a function directly, so every rule (shapes, caps,
--     "that column is yours") lives here and not only in the Server Actions.
--   * A row that is not yours and a row that does not exist get the SAME answer (false / null), so a
--     caller can't probe which ids exist on other boards.
--
-- ROOM FOR THE MCP CHUNK (a later branch)
--   Each operation's logic is an internal `workboard_*_as(p_owner, ...)` function that NO role can
--   call through the API (execute revoked from public, anon and authenticated). The public function
--   only passes `workboard_caller()`, i.e. the signed-in account. A later token-based MCP route can
--   check its token on the server and call the same internals with the token's owner, so the rules
--   are written once.
--
-- THE SHAPES (src/lib/workboard.ts repeats them; a drift test reads THIS file)
--   * Column title 1-40, card title 1-120: one line, trimmed, no control characters.
--   * Card description 0-2000 and note body 1-1000: may have line breaks and tabs, no other control
--     characters, trimmed.
--   * Priority is low / medium / high. Due date, if any, is between 2000-01-01 and 2100-12-31.
--   * Link, if any: at most 500 characters, starts with https://, no spaces or control characters,
--     and no user-info ("name@host") before the host, so a link can't pretend to be another site.
--
-- THE CAPS (54000, program_limit_exceeded, the same code as the other caps)
--   At most 12 columns and 300 cards per account and 50 notes per card. Every write function takes a
--   per-account advisory lock first, so two requests at the same moment can't both slip under a cap
--   or both renumber the same column.
--
-- WHAT IS NOT HERE ON PURPOSE
--   * No language screen (`screen_text`): a board is never shown to another member. If a later chunk
--     shares a board, or lets an outside AI write to it, it must re-check this.
--   * No link from a card to anything other members can read (no job, company or event id yet), so
--     nothing here can be joined with readable data to point at one person. The auto-add chunks will
--     have to think about that when they add such links.
--   * No security log entries from inside the database: the Server Action logs `workboard.created`
--     and refusals (actor only). Moves and edits are not logged; they would only be noise.
--   * Deleting an account deletes its board (`on delete cascade` everywhere).

-- ---------- 1. Tables ----------
create table workboards (
  owner_id uuid primary key references accounts (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table workboard_columns (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references workboards (owner_id) on delete cascade,
  title text not null check (char_length(title) between 1 and 40 and title = btrim(title) and title !~ '[[:cntrl:]]'),
  -- 0..n left to right; kept gap-free by workboard_renumber_columns.
  position integer not null check (position >= 0),
  created_at timestamptz not null default now()
);
create index workboard_columns_owner on workboard_columns (owner_id, position);

create table workboard_cards (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references workboards (owner_id) on delete cascade,
  -- Deleting a column deletes its cards (the page warns with the card count first).
  column_id uuid not null references workboard_columns (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120 and title = btrim(title) and title !~ '[[:cntrl:]]'),
  -- `translate` removes line breaks and tabs before the control-character test, so those two are allowed.
  description text not null default '' check (
    char_length(description) <= 2000 and description = btrim(description, E' \n\t')
    and translate(description, E'\n\t', '') !~ '[[:cntrl:]]'
  ),
  priority text not null default 'medium' check (priority in ('low', 'medium', 'high')),
  due_date date check (due_date is null or due_date between date '2000-01-01' and date '2100-12-31'),
  -- The authority part (before the first / ? or #) may not contain @, so no "https://bank.example@evil.example".
  link text check (
    link is null or (char_length(link) <= 500 and link ~ '^https://[^/?#@[:space:][:cntrl:]]+([/?#][^[:space:][:cntrl:]]*)?$')
  ),
  -- 0..n top to bottom inside the column; kept gap-free by workboard_renumber_cards.
  position integer not null check (position >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index workboard_cards_column on workboard_cards (column_id, position);
create index workboard_cards_owner on workboard_cards (owner_id);

create table workboard_notes (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references workboards (owner_id) on delete cascade,
  card_id uuid not null references workboard_cards (id) on delete cascade,
  body text not null check (
    char_length(body) between 1 and 1000 and body = btrim(body, E' \n\t')
    and translate(body, E'\n\t', '') !~ '[[:cntrl:]]'
  ),
  created_at timestamptz not null default now()
);
create index workboard_notes_card on workboard_notes (card_id, created_at);
create index workboard_notes_owner on workboard_notes (owner_id);

-- ---------- 2. Privileges and row level security ----------
-- Supabase gives new tables broad default privileges; start from NOTHING and add only reading.
revoke all on workboards, workboard_columns, workboard_cards, workboard_notes from anon, authenticated;
grant select on workboards, workboard_columns, workboard_cards, workboard_notes to authenticated;
-- No insert, update or delete grant: see the functions below.

alter table workboards enable row level security;
alter table workboard_columns enable row level security;
alter table workboard_cards enable row level security;
alter table workboard_notes enable row level security;

create policy "read own workboard" on workboards for select to authenticated using (owner_id = auth.uid());
create policy "read own workboard columns" on workboard_columns for select to authenticated using (owner_id = auth.uid());
create policy "read own workboard cards" on workboard_cards for select to authenticated using (owner_id = auth.uid());
create policy "read own workboard notes" on workboard_notes for select to authenticated using (owner_id = auth.uid());

-- ---------- 3. Internal helpers (nobody can call these through the API) ----------

-- Who is calling? The signed-in account, if it exists and is not disabled; otherwise 42501.
create function workboard_caller()
returns uuid language plpgsql stable security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null
     or not exists (select 1 from accounts where id = v_uid)
     or exists (select 1 from account_disables d where d.account_id = v_uid and d.enabled_at is null) then
    raise exception 'sign in to use your board' using errcode = '42501';
  end if;
  return v_uid;
end
$$;

-- One owner's writes run one at a time (until the transaction ends), so caps and renumbering are safe.
create function workboard_lock(p_owner uuid)
returns void language sql security definer set search_path = public as $$
  select pg_advisory_xact_lock(hashtextextended('workboard:' || p_owner::text, 0))
$$;

-- Makes an owner's column positions 0..n again, keeping their order.
create function workboard_renumber_columns(p_owner uuid)
returns void language sql security definer set search_path = public as $$
  update workboard_columns c set position = o.rn
  from (
    select id, (row_number() over (order by position, created_at, id) - 1)::integer as rn
    from workboard_columns where owner_id = p_owner
  ) o
  where c.id = o.id and c.position <> o.rn
$$;

-- Makes one column's card positions 0..n again, keeping their order.
create function workboard_renumber_cards(p_column uuid)
returns void language sql security definer set search_path = public as $$
  update workboard_cards c set position = o.rn
  from (
    select id, (row_number() over (order by position, created_at, id) - 1)::integer as rn
    from workboard_cards where column_id = p_column
  ) o
  where c.id = o.id and c.position <> o.rn
$$;

-- ---------- 4. The operations, for a given owner (internal; see ROOM FOR THE MCP CHUNK) ----------

-- Creates the board and its default columns. True if it was created now, false if it already existed.
create function workboard_setup_as(p_owner uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform workboard_lock(p_owner);
  if exists (select 1 from workboards where owner_id = p_owner) then
    return false;
  end if;
  insert into workboards (owner_id) values (p_owner);
  -- The default columns. src/lib/workboard.ts DEFAULT_COLUMNS is the same list (drift test).
  insert into workboard_columns (owner_id, title, position)
  values (p_owner, 'To do', 0), (p_owner, 'In progress', 1), (p_owner, 'Waiting', 2), (p_owner, 'Done', 3);
  return true;
end
$$;

-- Adds a column at the right end. Null if the board is not set up.
create function workboard_add_column_as(p_owner uuid, p_title text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_count integer;
  v_id uuid;
begin
  perform workboard_lock(p_owner);
  if not exists (select 1 from workboards where owner_id = p_owner) then
    return null;
  end if;
  select count(*) into v_count from workboard_columns where owner_id = p_owner;
  if v_count >= 12 then
    raise exception 'too many columns' using errcode = '54000';
  end if;
  insert into workboard_columns (owner_id, title, position) values (p_owner, p_title, v_count)
  returning id into v_id;
  return v_id;
end
$$;

create function workboard_rename_column_as(p_owner uuid, p_id uuid, p_title text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform workboard_lock(p_owner);
  update workboard_columns set title = p_title where id = p_id and owner_id = p_owner;
  return found;
end
$$;

-- Moves a column to `p_index` (0 = leftmost). An index past the end means "last".
create function workboard_move_column_as(p_owner uuid, p_id uuid, p_index integer)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_others integer;
  v_index integer;
begin
  perform workboard_lock(p_owner);
  if not exists (select 1 from workboard_columns where id = p_id and owner_id = p_owner) then
    return false;
  end if;
  select count(*) into v_others from workboard_columns where owner_id = p_owner and id <> p_id;
  v_index := greatest(0, least(coalesce(p_index, v_others), v_others));
  -- Number the OTHER columns 0..n-1, leaving a gap at v_index, then put this column in the gap.
  update workboard_columns c set position = case when o.rn < v_index then o.rn else o.rn + 1 end
  from (
    select id, (row_number() over (order by position, created_at, id) - 1)::integer as rn
    from workboard_columns where owner_id = p_owner and id <> p_id
  ) o
  where c.id = o.id;
  update workboard_columns set position = v_index where id = p_id;
  return true;
end
$$;

-- Deletes a column and (by cascade) its cards and their notes.
create function workboard_delete_column_as(p_owner uuid, p_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform workboard_lock(p_owner);
  delete from workboard_columns where id = p_id and owner_id = p_owner;
  if not found then
    return false;
  end if;
  perform workboard_renumber_columns(p_owner);
  return true;
end
$$;

-- Adds a card at the bottom of one of the owner's columns. Null if that column is not the owner's.
create function workboard_add_card_as(
  p_owner uuid, p_column uuid, p_title text, p_description text, p_priority text, p_due date, p_link text
)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  perform workboard_lock(p_owner);
  if not exists (select 1 from workboard_columns where id = p_column and owner_id = p_owner) then
    return null;
  end if;
  if (select count(*) from workboard_cards where owner_id = p_owner) >= 300 then
    raise exception 'too many cards' using errcode = '54000';
  end if;
  insert into workboard_cards (owner_id, column_id, title, description, priority, due_date, link, position)
  values (
    p_owner, p_column, p_title, coalesce(p_description, ''), coalesce(p_priority, 'medium'), p_due, p_link,
    (select count(*) from workboard_cards where column_id = p_column)
  )
  returning id into v_id;
  return v_id;
end
$$;

-- Changes a card's text fields (not its place: see workboard_move_card_as).
create function workboard_update_card_as(
  p_owner uuid, p_id uuid, p_title text, p_description text, p_priority text, p_due date, p_link text
)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform workboard_lock(p_owner);
  update workboard_cards
     set title = p_title, description = coalesce(p_description, ''), priority = coalesce(p_priority, 'medium'),
         due_date = p_due, link = p_link, updated_at = now()
   where id = p_id and owner_id = p_owner;
  return found;
end
$$;

-- Moves a card to `p_index` (0 = top) in one of the owner's columns (the same column or another).
-- Refused (false) if the card OR the target column is not the owner's.
create function workboard_move_card_as(p_owner uuid, p_id uuid, p_column uuid, p_index integer)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_from uuid;
  v_others integer;
  v_index integer;
begin
  perform workboard_lock(p_owner);
  select column_id into v_from from workboard_cards where id = p_id and owner_id = p_owner;
  if v_from is null or not exists (select 1 from workboard_columns where id = p_column and owner_id = p_owner) then
    return false;
  end if;
  select count(*) into v_others from workboard_cards where column_id = p_column and id <> p_id;
  v_index := greatest(0, least(coalesce(p_index, v_others), v_others));
  -- Number the target column's OTHER cards 0..n-1 with a gap at v_index, then drop the card in the gap.
  update workboard_cards c set position = case when o.rn < v_index then o.rn else o.rn + 1 end
  from (
    select id, (row_number() over (order by position, created_at, id) - 1)::integer as rn
    from workboard_cards where column_id = p_column and id <> p_id
  ) o
  where c.id = o.id;
  update workboard_cards set column_id = p_column, position = v_index, updated_at = now() where id = p_id;
  -- The column it left now has a hole; close it.
  if v_from <> p_column then
    perform workboard_renumber_cards(v_from);
  end if;
  return true;
end
$$;

create function workboard_delete_card_as(p_owner uuid, p_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_column uuid;
begin
  perform workboard_lock(p_owner);
  delete from workboard_cards where id = p_id and owner_id = p_owner returning column_id into v_column;
  if v_column is null then
    return false;
  end if;
  perform workboard_renumber_cards(v_column);
  return true;
end
$$;

-- Adds a note to one of the owner's cards. Null if the card is not the owner's.
create function workboard_add_note_as(p_owner uuid, p_card uuid, p_body text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  perform workboard_lock(p_owner);
  if not exists (select 1 from workboard_cards where id = p_card and owner_id = p_owner) then
    return null;
  end if;
  if (select count(*) from workboard_notes where card_id = p_card) >= 50 then
    raise exception 'too many notes' using errcode = '54000';
  end if;
  insert into workboard_notes (owner_id, card_id, body) values (p_owner, p_card, p_body)
  returning id into v_id;
  return v_id;
end
$$;

create function workboard_delete_note_as(p_owner uuid, p_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  perform workboard_lock(p_owner);
  delete from workboard_notes where id = p_id and owner_id = p_owner;
  return found;
end
$$;

-- None of the helpers or `_as` internals may be called through the API: they trust their p_owner.
revoke execute on function workboard_caller() from public, anon, authenticated;
revoke execute on function workboard_lock(uuid) from public, anon, authenticated;
revoke execute on function workboard_renumber_columns(uuid) from public, anon, authenticated;
revoke execute on function workboard_renumber_cards(uuid) from public, anon, authenticated;
revoke execute on function workboard_setup_as(uuid) from public, anon, authenticated;
revoke execute on function workboard_add_column_as(uuid, text) from public, anon, authenticated;
revoke execute on function workboard_rename_column_as(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function workboard_move_column_as(uuid, uuid, integer) from public, anon, authenticated;
revoke execute on function workboard_delete_column_as(uuid, uuid) from public, anon, authenticated;
revoke execute on function workboard_add_card_as(uuid, uuid, text, text, text, date, text) from public, anon, authenticated;
revoke execute on function workboard_update_card_as(uuid, uuid, text, text, text, date, text) from public, anon, authenticated;
revoke execute on function workboard_move_card_as(uuid, uuid, uuid, integer) from public, anon, authenticated;
revoke execute on function workboard_delete_card_as(uuid, uuid) from public, anon, authenticated;
revoke execute on function workboard_add_note_as(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function workboard_delete_note_as(uuid, uuid) from public, anon, authenticated;

-- ---------- 5. The public API: the signed-in account acting on its OWN board ----------
-- Each one only passes workboard_caller() (42501 if not signed in) to the internal function, so the
-- owner can never come from the caller.

create function setup_workboard() returns boolean
language sql security definer set search_path = public as $$ select workboard_setup_as(workboard_caller()) $$;

create function add_workboard_column(p_title text) returns uuid
language sql security definer set search_path = public as $$ select workboard_add_column_as(workboard_caller(), p_title) $$;

create function rename_workboard_column(p_id uuid, p_title text) returns boolean
language sql security definer set search_path = public as $$ select workboard_rename_column_as(workboard_caller(), p_id, p_title) $$;

create function move_workboard_column(p_id uuid, p_index integer) returns boolean
language sql security definer set search_path = public as $$ select workboard_move_column_as(workboard_caller(), p_id, p_index) $$;

create function delete_workboard_column(p_id uuid) returns boolean
language sql security definer set search_path = public as $$ select workboard_delete_column_as(workboard_caller(), p_id) $$;

create function add_workboard_card(
  p_column uuid, p_title text, p_description text, p_priority text, p_due date, p_link text
) returns uuid
language sql security definer set search_path = public as $$
  select workboard_add_card_as(workboard_caller(), p_column, p_title, p_description, p_priority, p_due, p_link)
$$;

create function update_workboard_card(
  p_id uuid, p_title text, p_description text, p_priority text, p_due date, p_link text
) returns boolean
language sql security definer set search_path = public as $$
  select workboard_update_card_as(workboard_caller(), p_id, p_title, p_description, p_priority, p_due, p_link)
$$;

create function move_workboard_card(p_id uuid, p_column uuid, p_index integer) returns boolean
language sql security definer set search_path = public as $$ select workboard_move_card_as(workboard_caller(), p_id, p_column, p_index) $$;

create function delete_workboard_card(p_id uuid) returns boolean
language sql security definer set search_path = public as $$ select workboard_delete_card_as(workboard_caller(), p_id) $$;

create function add_workboard_note(p_card uuid, p_body text) returns uuid
language sql security definer set search_path = public as $$ select workboard_add_note_as(workboard_caller(), p_card, p_body) $$;

create function delete_workboard_note(p_id uuid) returns boolean
language sql security definer set search_path = public as $$ select workboard_delete_note_as(workboard_caller(), p_id) $$;

revoke execute on function setup_workboard() from public, anon;
revoke execute on function add_workboard_column(text) from public, anon;
revoke execute on function rename_workboard_column(uuid, text) from public, anon;
revoke execute on function move_workboard_column(uuid, integer) from public, anon;
revoke execute on function delete_workboard_column(uuid) from public, anon;
revoke execute on function add_workboard_card(uuid, text, text, text, date, text) from public, anon;
revoke execute on function update_workboard_card(uuid, text, text, text, date, text) from public, anon;
revoke execute on function move_workboard_card(uuid, uuid, integer) from public, anon;
revoke execute on function delete_workboard_card(uuid) from public, anon;
revoke execute on function add_workboard_note(uuid, text) from public, anon;
revoke execute on function delete_workboard_note(uuid) from public, anon;

grant execute on function setup_workboard() to authenticated;
grant execute on function add_workboard_column(text) to authenticated;
grant execute on function rename_workboard_column(uuid, text) to authenticated;
grant execute on function move_workboard_column(uuid, integer) to authenticated;
grant execute on function delete_workboard_column(uuid) to authenticated;
grant execute on function add_workboard_card(uuid, text, text, text, date, text) to authenticated;
grant execute on function update_workboard_card(uuid, text, text, text, date, text) to authenticated;
grant execute on function move_workboard_card(uuid, uuid, integer) to authenticated;
grant execute on function delete_workboard_card(uuid) to authenticated;
grant execute on function add_workboard_note(uuid, text) to authenticated;
grant execute on function delete_workboard_note(uuid) to authenticated;
