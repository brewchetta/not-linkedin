-- 0068: a one-time $5 signup fee for COMPANY accounts, paid through Stripe (sandbox / test mode only).
--
-- THE PROMISE
--   A company that signed up after this migration is not fully signed up until it has paid. Until then it can't
--   post jobs, edit its company profile, or take part in the board, chat and comments. People (workers) never pay.
--
-- WHY A TABLE OF ITS OWN (and not a column on `companies`)
--   `companies` keeps Supabase's default table grants plus the "update own company" RLS policy (0001), so a company
--   can write EVERY column of its own row straight through the API with the public key. A `paid` column there would
--   let an unpaid company mark itself paid. This table has NO grants to `anon` or `authenticated` at all: members
--   can't read or write it. Only our server writes it, with the service-role (admin) client, and only after it has
--   asked Stripe itself whether the Checkout Session was paid (src/app/signup/pay/return/route.ts). That is the same
--   "server-written columns" rule as avatars and resumes (CLAUDE.md).
--
-- WHO MUST PAY: only accounts with a row here whose status is 'due'
--   * New companies get a 'due' row from the signup trigger below.
--   * Companies that existed before this migration (and the seed data) have NO row, so they are exempt.
--   * People never get a row.
--
-- WHERE IT IS ENFORCED (in the database, because anyone with the public key can call the API directly)
--   1. A RESTRICTIVE policy on job_listings (insert) and companies (update). Restrictive policies are ANDed with
--      the existing permissive ones, so the old rules still hold and this adds "and the fee is not due".
--   2. assert_can_take_part (0022, 0028), which the board, chat and news-comment functions already call: an unpaid
--      company gets the same NL001 refusal as a disabled account.
--   The proxy (src/lib/supabase/proxy.ts) also sends an unpaid company to /signup/pay on every page, but that is
--   only a convenience: the rules above are what actually hold.

-- ---------- 1. The table ----------
create table company_signup_fees (
  -- One row per company. Deleting the account deletes the row.
  account_id uuid primary key references accounts (id) on delete cascade,
  -- 'due' until the server has confirmed the payment with Stripe, then 'paid'. src/lib/signup-fee.ts has the same
  -- two words; a drift test reads them from this file.
  status text not null default 'due' check (status in ('due', 'paid')),
  -- The Stripe Checkout Session id we last created for this company (cs_test_...). Stored so the return page only
  -- accepts THAT session (not one from someone else's payment), and so a company that closed the tab after paying
  -- can be confirmed later without paying twice.
  checkout_session_id text check (checkout_session_id is null or checkout_session_id ~ '^cs_test_[A-Za-z0-9]{10,200}$'),
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  -- 'paid' always has a time, 'due' never does.
  check ((status = 'paid') = (paid_at is not null))
);

-- RLS on with NO policies, and no grants: members can't see or touch this table at all. The service role
-- bypasses RLS, so the server can still read and write it.
alter table company_signup_fees enable row level security;
revoke all on company_signup_fees from public, anon, authenticated;

-- ---------- 2. Is this account's fee still due? ----------
-- Internal helper used by the policies and assert_can_take_part. `security definer` so it can read the table the
-- caller has no privilege on; it returns only a yes/no about the account it is given.
create function signup_fee_is_due(p_account uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from company_signup_fees f where f.account_id = p_account and f.status = 'due');
$$;
-- Closed to members: calling it with someone else's id would tell them which companies are new and unpaid.
-- Members use the self-only signup_fee_due() below instead. (That wrapper is itself `security definer`, so it runs
-- as the function owner and may call this one even though members can't.)
revoke execute on function signup_fee_is_due(uuid) from public, anon, authenticated;

-- The caller's own status, for the proxy and the pay page. Self only: there is no parameter to point it elsewhere.
create function signup_fee_due()
returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(signup_fee_is_due(auth.uid()), false);
$$;
revoke execute on function signup_fee_due() from public, anon;
grant execute on function signup_fee_due() to authenticated;

-- ---------- 3. New companies start with a fee due ----------
-- Same body as 0001, plus one insert for companies. `create or replace` keeps the trigger and 0002's revokes.
create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  t account_type := coalesce(new.raw_user_meta_data ->> 'account_type', 'person')::account_type;
  h text := lower(new.raw_user_meta_data ->> 'handle');
  n text := coalesce(nullif(new.raw_user_meta_data ->> 'display_name', ''), h);
begin
  insert into accounts (id, account_type, handle, display_name) values (new.id, t, h, n);
  if t = 'person' then
    insert into people (account_id) values (new.id);
  else
    insert into companies (account_id, name) values (new.id, n);
    -- The fee row. It is created here, in the same transaction as the account, so there is never a moment when a
    -- new company exists without one.
    insert into company_signup_fees (account_id) values (new.id);
  end if;
  return new;
end $$;

-- ---------- 4. The guards ----------
-- RESTRICTIVE: ANDed with "company adds own listing" (0006) and "update own company" (0001). The policies call the
-- self-only signup_fee_due(), which members may execute.
create policy "signup fee paid before posting" on job_listings as restrictive for insert to authenticated
  with check (not signup_fee_due());
create policy "signup fee paid before editing" on companies as restrictive for update to authenticated
  using (not signup_fee_due());

-- 0028's version, plus the unpaid check. Same NL001 code, so the board, chat and news actions need no change.
-- (`create or replace` keeps the existing grants: none.)
create or replace function assert_can_take_part(p_account uuid)
returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if exists (
    select 1 from news_comment_bans b
    where b.account_id = p_account and (b.expires_at is null or b.expires_at > now())
  ) or exists (
    select 1 from account_disables d where d.account_id = p_account and d.enabled_at is null
  ) or signup_fee_is_due(p_account) then
    raise exception 'this account may not take part in comments' using errcode = 'NL001';
  end if;
end
$$;
