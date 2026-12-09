-- "Does an account with this email exist?", for email sign-in codes (src/app/otp-actions.ts).
--
-- WHY THIS EXISTS
-- Our server now emails the sign-in code itself (through Resend) instead of letting Supabase do it.
-- To get a code it calls the admin API `generateLink`, which has one dangerous habit: for an email
-- with NO account it quietly CREATES one. "Email me a code" must never create accounts (only
-- sign-up may, with its own limits), so the action asks this function first and only asks for a
-- code if the answer is yes.
--
-- WHY A FUNCTION (and not a query from the app)
-- The `auth` schema is not exposed through the API, and the admin API can only list users page by
-- page, not look one up by email. This is the smallest possible door: a yes/no answer, no row.
--
-- WHO MAY CALL IT: ONLY our server (the service role). If a signed-in user or a stranger could
-- call it, it would become a way to test which emails are registered (the very thing the login
-- screens are careful not to reveal), so execute is revoked from everyone else, same pattern as
-- take_api_budget (0014) and claim_stock_scrape (0008).
--
-- `security definer` = it runs with its owner's rights (it can read auth.users). `set search_path =
-- ''` makes every name explicit, so no one can slip in a look-alike table or function of their own.
create or replace function login_account_exists(p_email text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from auth.users u
    -- Supabase stores emails in lower case; deleted_at is set for soft-deleted users.
    where u.email = lower(btrim(p_email))
      and u.deleted_at is null
  );
$$;

-- Functions are executable by everyone by default in Postgres, so revoke that explicitly.
revoke execute on function login_account_exists(text) from public, anon, authenticated;
grant execute on function login_account_exists(text) to service_role;
