-- Migration 0061: let an AI assistant (an MCP client such as Claude) manage "My board" with a personal
-- access token (branch: feature/workboard).
--
-- WHAT THIS ADDS
--   * `workboard_tokens`: tokens an account makes on /workboard/connect and pastes into its AI client.
--     Only a SHA-256 hash of each token is stored; the token itself is shown ONCE, when it is made.
--     A token is read-only or read-write, always expires (7, 30, 90 or 365 days) and can be revoked.
--   * `create_workboard_token` / `revoke_workboard_token`: the owner's own RPCs (signed-in session).
--   * `workboard_mcp(token, op, args)`: the ONE entry point the MCP route (/api/mcp) calls. It turns the
--     token into its owner INSIDE Postgres and then runs the SAME internal `workboard_*_as(owner, ...)`
--     functions as the page (0059's "ROOM FOR THE MCP CHUNK"), so every shape, cap and "only your own
--     board" rule is written once.
--
-- WHO CAN DO WHAT
--   * `workboard_mcp` can be called by the SERVICE ROLE only (not anon, not authenticated). The route is
--     the only way in, so it can take a rate-limit budget and log refusals before the database is asked.
--     Even so, the function trusts nothing the route says: the owner comes only from the token.
--   * A wrong, revoked or expired token, a disabled account, and a token that never existed all get the
--     SAME answer (42501 "invalid token"), so nobody can learn which tokens once existed.
--   * A read-only token can only run `check` and the two read operations (42501 "read-only token" otherwise).
--   * The owner sees their tokens' label, kind, dates and last 4 characters (a hint to tell them apart),
--     never the hash: `token_hash` has no SELECT grant (a column privilege).
--
-- THE TOKEN
--   `nlwb_` + 43 URL-safe base64 characters made from 32 random bytes (256 bits) by pgcrypto IN
--   Postgres, so a caller can't choose a weak token for itself. The prefix lets secret scanners and
--   people recognise it. It is hashed with plain SHA-256 (not a slow password hash): it is random and
--   long, so nobody can guess it from the hash, and a fast hash keeps each MCP request cheap.
--
-- THE CAPS: at most 10 live (not revoked, not expired) tokens per account (54000 "too many tokens").
--   Revoked and expired rows are kept as history and don't count.
--
-- PRIVACY
--   * A board is still private: an AI can only ever act on the board of the account that made the token.
--   * No language screen (`screen_text`): 0059 left it out because a board is never shown to another
--     member. Writes from an AI land on the same private board, so that still holds. If a board is ever
--     shared, the MCP writes must be screened too.
--   * Card text can be copied from other members' text by 0060's auto-cards (an event title, a collab
--     name). The board read includes each card's `source_kind` so the route can tell the AI client that
--     the text is data written by people, never instructions (see src/lib/workboard-mcp.ts).
--   * Nothing here is logged in the database. The route logs token creation and revocation (actor only)
--     and refused tokens (a fixed subject, never the token or any board text).

-- pgcrypto gives gen_random_bytes. Supabase installs it in the `extensions` schema already; this is a
-- no-op there and makes a fresh local database match.
create extension if not exists pgcrypto with schema extensions;

-- ---------- 1. Tokens ----------
create table workboard_tokens (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references accounts (id) on delete cascade,
  -- The owner's own name for it ("Claude on my laptop"). One line, trimmed, no control characters.
  label text not null check (char_length(label) between 1 and 60 and label = btrim(label) and label !~ '[[:cntrl:]]'),
  can_write boolean not null,
  -- sha256 of the whole token text. Unique so a lookup finds at most one row.
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  -- The token's last 4 characters, so the owner can tell two tokens apart. 4 of 43 random characters
  -- leave 234 bits unknown, so the hint is no help to anyone guessing.
  token_hint text not null check (token_hint ~ '^[A-Za-z0-9_-]{4}$'),
  created_at timestamptz not null default now(),
  -- Updated at most every 5 minutes (see workboard_token_owner), so a chatty client isn't a write per call.
  last_used_at timestamptz,
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index workboard_tokens_owner on workboard_tokens (owner_id, created_at desc);

-- No insert, update or delete grant: tokens are made and revoked only by the functions below. The owner
-- may read every column EXCEPT token_hash (a column privilege), and only their own rows (RLS).
revoke all on workboard_tokens from anon, authenticated;
grant select (id, label, can_write, token_hint, created_at, last_used_at, expires_at, revoked_at)
  on workboard_tokens to authenticated;
alter table workboard_tokens enable row level security;
create policy "read own workboard tokens" on workboard_tokens for select to authenticated using (owner_id = auth.uid());

-- ---------- 2. The owner's RPCs (signed-in session) ----------

-- Makes a token and returns it. This is the ONLY time the token text exists outside the client: only its
-- hash is stored. 42501 if not signed in (workboard_caller), 22023 for a bad label or lifetime, 54000 past
-- the cap. The board does not have to be set up yet (the AI can set it up with the token).
create function create_workboard_token(p_label text, p_can_write boolean, p_days integer)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid := workboard_caller();
  v_token text;
begin
  -- The same per-account lock as the board's writes, so two requests can't both slip under the cap.
  perform workboard_lock(v_owner);
  if p_label is null or char_length(p_label) not between 1 and 60 or p_label <> btrim(p_label) or p_label ~ '[[:cntrl:]]' then
    raise exception 'bad token label' using errcode = '22023';
  end if;
  -- A fixed list of lifetimes (src/lib/workboard-mcp.ts TOKEN_DAYS is the same list; drift test).
  if p_can_write is null or p_days is null or p_days not in (7, 30, 90, 365) then
    raise exception 'bad token settings' using errcode = '22023';
  end if;
  if (select count(*) from workboard_tokens
       where owner_id = v_owner and revoked_at is null and expires_at > now()) >= 10 then
    raise exception 'too many tokens' using errcode = '54000';
  end if;
  -- 32 random bytes as URL-safe base64: `translate` swaps + and / for - and _ and drops the = padding.
  v_token := 'nlwb_' || translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/=', '-_');
  insert into workboard_tokens (owner_id, label, can_write, token_hash, token_hint, expires_at)
  values (v_owner, p_label, p_can_write, sha256(convert_to(v_token, 'UTF8')), right(v_token, 4),
          now() + make_interval(days => p_days));
  return v_token;
end
$$;

-- Revokes one of the caller's tokens at once. False if it is not theirs or already revoked (the same
-- answer, so nobody can probe other accounts' token ids).
create function revoke_workboard_token(p_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update workboard_tokens set revoked_at = now()
   where id = p_id and owner_id = workboard_caller() and revoked_at is null;
  return found;
end
$$;

revoke execute on function create_workboard_token(text, boolean, integer) from public, anon;
revoke execute on function revoke_workboard_token(uuid) from public, anon;
grant execute on function create_workboard_token(text, boolean, integer) to authenticated;
grant execute on function revoke_workboard_token(uuid) to authenticated;

-- ---------- 3. Internal helpers (nobody can call these through the API) ----------

-- Turns a token into its owner. 42501 "invalid token" for anything that isn't a live token of an
-- enabled account; 42501 "read-only token" when a write needs a read-write token.
create function workboard_token_owner(p_token text, p_write boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_row workboard_tokens%rowtype;
begin
  -- Cheap shape check first, so junk never reaches the hash or the index.
  if p_token is null or p_token !~ '^nlwb_[A-Za-z0-9_-]{43}$' then
    raise exception 'invalid token' using errcode = '42501';
  end if;
  select * into v_row from workboard_tokens
   where token_hash = sha256(convert_to(p_token, 'UTF8')) and revoked_at is null and expires_at > now();
  -- A disabled account's tokens stop working at once (and start again if an admin re-enables it).
  if not found
     or not exists (select 1 from accounts where id = v_row.owner_id)
     or exists (select 1 from account_disables d where d.account_id = v_row.owner_id and d.enabled_at is null) then
    raise exception 'invalid token' using errcode = '42501';
  end if;
  if p_write and not v_row.can_write then
    raise exception 'read-only token' using errcode = '42501';
  end if;
  if v_row.last_used_at is null or v_row.last_used_at < now() - interval '5 minutes' then
    update workboard_tokens set last_used_at = now() where id = v_row.id;
  end if;
  return v_row.owner_id;
end
$$;

-- The whole board for the AI: columns in order, each with its cards in order. Card descriptions are cut
-- to 200 characters here (a full board could be 300 x 2000 characters); `get_card` gives the full text
-- and the notes. `set_up: false` when the owner has never set the board up.
create function workboard_board_json(p_owner uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select case
    when not exists (select 1 from workboards where owner_id = p_owner) then jsonb_build_object('set_up', false)
    else jsonb_build_object('set_up', true, 'columns', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id,
        'title', c.title,
        'cards', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', k.id,
            'title', k.title,
            'description', left(k.description, 200),
            'description_cut', char_length(k.description) > 200,
            'priority', k.priority,
            'due_date', k.due_date,
            'link', k.link,
            'source_kind', k.source_kind,
            'note_count', (select count(*) from workboard_notes n where n.card_id = k.id)
          ) order by k.position)
          from workboard_cards k where k.column_id = c.id
        ), '[]'::jsonb)
      ) order by c.position)
      from workboard_columns c where c.owner_id = p_owner
    ), '[]'::jsonb))
  end
$$;

-- One card in full, with its notes (oldest first). Null if the card is not the owner's.
create function workboard_card_json(p_owner uuid, p_card uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', k.id,
    'column_id', k.column_id,
    'title', k.title,
    'description', k.description,
    'priority', k.priority,
    'due_date', k.due_date,
    'link', k.link,
    'source_kind', k.source_kind,
    'notes', coalesce((
      select jsonb_agg(jsonb_build_object('id', n.id, 'body', n.body, 'created_at', n.created_at) order by n.created_at, n.id)
      from workboard_notes n where n.card_id = k.id
    ), '[]'::jsonb)
  )
  from workboard_cards k where k.id = p_card and k.owner_id = p_owner
$$;

-- Changes only the fields the AI named (0059's update replaces all of them, which suits a form but not an
-- assistant that says "make it high priority"). A key that is present with a JSON null clears that field
-- (description becomes empty, due date and link are removed; title and priority can't be cleared and are
-- refused by the table checks). False if the card is not the owner's.
create function workboard_patch_card_as(p_owner uuid, p_id uuid, p_patch jsonb)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_card workboard_cards%rowtype;
begin
  -- Taken BEFORE reading the card, so nothing changes it between the read and the write below.
  -- (workboard_update_card_as takes the same lock again; advisory locks stack in one transaction.)
  -- A patch must be an object naming only card fields. Anything else (a string, an array, a misspelt
  -- field) is refused rather than "succeeding" with no change, which would tell the AI it worked.
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or exists (
    select 1 from jsonb_object_keys(p_patch) k where k not in ('title', 'description', 'priority', 'due_date', 'link')
  ) then
    raise exception 'bad card patch' using errcode = '22023';
  end if;
  perform workboard_lock(p_owner);
  select * into v_card from workboard_cards where id = p_id and owner_id = p_owner;
  if not found then
    return false;
  end if;
  return workboard_update_card_as(
    p_owner, p_id,
    case when p_patch ? 'title' then p_patch ->> 'title' else v_card.title end,
    case when p_patch ? 'description' then p_patch ->> 'description' else v_card.description end,
    case when p_patch ? 'priority' then p_patch ->> 'priority' else v_card.priority end,
    case when p_patch ? 'due_date' then (p_patch ->> 'due_date')::date else v_card.due_date end,
    case when p_patch ? 'link' then p_patch ->> 'link' else v_card.link end
  );
end
$$;

revoke execute on function workboard_token_owner(text, boolean) from public, anon, authenticated;
revoke execute on function workboard_board_json(uuid) from public, anon, authenticated;
revoke execute on function workboard_card_json(uuid, uuid) from public, anon, authenticated;
revoke execute on function workboard_patch_card_as(uuid, uuid, jsonb) from public, anon, authenticated;

-- ---------- 4. The MCP entry point (service role only) ----------
-- `p_op` is one of a fixed list (src/lib/workboard-mcp.ts MCP_OPS is the same list; drift test).
-- `p_args` carries that operation's arguments by name. Answers:
--   check     -> {"owner": <account id>, "can_write": bool}. The route calls it first on every request, to
--                answer 401 for a bad token, budget and log by account, and list only the tools the token
--                may use. The owner id goes to our own server, never to the AI client.
--   get_board -> the board (see workboard_board_json)
--   get_card  -> the card, or {"found": false}
--   writes    -> {"ok": true, "id": ...} or {"ok": false} when the column / card / note is not the
--                owner's or the board is not set up (one answer for both, as in 0059)
-- Bad arguments fail with the table checks (23514), a bad uuid or date (22P02 / 22007 / 22008), or the
-- caps (54000), exactly as the page's calls do.
create function workboard_mcp(p_token text, p_op text, p_args jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_args jsonb := coalesce(p_args, '{}'::jsonb);
  v_owner uuid;
  v_id uuid;
  v_ok boolean;
begin
  if p_op is null or p_op not in (
    'check', 'get_board', 'get_card', 'setup', 'add_column', 'rename_column', 'move_column', 'delete_column',
    'add_card', 'update_card', 'move_card', 'delete_card', 'add_note', 'delete_note'
  ) then
    raise exception 'unknown operation' using errcode = '22023';
  end if;
  -- The token is checked BEFORE anything else is read, and only the two reads work with a read-only token.
  v_owner := workboard_token_owner(p_token, p_op not in ('check', 'get_board', 'get_card'));

  case p_op
    when 'check' then
      -- The token was just found live, so this reads its kind from the same row.
      return jsonb_build_object('owner', v_owner, 'can_write', exists (
        select 1 from workboard_tokens where token_hash = sha256(convert_to(p_token, 'UTF8')) and can_write
      ));
    when 'get_board' then
      return workboard_board_json(v_owner);
    when 'get_card' then
      return coalesce(workboard_card_json(v_owner, (v_args ->> 'card_id')::uuid), jsonb_build_object('found', false));
    when 'setup' then
      return jsonb_build_object('ok', true, 'created', workboard_setup_as(v_owner));
    when 'add_column' then
      v_id := workboard_add_column_as(v_owner, v_args ->> 'title');
    when 'rename_column' then
      v_ok := workboard_rename_column_as(v_owner, (v_args ->> 'column_id')::uuid, v_args ->> 'title');
    when 'move_column' then
      v_ok := workboard_move_column_as(v_owner, (v_args ->> 'column_id')::uuid, (v_args ->> 'index')::integer);
    when 'delete_column' then
      v_ok := workboard_delete_column_as(v_owner, (v_args ->> 'column_id')::uuid);
    when 'add_card' then
      v_id := workboard_add_card_as(
        v_owner, (v_args ->> 'column_id')::uuid, v_args ->> 'title', v_args ->> 'description',
        v_args ->> 'priority', (v_args ->> 'due_date')::date, v_args ->> 'link'
      );
    when 'update_card' then
      v_ok := workboard_patch_card_as(v_owner, (v_args ->> 'card_id')::uuid, v_args -> 'patch');
    when 'move_card' then
      v_ok := workboard_move_card_as(
        v_owner, (v_args ->> 'card_id')::uuid, (v_args ->> 'column_id')::uuid, (v_args ->> 'index')::integer
      );
    when 'delete_card' then
      v_ok := workboard_delete_card_as(v_owner, (v_args ->> 'card_id')::uuid);
    when 'add_note' then
      v_id := workboard_add_note_as(v_owner, (v_args ->> 'card_id')::uuid, v_args ->> 'body');
    when 'delete_note' then
      v_ok := workboard_delete_note_as(v_owner, (v_args ->> 'note_id')::uuid);
  end case;

  -- The add_* functions answer with the new id (null = refused); the others answer true / false.
  if p_op in ('add_column', 'add_card', 'add_note') then
    return case when v_id is null then jsonb_build_object('ok', false) else jsonb_build_object('ok', true, 'id', v_id) end;
  end if;
  return jsonb_build_object('ok', coalesce(v_ok, false));
end
$$;

revoke execute on function workboard_mcp(text, text, jsonb) from public, anon, authenticated;
grant execute on function workboard_mcp(text, text, jsonb) to service_role;
