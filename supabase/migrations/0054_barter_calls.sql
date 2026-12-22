-- Barter / Trade: voice and video CALLS between two people who matched (a LOCALHOST TEST, off by default).
--
-- WHAT THIS IS
--   An exercise, not a production feature. Calls use the browser's own WebRTC with NO outside service:
--   no TURN/STUN server, no video provider, no key, no cost. The audio and video go straight from one
--   browser to the other, which works on one machine or one local network. An ADMIN SWITCH
--   (`site_settings.barter_calls_enabled`) turns the whole feature on and off, and it starts OFF.
--
-- HOW IT WORKS (and why it is built this way)
--   * Postgres owns the call state (`barter_calls`: ringing -> active -> ended) and the switch. Every
--     user-callable function checks, inside Postgres and as the caller: the switch is on, the caller is
--     an opted-in person who is not disabled or banned, and the two people really matched. Anyone with
--     the public API key can call these functions directly, so the rules can't live only in the app.
--   * Each call gets a random `call_id`, and its PRIVATE Realtime topic is `barter-call:<call_id>`. To set
--     up a WebRTC call the two BROWSERS must swap setup data ("signalling": an offer, an answer and
--     network candidates), so this is the ONE barter topic where browsers may broadcast, and only the
--     call's two members, only while the call is not over and the switch is on (`barter_may_use_call`).
--     The barter CHAT topic of 0052 stays closed to browser broadcast: chat messages still all go
--     through `send_barter_message` and the language screen.
--   * What browsers send on the call topic is machine data that Postgres never sees. The app parses it
--     strictly (`parseSignal` in src/lib/barter-call.ts) and only hands it to RTCPeerConnection: it is
--     never shown to anyone, so no member-visible text bypasses the language screen.
--   * Each person also has a random personal RING topic, `barter-ring:<ring_id>` (`barter_ring_topics`).
--     When someone calls, the DATABASE pushes "incoming" there, so the other person's page rings even
--     when their chat drawer is closed. Only the database can broadcast on a ring topic (members may only
--     listen to their own), so nobody can make someone else's phone ring without going through
--     `start_barter_call` and its checks and rate limit. The ring listener in the app is a standalone
--     component, so any page can mount it later; for now only the barter page does.
--   * Topic names never contain an account id; payloads carry the caller's handle (already shown on the
--     match card), never an id.
--   * A call still ringing after 30 seconds is "missed" (`barter_expire_stale_calls`, run at the start of
--     each call function, so no timer job is needed). BARTER_RING_TIMEOUT_SECONDS in src/lib/barter-call.ts
--     is the same number.
--   * Turning the switch OFF (`admin_set_barter_calls(false)`) ends every ringing or active call and tells
--     both browsers to hang up, and the Realtime policy stops letting anyone join a call topic.
--
-- KNOWN LIMITS OF THIS TEST (production blockers, on purpose not solved here)
--   * A direct browser-to-browser call shows each person the other's IP address (rough location). That
--     breaks Barter's "distance bands only" promise; production needs a relay (TURN with relay-only
--     ICE, or a media server) so each side sees only the relay.
--   * Without STUN/TURN, calls only connect on the same machine or local network.
--   * The switch ends the call RECORD and broadcasts "ended", but nothing on the server can force a
--     direct browser-to-browser connection closed if a tampered browser ignores the message. Realtime
--     also checks the policy when a browser JOINS a topic, so an already-joined browser may keep
--     signalling until it rejoins.
--   * A member can broadcast a fake "ended" on their OWN call topic; the app confirms with
--     `get_barter_call` before trusting it. It can't touch anyone else's call.
--   * There is no report or block button for calls yet.
--
-- Answers and error codes of the user-callable functions:
--   start_barter_call   the new call's id, or NULL (and `access.denied` logged) when the caller may not
--                       call that person (not an opted-in person, not matched, other side opted out).
--   answer_barter_call  'answered' | 'declined' | 'gone' (no longer ringing: expired, cancelled, ended)
--                       | 'denied' (not the callee of that call; logged).
--   end_barter_call     true when this call ended the call, false when it was already over or not yours.
--   get_barter_call     {status, end_reason, video, is_caller} for a member, NULL for anyone else.
--   NL001  banned or disabled
--   NL010  calling too often (6 calls started in 10 minutes)
--   NL030  calls are switched off
--   NL031  busy: you or they are already in a call

-- ---------- 1. The switch ----------
-- One row of site-wide settings (the `id` check makes a second row impossible). RLS on and NO grants:
-- users read the one fact they need through `barter_calls_enabled()`, and only `admin_set_barter_calls`
-- writes it. Starts OFF.
create table site_settings (
  id boolean primary key default true check (id),
  barter_calls_enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  -- The admin who last changed a setting (null after that account is deleted).
  updated_by uuid references accounts (id) on delete set null
);
insert into site_settings (id) values (true);
alter table site_settings enable row level security;
revoke all on site_settings from anon, authenticated;

-- "Are calls switched on?" A bare yes/no, so any signed-in page can decide whether to draw a Call button.
-- A missing row counts as OFF (fail closed).
create function barter_calls_enabled()
returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select s.barter_calls_enabled from site_settings s where s.id), false)
$$;

-- ---------- 2. Tables ----------
-- Each person's private ring topic. A random id, made the first time it is needed, never an account id.
create table barter_ring_topics (
  account_id uuid primary key references people (account_id) on delete cascade,
  ring_id uuid not null unique default gen_random_uuid()
);
alter table barter_ring_topics enable row level security;
revoke all on barter_ring_topics from anon, authenticated;

create table barter_calls (
  id bigint generated always as identity primary key,
  -- The unguessable name of the call's topic (`barter-call:<call_id>`), told only to the two members.
  call_id uuid not null unique default gen_random_uuid(),
  -- The match (a_id < b_id, see 0051). Deleting the match (or either person) deletes its calls.
  a_id uuid not null,
  b_id uuid not null,
  caller_id uuid not null references people (account_id) on delete cascade,
  -- The caller asked for video. Either side can still switch the camera on or off during the call.
  video_requested boolean not null default false,
  status text not null default 'ringing' check (status in ('ringing', 'active', 'ended')),
  -- Why it ended: declined (callee said no), missed (nobody answered in 30 s), cancelled (the caller hung
  -- up before an answer), hung_up (after an answer), switched_off (an admin turned calls off).
  end_reason text check (end_reason in ('declined', 'missed', 'cancelled', 'hung_up', 'switched_off')),
  created_at timestamptz not null default now(),
  answered_at timestamptz,
  ended_at timestamptz,
  foreign key (a_id, b_id) references barter_matches (a_id, b_id) on delete cascade,
  check (caller_id = a_id or caller_id = b_id),
  -- An ended call always says when and why; a live one never does.
  check ((status = 'ended') = (end_reason is not null and ended_at is not null))
);
-- At most one live (ringing or active) call per pair, even if two requests race.
create unique index barter_calls_one_live_per_pair on barter_calls (a_id, b_id) where status <> 'ended';
-- The rate limit counts a caller's recent calls.
create index barter_calls_caller_recent on barter_calls (caller_id, created_at desc);
-- "Is this person in a call?" and "end every live call" only look at the few live rows.
create index barter_calls_live on barter_calls (status) where status <> 'ended';

alter table barter_calls enable row level security;
revoke all on barter_calls from anon, authenticated;

-- ---------- 3. Helpers (closed to users) ----------
-- Pushes one hand-built event to a topic. Never lets a failure escape: the call state is in the table,
-- and the app re-reads it (`get_barter_call`) when it misses a push.
create function broadcast_barter_call(p_topic text, p_event text, p_payload jsonb)
returns void
language plpgsql security definer set search_path = public as $$
begin
  perform realtime.send(p_payload, p_event, p_topic, true);
exception when others then
  null;
end
$$;
revoke execute on function broadcast_barter_call(text, text, jsonb) from public, anon, authenticated;

-- A person's ring topic, made on first use.
create function barter_ring_topic_for(p_account uuid)
returns text
language plpgsql security definer set search_path = public as $$
declare v_ring uuid;
begin
  insert into barter_ring_topics (account_id) values (p_account) on conflict (account_id) do nothing;
  select ring_id into v_ring from barter_ring_topics where account_id = p_account;
  return 'barter-ring:' || v_ring::text;
end
$$;
revoke execute on function barter_ring_topic_for(uuid) from public, anon, authenticated;

-- Ends one live call: saves why, tells both browsers on the call topic, and tells the person being
-- called on their ring topic too (so a ringing popup closes). Logs the reason and the length in whole
-- seconds (0 if never answered), never who talked to whom.
create function barter_finish_call(p_id bigint, p_reason text, p_subject text)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_call barter_calls;
  v_callee uuid;
begin
  update barter_calls
     set status = 'ended', end_reason = p_reason, ended_at = now()
   where id = p_id and status <> 'ended'
  returning * into v_call;
  if not found then return false; end if;

  v_callee := case when v_call.caller_id = v_call.a_id then v_call.b_id else v_call.a_id end;
  perform broadcast_barter_call('barter-call:' || v_call.call_id::text, 'ended',
    jsonb_build_object('call_id', v_call.call_id, 'reason', p_reason));
  perform broadcast_barter_call(barter_ring_topic_for(v_callee), 'ended',
    jsonb_build_object('call_id', v_call.call_id, 'reason', p_reason));
  perform barter_log('barter.call_ended', 'info', p_subject, jsonb_build_object(
    'reason', p_reason,
    'seconds', coalesce(floor(extract(epoch from (v_call.ended_at - v_call.answered_at)))::int, 0)));
  return true;
end
$$;
revoke execute on function barter_finish_call(bigint, text, text) from public, anon, authenticated;

-- Calls still ringing after 30 seconds become "missed". Run at the start of every call function, so
-- the state is right whenever anyone looks, without a timer job.
create function barter_expire_stale_calls()
returns void
language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in select id from barter_calls where status = 'ringing' and created_at < now() - interval '30 seconds' loop
    perform barter_finish_call(r.id, 'missed', 'barter_expire_stale_calls');
  end loop;
end
$$;
revoke execute on function barter_expire_stale_calls() from public, anon, authenticated;

-- Is the caller an opted-in person who is not disabled? Like `barter_caller_ok` (0051) but SILENT: the
-- ring listener asks on every barter page view, and a person who is not opted in is not an attack.
create function barter_is_opted_in_quietly()
returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from people p
    where p.account_id = auth.uid() and p.barter_opt_in
      and not exists (select 1 from account_disables d where d.account_id = p.account_id and d.enabled_at is null)
  )
$$;
revoke execute on function barter_is_opted_in_quietly() from public, anon, authenticated;

-- ---------- 4. Realtime: who may use which topic ----------
-- yes/no helpers the policies can call (a policy runs as the user, who has no grants on these tables).
create function barter_may_use_call(p_topic text)
returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and barter_calls_enabled() and exists (
    select 1 from barter_calls c
    where 'barter-call:' || c.call_id::text = p_topic
      and c.status <> 'ended'
      and auth.uid() in (c.a_id, c.b_id)
  )
$$;
revoke execute on function barter_may_use_call(text) from public, anon;
grant execute on function barter_may_use_call(text) to authenticated;

create function barter_may_ring(p_topic text)
returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and exists (
    select 1 from barter_ring_topics r
    where 'barter-ring:' || r.ring_id::text = p_topic and r.account_id = auth.uid()
  )
$$;
revoke execute on function barter_may_ring(text) from public, anon;
grant execute on function barter_may_ring(text) to authenticated;

do $$
begin
  if to_regclass('realtime.messages') is not null then
    -- The two members of a live call may LISTEN on its topic...
    execute $p$
      create policy "callers listen on their barter call" on realtime.messages
        for select to authenticated
        using (
          realtime.messages.extension = 'broadcast'
          and public.barter_may_use_call((select realtime.topic()))
        )
    $p$;
    -- ...and SEND on it (the WebRTC setup data). Only call topics: chat and ring topics stay closed.
    execute $p$
      create policy "callers signal on their barter call" on realtime.messages
        for insert to authenticated
        with check (
          realtime.messages.extension = 'broadcast'
          and public.barter_may_use_call((select realtime.topic()))
        )
    $p$;
    -- A person may LISTEN on their own ring topic. No insert policy: only the database rings.
    execute $p$
      create policy "people listen for their barter calls" on realtime.messages
        for select to authenticated
        using (
          realtime.messages.extension = 'broadcast'
          and public.barter_may_ring((select realtime.topic()))
        )
    $p$;
  end if;
end
$$;

-- ---------- 5. User functions ----------
-- The caller's ring topic, or NULL when calls are off or the caller is not an opted-in person.
create function get_my_barter_ring_topic()
returns text
language plpgsql security definer set search_path = public as $$
begin
  if not barter_calls_enabled() or not barter_is_opted_in_quietly() then return null; end if;
  return barter_ring_topic_for(auth.uid());
end
$$;

-- Starts a call to a match and rings them. See the header for the answers and codes.
create function start_barter_call(p_handle text, p_video boolean)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_m record;
  v_call barter_calls;
  v_from text;
begin
  if not barter_calls_enabled() then
    raise exception 'calls are switched off' using errcode = 'NL030';
  end if;
  if not barter_caller_ok('start_barter_call', true) then return null; end if;
  perform assert_can_take_part(v_uid);
  select * into v_m from barter_find_match(p_handle);
  if not found then
    perform barter_log('access.denied', 'warn', 'start_barter_call', '{}'::jsonb);
    return null;
  end if;

  -- One caller at a time (two parallel requests can't both slip under the limit), then tidy old rings.
  perform pg_advisory_xact_lock(hashtextextended('barter-call:' || v_uid::text, 0));
  perform barter_expire_stale_calls();
  -- Rate limit: ringing someone over and over is harassment, so at most 6 calls started in 10 minutes.
  if (select count(*) from barter_calls where caller_id = v_uid and created_at > now() - interval '10 minutes') >= 6 then
    raise exception 'calling too often' using errcode = 'NL010';
  end if;
  -- Busy: either person is already in a live call (with anyone).
  if exists (
    select 1 from barter_calls c
    where c.status <> 'ended'
      and (c.a_id in (v_uid, v_m.other_id) or c.b_id in (v_uid, v_m.other_id))
  ) then
    raise exception 'busy' using errcode = 'NL031';
  end if;

  insert into barter_calls (a_id, b_id, caller_id, video_requested)
  values (v_m.a_id, v_m.b_id, v_uid, coalesce(p_video, false))
  returning * into v_call;

  select handle into v_from from accounts where id = v_uid;
  -- Built by hand: the call id (the callee needs it to answer), the caller's handle and whether video
  -- was asked for. Never an account id.
  perform broadcast_barter_call(barter_ring_topic_for(v_m.other_id), 'incoming', jsonb_build_object(
    'call_id', v_call.call_id, 'from_handle', v_from, 'video', v_call.video_requested));
  perform barter_log('barter.call_started', 'info', 'start_barter_call', jsonb_build_object('video', v_call.video_requested));
  return v_call.call_id;
end
$$;

-- The person being called says yes or no.
create function answer_barter_call(p_call_id uuid, p_accept boolean)
returns text
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_call barter_calls;
begin
  if not barter_calls_enabled() then
    raise exception 'calls are switched off' using errcode = 'NL030';
  end if;
  if not barter_caller_ok('answer_barter_call', true) then return 'denied'; end if;
  perform assert_can_take_part(v_uid);
  perform barter_expire_stale_calls();

  select * into v_call from barter_calls
   where call_id = p_call_id and v_uid in (a_id, b_id) and caller_id <> v_uid
   for update;
  if not found then
    perform barter_log('access.denied', 'warn', 'answer_barter_call', '{}'::jsonb);
    return 'denied';
  end if;
  if v_call.status <> 'ringing' then return 'gone'; end if;

  if not coalesce(p_accept, false) then
    perform barter_finish_call(v_call.id, 'declined', 'answer_barter_call');
    return 'declined';
  end if;
  -- The caller must still be opted in and enabled (opting out hides the match, 0051).
  if not exists (
    select 1 from people p
    where p.account_id = v_call.caller_id and p.barter_opt_in
      and not exists (select 1 from account_disables d where d.account_id = p.account_id and d.enabled_at is null)
  ) then
    perform barter_finish_call(v_call.id, 'cancelled', 'answer_barter_call');
    return 'gone';
  end if;

  update barter_calls set status = 'active', answered_at = now() where id = v_call.id;
  perform broadcast_barter_call('barter-call:' || v_call.call_id::text, 'answered', jsonb_build_object('call_id', v_call.call_id));
  perform barter_log('barter.call_answered', 'info', 'answer_barter_call', '{}'::jsonb);
  return 'answered';
end
$$;

-- Either member hangs up (or the caller cancels while it rings). Always allowed, even with the switch
-- off or after opting out: ending a call must never be blocked.
create function end_barter_call(p_call_id uuid)
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_call barter_calls;
begin
  if v_uid is null then return false; end if;
  select * into v_call from barter_calls where call_id = p_call_id and v_uid in (a_id, b_id);
  if not found then
    perform barter_log('access.denied', 'warn', 'end_barter_call', '{}'::jsonb);
    return false;
  end if;
  return barter_finish_call(v_call.id, case when v_call.status = 'ringing' then 'cancelled' else 'hung_up' end, 'end_barter_call');
end
$$;

-- The state of one call, for its members only (NULL for anyone else). The app uses it to confirm an
-- "ended" event (which a member could fake on their own topic) and after a reconnect.
create function get_barter_call(p_call_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_call barter_calls;
begin
  if auth.uid() is null then return null; end if;
  perform barter_expire_stale_calls();
  select * into v_call from barter_calls where call_id = p_call_id and auth.uid() in (a_id, b_id);
  if not found then return null; end if;
  return jsonb_build_object(
    'status', v_call.status,
    'end_reason', v_call.end_reason,
    'video', v_call.video_requested,
    'is_caller', v_call.caller_id = auth.uid());
end
$$;

-- ---------- 6. Admin ----------
-- The switch and its last change, for the admin page. Nothing for non-staff.
create function admin_get_site_settings()
returns table (barter_calls_enabled boolean, updated_at timestamptz, updated_by_handle text)
language sql stable security definer set search_path = public as $$
  select s.barter_calls_enabled, s.updated_at, a.handle
  from site_settings s
  left join accounts a on a.id = s.updated_by
  where s.id and is_site_admin()
$$;

-- Turns calls on or off. Turning OFF ends every ringing or active call (reason `switched_off`) and tells
-- the browsers to hang up. Returns how many calls it ended. Staff only, checked here (assert_site_admin).
create function admin_set_barter_calls(p_on boolean)
returns int
language plpgsql security definer set search_path = public as $$
declare
  v_admin uuid := assert_site_admin();
  v_n int := 0;
  r record;
begin
  if p_on is null then raise exception 'on or off is required' using errcode = '23514'; end if;
  update site_settings set barter_calls_enabled = p_on, updated_at = now(), updated_by = v_admin where id;
  if not p_on then
    for r in select id from barter_calls where status <> 'ended' loop
      if barter_finish_call(r.id, 'switched_off', 'admin_set_barter_calls') then v_n := v_n + 1; end if;
    end loop;
  end if;
  return v_n;
end
$$;

-- ---------- 7. Retention ----------
-- Call records (who called whom, when) are kept 30 days, like messages. Service role / cron only.
create function prune_barter_calls()
returns bigint
language plpgsql security definer set search_path = public as $$
declare v_n bigint;
begin
  delete from barter_calls where status = 'ended' and created_at < now() - interval '30 days';
  get diagnostics v_n = row_count;
  return v_n;
end
$$;
revoke execute on function prune_barter_calls() from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('prune-barter-calls', '41 4 * * *', 'select public.prune_barter_calls()');
  end if;
end
$$;

-- ---------- 8. Who may call what ----------
revoke execute on function barter_calls_enabled() from public, anon;
revoke execute on function get_my_barter_ring_topic() from public, anon;
revoke execute on function start_barter_call(text, boolean) from public, anon;
revoke execute on function answer_barter_call(uuid, boolean) from public, anon;
revoke execute on function end_barter_call(uuid) from public, anon;
revoke execute on function get_barter_call(uuid) from public, anon;
revoke execute on function admin_get_site_settings() from public, anon;
revoke execute on function admin_set_barter_calls(boolean) from public, anon;
grant execute on function barter_calls_enabled() to authenticated;
grant execute on function get_my_barter_ring_topic() to authenticated;
grant execute on function start_barter_call(text, boolean) to authenticated;
grant execute on function answer_barter_call(uuid, boolean) to authenticated;
grant execute on function end_barter_call(uuid) to authenticated;
grant execute on function get_barter_call(uuid) to authenticated;
grant execute on function admin_get_site_settings() to authenticated;
grant execute on function admin_set_barter_calls(boolean) to authenticated;
