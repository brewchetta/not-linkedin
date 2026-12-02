-- The signup trigger function must not be callable via /rest/v1/rpc.
revoke execute on function handle_new_user() from public, anon, authenticated;
