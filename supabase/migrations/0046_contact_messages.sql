-- 0046_contact_messages.sql: messages sent through the "Contact us" form on the login page, and the admin
-- functions behind the admin panel's "Contact messages" tab (/admin/contact).
--
-- WHO WRITES: signed-out visitors, through a Server Action (src/app/contact-actions.ts) that uses the
-- SERVICE-ROLE key after checking the length rules, a honeypot field and the rate limits. A visitor has no
-- account, so there is NO policy and NO grant that lets anyone but the server insert a row.
-- WHO READS: staff only (the accounts in `site_admins`), through the `admin_*` functions below. The table
-- has RLS on and no user grants, so even a signed-in member calling the API directly gets nothing
-- ("permission denied"). Every admin function checks `is_site_admin()` INSIDE Postgres, so the pages are
-- not the only lock (same approach as migrations 0028 and 0044).
--
-- The message and the sender's email are PRIVATE: the email is only there so staff can answer. Nothing
-- here sends an email. Rows are kept until staff archive them; nothing is deleted by these functions.

-- ---------- 1. The table ----------
create table contact_messages (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  -- Optional. Cleaned by the server; the CHECKs are the backstop (the same numbers as src/lib/contact.ts,
  -- drift-tested).
  name text check (name is null or char_length(name) between 1 and 100),
  email text not null check (char_length(email) between 3 and 254 and position('@' in email) > 1),
  topic text not null check (topic in ('question', 'feedback', 'account_help', 'other')),
  message text not null check (char_length(message) between 1 and 3000),
  status text not null default 'new' check (status in ('new', 'read', 'archived')),
  -- Who moved it to its current state, and when (null while it is still 'new' and untouched).
  status_changed_at timestamptz,
  -- set null: an admin account that is deleted later must not take the message with it.
  status_changed_by uuid references accounts(id) on delete set null
);

-- The admin list is "one state, newest first".
create index contact_messages_status_created on contact_messages (status, created_at desc);

-- No user may touch the table directly (the server's service role bypasses RLS and these revokes).
alter table contact_messages enable row level security;
revoke all on contact_messages from anon, authenticated;

-- ---------- 2. Reading (staff only) ----------
-- One page of messages in one state, newest first. `p_status` null = every state. Non-staff get NO rows
-- (not an error), so a probe learns nothing. The page size is clamped to 1-100 and a negative offset to 0.
-- `total_count` is the number of messages in that state (the same on every row), for "page X of Y".
-- Never `select *`: the columns are listed.
create function admin_get_contact_messages(p_status text default null, p_limit int default 20, p_offset int default 0)
returns table (
  id uuid,
  created_at timestamptz,
  name text,
  email text,
  topic text,
  message text,
  status text,
  status_changed_at timestamptz,
  total_count bigint
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_site_admin() then
    return;
  end if;
  if p_status is not null and p_status not in ('new', 'read', 'archived') then
    raise exception 'unknown status' using errcode = '22023';
  end if;

  return query
  select m.id, m.created_at, m.name, m.email, m.topic, m.message, m.status, m.status_changed_at,
         count(*) over ()
  from contact_messages m
  where p_status is null or m.status = p_status
  order by m.created_at desc, m.id
  limit greatest(1, least(coalesce(p_limit, 20), 100))
  offset greatest(0, coalesce(p_offset, 0));
end
$$;
revoke execute on function admin_get_contact_messages(text, int, int) from public, anon;
grant execute on function admin_get_contact_messages(text, int, int) to authenticated;

-- How many messages are in each state (for the tab labels). One row; non-staff get no row.
create function admin_get_contact_counts()
returns table (new_count bigint, read_count bigint, archived_count bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_site_admin() then
    return;
  end if;
  return query
  select count(*) filter (where m.status = 'new'),
         count(*) filter (where m.status = 'read'),
         count(*) filter (where m.status = 'archived')
  from contact_messages m;
end
$$;
revoke execute on function admin_get_contact_counts() from public, anon;
grant execute on function admin_get_contact_counts() to authenticated;

-- ---------- 3. Changing (staff only) ----------
-- Moves one message to a state ('read', 'archived', or back to 'new'). Errors:
--   42501  not staff (raised by assert_site_admin from 0028)
--   22023  not one of the three states
--   P0002  no such message
-- Moving a message to the state it is already in is allowed and harmless (a double click). Nothing is
-- deleted: "archived" only hides it from the other tabs.
create function admin_set_contact_status(p_id uuid, p_status text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_admin uuid := assert_site_admin();
begin
  if p_status is null or p_status not in ('new', 'read', 'archived') then
    raise exception 'unknown status' using errcode = '22023';
  end if;

  update contact_messages
  set status = p_status,
      -- Back to 'new' means "untouched again", so the who/when are cleared too.
      status_changed_at = case when p_status = 'new' then null else now() end,
      status_changed_by = case when p_status = 'new' then null else v_admin end
  where id = p_id;
  if not found then
    raise exception 'no such message' using errcode = 'P0002';
  end if;
end
$$;
revoke execute on function admin_set_contact_status(uuid, text) from public, anon;
grant execute on function admin_set_contact_status(uuid, text) to authenticated;
