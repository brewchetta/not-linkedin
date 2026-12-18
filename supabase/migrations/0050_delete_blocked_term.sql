-- Deleting a term from the language screen's blocked list (owner, Dec 18 2026).
--
-- Until now the admin page could only SWITCH A TERM OFF (`admin_set_blocked_term_enabled`, 0042): "nothing is ever
-- deleted". The owner decided a term should simply be removed from the list instead, so this adds ONE function,
-- `admin_delete_blocked_term(id)`. The /admin/words page now offers Delete (after a confirm step) in place of the
-- on/off button. The old switch function is left in the database, unused, so nothing that already depends on it breaks.
--
-- WHO MAY CALL IT: staff only. Anyone holding the public API key can call a function directly, so the check lives HERE:
-- `assert_site_admin()` raises 42501 for everybody else, exactly like the other `admin_*` word functions. The table
-- itself has no grant for anon or authenticated (0029), so this function is the only way to delete a row.
--
-- A deleted term is gone for good: the screen stops using it at once (screen_text reads the table on every call), and
-- nothing else points at `blocked_terms` (no foreign keys), so no other row is affected. Re-adding the same word later
-- works like adding any new term. Error P0002 when there is no such term (someone else already deleted it).
create function admin_delete_blocked_term(p_id int)
returns void
language plpgsql security definer set search_path = public as $$
begin
  perform assert_site_admin();
  delete from blocked_terms where id = p_id;
  if not found then
    raise exception 'no such term' using errcode = 'P0002';
  end if;
end
$$;

revoke execute on function admin_delete_blocked_term(int) from public, anon;
grant execute on function admin_delete_blocked_term(int) to authenticated;
