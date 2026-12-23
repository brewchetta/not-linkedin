-- Migration 0063: OAuth 2.1 sign-in for the "My board" MCP server, so an AI app such as Claude Desktop or
-- claude.ai can connect with a click ("Connect", sign in, "Allow") instead of a pasted token (branch:
-- feature/workboard-oauth). The routes are src/app/.well-known/*, src/app/api/oauth/* and the consent page
-- src/app/oauth/authorize; the rules are in src/lib/workboard-oauth.ts.
--
-- WHAT THIS ADDS
--   * `workboard_oauth_clients`: AI apps that registered themselves (Dynamic Client Registration, RFC 7591):
--     a random client id, the name the app gives itself, and where it may receive codes (redirect URIs).
--   * `workboard_oauth_codes`: one-time authorization codes (10 minutes), made when the owner presses
--     "Allow" and swapped once for tokens. PKCE (S256) is required: the app must prove it started the flow.
--   * `workboard_oauth_grants`: one row per "this app may use my board" connection, holding a refresh token
--     (30 days, renewed on use) that is REPLACED every time it is used (rotation, as OAuth 2.1 requires for
--     apps without a secret). The owner sees and revokes these on /workboard/connect.
--   * Access tokens are ordinary 0061 tokens (`nlwb_...`, one hour) linked to their grant
--     (`workboard_tokens.grant_id`), so /api/mcp checks them exactly like a personal token: board only, the
--     owner from the token inside Postgres, read-only unless the owner allowed changes.
--
-- WHY OUR OWN OAUTH SERVER (and not Supabase Auth's): Supabase's OAuth tokens are full sessions for the whole
--   account. An AI app holding one could call every API the member can. These tokens can only ever reach
--   the board, through the one service-role entry point 0061 made.
--
-- WHO CAN DO WHAT
--   * Registering a client, swapping a code and refreshing are the SERVICE ROLE's alone: only the routes
--     call them, after their budgets. Nothing in these functions trusts the route about who is asking; the
--     owner always comes from a code or refresh token the owner's own approval created.
--   * The signed-in owner can read a client's name and redirect URIs (to show the consent page), make a
--     code for THEMSELVES (`workboard_caller()`), list their own grants (column grant without the hash,
--     owner-only RLS) and revoke them.
--   * Every secret (code, refresh token, access token) is made from 32 random bytes in Postgres and stored
--     only as its sha256.
--   * One answer, `invalid_grant`, for every refused code or refresh token, whatever the reason.
--   * A code used twice is a sign it was stolen: the second use also revokes the grant the first one made
--     (as OAuth 2.1 recommends).
--   * A disabled account's codes and refresh tokens stop working (like its 0061 tokens).
--
-- REDIRECT URIS (also checked in src/lib/workboard-oauth.ts): https with a plain host name (no "user@"), or
--   http on the loopback address (localhost, 127.0.0.1, [::1]) for apps on the person's own computer such
--   as Claude Code. No spaces, control characters or "#fragment"; at most 500 characters, 1-5 per client.
--   A code's redirect URI must equal a registered one exactly, except that a loopback URI may use any port
--   (RFC 8252: the app picks a free port each time).
--
-- THE CAPS: 20 live grants per account (54000). A client name is 1-100 characters on one line and goes
--   through the language screen (`screen_text`), because the consent page shows it to a member.
--
-- PRIVACY: a grant names only the app and the owner; the board is still private to the owner. Nothing here
--   is logged in the database; the routes log approvals and revocations (actor only) and refusals (no
--   token, no client text).

-- ---------- 1. Helpers (nobody can call these through the API) ----------

-- A new secret: the prefix and 43 URL-safe characters (32 random bytes, `=` padding dropped).
create function workboard_new_secret(p_prefix text)
returns text language sql volatile security definer set search_path = public as $$
  select p_prefix || translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/=', '-_')
$$;

-- Is this a redirect URI we accept? (See REDIRECT URIS above.)
create function workboard_oauth_redirect_ok(p_uri text)
returns boolean language sql immutable set search_path = public as $$
  select p_uri is not null
     and char_length(p_uri) <= 500
     and p_uri !~ '[[:space:][:cntrl:]#]'
     and (
       p_uri ~ '^https://[A-Za-z0-9.-]+\.[A-Za-z0-9-]+(:[0-9]{1,5})?(/[^?]*)?(\?.*)?$'
       or p_uri ~ '^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?(/[^?]*)?(\?.*)?$'
     )
$$;

-- All of a client's redirect URIs at once (a CHECK can't hold a subquery, so it calls this).
create function workboard_oauth_redirects_ok(p_uris text[])
returns boolean language plpgsql immutable set search_path = public as $$
declare
  v_uri text;
begin
  if p_uris is null or cardinality(p_uris) not between 1 and 5 then
    return false;
  end if;
  foreach v_uri in array p_uris loop
    if not workboard_oauth_redirect_ok(v_uri) then
      return false;
    end if;
  end loop;
  return true;
end
$$;

-- A loopback URI without its port, so "http://localhost:53124/callback" matches "http://localhost/callback".
create function workboard_oauth_portless(p_uri text)
returns text language sql immutable set search_path = public as $$
  select regexp_replace(p_uri, '^(http://(localhost|127\.0\.0\.1|\[::1\])):[0-9]{1,5}', '\1')
$$;

-- Does `p_uri` match one of the client's registered redirect URIs?
create function workboard_oauth_redirect_matches(p_registered text[], p_uri text)
returns boolean language sql immutable set search_path = public as $$
  select workboard_oauth_redirect_ok(p_uri) and exists (
    select 1 from unnest(p_registered) r
    where r = p_uri
       or (r ~ '^http://' and workboard_oauth_portless(r) = workboard_oauth_portless(p_uri))
  )
$$;

-- The PKCE S256 challenge of a verifier: base64url(sha256(verifier)) without padding (RFC 7636).
create function workboard_oauth_s256(p_verifier text)
returns text language sql immutable set search_path = public as $$
  select translate(rtrim(encode(sha256(convert_to(p_verifier, 'UTF8')), 'base64'), '='), '+/', '-_')
$$;

-- Is this account (still) allowed to use its board? (The same test as 0059's workboard_caller.)
create function workboard_oauth_account_ok(p_owner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from accounts where id = p_owner)
     and not exists (select 1 from account_disables d where d.account_id = p_owner and d.enabled_at is null)
$$;

-- ---------- 2. Tables ----------

create table workboard_oauth_clients (
  client_id text primary key check (client_id ~ '^nlwc_[A-Za-z0-9_-]{43}$'),
  client_name text not null check (char_length(client_name) between 1 and 100 and client_name = btrim(client_name) and client_name !~ '[[:cntrl:]]'),
  redirect_uris text[] not null check (workboard_oauth_redirects_ok(redirect_uris)),
  created_at timestamptz not null default now()
);

create table workboard_oauth_grants (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references accounts (id) on delete cascade,
  client_id text not null references workboard_oauth_clients (client_id) on delete cascade,
  -- Copied when the owner allowed it, for their list of connected apps.
  client_name text not null check (char_length(client_name) between 1 and 100),
  can_write boolean not null,
  -- sha256 of the current refresh token; null once revoked (the secret is dropped, not just marked).
  refresh_hash bytea unique check (octet_length(refresh_hash) = 32),
  refresh_expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index workboard_oauth_grants_owner on workboard_oauth_grants (owner_id, created_at desc);

create table workboard_oauth_codes (
  code_hash bytea primary key check (octet_length(code_hash) = 32),
  owner_id uuid not null references accounts (id) on delete cascade,
  client_id text not null references workboard_oauth_clients (client_id) on delete cascade,
  redirect_uri text not null,
  -- base64url of a sha256: exactly 43 characters.
  code_challenge text not null check (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  can_write boolean not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  -- The grant this code was swapped for, so a second use can revoke it.
  grant_id uuid references workboard_oauth_grants (id) on delete set null
);
create index workboard_oauth_codes_owner on workboard_oauth_codes (owner_id, expires_at);

-- Access tokens from a grant are 0061 tokens linked to it. Deleting the grant deletes them.
alter table workboard_tokens add column grant_id uuid references workboard_oauth_grants (id) on delete cascade;
create index workboard_tokens_grant on workboard_tokens (grant_id) where grant_id is not null;
-- The owner may see which of their tokens belong to a connected app (to list only personal tokens).
grant select (grant_id) on workboard_tokens to authenticated;

-- Clients and codes: no grant to anyone (service role and the functions below only).
revoke all on workboard_oauth_clients, workboard_oauth_codes, workboard_oauth_grants from anon, authenticated;
alter table workboard_oauth_clients enable row level security;
alter table workboard_oauth_codes enable row level security;
alter table workboard_oauth_grants enable row level security;
-- Grants: the owner reads every column EXCEPT the refresh hash, and only their own rows.
grant select (id, client_name, can_write, created_at, last_used_at, revoked_at) on workboard_oauth_grants to authenticated;
create policy "read own workboard oauth grants" on workboard_oauth_grants for select to authenticated using (owner_id = auth.uid());

-- ---------- 3. Personal tokens: the 0061 cap counts personal tokens only ----------
-- A connected app gets a new access token every hour; those don't count toward the 10 personal tokens.
create or replace function create_workboard_token(p_label text, p_can_write boolean, p_days integer)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid := workboard_caller();
  v_token text;
begin
  perform workboard_lock(v_owner);
  if p_label is null or char_length(p_label) not between 1 and 60 or p_label <> btrim(p_label) or p_label ~ '[[:cntrl:]]' then
    raise exception 'bad token label' using errcode = '22023';
  end if;
  if p_can_write is null or p_days is null or p_days not in (7, 30, 90, 365) then
    raise exception 'bad token settings' using errcode = '22023';
  end if;
  if (select count(*) from workboard_tokens
       where owner_id = v_owner and grant_id is null and revoked_at is null and expires_at > now()) >= 10 then
    raise exception 'too many tokens' using errcode = '54000';
  end if;
  v_token := workboard_new_secret('nlwb_');
  insert into workboard_tokens (owner_id, label, can_write, token_hash, token_hint, expires_at)
  values (v_owner, p_label, p_can_write, sha256(convert_to(v_token, 'UTF8')), right(v_token, 4),
          now() + make_interval(days => p_days));
  return v_token;
end
$$;

-- ---------- 4. Internal: one access token for a grant ----------
create function workboard_oauth_access_token(p_grant workboard_oauth_grants)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_token text := workboard_new_secret('nlwb_');
begin
  insert into workboard_tokens (owner_id, label, can_write, token_hash, token_hint, expires_at, grant_id)
  values (p_grant.owner_id, btrim(left(p_grant.client_name, 60)), p_grant.can_write,
          sha256(convert_to(v_token, 'UTF8')), right(v_token, 4), now() + interval '1 hour', p_grant.id);
  return v_token;
end
$$;

-- The token endpoint's success answer (RFC 6749 section 5.1).
create function workboard_oauth_token_answer(p_access text, p_refresh text, p_can_write boolean)
returns jsonb language sql immutable set search_path = public as $$
  select jsonb_build_object(
    'access_token', p_access,
    'token_type', 'Bearer',
    'expires_in', 3600,
    'refresh_token', p_refresh,
    'scope', case when p_can_write then 'board:read board:write' else 'board:read' end
  )
$$;

-- ---------- 5. Service role: register, swap a code, refresh ----------

-- Dynamic Client Registration. Returns the new client id. 22023 for a bad name or redirect URIs, or a name
-- the language screen refuses.
create function workboard_oauth_register(p_client_name text, p_redirect_uris text[])
returns text language plpgsql security definer set search_path = public as $$
declare
  v_client text := workboard_new_secret('nlwc_');
begin
  if p_client_name is null or char_length(p_client_name) not between 1 and 100
     or p_client_name <> btrim(p_client_name) or p_client_name ~ '[[:cntrl:]]'
     or screen_text(p_client_name) is not null then
    raise exception 'bad client name' using errcode = '22023';
  end if;
  if not workboard_oauth_redirects_ok(p_redirect_uris) then
    raise exception 'bad redirect uris' using errcode = '22023';
  end if;
  insert into workboard_oauth_clients (client_id, client_name, redirect_uris) values (v_client, p_client_name, p_redirect_uris);
  return v_client;
end
$$;

-- Swaps a code for tokens. Answers the token response, or {"error": "invalid_grant"} for ANY refusal (wrong,
-- expired or used code, another client or redirect URI, a failed PKCE check, a disabled account). Refusals
-- are answers, not exceptions, so "this code was used twice: revoke what it made" is kept.
create function workboard_oauth_exchange(p_code text, p_client_id text, p_redirect_uri text, p_verifier text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_code workboard_oauth_codes%rowtype;
  v_grant workboard_oauth_grants%rowtype;
  v_refresh text;
  v_refused constant jsonb := jsonb_build_object('error', 'invalid_grant');
begin
  if p_code is null or p_code !~ '^nlwa_[A-Za-z0-9_-]{43}$'
     or p_verifier is null or p_verifier !~ '^[A-Za-z0-9._~-]{43,128}$' then
    return v_refused;
  end if;
  select * into v_code from workboard_oauth_codes where code_hash = sha256(convert_to(p_code, 'UTF8')) for update;
  if not found then
    return v_refused;
  end if;
  if v_code.used_at is not null then
    -- Used before: someone else may have it. Revoke whatever the first use made.
    update workboard_tokens set revoked_at = now() where grant_id = v_code.grant_id and revoked_at is null;
    update workboard_oauth_grants set revoked_at = now(), refresh_hash = null where id = v_code.grant_id and revoked_at is null;
    return v_refused;
  end if;
  -- From here on the code is spent, whatever happens next.
  update workboard_oauth_codes set used_at = now() where code_hash = v_code.code_hash;
  if v_code.expires_at <= now()
     or v_code.client_id is distinct from p_client_id
     or v_code.redirect_uri is distinct from p_redirect_uri
     or workboard_oauth_s256(p_verifier) <> v_code.code_challenge
     or not workboard_oauth_account_ok(v_code.owner_id) then
    return v_refused;
  end if;

  v_refresh := workboard_new_secret('nlwr_');
  insert into workboard_oauth_grants (owner_id, client_id, client_name, can_write, refresh_hash, refresh_expires_at, last_used_at)
  select v_code.owner_id, c.client_id, c.client_name, v_code.can_write, sha256(convert_to(v_refresh, 'UTF8')),
         now() + interval '30 days', now()
  from workboard_oauth_clients c where c.client_id = v_code.client_id
  returning * into v_grant;
  update workboard_oauth_codes set grant_id = v_grant.id where code_hash = v_code.code_hash;
  return workboard_oauth_token_answer(workboard_oauth_access_token(v_grant), v_refresh, v_grant.can_write);
end
$$;

-- Swaps a refresh token for a new access token AND a new refresh token (the old one stops working at once).
-- {"error": "invalid_grant"} for any refusal. Earlier access tokens keep working until their hour is up, so a
-- request already on its way doesn't fail.
create function workboard_oauth_refresh(p_refresh text, p_client_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_grant workboard_oauth_grants%rowtype;
  v_refresh text;
  v_refused constant jsonb := jsonb_build_object('error', 'invalid_grant');
begin
  if p_refresh is null or p_refresh !~ '^nlwr_[A-Za-z0-9_-]{43}$' then
    return v_refused;
  end if;
  select * into v_grant from workboard_oauth_grants
   where refresh_hash = sha256(convert_to(p_refresh, 'UTF8')) and revoked_at is null and refresh_expires_at > now()
   for update;
  if not found or v_grant.client_id is distinct from p_client_id or not workboard_oauth_account_ok(v_grant.owner_id) then
    return v_refused;
  end if;
  v_refresh := workboard_new_secret('nlwr_');
  update workboard_oauth_grants
     set refresh_hash = sha256(convert_to(v_refresh, 'UTF8')), refresh_expires_at = now() + interval '30 days', last_used_at = now()
   where id = v_grant.id;
  return workboard_oauth_token_answer(workboard_oauth_access_token(v_grant), v_refresh, v_grant.can_write);
end
$$;

-- ---------- 6. The signed-in owner ----------

-- What the consent page shows: the app's name and where it will send the code. Null if there is no such client.
create function get_workboard_oauth_client(p_client_id text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('client_name', c.client_name, 'redirect_uris', to_jsonb(c.redirect_uris))
  from workboard_oauth_clients c
  where c.client_id = p_client_id and workboard_caller() is not null
$$;

-- "Allow": makes a one-time code for the CALLER's board. 22023 if the client or redirect URI doesn't match or the
-- PKCE challenge is malformed; 54000 at 20 live grants.
create function create_workboard_oauth_code(p_client_id text, p_redirect_uri text, p_code_challenge text, p_can_write boolean)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid := workboard_caller();
  v_code text := workboard_new_secret('nlwa_');
begin
  perform workboard_lock(v_owner);
  if p_can_write is null or p_code_challenge is null or p_code_challenge !~ '^[A-Za-z0-9_-]{43}$'
     or not exists (
       select 1 from workboard_oauth_clients c
       where c.client_id = p_client_id and workboard_oauth_redirect_matches(c.redirect_uris, p_redirect_uri)
     ) then
    raise exception 'bad authorization request' using errcode = '22023';
  end if;
  if (select count(*) from workboard_oauth_grants
       where owner_id = v_owner and revoked_at is null and refresh_expires_at > now()) >= 20 then
    raise exception 'too many connected apps' using errcode = '54000';
  end if;
  -- Old codes are only kept a day (long enough to notice a replay).
  delete from workboard_oauth_codes where owner_id = v_owner and expires_at < now() - interval '1 day';
  insert into workboard_oauth_codes (code_hash, owner_id, client_id, redirect_uri, code_challenge, can_write, expires_at)
  values (sha256(convert_to(v_code, 'UTF8')), v_owner, p_client_id, p_redirect_uri, p_code_challenge, p_can_write,
          now() + interval '10 minutes');
  return v_code;
end
$$;

-- Disconnects an app: its refresh token and every access token it holds stop working at once. False if the grant
-- is not the caller's or is already revoked (one answer for both).
create function revoke_workboard_oauth_grant(p_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid := workboard_caller();
begin
  update workboard_oauth_grants set revoked_at = now(), refresh_hash = null
   where id = p_id and owner_id = v_owner and revoked_at is null;
  if not found then
    return false;
  end if;
  update workboard_tokens set revoked_at = now() where grant_id = p_id and revoked_at is null;
  return true;
end
$$;

-- ---------- 7. Who may call what ----------
revoke execute on function workboard_new_secret(text) from public, anon, authenticated;
revoke execute on function workboard_oauth_redirect_ok(text) from public, anon, authenticated;
revoke execute on function workboard_oauth_redirects_ok(text[]) from public, anon, authenticated;
revoke execute on function workboard_oauth_portless(text) from public, anon, authenticated;
revoke execute on function workboard_oauth_redirect_matches(text[], text) from public, anon, authenticated;
revoke execute on function workboard_oauth_s256(text) from public, anon, authenticated;
revoke execute on function workboard_oauth_account_ok(uuid) from public, anon, authenticated;
revoke execute on function workboard_oauth_access_token(workboard_oauth_grants) from public, anon, authenticated;
revoke execute on function workboard_oauth_token_answer(text, text, boolean) from public, anon, authenticated;

revoke execute on function workboard_oauth_register(text, text[]) from public, anon, authenticated;
revoke execute on function workboard_oauth_exchange(text, text, text, text) from public, anon, authenticated;
revoke execute on function workboard_oauth_refresh(text, text) from public, anon, authenticated;
grant execute on function workboard_oauth_register(text, text[]) to service_role;
grant execute on function workboard_oauth_exchange(text, text, text, text) to service_role;
grant execute on function workboard_oauth_refresh(text, text) to service_role;

revoke execute on function get_workboard_oauth_client(text) from public, anon;
revoke execute on function create_workboard_oauth_code(text, text, text, boolean) from public, anon;
revoke execute on function revoke_workboard_oauth_grant(uuid) from public, anon;
grant execute on function get_workboard_oauth_client(text) to authenticated;
grant execute on function create_workboard_oauth_code(text, text, text, boolean) to authenticated;
grant execute on function revoke_workboard_oauth_grant(uuid) to authenticated;
