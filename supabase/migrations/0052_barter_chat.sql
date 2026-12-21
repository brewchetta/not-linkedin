-- Barter / Trade: a private real-time chat between two people who matched (migration 0051).
--
-- HOW IT WORKS (and why it is built this way)
--   * Only the two people of a `barter_matches` row can read or write their conversation. The
--     messages live in `barter_messages`: RLS on and NO privileges for users, like every barter
--     table, so everything goes through `security definer` functions that check `auth.uid()` in Postgres.
--   * Real time = Supabase Realtime BROADCAST (the same design as the Happy Hour chat, 0039). The
--     database itself pushes a hand-made payload from inside `send_barter_message`. Channels are
--     PRIVATE, and the policy on `realtime.messages` below lets a person LISTEN only to the topic of
--     a match they belong to. There is no insert policy, so a browser cannot broadcast anything.
--   * The topic is `barter-chat:<chat_id>`, where `chat_id` is a random uuid kept on the match (not
--     the account ids), so a topic name never reveals who is talking to whom. Only the two members
--     are told it (by `get_barter_chat`).
--   * The broadcast is best-effort: if Realtime is off, the message is still saved and the history
--     (`get_barter_chat`) shows it.
--   * Both people must still be opted in to Barter / Trade and enabled. Opting out hides the match
--     (0051), and so hides the conversation until they opt in again.
--   * Moderation reuses the language screen (0029, blocked attempts of kind 'chat') and the ban /
--     disabled check (assert_can_take_part). There is no reporting UI yet: admins can read the table
--     with the service role if a complaint arrives.
--   * Messages are kept 30 days (`prune_barter_messages`, run daily by pg_cron).
--   * Rate limit, enforced HERE because anyone holding the public API key can call the function
--     directly: at most 20 messages a minute and 300 an hour per account (NL010).
--
-- Answers and error codes of the user-callable functions:
--   send_barter_message returns 0 (and logs `access.denied`) for a caller who is not an opted-in person
--     or is not matched with that person; get_barter_chat returns null in the same cases.
--   NL001  banned or disabled
--   NL010  sending too fast (rate limit)
--   23514  the text is empty or longer than 500 characters

-- ---------- 1. Tables ----------
-- The unguessable channel name for a match. Existing matches get one when the column is added.
alter table barter_matches add column chat_id uuid not null default gen_random_uuid();
create unique index barter_matches_chat_id on barter_matches (chat_id);

create table barter_messages (
  id bigint generated always as identity primary key,
  -- The match (a_id < b_id, see 0051). Deleting the match (or either person) deletes the conversation.
  a_id uuid not null,
  b_id uuid not null,
  sender_id uuid not null references people (account_id) on delete cascade,
  -- 1-500 characters, not only whitespace. MAX_BARTER_MESSAGE_LENGTH in src/lib/barter-chat.ts is the same number.
  body text not null check (char_length(body) between 1 and 500 and body !~ '^\s*$'),
  created_at timestamptz not null default now(),
  foreign key (a_id, b_id) references barter_matches (a_id, b_id) on delete cascade,
  check (sender_id = a_id or sender_id = b_id)
);
create index barter_messages_pair on barter_messages (a_id, b_id, id desc);
create index barter_messages_sender on barter_messages (sender_id, created_at desc);

alter table barter_messages enable row level security;
revoke all on barter_messages from anon, authenticated;

-- ---------- 2. Realtime: who may listen ----------
-- A helper the policy can call, because `barter_matches` has no grants for users (a policy runs as
-- the user, so it could not read the table directly). It answers one question: "is the caller one of
-- the two people of the match whose channel this is?" It returns a yes/no, never any data.
create function barter_may_listen(p_topic text)
returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from barter_matches m
    where 'barter-chat:' || m.chat_id::text = p_topic
      and auth.uid() in (m.a_id, m.b_id)
  )
$$;
revoke execute on function barter_may_listen(text) from public, anon;
grant execute on function barter_may_listen(text) to authenticated;

-- Only the two members, only to RECEIVE broadcasts. (Skipped when the `realtime` schema is not there yet.)
do $$
begin
  if to_regclass('realtime.messages') is not null then
    execute $p$
      create policy "matches listen to their barter chat" on realtime.messages
        for select to authenticated
        using (
          realtime.messages.extension = 'broadcast'
          and public.barter_may_listen((select realtime.topic()))
        )
    $p$;
  end if;
end
$$;

-- ---------- 3. Helpers (closed to users) ----------
-- The match between the caller and the person with this handle, or nothing. Both people must still
-- be opted in and enabled (opting out hides the match, as in get_my_barter_matches).
create function barter_find_match(p_handle text)
returns table (a_id uuid, b_id uuid, chat_id uuid, other_id uuid)
language sql stable security definer set search_path = public as $$
  select m.a_id, m.b_id, m.chat_id, o.id
  from accounts o
  join barter_matches m
    on (m.a_id = auth.uid() and m.b_id = o.id) or (m.b_id = auth.uid() and m.a_id = o.id)
  join people po on po.account_id = o.id and po.barter_opt_in
  where auth.uid() is not null
    and o.handle = p_handle
    and not exists (select 1 from account_disables d where d.account_id = o.id and d.enabled_at is null)
$$;
revoke execute on function barter_find_match(text) from public, anon, authenticated;

-- Pushes one sanitised event to a match's channel. Never lets a failure escape: chat must keep
-- working (history on reload) when Realtime is off or slow.
create function broadcast_barter_chat(p_chat_id uuid, p_event text, p_payload jsonb)
returns void
language plpgsql security definer set search_path = public as $$
begin
  perform realtime.send(p_payload, p_event, 'barter-chat:' || p_chat_id::text, true);
exception when others then
  null;
end
$$;
revoke execute on function broadcast_barter_chat(uuid, text, jsonb) from public, anon, authenticated;

-- ---------- 4. Reading the conversation ----------
-- One JSON document: the channel name and the newest p_limit (1-100) messages, oldest first so a
-- page can print them top to bottom. `from_them` is the CALLER's view (true = the other person wrote
-- it). Not matched / not opted in = an empty document and an `access.denied` log row (so this is
-- volatile, not stable).
create function get_barter_chat(p_handle text, p_limit int)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_m record;
  v_rows jsonb;
begin
  if not barter_caller_ok('get_barter_chat', true) then return null; end if;
  select * into v_m from barter_find_match(p_handle);
  if not found then
    perform barter_log('access.denied', 'warn', 'get_barter_chat', '{}'::jsonb);
    return null;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'body', t.body, 'created_at', t.created_at, 'from_them', t.sender_id <> auth.uid())
           order by t.id), '[]'::jsonb)
    into v_rows
    from (
      select * from barter_messages
      where a_id = v_m.a_id and b_id = v_m.b_id
      order by id desc
      limit greatest(least(coalesce(p_limit, 100), 100), 1)
    ) t;
  return jsonb_build_object('topic', 'barter-chat:' || v_m.chat_id::text, 'messages', v_rows);
end
$$;

-- ---------- 5. Sending ----------
-- Returns the new message id (always > 0), NULL when the language screen refused the text (nothing is
-- saved; the attempt is recorded and may open a flag, exactly like board posts), or 0 when the caller
-- may not message that person (not an opted-in person, or not matched). It is 0 rather than an
-- exception on purpose: an exception rolls the whole call back, and with it the `access.denied` log
-- row we just wrote, so a script probing for matches would leave no trace.
create function send_barter_message(p_handle text, p_body text)
returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_body text := regexp_replace(coalesce(p_body, ''), '^\s+|\s+$', '', 'g');
  v_m record;
  v_blocked text;
  v_id bigint;
  v_created timestamptz;
  v_from text;
begin
  if not barter_caller_ok('send_barter_message', true) then return 0; end if;
  perform assert_can_take_part(v_uid);
  select * into v_m from barter_find_match(p_handle);
  if not found then
    perform barter_log('access.denied', 'warn', 'send_barter_message', '{}'::jsonb);
    return 0;
  end if;
  if v_body = '' or char_length(v_body) > 500 then
    raise exception 'message must be 1-500 characters' using errcode = '23514';
  end if;

  -- Rate limit (see the header). Serialise one account's sends so two parallel requests can't both
  -- slip under the limit.
  perform pg_advisory_xact_lock(hashtextextended('barter-chat:' || v_uid::text, 0));
  if (select count(*) from barter_messages where sender_id = v_uid and created_at > now() - interval '1 minute') >= 20
     or (select count(*) from barter_messages where sender_id = v_uid and created_at > now() - interval '1 hour') >= 300 then
    raise exception 'sending too fast' using errcode = 'NL010';
  end if;

  -- The language screen of migration 0029.
  v_blocked := screen_text(v_body);
  if v_blocked is not null then
    perform record_blocked_attempt(v_uid, 'chat', v_blocked, v_body);
    return null;
  end if;

  insert into barter_messages (a_id, b_id, sender_id, body)
  values (v_m.a_id, v_m.b_id, v_uid, v_body)
  returning id, created_at into v_id, v_created;

  select handle into v_from from accounts where id = v_uid;
  -- Built by hand: the sender's handle (already shown to both people on the match card), the text and
  -- the time. Never an account id.
  perform broadcast_barter_chat(v_m.chat_id, 'message', jsonb_build_object(
    'id', v_id, 'body', v_body, 'created_at', v_created, 'from_handle', v_from));
  -- Counts only: never the text.
  perform barter_log('barter.message_sent', 'info', 'send_barter_message', '{}'::jsonb);
  return v_id;
end
$$;

-- ---------- 6. Retention ----------
-- Deletes messages older than 30 days. Service role / cron only.
create function prune_barter_messages()
returns bigint
language plpgsql security definer set search_path = public as $$
declare v_n bigint;
begin
  delete from barter_messages where created_at < now() - interval '30 days';
  get diagnostics v_n = row_count;
  return v_n;
end
$$;
revoke execute on function prune_barter_messages() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('prune-barter-messages', '31 4 * * *', 'select public.prune_barter_messages()');
  end if;
end
$$;

-- ---------- 7. Who may call what ----------
revoke execute on function get_barter_chat(text, int) from public, anon;
revoke execute on function send_barter_message(text, text) from public, anon;
grant execute on function get_barter_chat(text, int) to authenticated;
grant execute on function send_barter_message(text, text) to authenticated;
